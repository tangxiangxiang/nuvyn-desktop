import { mkdir, open, rename, lstat, unlink, chmod } from 'node:fs/promises'
import { constants } from 'node:fs'
import path from 'node:path'
import type { DiagnosticEvent, DiagnosticFields } from '../../shared/runtimeDiagnostics.js'
const MAX_BYTES = 256 * 1024

/** Private local JSONL diagnostics with a strict field allowlist. All errors
 * are swallowed so diagnostics can never replace the original failure. */
export class DiagnosticLogger {
  private readonly filename: string
  constructor(directory: string, private readonly processName: 'main' | 'backend', private readonly version: string,
    private readonly maxBytes = MAX_BYTES) {
    this.filename = path.join(directory, `${processName}.jsonl`)
  }

  async write(event: DiagnosticEvent, fields: DiagnosticFields = {}) {
    try {
      await mkdir(path.dirname(this.filename), { recursive: true, mode: 0o700 })
      const parent = await lstat(path.dirname(this.filename))
      if (!parent.isDirectory() || parent.isSymbolicLink()) return
      if (process.platform !== 'win32' && (parent.mode & 0o077) !== 0) await chmod(path.dirname(this.filename), 0o700)
      const row = {
        timestamp: new Date().toISOString(),
        applicationVersion: this.version,
        process: this.processName,
        platform: process.platform,
        event,
        ...(fields.code ? { code: fields.code } : {}),
        ...(fields.state ? { state: fields.state } : {}),
        ...(Number.isSafeInteger(fields.schemaVersion) ? { schemaVersion: fields.schemaVersion } : {}),
        ...(Number.isSafeInteger(fields.exitCode) ? { exitCode: fields.exitCode } : {}),
      }
      const line = Buffer.from(JSON.stringify(row) + '\n')
      const current = await lstat(this.filename).catch(error => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
        throw error
      })
      if (current && (!current.isFile() || current.isSymbolicLink() || current.nlink !== 1)) return
      if (current && current.size + line.length > this.maxBytes) {
        await unlink(this.filename + '.2').catch(() => {})
        await rename(this.filename + '.1', this.filename + '.2').catch(() => {})
        await rename(this.filename, this.filename + '.1').catch(() => {})
      }
      const handle = await open(this.filename, constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY
        | (constants.O_NOFOLLOW ?? 0), 0o600)
      try {
        const opened = await handle.stat()
        const pathStat = await lstat(this.filename)
        if (!opened.isFile() || opened.nlink !== 1 || pathStat.isSymbolicLink()
          || opened.dev !== pathStat.dev || opened.ino !== pathStat.ino) return
        await handle.write(line)
        await handle.sync()
      } finally { await handle.close() }
      await chmod(this.filename, 0o600).catch(() => {})
    } catch { /* logging is best effort and must not mask startup or shutdown */ }
  }
}
