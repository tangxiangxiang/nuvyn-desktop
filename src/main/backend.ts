import { utilityProcess, type UtilityProcess } from 'electron'
import { randomUUID } from 'node:crypto'
import { isAppearance, type Appearance, type BackendMessage, type BackendRequest, type ErrorCode,
  type Result, type RuntimeState, type RuntimeStatus } from '../shared/contracts.js'
import type { RuntimeFailureCode } from '../shared/runtimeErrors.js'
import { classifyRuntimeFailure } from '../shared/runtimeErrors.js'
import { DiagnosticLogger } from '../backend/storage/diagnostics.js'
import { PendingRequestTracker, requestDisposition } from './requestTracker.js'

type Launch = { entry: string; userData: string; migrations: string; version: string }
const unavailable = (): Result<never> => ({ ok: false, error: { code: 'unavailable' } })
const rejected = (): Result<never> => ({ ok: false, error: { code: 'not-accepted' } })
const errorCodes = new Set<ErrorCode>([
  'invalid-request', 'unavailable', 'timeout', 'not-accepted', 'outcome-unknown',
  'storage-ownership-conflict', 'unsafe-storage-path', 'unsafe-database-file', 'unsupported-schema-version',
  'database-structure-mismatch', 'database-integrity-failure', 'database-migration-failure', 'master-key-missing',
  'master-key-invalid', 'master-key-binding-mismatch', 'master-key-binding-unverified', 'storage-pairing-mismatch',
  'initialization-recovery-required', 'backend-startup-timeout', 'backend-unexpected-exit', 'backend-shutdown-timeout',
  'permission-denied', 'backend-startup-failed',
])

export class Backend {
  state: RuntimeState = 'Starting'
  failureCode?: RuntimeFailureCode
  private child?: UtilityProcess
  private heartbeat?: NodeJS.Timeout
  private startup?: NodeJS.Timeout
  private readonly requests = new PendingRequestTracker(32, 15_000)
  private stopping?: Promise<void>
  private launch?: Launch
  private logger?: DiagnosticLogger

  configureDiagnostics(directory: string, version: string) {
    this.logger = new DiagnosticLogger(directory, 'main', version)
  }

  private setState(state: RuntimeState, error?: RuntimeFailureCode) {
    this.state = state
    this.failureCode = error
    if (state !== 'Stopping') {
      void this.logger?.write(error ? 'startup-failed' : state === 'Ready' ? 'runtime-ready' : 'runtime-started', { state, code: error })
    }
  }

  getStatus(): Result<RuntimeStatus> {
    return { ok: true, value: { state: this.state, ...(this.failureCode ? { error: this.failureCode } : {}) } }
  }

  start(entry: string, userData: string, migrations: string, version = '0.1.0') {
    if (this.child) return
    this.launch = { entry, userData, migrations, version }
    this.stopping = undefined
    this.setState('Starting')
    try {
      const child = utilityProcess.fork(entry, [], { cwd: userData, stdio: 'ignore' })
      this.child = child
      this.startup = setTimeout(() => {
        this.setState('Failed', 'backend-startup-timeout')
        child.kill()
      }, 120_000)
      this.heartbeat = setInterval(() => {
        try { child.postMessage({ kind: 'heartbeat' }) } catch { /* exit handler reports the failure */ }
      }, 2000)
      child.on('message', (message: BackendMessage) => {
        if (!message || typeof message !== 'object') return
        if (message.kind === 'state') {
          if (this.state === 'Stopping' || this.state === 'Failed' && message.state !== 'Ready') return
          this.setState(message.state, message.error)
          if (message.state === 'Ready' || message.state === 'Failed') clearTimeout(this.startup)
        } else if (message.kind === 'diagnostic') {
          void this.logger?.write(message.event, message.fields)
        } else if (message.kind === 'response') {
          const result = message.result
          if (result?.ok === true && isAppearance(result.value)) this.requests.resolve(message.id, result)
          else if (result?.ok === false && errorCodes.has(result.error.code)) this.requests.resolve(message.id, result)
          else this.requests.resolve(message.id, unavailable())
        }
      })
      child.on('exit', (code: number) => {
        clearInterval(this.heartbeat)
        clearTimeout(this.startup)
        this.child = undefined
        if (this.state !== 'Stopping' && !this.failureCode) this.setState('Failed', 'backend-unexpected-exit')
        void this.logger?.write('backend-exit', { code: this.failureCode, state: this.state, exitCode: code ?? undefined })
        this.requests.releaseAfterExit()
      })
      child.postMessage({ kind: 'start', userData, migrations, version })
    } catch (error) {
      clearTimeout(this.startup)
      this.setState('Failed', classifyRuntimeFailure(error))
      this.child?.kill()
    }
  }

  async retry(): Promise<Result<RuntimeStatus>> {
    if (this.state !== 'Failed' || !this.launch) return rejected()
    const child = this.child
    if (child) {
      await new Promise<void>(resolve => {
        let timeout = setTimeout(() => {
          child.kill()
          timeout = setTimeout(resolve, 5000)
        }, 10_000)
        child.once('exit', () => { clearTimeout(timeout); resolve() })
      })
      if (this.child === child) return unavailable()
    }
    const launch = this.launch
    this.start(launch.entry, launch.userData, launch.migrations, launch.version)
    return this.getStatus()
  }

  request(kind: BackendRequest['kind'], value?: Appearance): Promise<Result<Appearance>> {
    const disposition = requestDisposition(this.state, this.requests.size, 32)
    if (disposition !== 'accepted' || !this.child) {
      return Promise.resolve(disposition === 'backend-unavailable' ? unavailable() : rejected())
    }
    const id = randomUUID()
    const request: BackendRequest = kind === 'appearance.get' ? { id, kind } : { id, kind, value: value! }
    return this.requests.send(id, kind, () => this.child!.postMessage(request))
  }

  stop(): Promise<void> {
    if (this.stopping) return this.stopping
    this.state = 'Stopping'
    this.failureCode = undefined
    const child = this.child
    if (!child) return Promise.resolve()
    this.stopping = new Promise(resolve => {
      let killTimeout: NodeJS.Timeout | undefined
      const timeout = setTimeout(() => {
        this.state = 'Failed'
        this.failureCode = 'backend-shutdown-timeout'
        void this.logger?.write('shutdown-failed', { state: this.state, code: this.failureCode })
        child.kill()
        killTimeout = setTimeout(resolve, 5000)
      }, 45_000)
      child.once('exit', () => {
        clearTimeout(timeout); clearTimeout(killTimeout)
        void this.logger?.write('runtime-stopped', { state: this.state, code: this.failureCode })
        resolve()
      })
      try { child.postMessage({ kind: 'stop' }) } catch { child.kill() }
    })
    return this.stopping
  }
}
