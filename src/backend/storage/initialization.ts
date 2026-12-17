import { constants } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import { randomUUID, createHash } from 'node:crypto'
import path from 'node:path'
import { captureDurableFile, removeCreatedDurableFile, writeCreateOnlyDurableFile } from './durableCreateOnlyFile.js'
import { captureDurableDirectoryIdentity, isDurableDirectoryIdentity, matchesDurableDirectoryIdentity,
  type DurableDirectoryIdentity } from './durableDirectoryIdentity.js'
import { isFreshStorage, type PairingIdentity } from './pairing.js'
import type { StoragePaths } from './layout.js'
import { assertInitializationGenerationAnchor, generationAnchorPath, hasInitializationGenerationAnchor } from '../database/generation.js'

const INTENT_NAME = '.nuvyn-initialization.json'
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
export type InitializationIntent = {
  version: 1
  application: 'nuvyn-desktop'
  identity: PairingIdentity
  instance: DurableDirectoryIdentity
  data: DurableDirectoryIdentity
  vault: DurableDirectoryIdentity
}

export type InitializationStep = 'intent-persisted' | 'master-key-created' | 'master-key-check-created'
  | 'sqlite-created' | 'initial-schema-committed' | 'migration-committed' | 'owner-initialized'
  | 'pairing-intent-committed' | 'vault-identity-published' | 'pairing-complete' | 'database-published'
  | 'before-intent-cleanup' | 'intent-cleaned'
type InitializationTestHooks = { checkpoint?: (step: InitializationStep, version?: number) => void }
let testHooks: InitializationTestHooks | null = null

export function __setInitializationTestHooksForTesting(hooks: InitializationTestHooks | null) { testHooks = hooks }
export function initializationCheckpoint(step: InitializationStep, version?: number) {
  testHooks?.checkpoint?.(step, version)
}
export const stagingDatabaseFilename = (data: string, identity: PairingIdentity) => path.join(data, `.nuvyn-init-${identity.id}.db`)
export const initializationIntentPath = (paths: Pick<StoragePaths, 'instance'>) => path.join(paths.instance, INTENT_NAME)

function validIntent(value: unknown): value is InitializationIntent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as Partial<InitializationIntent>
  const identity = row.identity as Partial<PairingIdentity> | undefined
  return row.version === 1 && row.application === 'nuvyn-desktop'
    && !!identity && UUID.test(identity.id ?? '') && identity.origin === 'new-instance'
    && isDurableDirectoryIdentity(row.instance) && isDurableDirectoryIdentity(row.data)
    && isDurableDirectoryIdentity(row.vault)
}

async function readIntent(filename: string): Promise<InitializationIntent | undefined> {
  const before = await lstat(filename, { bigint: true }).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  })
  if (!before) return undefined
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n || before.size > 4096n) {
    throw new Error('Initialization recovery required')
  }
  const handle = await open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const opened = await handle.stat({ bigint: true })
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) throw new Error('Initialization recovery required')
    const bytes = Buffer.alloc(4097)
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
    const after = await lstat(filename, { bigint: true })
    if (after.dev !== before.dev || after.ino !== before.ino || after.ctimeNs !== before.ctimeNs || bytesRead !== Number(before.size)) {
      throw new Error('Initialization recovery required')
    }
    let parsed: unknown
    try { parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, bytesRead))) }
    catch { throw new Error('Initialization recovery required') }
    if (!validIntent(parsed)) throw new Error('Initialization recovery required')
    return parsed
  } finally { await handle.close() }
}

