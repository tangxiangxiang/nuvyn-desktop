import { afterEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { copyFile, link, mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { build } from 'esbuild'
import { applyMigrations, readSchemaVersion, schemaFingerprint, validateDatabase } from '../src/backend/database/migrations.js'
import { openDatabase } from '../src/backend/database/runtime.js'
import { CANONICAL_SCHEMA_FINGERPRINT, LATEST_SCHEMA_VERSION } from '../src/backend/database/databaseSchema.js'
import { AppearanceService } from '../src/backend/appearanceService.js'
import { loadMasterKey } from '../src/backend/storage/masterKey.js'
import { acquireInstanceWriterOwnership } from '../src/backend/storage/ownership.js'
import { ensureLocalOwner } from '../src/backend/security/localOwner.js'
import { assertSafeSqliteFiles } from '../src/backend/database/fileSafety.js'
import { verifySqliteMainGeneration } from '../src/backend/database/fileSafety.js'
import { beginInitialization, __setInitializationTestHooksForTesting, readInitializationIntent } from '../src/backend/storage/initialization.js'
import { completeNewInstanceInitialization } from '../src/backend/storage/initializationRuntime.js'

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
    const db = await openDatabase(data, backups, migrations, { initializeEmpty: true })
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
    const db = await openDatabase(data, backups, migrations, { initializeEmpty: true })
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

  it('does not create a database outside an explicit first-initialization context', async () => {
    const { data, backups } = await fixture()
    await expect(openDatabase(data, backups, migrations)).rejects.toThrow('Database initialization is not authorized')
    await expect(readdir(data)).resolves.toEqual([])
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
    applyMigrations(db, migrations, 67, true)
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
    const db = await openDatabase(data, backups, migrations, { initializeEmpty: true })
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
      applyMigrations(db, migrations, LATEST_SCHEMA_VERSION, true)
      db.exec('CREATE TABLE unexpected (value TEXT)')
      expect(() => validateDatabase(db, migrations)).toThrow('Database structure mismatch')
    } finally { db.close() }
  })

  it('rolls back schema_version with the first migration and preserves the prior version after a later failure', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'Nuvyn migrations fault '))
    roots.push(root)
    const migrationsCopy = path.join(root, 'migrations')
    await mkdir(migrationsCopy)
    for (const name of await readdir(migrations)) await copyFile(path.join(migrations, name), path.join(migrationsCopy, name))
    const firstFile = (await readdir(migrationsCopy)).find(name => name.startsWith('0001_'))!
    await writeFile(path.join(migrationsCopy, firstFile), 'THIS IS NOT SQL;')
    const initial = new Database(':memory:')
    expect(() => applyMigrations(initial, migrationsCopy, LATEST_SCHEMA_VERSION, true)).toThrow()
    expect(readSchemaVersion(initial)).toBe(0)
    expect(initial.prepare("SELECT count(*) FROM sqlite_schema WHERE name = 'schema_version'").pluck().get()).toBe(0)
    initial.close()

    for (const name of await readdir(migrationsCopy)) await copyFile(path.join(migrations, name), path.join(migrationsCopy, name))
    const later = new Database(':memory:')
    applyMigrations(later, migrationsCopy, 1, true)
    const secondFile = (await readdir(migrationsCopy)).find(name => name.startsWith('0002_'))!
    await writeFile(path.join(migrationsCopy, secondFile), 'THIS IS NOT SQL;')
    expect(() => applyMigrations(later, migrationsCopy, 2)).toThrow()
    expect(readSchemaVersion(later)).toBe(1)
    later.close()
  })
})

