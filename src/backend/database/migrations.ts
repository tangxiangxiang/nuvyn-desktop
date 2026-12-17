import Database, { type Database as Connection } from 'better-sqlite3'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { migrateLedgerIconDefault } from './migrations/0068_ledger_icon_default.js'
import {
  CANONICAL_SCHEMA_FINGERPRINT, databaseSchemaFingerprint, databaseSchemaObjects, LATEST_SCHEMA_VERSION,
} from './databaseSchema.js'

export function readSchemaVersion(db: Connection): number {
  const objects = db.prepare("SELECT name FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'").all() as Array<{ name: string }>
  if (!objects.length) return 0
  if (!objects.some(row => row.name === 'schema_version')) throw new Error('Unknown database schema')
  const versions = db.prepare('SELECT version FROM schema_version').pluck().all() as unknown[]
  if (versions.length !== 1 || !Number.isSafeInteger(versions[0]) || Number(versions[0]) < 1
    || Number(versions[0]) > LATEST_SCHEMA_VERSION) throw new Error('Unsupported database version')
  return Number(versions[0])
}

export type MigrationCheckpoint = (version: number, initial: boolean) => void

export function applyMigrations(db: Connection, directory: string, maxVersion = LATEST_SCHEMA_VERSION,
  allowEmptyDatabase = false, checkpoint?: MigrationCheckpoint) {
  let current = readSchemaVersion(db)
  const files = readdirSync(directory).filter(name => /^\d{4}_.+\.sql$/.test(name)).sort()
  if (files.length !== 67 || files.some((name, index) => Number(name.slice(0, 4)) !== index + 1)) {
    throw new Error('Incomplete migration resources')
  }
  if (current === 0) {
    if (!allowEmptyDatabase) throw new Error('Empty database initialization is not authorized')
    const first = files[0]
    if (!first || maxVersion < 1) throw new Error('Incomplete migration resources')
    db.transaction(() => {
      db.exec('CREATE TABLE schema_version (version INTEGER NOT NULL)')
      db.exec(readFileSync(path.join(directory, first), 'utf8'))
      db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(1)
    })()
    checkpoint?.(1, true)
    current = 1
  }
  for (const file of files) {
    const version = Number(file.slice(0, 4))
    if (version <= current || version > maxVersion) continue
    db.transaction(() => {
      db.exec(readFileSync(path.join(directory, file), 'utf8'))
      db.prepare('DELETE FROM schema_version').run()
      db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(version)
    })()
    checkpoint?.(version, false)
    current = version
  }
  if (current === 67 && maxVersion >= 68) {
    db.transaction(() => {
      migrateLedgerIconDefault(db)
      db.prepare('UPDATE schema_version SET version = 68').run()
    })()
    checkpoint?.(68, false)
  }
}

export function schemaFingerprint(db: Connection) {
  return databaseSchemaFingerprint(databaseSchemaObjects(db))
}

export function validateDatabase(db: Connection, directory: string) {
  const version = readSchemaVersion(db)
  if (version === 0) return version
  let expected = CANONICAL_SCHEMA_FINGERPRINT
  if (version < LATEST_SCHEMA_VERSION) {
    // Compare the actual DDL with the shipped migration history before upgrading.
    // The v68 migration separately recognizes the one documented legacy v67 variant.
    const reference = new Database(':memory:')
    try {
      reference.pragma('foreign_keys = ON')
      applyMigrations(reference, directory, version, true)
      expected = schemaFingerprint(reference)
    } finally { reference.close() }
  }
  if (schemaFingerprint(db) !== expected) throw new Error('Database structure mismatch')
  const integrity = db.pragma('integrity_check') as Array<{ integrity_check: string }>
  if (integrity.length !== 1 || integrity[0]?.integrity_check !== 'ok') throw new Error('Database integrity failed')
  if ((db.pragma('foreign_key_check') as unknown[]).length) throw new Error('Database foreign key check failed')
  return version
}
