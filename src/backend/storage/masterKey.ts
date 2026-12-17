import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { lstat, open, readFile } from 'node:fs/promises'
import path from 'node:path'
import { syncParentDirectoryBestEffort } from './sync.js'

export type MasterKeyCheckpoint = (step: 'master-key-created' | 'master-key-check-created') => void | Promise<void>
export type LoadMasterKeyOptions = {
  instanceId?: string
  allowCreate?: boolean
  requireBound?: boolean
  checkpoint?: MasterKeyCheckpoint
  onLegacyUnbound?: () => void | Promise<void>
}

async function exists(filename: string) {
  return lstat(filename).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
}

async function createPrivateFile(filename: string, value: string) {
  const handle = await open(filename, 'wx', 0o600)
  try { await handle.writeFile(value, 'utf8'); await handle.sync() }
  finally { await handle.close() }
  await syncParentDirectoryBestEffort(filename)
}

async function readPrivateFile(filename: string) {
  const stat = await exists(filename)
  if (!stat?.isFile() || stat.isSymbolicLink() || stat.nlink !== 1
    || (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)) {
    throw new Error('Master key storage is unsafe')
  }
  return (await readFile(filename, 'utf8')).trim()
}

function bindingMac(key: Buffer, instanceId: string) {
  return createHmac('sha256', key).update('nuvyn-desktop/master-key-check/v2\0').update(instanceId).digest('hex')
}

/** Keep the upstream 32-byte Base64 key. New instances bind the desktop check
 * to their immutable storage pairing identity. Existing v1 checks remain
 * verifiable but are deliberately not upgraded without an authorized transfer. */
export async function loadMasterKey(data: string, options: LoadMasterKeyOptions = {}): Promise<Buffer> {
  const keyPath = path.join(data, '.nuvyn-master-key')
  const checkPath = path.join(data, '.nuvyn-master-key.check')
  const keyExists = Boolean(await exists(keyPath))
  const checkExists = Boolean(await exists(checkPath))
  if (!keyExists) {
    if (checkExists || !options.allowCreate) throw new Error('Master key is missing')
    const fresh = randomBytes(32)
    try {
      await createPrivateFile(keyPath, fresh.toString('base64') + '\n')
      await options.checkpoint?.('master-key-created')
    }
    finally { fresh.fill(0) }
  }
  const encoded = await readPrivateFile(keyPath)
  const key = Buffer.from(encoded, 'base64')
  if (key.length !== 32 || key.toString('base64') !== encoded) {
    key.fill(0)
    throw new Error('Master key is invalid')
  }
  try {
    if (!checkExists) {
      if (!options.allowCreate || !options.instanceId) throw new Error('Master key verification is required')
      const value = JSON.stringify({ version: 2, instanceId: options.instanceId, mac: bindingMac(key, options.instanceId) }) + '\n'
      await createPrivateFile(checkPath, value)
      await options.checkpoint?.('master-key-check-created')
    } else {
      const actual = await readPrivateFile(checkPath)
      if (/^[a-f0-9]{64}$/.test(actual)) {
        const legacy = createHmac('sha256', key).update('nuvyn-desktop/master-key-check/v1').digest('hex')
        if (options.requireBound || actual.length !== legacy.length
          || !timingSafeEqual(Buffer.from(actual), Buffer.from(legacy))) {
          throw new Error('Master key verification failed')
        }
        await options.onLegacyUnbound?.()
      } else {
        let parsed: unknown
        try { parsed = JSON.parse(actual) } catch { throw new Error('Master key verification failed') }
        const row = parsed as { version?: unknown; instanceId?: unknown; mac?: unknown }
        if (!row || Object.keys(row).sort().join(',') !== 'instanceId,mac,version' || row.version !== 2 || typeof row.instanceId !== 'string'
          || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(row.instanceId)
          || typeof row.mac !== 'string' || !/^[a-f0-9]{64}$/.test(row.mac)
          || !options.instanceId || row.instanceId !== options.instanceId) {
          throw new Error('Master key binding mismatch')
        }
        const expected = bindingMac(key, row.instanceId)
        if (expected.length !== row.mac.length
          || !timingSafeEqual(Buffer.from(expected), Buffer.from(row.mac))) {
          throw new Error('Master key verification failed')
        }
      }
    }
    return key
  } catch (error) { key.fill(0); throw error }
}
