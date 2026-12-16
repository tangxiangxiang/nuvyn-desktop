import { afterEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { applyMigrations, readSchemaVersion, schemaFingerprint, validateDatabase } from '../src/backend/database/migrations.js'
import { openDatabase } from '../src/backend/database/runtime.js'
import { CANONICAL_SCHEMA_FINGERPRINT, LATEST_SCHEMA_VERSION } from '../src/backend/database/databaseSchema.js'
import { AppearanceService } from '../src/backend/appearanceService.js'
import { loadMasterKey } from '../src/backend/storage/masterKey.js'
import { acquireInstanceWriterOwnership } from '../src/backend/storage/ownership.js'
import { ensureLocalOwner } from '../src/backend/security/localOwner.js'

const migrations = path.resolve('src/backend/database/migrations')
const roots: string[] = []
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'Nuvyn 桌面 test '))
  roots.push(root)
  const data = path.join(root, 'data')
  const backups = path.join(root, 'backups')
  await mkdir(data)
  return { root, data, backups }
}
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

describe('database foundation', () => {
  it('creates one upstream-compatible local owner without a session and preserves it on restart', async () => {
    const { data, backups } = await fixture()
    const db = await openDatabase(data, backups, migrations)
    try {
      await expect(ensureLocalOwner(db, false)).rejects.toThrow('Local owner is missing')
      const id = await ensureLocalOwner(db, true)
      const hash = db.prepare('SELECT password_hash FROM users WHERE id = ?').pluck().get(id) as string
      expect(hash).toMatch(/^scrypt\$v1\$N=32768,r=8,p=1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/)
      expect(db.prepare('SELECT count(*) FROM auth_sessions').pluck().get()).toBe(0)
      db.prepare('INSERT INTO diary_days (owner_user_id, date, encrypted_fields, created_at, updated_at, version) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, '2026-01-01', Buffer.from('test'), 1, 1, 1)
      await expect(ensureLocalOwner(db, true)).rejects.toThrow('Refusing to replace')
      db.close()
      const reopened = await openDatabase(data, backups, migrations)
      try {
        expect(await ensureLocalOwner(reopened, false)).toBe(id)
        expect(reopened.prepare('SELECT password_hash FROM users WHERE id = ?').pluck().get(id)).toBe(hash)
        reopened.prepare('UPDATE users SET disabled = 1 WHERE id = ?').run(id)
        await expect(ensureLocalOwner(reopened, false)).rejects.toThrow('Local owner is missing or disabled')
      } finally { reopened.close() }
    } finally { if (db.open) db.close() }
  })

  it('migrates, validates, saves settings and reopens without changing schema', async () => {
    const { data, backups } = await fixture()
    const db = await openDatabase(data, backups, migrations)
    expect(readSchemaVersion(db)).toBe(LATEST_SCHEMA_VERSION)
    expect(schemaFingerprint(db)).toBe(CANONICAL_SCHEMA_FINGERPRINT)
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal')
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1)
    expect(db.pragma('busy_timeout', { simple: true })).toBe(5000)
    const service = new AppearanceService(db)
    expect(service.set({ displayMode: 'dark', brand: 'violet' })).toEqual({ displayMode: 'dark', brand: 'violet' })
    expect(() => service.set({ displayMode: 'invalid', brand: 'ink' })).toThrow()
    db.close()
    const reopened = await openDatabase(data, backups, migrations)
    expect(new AppearanceService(reopened).get()).toEqual({ displayMode: 'dark', brand: 'violet' })
    reopened.close()
    await expect(readdir(backups)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects future or altered schemas without migrating', async () => {
    const { data, backups } = await fixture()
    const filename = path.join(data, 'nuvyn.db')
    const db = new Database(filename)
    db.exec('CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (999)')
    db.close()
    await expect(openDatabase(data, backups, migrations)).rejects.toThrow('Unsupported database version')
    const check = new Database(filename)
    expect(check.prepare('SELECT version FROM schema_version').pluck().get()).toBe(999)
    check.close()
  })

  it('takes a verified SQLite snapshot before upgrading', async () => {
    const { data, backups } = await fixture()
    const db = new Database(path.join(data, 'nuvyn.db'))
    db.pragma('foreign_keys = ON')
    applyMigrations(db, migrations, 67)
    expect(validateDatabase(db, migrations)).toBe(67)
    db.prepare('INSERT INTO settings VALUES (?, ?)').run('example', 'preserved')
    db.close()
    const updated = await openDatabase(data, backups, migrations)
    expect(updated.prepare('SELECT value FROM settings WHERE key = ?').pluck().get('example')).toBe('preserved')
    updated.close()
    const files = await readdir(backups)
    expect(files).toHaveLength(1)
    const snapshot = new Database(path.join(backups, files[0]!), { readonly: true })
    expect(readSchemaVersion(snapshot)).toBe(67)
    expect(snapshot.pragma('integrity_check', { simple: true })).toBe('ok')
    snapshot.close()
  })

  it('recovers committed SQLite data after an abrupt process termination', async () => {
    const { data, backups } = await fixture()
    const db = await openDatabase(data, backups, migrations)
    db.close()
    const child = spawnSync(process.execPath, ['-e', `
      const Database = require('better-sqlite3');
      const db = new Database(process.argv[1]);
      db.pragma('journal_mode=WAL');
      db.prepare('INSERT INTO settings VALUES (?, ?)').run('crash-test', 'committed');
      process.kill(process.pid, 'SIGKILL');
    `, path.join(data, 'nuvyn.db')], { cwd: process.cwd() })
    expect(child.error).toBeUndefined()
    expect(child.signal || (child.status !== null && child.status !== 0)).toBeTruthy()
    const recovered = await openDatabase(data, backups, migrations)
    expect(recovered.prepare('SELECT value FROM settings WHERE key = ?').pluck().get('crash-test')).toBe('committed')
    recovered.close()
  })

  it('rejects changed DDL even when the version matches', () => {
    const db = new Database(':memory:')
    try {
      db.pragma('foreign_keys = ON')
      applyMigrations(db, migrations)
      db.exec('CREATE TABLE unexpected (value TEXT)')
      expect(() => validateDatabase(db, migrations)).toThrow('Database structure mismatch')
    } finally { db.close() }
  })
})

describe('storage safety', () => {
  it('keeps the master key stable and rejects a different or missing key for existing data', async () => {
    const { data } = await fixture()
    const first = await loadMasterKey(data)
    const second = await loadMasterKey(data)
    expect(second.equals(first)).toBe(true)
    await writeFile(path.join(data, 'nuvyn.db'), '')
    const file = path.join(data, '.nuvyn-master-key')
    const original = await readFile(file, 'utf8')
    await writeFile(file, Buffer.alloc(32, 3).toString('base64'))
    await expect(loadMasterKey(data)).rejects.toThrow('Master key verification failed')
    await rm(file)
    await expect(loadMasterKey(data)).rejects.toThrow('Master key verification is required')
    first.fill(0); second.fill(0)
    expect(original).not.toBe('')
  })

  it('refuses a second writer until ownership is released', async () => {
    const { root } = await fixture()
    const vault = path.join(root, 'vault')
    const data = path.join(root, 'data')
    const first = await acquireInstanceWriterOwnership(vault, data)
    try { await expect(acquireInstanceWriterOwnership(vault, data)).rejects.toThrow() }
    finally { expect(await first.release()).toBe(true) }
    const second = await acquireInstanceWriterOwnership(vault, data)
    expect(await second.release()).toBe(true)
  })
})

describe('storage pairing', () => {
  it('enrolls new storage, verifies it on reopen and rejects a mismatched vault', async () => {
    const { root } = await fixture()
    const { prepareStorage } = await import('../src/backend/storage/layout.js')
    const { inspectStartupPairing, pairNewStorage } = await import('../src/backend/storage/startupPairing.js')
    const paths = await prepareStorage(path.join(root, 'app'))
    const ownership = await acquireInstanceWriterOwnership(paths.vault, paths.data)
    try {
      expect(await inspectStartupPairing(paths.vault, paths.data, migrations)).toBe('new')
      const key = await loadMasterKey(paths.data)
      key.fill(0)
      const db = await openDatabase(paths.data, paths.backups, migrations)
      await pairNewStorage(db, paths.vault, paths.data)
      db.close()
      expect(await inspectStartupPairing(paths.vault, paths.data, migrations)).toBe('paired')
      await writeFile(path.join(paths.vault, '.nuvyn', 'storage-identity.json'),
        JSON.stringify({ id: '00000000-0000-0000-0000-000000000000', origin: 'new-instance' }) + '\n')
      await expect(inspectStartupPairing(paths.vault, paths.data, migrations)).rejects.toThrow()
    } finally { expect(await ownership.release()).toBe(true) }
  })

  it('resumes a durable enrollment interrupted after its journal commit', async () => {
    const { root } = await fixture()
    const { prepareStorage } = await import('../src/backend/storage/layout.js')
    const { inspectStartupPairing, resumeStartupPairing } = await import('../src/backend/storage/startupPairing.js')
    const { enrollStoragePairing } = await import('../src/backend/storage/pairing.js')
    const paths = await prepareStorage(path.join(root, 'app'))
    const ownership = await acquireInstanceWriterOwnership(paths.vault, paths.data)
    try {
      const key = await loadMasterKey(paths.data)
      key.fill(0)
      const db = await openDatabase(paths.data, paths.backups, migrations)
      try {
        await expect(enrollStoragePairing(db, paths.vault, paths.data, 'new-instance', () => {
          throw new Error('Interrupted')
        })).rejects.toThrow('Interrupted')
      } finally { db.close() }
      expect(await inspectStartupPairing(paths.vault, paths.data, migrations)).toBe('pending')
      await resumeStartupPairing(paths.vault, paths.data)
      expect(await inspectStartupPairing(paths.vault, paths.data, migrations)).toBe('paired')
    } finally { expect(await ownership.release()).toBe(true) }
  })
})
