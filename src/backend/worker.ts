import { inspectStartupPairingDetails, resumeStartupPairing } from './storage/startupPairing.js'
import type { Database } from 'better-sqlite3'
import path from 'node:path'
import { acquireInstanceWriterOwnership, type VaultWriterOwnership } from './storage/ownership.js'
import { prepareStorage } from './storage/layout.js'
import { loadMasterKey } from './storage/masterKey.js'
import { ensureLocalOwner } from './security/localOwner.js'
import { openDatabase } from './database/runtime.js'
import { beginInitialization, readInitializationIntent } from './storage/initialization.js'
import { completeNewInstanceInitialization } from './storage/initializationRuntime.js'
import { AppearanceService } from './appearanceService.js'
import { DiagnosticLogger } from './storage/diagnostics.js'
import { classifyRuntimeFailure } from '../shared/runtimeErrors.js'
import { readSchemaVersion } from './database/migrations.js'
import { hasInitializationGenerationAnchor, removeInitializationGenerationAnchor } from './database/generation.js'
import { isAppearance, type BackendMessage, type Result, type Appearance } from '../shared/contracts.js'

type ParentPort = {
  on(event: 'message', listener: (event: { data: unknown }) => void): void
  postMessage(message: BackendMessage): void
}
const parent = (process as NodeJS.Process & { parentPort?: ParentPort }).parentPort
if (!parent) throw new Error('Private parent channel required')
let db: Database | undefined
let ownership: VaultWriterOwnership | undefined
let key: Buffer | undefined
let service: AppearanceService | undefined
let diagnostics: DiagnosticLogger | undefined
let applicationVersion = '0.1.0'
let stopping = false
let started = false
let lastHeartbeat = Date.now()
let requestInProgress = false
let initializationInProgress = true
let queue = Promise.resolve()
const send = (message: BackendMessage) => parent.postMessage(message)

async function close() {
  if (db?.open) db.close()
  db = undefined
  key?.fill(0)
  key = undefined
  if (ownership && !await ownership.release()) throw new Error('Storage ownership release failed')
  ownership = undefined
}

async function stop() {
  stopping = true
  try {
    await close()
    await diagnostics?.write('runtime-stopped', { state: 'Stopping' })
    send({ kind: 'stopped' }); process.exit(0)
  } catch (error) {
    const code = classifyRuntimeFailure(error)
    await diagnostics?.write('shutdown-failed', { code, state: 'Failed' })
    send({ kind: 'state', state: 'Failed', error: code }); process.exit(1)
  }
}

async function initialize(userData: string, migrations: string, version: string) {
  applicationVersion = version
  send({ kind: 'state', state: 'Initializing' })
  if (!path.isAbsolute(migrations)) throw new Error('Invalid resources')
  const paths = await prepareStorage(userData)
  diagnostics = new DiagnosticLogger(paths.logs, 'backend', applicationVersion)
  await diagnostics.write('runtime-started', { state: 'Initializing' })
  ownership = await acquireInstanceWriterOwnership(paths.vault, paths.data)
  await diagnostics.write('ownership-acquired', { state: 'Recovering' })
  send({ kind: 'state', state: 'Recovering' })
  let intent = await readInitializationIntent(paths)
  if (intent) await diagnostics.write('initialization-recovery', { state: 'Recovering' })
  if (!intent) {
    const pairing = await inspectStartupPairingDetails(paths.vault, paths.data, migrations)
    if (pairing.state === 'new') intent = await beginInitialization(paths)
    else {
      if (pairing.state === 'pending') await resumeStartupPairing(paths.vault, paths.data)
      const verified = await inspectStartupPairingDetails(paths.vault, paths.data, migrations)
      if (verified.state !== 'paired' || !verified.identity) throw new Error('Storage pairing could not be verified')
      key = await loadMasterKey(paths.data, {
        instanceId: verified.identity.id,
        onLegacyUnbound: async () => {
          send({ kind: 'diagnostic', event: 'legacy-key-unbound', fields: { code: 'master-key-binding-unverified' } })
          await diagnostics?.write('legacy-key-unbound', { code: 'master-key-binding-unverified' })
        },
      })
      db = await openDatabase(paths.data, paths.backups, migrations)
      await ensureLocalOwner(db, false)
      await diagnostics.write('migration-complete', { schemaVersion: readSchemaVersion(db) })
      if (await hasInitializationGenerationAnchor(paths.data, verified.identity.id)) {
        await removeInitializationGenerationAnchor(paths.data, verified.identity.id, path.join(paths.data, 'nuvyn.db'))
      }
    }
  }

  if (intent) {
    const completed = await completeNewInstanceInitialization(paths, migrations, intent, {
      onLegacyKeyUnbound: async () => {
        send({ kind: 'diagnostic', event: 'legacy-key-unbound', fields: { code: 'master-key-binding-unverified' } })
        await diagnostics?.write('legacy-key-unbound', { code: 'master-key-binding-unverified' })
      },
      onMigrationComplete: async connection => diagnostics?.write('migration-complete', { schemaVersion: readSchemaVersion(connection) }),
    })
    key = completed.key
    db = completed.db
  }
  if (!db) throw new Error('Database initialization did not produce an open connection')
  service = new AppearanceService(db)
  service.get()
  if (!stopping) {
    await diagnostics?.write('runtime-ready', { state: 'Ready' })
    initializationInProgress = false
    send({ kind: 'state', state: 'Ready' })
  }
}

async function respond(message: Record<string, unknown>) {
  if (typeof message.id !== 'string' || message.id.length > 64) return
  let result: Result<Appearance>
  try {
    if (!service) result = { ok: false, error: { code: 'unavailable' } }
    else if (message.kind === 'appearance.get') result = { ok: true, value: service.get() }
    else if (message.kind === 'appearance.set' && isAppearance(message.value)) result = { ok: true, value: service.set(message.value) }
    else result = { ok: false, error: { code: 'invalid-request' } }
  } catch (error) { result = { ok: false, error: { code: classifyRuntimeFailure(error) } } }
  send({ kind: 'response', id: message.id, result })
}

parent.on('message', ({ data }) => {
  if (!data || typeof data !== 'object') return
  const message = data as Record<string, unknown>
  if (message.kind === 'heartbeat') { lastHeartbeat = Date.now(); return }
  if (message.kind === 'stop') {
    if (stopping) return
    stopping = true
    queue = queue.then(stop)
    return
  }
  if (stopping) return
  if (message.kind === 'start' && !started && typeof message.userData === 'string'
    && typeof message.migrations === 'string' && (message.version === undefined || typeof message.version === 'string')) {
    started = true
    queue = queue.then(() => initialize(message.userData as string, message.migrations as string,
      typeof message.version === 'string' ? message.version : '0.1.0')).catch(async error => {
      stopping = true
      const code = classifyRuntimeFailure(error)
      await diagnostics?.write('startup-failed', { code, state: 'Failed' })
      try { await close() } finally { send({ kind: 'state', state: 'Failed', error: code }); process.exit(1) }
    })
  } else if (started && (message.kind === 'appearance.get' || message.kind === 'appearance.set')) {
    queue = queue.then(async () => {
      requestInProgress = true
      try { await respond(message) } finally { requestInProgress = false }
    }).catch(() => {})
  }
})

// A dead main process cannot send a shutdown command. Exit after losing its heartbeat.
const watchdog = setInterval(() => {
  if (Date.now() - lastHeartbeat < 20_000 || initializationInProgress || requestInProgress || stopping) return
  stopping = true
  queue = queue.then(stop)
}, 5000)
watchdog.unref()
