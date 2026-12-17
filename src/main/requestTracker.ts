import type { Appearance, BackendRequest, Result } from '../shared/contracts.js'
import type { RuntimeState } from '../shared/contracts.js'

type Pending = { resolve: (result: Result<Appearance>) => void; timer: NodeJS.Timeout; kind: BackendRequest['kind'] }
const unavailable = (): Result<never> => ({ ok: false, error: { code: 'unavailable' } })

/** Main-process correlation for utility IPC. A write timeout is deliberately
 * unknown because the utility may have committed before its response arrived. */
export class PendingRequestTracker {
  private readonly pending = new Map<string, Pending>()
  constructor(private readonly limit = 32, private readonly timeoutMs = 15_000) {}
  get size() { return this.pending.size }

  send(id: string, kind: BackendRequest['kind'], submit: () => void): Promise<Result<Appearance>> {
    if (this.pending.size >= this.limit || this.pending.has(id)) {
      return Promise.resolve({ ok: false, error: { code: 'not-accepted' } })
    }
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        resolve({ ok: false, error: { code: kind === 'appearance.set' ? 'outcome-unknown' : 'timeout' } })
      }, this.timeoutMs)
      this.pending.set(id, { resolve, timer, kind })
      try { submit() } catch {
        clearTimeout(timer)
        this.pending.delete(id)
        resolve({ ok: false, error: { code: 'not-accepted' } })
      }
    })
  }

  resolve(id: string, result: Result<Appearance>): boolean {
    const pending = this.pending.get(id)
    if (!pending) return false
    clearTimeout(pending.timer)
    this.pending.delete(id)
    pending.resolve(result)
    return true
  }

  releaseAfterExit() {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.resolve(pending.kind === 'appearance.set'
        ? { ok: false, error: { code: 'outcome-unknown' } } : unavailable())
      this.pending.delete(id)
    }
  }
}

export function requestDisposition(state: RuntimeState, pendingCount: number, limit: number) {
  if (state === 'Failed') return 'backend-unavailable' as const
  if (state !== 'Ready' || pendingCount >= limit) return 'not-accepted' as const
  return 'accepted' as const
}
