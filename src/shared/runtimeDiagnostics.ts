import type { RuntimeFailureCode } from './runtimeErrors.js'

export type DiagnosticEvent = 'runtime-started' | 'runtime-ready' | 'runtime-stopped' | 'startup-failed'
  | 'initialization-recovery' | 'migration-complete' | 'ownership-acquired' | 'legacy-key-unbound'
  | 'backend-exit' | 'shutdown-failed'
export type DiagnosticFields = { code?: RuntimeFailureCode; state?: string; schemaVersion?: number; exitCode?: number }
