import { describe, expect, it } from 'vitest'
import { PendingRequestTracker, requestDisposition } from '../src/main/requestTracker.js'
import type { Appearance } from '../src/shared/contracts.js'

const appearance: Appearance = { displayMode: 'dark', brand: 'violet' }

describe('IPC request result semantics', () => {
  it('distinguishes read timeout from a write with an unknown outcome and ignores late responses', async () => {
    const reads = new PendingRequestTracker(2, 10)
    const read = reads.send('read-1', 'appearance.get', () => {})
    expect(await read).toEqual({ ok: false, error: { code: 'timeout' } })
    expect(reads.size).toBe(0)

    const writes = new PendingRequestTracker(2, 10)
    const write = writes.send('write-1', 'appearance.set', () => {})
    expect(await write).toEqual({ ok: false, error: { code: 'outcome-unknown' } })
    expect(writes.resolve('write-1', { ok: true, value: appearance })).toBe(false)
    expect(writes.size).toBe(0)
  })

  it('cleans up timers, rejects unaccepted submissions and ignores duplicate responses', async () => {
    const tracker = new PendingRequestTracker(1, 1000)
    const rejected = await tracker.send('failed', 'appearance.set', () => { throw new Error('not sent') })
    expect(rejected).toEqual({ ok: false, error: { code: 'not-accepted' } })
    const pending = tracker.send('accepted', 'appearance.set', () => {})
    expect(tracker.size).toBe(1)
    expect(await tracker.send('over-limit', 'appearance.get', () => {})).toEqual({ ok: false, error: { code: 'not-accepted' } })
    expect(tracker.resolve('accepted', { ok: true, value: appearance })).toBe(true)
    expect(await pending).toEqual({ ok: true, value: appearance })
    expect(tracker.resolve('accepted', { ok: true, value: appearance })).toBe(false)
    expect(tracker.size).toBe(0)
  })

  it('marks accepted writes unknown if the backend exits and rejects new requests during shutdown', async () => {
    const tracker = new PendingRequestTracker(4, 1000)
    const write = tracker.send('in-flight', 'appearance.set', () => {})
    tracker.releaseAfterExit()
    expect(await write).toEqual({ ok: false, error: { code: 'outcome-unknown' } })
    expect(tracker.size).toBe(0)
    expect(requestDisposition('Stopping', 0, 32)).toBe('not-accepted')
    expect(requestDisposition('Failed', 0, 32)).toBe('backend-unavailable')
    expect(requestDisposition('Ready', 32, 32)).toBe('not-accepted')
  })
})