describe('storage safety', () => {
  it('keeps the master key stable and rejects a different or missing key for existing data', async () => {
    const { data } = await fixture()
    const options = { instanceId: randomUUID(), allowCreate: true, requireBound: true }
    const first = await loadMasterKey(data, options)
    const second = await loadMasterKey(data, options)
    expect(second.equals(first)).toBe(true)
    await writeFile(path.join(data, 'nuvyn.db'), '')
    const file = path.join(data, '.nuvyn-master-key')
    const original = await readFile(file, 'utf8')
    await writeFile(file, Buffer.alloc(32, 3).toString('base64'))
    await expect(loadMasterKey(data, options)).rejects.toThrow('Master key verification failed')
    await writeFile(file, 'not-base64\n')
    await expect(loadMasterKey(data, options)).rejects.toThrow('Master key is invalid')
    await writeFile(file, original)
    await writeFile(path.join(data, '.nuvyn-master-key.check'), '00'.repeat(32) + '\n')
    await expect(loadMasterKey(data, options)).rejects.toThrow('Master key verification failed')
    await rm(file)
    await expect(loadMasterKey(data, options)).rejects.toThrow('Master key is missing')
    first.fill(0); second.fill(0)
    expect(original).not.toBe('')
  })

  it('rejects a complete key and check copied from another paired instance', async () => {
    const first = await fixture()
    const second = await fixture()
    const firstId = randomUUID(), secondId = randomUUID()
    const firstKey = await loadMasterKey(first.data, { instanceId: firstId, allowCreate: true, requireBound: true })
    const secondKey = await loadMasterKey(second.data, { instanceId: secondId, allowCreate: true, requireBound: true })
    firstKey.fill(0); secondKey.fill(0)
    await copyFile(path.join(second.data, '.nuvyn-master-key'), path.join(first.data, '.nuvyn-master-key'))
    await copyFile(path.join(second.data, '.nuvyn-master-key.check'), path.join(first.data, '.nuvyn-master-key.check'))
    await expect(loadMasterKey(first.data, { instanceId: firstId })).rejects.toThrow('Master key binding mismatch')
  })

  it('verifies Phase 0 checks without rewriting or claiming an instance binding', async () => {
    const { data } = await fixture()
    const key = Buffer.alloc(32, 7)
    const id = randomUUID()
    await writeFile(path.join(data, '.nuvyn-master-key'), key.toString('base64') + '\n', { mode: 0o600 })
    const { createHmac } = await import('node:crypto')
    const old = createHmac('sha256', key).update('nuvyn-desktop/master-key-check/v1').digest('hex') + '\n'
    await writeFile(path.join(data, '.nuvyn-master-key.check'), old, { mode: 0o600 })
    const loaded = await loadMasterKey(data, { instanceId: id })
    expect(loaded.equals(key)).toBe(true)
    expect(await readFile(path.join(data, '.nuvyn-master-key.check'), 'utf8')).toBe(old)
    await expect(loadMasterKey(data, { instanceId: id, requireBound: true })).rejects.toThrow()
    loaded.fill(0); key.fill(0)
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
  it('recovers a durable new-instance protocol and rejects a mismatched vault', async () => {
    const { root } = await fixture()
    const { prepareStorage } = await import('../src/backend/storage/layout.js')
    const { inspectStartupPairing, pairNewStorage } = await import('../src/backend/storage/startupPairing.js')
    const paths = await prepareStorage(path.join(root, 'app'))
    const ownership = await acquireInstanceWriterOwnership(paths.vault, paths.data)
    try {
      const intent = await beginInitialization(paths)
      const { db, key } = await completeNewInstanceInitialization(paths, migrations, intent)
      const check = JSON.parse(await readFile(path.join(paths.data, '.nuvyn-master-key.check'), 'utf8'))
      expect(check).toMatchObject({ version: 2, instanceId: intent.identity.id })
      key.fill(0)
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
      const identity = { id: randomUUID(), origin: 'new-instance' as const }
      const key = await loadMasterKey(paths.data, { instanceId: identity.id, allowCreate: true, requireBound: true })
      key.fill(0)
      const db = await openDatabase(paths.data, paths.backups, migrations, { initializeEmpty: true })
      try {
        await expect(enrollStoragePairing(db, paths.vault, paths.data, 'new-instance', () => {
          throw new Error('Interrupted')
        }, undefined, identity)).rejects.toThrow('Interrupted')
      } finally { db.close() }
      expect(await inspectStartupPairing(paths.vault, paths.data, migrations)).toBe('pending')
      await mkdir(path.join(paths.data, 'nuvyn.db-journal'))
      await expect(resumeStartupPairing(paths.vault, paths.data)).rejects.toThrow('Unsafe database file')
      await rm(path.join(paths.data, 'nuvyn.db-journal'), { recursive: true })
      await resumeStartupPairing(paths.vault, paths.data)
      expect(await inspectStartupPairing(paths.vault, paths.data, migrations)).toBe('paired')
    } finally { expect(await ownership.release()).toBe(true) }
  })
})

describe('initialization recovery', () => {
  it('fails closed when the staging database has no durable generation anchor', async () => {
    const { root } = await fixture()
    const { prepareStorage } = await import('../src/backend/storage/layout.js')
    const paths = await prepareStorage(path.join(root, 'app'))
    const ownership = await acquireInstanceWriterOwnership(paths.vault, paths.data)
    try {
      const intent = await beginInitialization(paths)
      const unanchored = path.join(paths.data, `.nuvyn-init-${intent.identity.id}.db`)
      await writeFile(unanchored, '')
      await expect(completeNewInstanceInitialization(paths, migrations, intent)).rejects.toThrow('Initialization recovery required')
      await expect(readFile(path.join(paths.data, '.nuvyn-master-key'))).rejects.toMatchObject({ code: 'ENOENT' })
    } finally { expect(await ownership.release()).toBe(true) }
  })

  it('fails closed when a resource outside the intent inventory appears', async () => {
    const { root } = await fixture()
    const { prepareStorage } = await import('../src/backend/storage/layout.js')
    const paths = await prepareStorage(path.join(root, 'app'))
    const ownership = await acquireInstanceWriterOwnership(paths.vault, paths.data)
    try {
      const intent = await beginInitialization(paths)
      const extra = path.join(paths.data, 'unexpected.db')
      await writeFile(extra, 'unknown-resource')
      await expect(completeNewInstanceInitialization(paths, migrations, intent)).rejects.toThrow('Initialization recovery required')
      await expect(readFile(path.join(paths.data, '.nuvyn-master-key'))).rejects.toMatchObject({ code: 'ENOENT' })
      await rm(extra)
      const completed = await completeNewInstanceInitialization(paths, migrations, intent)
      completed.db.close(); completed.key.fill(0)
    } finally { expect(await ownership.release()).toBe(true) }
  })

  it('repeats safely after interruption at each durable initialization boundary', async () => {
    const steps: Array<{ step: string; version?: number }> = [
      { step: 'intent-persisted' }, { step: 'master-key-created' }, { step: 'master-key-check-created' },
      { step: 'sqlite-created' }, { step: 'initial-schema-committed' }, { step: 'migration-committed', version: 4 },
      { step: 'owner-initialized' }, { step: 'pairing-intent-committed' }, { step: 'vault-identity-published' },
      { step: 'pairing-complete' }, { step: 'database-published' }, { step: 'before-intent-cleanup' }, { step: 'intent-cleaned' },
    ]
    for (const target of steps) {
      const root = await mkdtemp(path.join(tmpdir(), 'Nuvyn init crash '))
      roots.push(root)
      const { prepareStorage } = await import('../src/backend/storage/layout.js')
      const paths = await prepareStorage(path.join(root, 'app'))
      const ownership = await acquireInstanceWriterOwnership(paths.vault, paths.data)
      try {
        let intent: Awaited<ReturnType<typeof beginInitialization>> | undefined
        __setInitializationTestHooksForTesting({ checkpoint: (step, version) => {
          if (step === target.step && (target.version === undefined || target.version === version)) throw new Error('Injected interruption')
        } })
        if (target.step === 'intent-persisted') {
          await expect(beginInitialization(paths)).rejects.toThrow('Injected interruption')
          __setInitializationTestHooksForTesting(null)
          intent = await readInitializationIntent(paths)
        } else {
          intent = await beginInitialization(paths)
          await expect(completeNewInstanceInitialization(paths, migrations, intent)).rejects.toThrow('Injected interruption')
          __setInitializationTestHooksForTesting(null)
        }

        if (target.step === 'intent-cleaned') {
          expect(await readInitializationIntent(paths)).toBeUndefined()
          const { inspectStartupPairingDetails } = await import('../src/backend/storage/startupPairing.js')
          const state = await inspectStartupPairingDetails(paths.vault, paths.data, migrations)
          expect(state.state).toBe('paired')
          continue
        }
        expect(intent).toBeDefined()
        const recovered = await completeNewInstanceInitialization(paths, migrations, intent!)
        const { inspectStartupPairingDetails } = await import('../src/backend/storage/startupPairing.js')
        const state = await inspectStartupPairingDetails(paths.vault, paths.data, migrations)
        expect(state).toEqual({ state: 'paired', identity: intent!.identity })
        expect(recovered.db.prepare('SELECT count(*) FROM users').pluck().get()).toBe(1)
        expect(await readInitializationIntent(paths)).toBeUndefined()
        recovered.db.close()
        recovered.key.fill(0)
      } finally {
        __setInitializationTestHooksForTesting(null)
        expect(await ownership.release()).toBe(true)
      }
    }
  }, 90_000)

  it('recovers initialization after a real process kill with the writer lock left behind', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'Nuvyn init process crash '))
    roots.push(root)
    const userData = path.join(root, 'app')
    const worker = path.join(process.cwd(), 'out', 'test-initialization-crash.cjs')
    await mkdir(path.dirname(worker), { recursive: true })
    await build({ entryPoints: [path.resolve('tests/fixtures/initialization-crash-worker.ts')], outfile: worker,
      bundle: true, platform: 'node', format: 'cjs', target: 'node24', external: ['better-sqlite3'] })
    const child = spawnSync(process.execPath, [worker, userData, migrations, 'pairing-intent-committed'], { cwd: process.cwd() })
    expect(child.error).toBeUndefined()
    expect(child.signal === 'SIGKILL' || child.status !== 0).toBe(true)

    const { prepareStorage } = await import('../src/backend/storage/layout.js')
    const paths = await prepareStorage(userData)
    const ownership = await acquireInstanceWriterOwnership(paths.vault, paths.data)
    try {
      const intent = await readInitializationIntent(paths)
      expect(intent).toBeDefined()
      const result = await completeNewInstanceInitialization(paths, migrations, intent!)
      expect(result.db.prepare('SELECT count(*) FROM users').pluck().get()).toBe(1)
      result.db.close(); result.key.fill(0)
      const { inspectStartupPairingDetails } = await import('../src/backend/storage/startupPairing.js')
      expect((await inspectStartupPairingDetails(paths.vault, paths.data, migrations)).identity?.id).toBe(intent!.identity.id)
    } finally { expect(await ownership.release()).toBe(true) }
  }, 30_000)
})

