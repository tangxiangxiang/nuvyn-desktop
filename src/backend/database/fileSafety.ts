import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import type { BigIntStats } from 'node:fs'

export type SqliteFileIdentity = { dev: string; ino: string; size: string; mtimeNs: string }
export type SqliteFileSnapshot = {
  filename: string
  parent: string
  parentIdentity: { dev: string; ino: string; birthtimeNs: string }
  files: Map<string, SqliteFileIdentity | null>
}

const sidecars = ['-wal', '-shm', '-journal'] as const
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'

function fileIdentity(stat: BigIntStats): SqliteFileIdentity {
  return { dev: String(stat.dev), ino: String(stat.ino), size: String(stat.size), mtimeNs: String(stat.mtimeNs) }
}

/** Validate the main SQLite file and every file SQLite may consult before a
 * connection is opened. Call again after opening to detect replacement races. */
export async function inspectSqliteFiles(filename: string, expectedDirectory = path.dirname(filename)): Promise<SqliteFileSnapshot> {
  const expectedStat = await lstat(expectedDirectory, { bigint: true })
  if (!expectedStat.isDirectory() || expectedStat.isSymbolicLink()) throw new Error('Unsafe database parent directory')
  const [parent, expected] = await Promise.all([realpath(path.dirname(filename)), realpath(expectedDirectory)])
  if (parent !== expected || path.dirname(path.resolve(filename)) !== path.resolve(path.dirname(filename))) {
    throw new Error('Unsafe database path boundary')
  }
  const parentStat = await lstat(parent, { bigint: true })
  if (!parentStat.isDirectory() || parentStat.isSymbolicLink()) throw new Error('Unsafe database parent directory')
  const parentIdentity = { dev: String(parentStat.dev), ino: String(parentStat.ino), birthtimeNs: String(parentStat.birthtimeNs) }
  const files = new Map<string, SqliteFileIdentity | null>()
  for (const candidate of [filename, ...sidecars.map(suffix => filename + suffix)]) {
    const stat = await lstat(candidate, { bigint: true }).catch(error => {
      if (missing(error)) return null
      throw error
    })
    if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n)) {
      throw new Error('Unsafe database file')
    }
    files.set(candidate, stat ? fileIdentity(stat) : null)
  }
  return { filename, parent, parentIdentity, files }
}

export async function verifySqliteFilesUnchanged(snapshot: SqliteFileSnapshot, allowNewSidecars = false): Promise<void> {
  const parentStat = await lstat(snapshot.parent, { bigint: true })
  if (!parentStat.isDirectory() || parentStat.isSymbolicLink()
    || String(parentStat.dev) !== snapshot.parentIdentity.dev
    || String(parentStat.ino) !== snapshot.parentIdentity.ino
    || String(parentStat.birthtimeNs) !== snapshot.parentIdentity.birthtimeNs) {
    throw new Error('Database parent identity changed')
  }
  for (const [candidate, original] of snapshot.files) {
    const stat = await lstat(candidate, { bigint: true }).catch(error => {
      if (missing(error)) return null
      throw error
    })
    if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n)) throw new Error('Unsafe database file')
    if (original === null && allowNewSidecars && candidate !== snapshot.filename && stat) continue
    if ((original === null) !== (stat === null)
      || original && stat && JSON.stringify(fileIdentity(stat)) !== JSON.stringify(original)) {
      throw new Error('Database file identity changed')
    }
  }
}

export async function verifySqliteMainGeneration(snapshot: SqliteFileSnapshot): Promise<void> {
  const parentStat = await lstat(snapshot.parent, { bigint: true })
  if (!parentStat.isDirectory() || parentStat.isSymbolicLink()
    || String(parentStat.dev) !== snapshot.parentIdentity.dev || String(parentStat.ino) !== snapshot.parentIdentity.ino
    || String(parentStat.birthtimeNs) !== snapshot.parentIdentity.birthtimeNs) throw new Error('Database parent identity changed')
  const expected = snapshot.files.get(snapshot.filename)
  const current = await lstat(snapshot.filename, { bigint: true })
  if (!expected || !current.isFile() || current.isSymbolicLink() || current.nlink !== 1n
    || String(current.dev) !== expected.dev || String(current.ino) !== expected.ino) throw new Error('Database file identity changed')
}

export async function assertSafeSqliteFiles(filename: string, expectedDirectory = path.dirname(filename)) {
  return inspectSqliteFiles(filename, expectedDirectory)
}
