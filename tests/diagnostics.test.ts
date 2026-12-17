import { afterEach, describe, expect, it } from 'vitest'
import { lstat, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DiagnosticLogger } from '../src/backend/storage/diagnostics.js'
import { classifyRuntimeFailure } from '../src/shared/runtimeErrors.js'

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })

describe('runtime diagnostics', () => {
  it('maps backend failures to stable non-sensitive categories', () => {
    expect(classifyRuntimeFailure(new Error('Vault writer is active'))).toBe('storage-ownership-conflict')
    expect(classifyRuntimeFailure(new Error('Unsafe database parent directory'))).toBe('unsafe-storage-path')
    expect(classifyRuntimeFailure(new Error('Unsafe database file'))).toBe('unsafe-database-file')
    expect(classifyRuntimeFailure(new Error('Unsupported database version'))).toBe('unsupported-schema-version')
    expect(classifyRuntimeFailure(new Error('Database structure mismatch'))).toBe('database-structure-mismatch')
    expect(classifyRuntimeFailure(new Error('Database integrity failed'))).toBe('database-integrity-failure')
    expect(classifyRuntimeFailure(new Error('Master key is missing'))).toBe('master-key-missing')
    expect(classifyRuntimeFailure(new Error('Master key binding mismatch'))).toBe('master-key-binding-mismatch')
    expect(classifyRuntimeFailure(new Error('Storage pairing could not be verified'))).toBe('storage-pairing-mismatch')
    expect(classifyRuntimeFailure(new Error('Initialization recovery required'))).toBe('initialization-recovery-required')
    expect(classifyRuntimeFailure(Object.assign(new Error('denied'), { code: 'EACCES' }))).toBe('permission-denied')
  })

  it('writes only allowlisted fields and rotates within the documented cap', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'Nuvyn diagnostics '))
    roots.push(root)
    const logger = new DiagnosticLogger(root, 'backend', '0.1.0', 400)
    await logger.write('startup-failed', { code: 'database-integrity-failure', state: 'Failed', secret: 'private' } as never)
    const filename = path.join(root, 'backend.jsonl')
    const first = await readFile(filename, 'utf8')
    expect(first).not.toContain('private')
    expect(JSON.parse(first.trim())).toMatchObject({ applicationVersion: '0.1.0', event: 'startup-failed',
      code: 'database-integrity-failure', state: 'Failed' })
    if (process.platform !== 'win32') expect((await lstat(filename)).mode & 0o777).toBe(0o600)

    for (let i = 0; i < 18; i++) await logger.write('runtime-ready', { state: 'Ready' })
    const names = await readdir(root)
    expect(names.sort()).toEqual(['backend.jsonl', 'backend.jsonl.1', 'backend.jsonl.2'])
    const sizes = await Promise.all(names.map(async name => (await lstat(path.join(root, name))).size))
    expect(Math.max(...sizes)).toBeLessThanOrEqual(400)
    for (const name of names) {
      const lines = (await readFile(path.join(root, name), 'utf8')).trim().split('\n')
      for (const line of lines) expect(JSON.parse(line)).not.toHaveProperty('secret')
    }
  }, 30_000)

  it('does not throw when the log destination is unavailable', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'Nuvyn diagnostics unavailable '))
    roots.push(root)
    const blocked = path.join(root, 'file')
    await writeFile(blocked, 'x')
    const logger = new DiagnosticLogger(blocked, 'main', '0.1.0')
    await expect(logger.write('startup-failed', { code: 'permission-denied' })).resolves.toBeUndefined()
  })
})
