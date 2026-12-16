import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { lstat, open, readFile } from 'node:fs/promises'
import path from 'node:path'
import { syncParentDirectoryBestEffort } from './sync.js'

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

/** The upstream key format is 32 bytes encoded as base64 in .nuvyn-master-key.
 * A desktop verifier detects a valid-length but incorrect key before opening data. */
export async function loadMasterKey(data: string): Promise<Buffer> {
  const keyPath = path.join(data, '.nuvyn-master-key')
  const checkPath = path.join(data, '.nuvyn-master-key.check')
  const databaseExists = Boolean(await exists(path.join(data, 'nuvyn.db')))
  const keyExists = Boolean(await exists(keyPath))
  const checkExists = Boolean(await exists(checkPath))
  if (databaseExists && (!keyExists || !checkExists)) throw new Error('Master key verification is required')
  if (!keyExists) {
    if (checkExists) throw new Error('Master key is missing')
    const fresh = randomBytes(32)
    try { await createPrivateFile(keyPath, fresh.toString('base64') + '\n') }
    finally { fresh.fill(0) }
  }
  const encoded = await readPrivateFile(keyPath)
  const key = Buffer.from(encoded, 'base64')
  if (key.length !== 32 || key.toString('base64') !== encoded) {
    key.fill(0)
    throw new Error('Master key is invalid')
  }
  const expected = createHmac('sha256', key).update('nuvyn-desktop/master-key-check/v1').digest('hex')
  try {
    if (!checkExists) await createPrivateFile(checkPath, expected + '\n')
    else {
      const actual = await readPrivateFile(checkPath)
      if (actual.length !== expected.length || !timingSafeEqual(Buffer.from(actual), Buffer.from(expected))) {
        throw new Error('Master key verification failed')
      }
    }
    return key
  } catch (error) { key.fill(0); throw error }
}
