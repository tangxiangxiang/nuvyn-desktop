import { inspectStartupPairing, pairNewStorage, resumeStartupPairing } from './storage/startupPairing.js'
import type { Database } from 'better-sqlite3'
import path from 'node:path'
import { acquireInstanceWriterOwnership, type VaultWriterOwnership } from './storage/ownership.js'
import { prepareStorage } from './storage/layout.js'
import { loadMasterKey } from './storage/masterKey.js'
import { ensureLocalOwner } from './security/localOwner.js'
import { openDatabase } from './database/runtime.js'
import { AppearanceService } from './appearanceService.js'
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
let stopping = false
let started = false
let lastHeartbeat = Date.now()
let queue = Promise.resolve()
const send = (message: BackendMessage) => parent.postMessage(message)

async function close() {
  if (db?.open) db.close()
  key?.fill(0)
  if (ownership && !await ownership.release()) throw new Error('Storage ownership release failed')
  ownership = undefined
}

async function stop() {
  stopping = true
  try { await close(); send({ kind: 'stopped' }); process.exit(0) }
  catch { send({ kind: 'state', state: 'Failed' }); process.exit(1) }
}

async function initialize(userData: string, migrations: string) {
  send({ kind: 'state', state: 'Initializing' })
  if (!path.isAbsolute(migrations)) throw new Error('Invalid resources')
  const paths = await prepareStorage(userData)
  ownership = await acquireInstanceWriterOwnership(paths.vault, paths.data)
  send({ kind: 'state', state: 'Recovering' })
  const pairing = await inspectStartupPairing(paths.vault, paths.data, migrations)
  key = await loadMasterKey(paths.data)
  if (pairing === 'pending') await resumeStartupPairing(paths.vault, paths.data)
  db = await openDatabase(paths.data, paths.backups, migrations)
  await ensureLocalOwner(db, pairing === 'new')
  if (pairing === 'new') await pairNewStorage(db, paths.vault, paths.data)
  service = new AppearanceService(db)
  service.get()
  if (!stopping) send({ kind: 'state', state: 'Ready' })
}

async function respond(message: Record<string, unknown>) {
  if (typeof message.id !== 'string' || message.id.length > 64) return
  let result: Result<Appearance>
  try {
    if (!service) result = { ok: false, error: { code: 'unavailable' } }
    else if (message.kind === 'appearance.get') result = { ok: true, value: service.get() }
    else if (message.kind === 'appearance.set' && isAppearance(message.value)) result = { ok: true, value: service.set(message.value) }
    else result = { ok: false, error: { code: 'invalid-request' } }
  } catch { result = { ok: false, error: { code: 'storage-error' } } }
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
  if (message.kind === 'start' && !started && typeof message.userData === 'string' && typeof message.migrations === 'string') {
    started = true
    queue = queue.then(() => initialize(message.userData as string, message.migrations as string)).catch(async () => {
      stopping = true
      try { await close() } finally { send({ kind: 'state', state: 'Failed' }); process.exit(1) }
    })
  } else if (started && (message.kind === 'appearance.get' || message.kind === 'appearance.set')) {
    queue = queue.then(() => respond(message))
  }
})

// A dead main process cannot send a shutdown command. Exit after losing its heartbeat.
const watchdog = setInterval(() => {
  if (Date.now() - lastHeartbeat < 20_000 || stopping) return
  stopping = true
  queue = queue.then(stop)
}, 5000)
watchdog.unref()