export async function validateInitializationIntent(paths: StoragePaths, intent: InitializationIntent) {
  const [instance, data, vault] = await Promise.all([
    lstat(paths.instance, { bigint: true }), lstat(paths.data, { bigint: true }), lstat(paths.vault, { bigint: true }),
  ])
  if (!matchesDurableDirectoryIdentity(instance, intent.instance)
    || !matchesDurableDirectoryIdentity(data, intent.data)
    || !matchesDurableDirectoryIdentity(vault, intent.vault)) throw new Error('Initialization recovery required')

  const identity = intent.identity
  const stage = `.nuvyn-init-${identity.id}.db`
  const dataAllowed = new Set(['.nuvyn', '.nuvyn-master-key', '.nuvyn-master-key.check', stage,
    'nuvyn.db', stage + '-wal', stage + '-shm', stage + '-journal', 'nuvyn.db-wal', 'nuvyn.db-shm', 'nuvyn.db-journal',
    path.basename(generationAnchorPath(paths.data, identity.id))])
  const dataNames = await readdir(paths.data)
  if (dataNames.some(name => !dataAllowed.has(name))) throw new Error('Initialization recovery required')
  const fileExists = async (filename: string) => Boolean(await lstat(filename).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }))
  const stageExists = await fileExists(path.join(paths.data, stage))
  const finalExists = await fileExists(path.join(paths.data, 'nuvyn.db'))
  const anchorExists = await hasInitializationGenerationAnchor(paths.data, identity.id)
  if (stageExists && finalExists || (stageExists || finalExists) !== anchorExists) throw new Error('Initialization recovery required')
  if (stageExists) await assertInitializationGenerationAnchor(paths.data, identity.id, path.join(paths.data, stage))
  if (finalExists) await assertInitializationGenerationAnchor(paths.data, identity.id, path.join(paths.data, 'nuvyn.db'))
  if (!stageExists && !finalExists && dataNames.some(name => [stage + '-wal', stage + '-shm', stage + '-journal',
    'nuvyn.db-wal', 'nuvyn.db-shm', 'nuvyn.db-journal'].includes(name))) {
    throw new Error('Initialization recovery required')
  }
  const dataOperational = path.join(paths.data, '.nuvyn')
  const dataOperationalStat = await lstat(dataOperational, { bigint: true })
  if (!dataOperationalStat.isDirectory() || dataOperationalStat.isSymbolicLink()) throw new Error('Initialization recovery required')
  const dataControl = await readdir(dataOperational)
  if (dataControl.length !== 1 || dataControl[0] !== 'vault-writer.json') throw new Error('Initialization recovery required')
  const vaultNames = await readdir(paths.vault)
  if (vaultNames.some(name => name !== '.nuvyn')) throw new Error('Initialization recovery required')
  const vaultOperational = path.join(paths.vault, '.nuvyn')
  const vaultOperationalStat = await lstat(vaultOperational, { bigint: true })
  if (!vaultOperationalStat.isDirectory() || vaultOperationalStat.isSymbolicLink()) throw new Error('Initialization recovery required')
  const vaultControl = await readdir(vaultOperational)
  if (!vaultControl.includes('vault-writer.json')) throw new Error('Initialization recovery required')
  const marker = 'storage-identity.json'
  if (vaultControl.some(name => name !== 'vault-writer.json' && name !== marker
    && name !== `${marker}.${identity.id}.pending`)) throw new Error('Initialization recovery required')
  if ((await readdir(paths.instance)).filter(name => name !== 'data' && name !== 'vault' && name !== INTENT_NAME).length) {
    throw new Error('Initialization recovery required')
  }
  if ((await readdir(paths.backups)).length) throw new Error('Initialization recovery required')
  return intent
}

export async function readInitializationIntent(paths: StoragePaths): Promise<InitializationIntent | undefined> {
  const intent = await readIntent(initializationIntentPath(paths))
  return intent ? validateInitializationIntent(paths, intent) : undefined
}

/** Create the recovery fence only after both leases are held and both roots
 * satisfy the new-instance rule. The UUID becomes the final pairing identity. */
export async function beginInitialization(paths: StoragePaths): Promise<InitializationIntent> {
  const filename = initializationIntentPath(paths)
  const existing = await readInitializationIntent(paths)
  if (existing) return existing
  if (!await isFreshStorage(paths.vault, paths.data)) throw new Error('Initialization recovery required')
  const intent: InitializationIntent = {
    version: 1,
    application: 'nuvyn-desktop',
    identity: { id: randomUUID(), origin: 'new-instance' },
    instance: await captureDurableDirectoryIdentity(paths.instance),
    data: await captureDurableDirectoryIdentity(paths.data),
    vault: await captureDurableDirectoryIdentity(paths.vault),
  }
  await writeCreateOnlyDurableFile(filename, JSON.stringify(intent) + '\n', { mode: 0o600 })
  await initializationCheckpoint('intent-persisted')
  return validateInitializationIntent(paths, intent)
}

export async function cleanupInitializationIntent(paths: StoragePaths, intent: InitializationIntent) {
  initializationCheckpoint('before-intent-cleanup')
  const filename = initializationIntentPath(paths)
  const owned = await captureDurableFile(filename)
  if (!owned) throw new Error('Initialization recovery required')
  const current = await readIntent(filename)
  if (!current || current.identity.id !== intent.identity.id
    || owned.contentHash !== createHash('sha256').update(JSON.stringify(intent) + '\n').digest('hex')) {
    throw new Error('Initialization recovery required')
  }
  await removeCreatedDurableFile(owned)
  await initializationCheckpoint('intent-cleaned')
}
