import { constants } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import path from 'node:path'
import { writeCreateOnlyDurableFile, captureDurableFile, removeCreatedDurableFile } from '../storage/durableCreateOnlyFile.js'

type GenerationAnchor = { version: 1; instanceId: string; database: { dev: string; ino: string; birthtimeNs: string } }
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
export const generationAnchorPath = (data: string, instanceId: string) => path.join(data, `.nuvyn-init-${instanceId}.db.identity`)
const absent = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'

async function databaseIdentity(filename: string) {
  const stat = await lstat(filename, { bigint: true })
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n) throw new Error('Unsafe database file')
  return { dev: stat.dev.toString(), ino: stat.ino.toString(), birthtimeNs: stat.birthtimeNs.toString() }
}

export async function createInitializationGenerationAnchor(data: string, instanceId: string, filename: string) {
  if (!UUID.test(instanceId) || path.dirname(path.resolve(filename)) !== path.resolve(data)) throw new Error('Initialization recovery required')
  const marker = generationAnchorPath(data, instanceId)
  const identity = await databaseIdentity(filename)
  await writeCreateOnlyDurableFile(marker, JSON.stringify({ version: 1, instanceId, database: identity }) + '\n', { mode: 0o600 })
  await assertInitializationGenerationAnchor(data, instanceId, filename)
}

export async function assertInitializationGenerationAnchor(data: string, instanceId: string, filename: string) {
  if (!UUID.test(instanceId) || path.dirname(path.resolve(filename)) !== path.resolve(data)) throw new Error('Initialization recovery required')
  const marker = generationAnchorPath(data, instanceId)
  const [before, dbIdentity] = await Promise.all([lstat(marker, { bigint: true }), databaseIdentity(filename)])
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n || before.size > 1024n
    || (process.platform !== 'win32' && (before.mode & 0o077n) !== 0n)) throw new Error('Initialization recovery required')
  const handle = await open(marker, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const opened = await handle.stat({ bigint: true })
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) throw new Error('Initialization recovery required')
    const bytes = Buffer.alloc(1025)
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
    const after = await lstat(marker, { bigint: true })
    if (after.dev !== before.dev || after.ino !== before.ino || after.ctimeNs !== before.ctimeNs || bytesRead !== Number(before.size)) {
      throw new Error('Initialization recovery required')
    }
    let parsed: unknown
    try { parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, bytesRead))) }
    catch { throw new Error('Initialization recovery required') }
    const row = parsed as Partial<GenerationAnchor>
    if (!row || Object.keys(row).sort().join(',') !== 'database,instanceId,version'
      || row.version !== 1 || row.instanceId !== instanceId || !row.database
      || Object.keys(row.database).sort().join(',') !== 'birthtimeNs,dev,ino'
      || JSON.stringify(row.database) !== JSON.stringify(dbIdentity)) throw new Error('Initialization recovery required')
  } finally { await handle.close() }
}

export async function hasInitializationGenerationAnchor(data: string, instanceId: string) {
  return Boolean(await lstat(generationAnchorPath(data, instanceId)).catch(error => {
    if (absent(error)) return undefined
    throw error
  }))
}

export async function removeInitializationGenerationAnchor(data: string, instanceId: string, filename: string) {
  const marker = generationAnchorPath(data, instanceId)
  if (!await hasInitializationGenerationAnchor(data, instanceId)) return
  await assertInitializationGenerationAnchor(data, instanceId, filename)
  const owned = await captureDurableFile(marker)
  if (!owned) throw new Error('Initialization recovery required')
  await removeCreatedDurableFile(owned)
}

/** After the journal is removed, the generation record is a short-lived
 * cleanup artifact. Validate it against the final DB before any startup probe. */
export async function validateOrphanGenerationAnchor(data: string) {
  const names = (await readdir(data)).filter(name => name.startsWith('.nuvyn-init-') && name.endsWith('.db.identity'))
  if (!names.length) return undefined
  if (names.length !== 1) throw new Error('Initialization recovery required')
  const match = /^\.nuvyn-init-([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.db\.identity$/.exec(names[0]!)
  if (!match) throw new Error('Initialization recovery required')
  const filename = path.join(data, 'nuvyn.db')
  await assertInitializationGenerationAnchor(data, match[1]!, filename)
  return match[1]
}
