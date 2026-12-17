import Database, { type Database as Connection } from 'better-sqlite3'
import { chmod, mkdir, open, rename } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { applyMigrations, schemaFingerprint, validateDatabase } from './migrations.js'
import { LATEST_SCHEMA_VERSION } from './databaseSchema.js'
import { syncParentDirectoryBestEffort } from '../storage/sync.js'
import { inspectSqliteFiles, verifySqliteFilesUnchanged, verifySqliteMainGeneration } from './fileSafety.js'
import { assertInitializationGenerationAnchor, createInitializationGenerationAnchor, hasInitializationGenerationAnchor } from './generation.js'

export type DatabaseOpenOptions = {
  filename?: string
  initializeEmpty?: boolean
  initializationId?: string
  checkpoint?: (step: 'sqlite-created' | 'initial-schema-committed' | 'migration-committed', version?: number) => void
}

export async function openVerifiedReadonlyDatabase(filename: string, expectedDirectory: string): Promise<Connection> {
  return openVerifiedDatabase(filename, expectedDirectory, true)
}

export async function openVerifiedDatabase(filename: string, expectedDirectory: string, readonly = false): Promise<Connection> {
  const before = await inspectSqliteFiles(filename, expectedDirectory)
  if (!before.files.get(filename)) throw new Error('Database file is missing')
  const db = new Database(filename, { readonly, fileMustExist: true })
  try {
    await verifySqliteFilesUnchanged(before, true)
    await verifySqliteMainGeneration(before)
    return db
  } catch (error) { db.close(); throw error }
}

async function snapshot(db: Connection, backups: string, migrations: string) {
  await mkdir(backups, { recursive: true, mode: 0o700 })
  const name = 'before-migration-' + Date.now() + '-' + randomUUID() + '.db'
  const target = path.join(backups, name)
  const partial = target + '.partial'
  const handle = await open(partial, 'wx', 0o600)
  const owned = await inspectSqliteFiles(partial, backups)
  await handle.close()
  // SQLite's backup API includes committed WAL pages.
  await db.backup(partial)
  await verifySqliteMainGeneration(owned)
  await chmod(partial, 0o600)
  const before = await inspectSqliteFiles(partial, backups)
  const copy = new Database(partial, { readonly: true, fileMustExist: true })
  try {
    await verifySqliteFilesUnchanged(before, true)
    await verifySqliteMainGeneration(before)
    validateDatabase(copy, migrations)
    if (schemaFingerprint(copy) !== schemaFingerprint(db)) throw new Error('Snapshot verification failed')
  } finally { copy.close() }
  const file = await open(partial, 'r+')
  try { await file.sync() } finally { await file.close() }
  await rename(partial, target)
  await syncParentDirectoryBestEffort(target)
  await inspectSqliteFiles(target, backups)
}

export async function openDatabase(data: string, backups: string, migrations: string,
  options: DatabaseOpenOptions = {}): Promise<Connection> {
  const filename = options.filename ?? path.join(data, 'nuvyn.db')
  if (path.dirname(path.resolve(filename)) !== path.resolve(data)) throw new Error('Database path is outside the data directory')
  let before = await inspectSqliteFiles(filename, data)
  const existed = before.files.get(filename) !== null
  if (!existed && !options.initializeEmpty) throw new Error('Database initialization is not authorized')
  if (options.initializeEmpty && options.initializationId) {
    if (existed) await assertInitializationGenerationAnchor(data, options.initializationId, filename)
    else if (await hasInitializationGenerationAnchor(data, options.initializationId)) throw new Error('Initialization recovery required')
  }
  if (!existed) {
    const created = await open(filename, 'wx', 0o600)
    await created.sync()
    await created.close()
    if (options.initializationId) await createInitializationGenerationAnchor(data, options.initializationId, filename)
    options.checkpoint?.('sqlite-created')
    before = await inspectSqliteFiles(filename, data)
  }
  if (!existed && !options.initializeEmpty) throw new Error('Database initialization is not authorized')
  const db = new Database(filename, { timeout: 5000, fileMustExist: true })
  try {
    await verifySqliteFilesUnchanged(before, true)
    const version = validateDatabase(db, migrations)
    if (!options.initializeEmpty && version === 0) throw new Error('Uninitialized database is not authorized')
    if (!options.initializeEmpty && version > 0 && version < LATEST_SCHEMA_VERSION) await snapshot(db, backups, migrations)
    db.pragma('journal_mode = WAL')
    db.pragma('foreign_keys = ON')
    db.pragma('busy_timeout = 5000')
    applyMigrations(db, migrations, LATEST_SCHEMA_VERSION, Boolean(options.initializeEmpty), (version, initial) => {
      if (initial) options.checkpoint?.('initial-schema-committed', version)
      else options.checkpoint?.('migration-committed', version)
    })
    await inspectSqliteFiles(filename, data)
    await verifySqliteMainGeneration(before)
    if (validateDatabase(db, migrations) !== LATEST_SCHEMA_VERSION) throw new Error('Migration incomplete')
    return db
  } catch (error) { db.close(); throw error }
}
