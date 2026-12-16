import { utilityProcess, type UtilityProcess } from 'electron'
import { randomUUID } from 'node:crypto'
import { isAppearance, type Appearance, type BackendMessage, type BackendRequest, type Result, type RuntimeState } from '../shared/contracts.js'

type Pending = { resolve: (value: Result<Appearance>) => void; timer: NodeJS.Timeout }
const unavailable = (): Result<never> => ({ ok: false, error: { code: 'unavailable' } })

export class Backend {
  state: RuntimeState = 'Starting'
  private child?: UtilityProcess
  private heartbeat?: NodeJS.Timeout
  private startup?: NodeJS.Timeout
  private readonly pending = new Map<string, Pending>()
  private stopping?: Promise<void>

  start(entry: string, userData: string, migrations: string) {
    if (this.child) return
    try {
      const child = utilityProcess.fork(entry, [], { cwd: userData, stdio: 'ignore' })
      this.child = child
      this.startup = setTimeout(() => {
        this.state = 'Failed'
        child.kill()
      }, 120_000)
      this.heartbeat = setInterval(() => child.postMessage({ kind: 'heartbeat' }), 2000)
      child.on('message', (message: BackendMessage) => {
        if (!message || typeof message !== 'object') return
        if (message.kind === 'state') {
          if (this.state === 'Stopping' || this.state === 'Failed') return
          if (['Initializing', 'Recovering', 'Ready', 'Failed'].includes(message.state)) this.state = message.state
          if (message.state === 'Ready' || message.state === 'Failed') clearTimeout(this.startup)
        } else if (message.kind === 'response') {
          const pending = this.pending.get(message.id)
          if (!pending) return
          clearTimeout(pending.timer)
          this.pending.delete(message.id)
          if (message.result?.ok === true && isAppearance(message.result.value)) pending.resolve(message.result)
          else pending.resolve(unavailable())
        }
      })
      child.on('exit', () => {
        clearInterval(this.heartbeat)
        clearTimeout(this.startup)
        this.child = undefined
        if (this.state !== 'Stopping') this.state = 'Failed'
        for (const pending of this.pending.values()) {
          clearTimeout(pending.timer)
          pending.resolve(unavailable())
        }
        this.pending.clear()
      })
      child.postMessage({ kind: 'start', userData, migrations })
    } catch {
      this.state = 'Failed'
      this.child?.kill()
    }
  }

  request(kind: BackendRequest['kind'], value?: Appearance): Promise<Result<Appearance>> {
    if (this.state !== 'Ready' || !this.child || this.pending.size >= 32) return Promise.resolve(unavailable())
    const id = randomUUID()
    const request: BackendRequest = kind === 'appearance.get' ? { id, kind }
      : { id, kind, value: value! }
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        resolve({ ok: false, error: { code: 'timeout' } })
      }, 15_000)
      this.pending.set(id, { resolve, timer })
      try { this.child!.postMessage(request) }
      catch {
        clearTimeout(timer)
        this.pending.delete(id)
        resolve(unavailable())
      }
    })
  }

  stop(): Promise<void> {
    if (this.stopping) return this.stopping
    this.state = 'Stopping'
    const child = this.child
    if (!child) return Promise.resolve()
    this.stopping = new Promise(resolve => {
      let killTimeout: NodeJS.Timeout | undefined
      const timeout = setTimeout(() => {
        child.kill()
        killTimeout = setTimeout(() => { this.state = 'Failed'; resolve() }, 5000)
      }, 45_000)
      child.once('exit', () => { clearTimeout(timeout); clearTimeout(killTimeout); resolve() })
      try { child.postMessage({ kind: 'stop' }) } catch { child.kill() }
    })
    return this.stopping
  }
}
