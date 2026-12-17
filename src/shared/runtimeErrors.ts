export type RuntimeFailureCode =
  | 'storage-ownership-conflict'
  | 'unsafe-storage-path'
  | 'unsafe-database-file'
  | 'unsupported-schema-version'
  | 'database-structure-mismatch'
  | 'database-integrity-failure'
  | 'database-migration-failure'
  | 'master-key-missing'
  | 'master-key-invalid'
  | 'master-key-binding-mismatch'
  | 'master-key-binding-unverified'
  | 'storage-pairing-mismatch'
  | 'initialization-recovery-required'
  | 'backend-startup-timeout'
  | 'backend-unexpected-exit'
  | 'backend-shutdown-timeout'
  | 'permission-denied'
  | 'backend-startup-failed'

export function classifyRuntimeFailure(error: unknown): RuntimeFailureCode {
  const row = error as { code?: unknown; message?: unknown; name?: unknown }
  const code = typeof row?.code === 'string' ? row.code.toLowerCase() : ''
  const name = typeof row?.name === 'string' ? row.name.toLowerCase() : ''
  const message = typeof row?.message === 'string' ? row.message.toLowerCase() : ''
  const text = `${code} ${name} ${message}`
  if (text.includes('eacces') || text.includes('eperm') || text.includes('permission denied')) return 'permission-denied'
  if (text.includes('vault_writer_active') || text.includes('ownership') || text.includes('writer is owned')
    || text.includes('writer is active')) return 'storage-ownership-conflict'
  if (text.includes('initialization recovery')) return 'initialization-recovery-required'
  if (text.includes('master key binding mismatch')) return 'master-key-binding-mismatch'
  if (text.includes('master key missing') || text.includes('master key is missing') || text.includes('master key verification is required')) return 'master-key-missing'
  if (text.includes('master key verification') || text.includes('master key is invalid') || text.includes('invalid master key')) return 'master-key-invalid'
  if (text.includes('unsafe database parent') || text.includes('unsafe storage') || text.includes('unsafe database path')) return 'unsafe-storage-path'
  if (text.includes('unsafe database') || text.includes('database file identity changed')
    || text.includes('database parent identity changed')) return 'unsafe-database-file'
  if (text.includes('unsupported database version')) return 'unsupported-schema-version'
  if (text.includes('structure mismatch') || text.includes('unknown database schema')) return 'database-structure-mismatch'
  if (text.includes('integrity') || text.includes('foreign key check') || text.includes('sqlite_corrupt')
    || text.includes('sqlite_notadb') || text.includes('database disk image is malformed')) return 'database-integrity-failure'
  if (text.includes('pairing')) return 'storage-pairing-mismatch'
  if (text.includes('migration') || text.includes('sqlite') || text.includes('database')) return 'database-migration-failure'
  return 'backend-startup-failed'
}