describe('SQLite file safety', () => {
  it.skipIf(process.platform === 'win32')('rejects database, WAL, SHM, journal and parent symlinks before open', async () => {
    const { data, root } = await fixture()
    const outside = path.join(root, 'outside')
    await writeFile(outside, 'external')
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      const candidate = path.join(data, 'nuvyn.db' + suffix)
      await symlink(outside, candidate)
      await expect(assertSafeSqliteFiles(path.join(data, 'nuvyn.db'), data)).rejects.toThrow()
      await rm(candidate)
    }
    const target = path.join(root, 'real-parent')
    const alias = path.join(root, 'parent-link')
    await mkdir(target)
    await symlink(target, alias, 'dir')
    await expect(assertSafeSqliteFiles(path.join(alias, 'nuvyn.db'), alias)).rejects.toThrow('Unsafe database parent directory')
  })

  it('rejects hard links and abnormal journal file types before open', async () => {
    const { data, root } = await fixture()
    const outside = path.join(root, 'outside')
    await writeFile(outside, 'external')
    const linked = path.join(data, 'nuvyn.db')
    await link(outside, linked)
    await expect(assertSafeSqliteFiles(linked, data)).rejects.toThrow('Unsafe database file')
    await rm(linked)
    await mkdir(path.join(data, 'nuvyn.db-journal'))
    await expect(assertSafeSqliteFiles(path.join(data, 'nuvyn.db'), data)).rejects.toThrow('Unsafe database file')
    await rm(path.join(data, 'nuvyn.db-journal'), { recursive: true })
  })

  it('detects a database inode change after preflight', async () => {
    const { data, root } = await fixture()
    const filename = path.join(data, 'nuvyn.db')
    const db = new Database(filename)
    db.close()
    const snapshot = await assertSafeSqliteFiles(filename, data)
    await rm(filename)
    await writeFile(filename, 'replacement')
    await expect(verifySqliteMainGeneration(snapshot)).rejects.toThrow('Database file identity changed')
  })

  it('checks all SQLite paths before the startup pairing probe opens the database', async () => {
    const { root } = await fixture()
    const { prepareStorage } = await import('../src/backend/storage/layout.js')
    const { inspectStartupPairingDetails } = await import('../src/backend/storage/startupPairing.js')
    const paths = await prepareStorage(path.join(root, 'app'))
    const outside = path.join(root, 'outside.db')
    const db = new Database(outside)
    db.close()
    await symlink(outside, path.join(paths.data, 'nuvyn.db'))
    await expect(inspectStartupPairingDetails(paths.vault, paths.data, migrations)).rejects.toThrow('Unsafe database file')
  })
})
