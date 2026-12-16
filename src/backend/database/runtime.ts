import Database, { type Database as Connection } from 'better-sqlite3'
import { chmod, lstat, mkdir, open, rename } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { applyMigrations, schemaFingerprint, validateDatabase } from './migrations.js'
import { LATEST_SCHEMA_VERSION } from './databaseSchema.js'
import { syncParentDirectoryBestEffort } from '../storage/sync.js'

async function snapshot(db: Connection, backups: string, migrations: string) {
  await mkdir(backups, { recursive: true, mode: 0o700 })
  const name = 'before-migration-' + Date.now() + '-' + randomUUID() + '.db'
  const target = path.join(backups, name)
  const partial = target + '.partial'
  const handle = await open(partial, 'wx', 0o600)
  await handle.close()
  // SQLite's backup API includes committed WAL pages.
  await db.backup(partial)
  await chmod(partial, 0o600)
  const copy = new Database(partial, { readonly: true, fileMustExist: true })
  try {
    validateDatabase(copy, migrations)
    if (schemaFingerprint(copy) !== schemaFingerprint(db)) throw new Error('Snapshot verification failed')
  } finally { copy.close() }
  const file = await open(partial, 'r+')
  try { await file.sync() } finally { await file.close() }
  await rename(partial, target)
  await syncParentDirectoryBestEffort(target)
}

export async function openDatabase(data: string, backups: string, migrations: string): Promise<Connection> {
  const filename = path.join(data, 'nuvyn.db')
  // Refuse links and unexpected file types before SQLite follows any paths.
  for (const candidate of [filename, filename + '-wal', filename + '-shm']) {
    const stat = await lstat(candidate).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined
      throw error
    })
    if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)) {
      throw new Error('Unsafe database file')
    }
  }
  const created = await open(filename, 'wx', 0o600).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'EEXIST') return undefined
    throw error
  })
  await created?.close()
  const db = new Database(filename, { timeout: 5000, fileMustExist: true })
  try {
    const version = validateDatabase(db, migrations)
    if (version > 0 && version < LATEST_SCHEMA_VERSION) await snapshot(db, backups, migrations)
    db.pragma('journal_mode = WAL')
    db.pragma('foreign_keys = ON')
    db.pragma('busy_timeout = 5000')
    applyMigrations(db, migrations)
    if (validateDatabase(db, migrations) !== LATEST_SCHEMA_VERSION) throw new Error('Migration incomplete')
    return db
  } catch (error) { db.close(); throw error }
}
