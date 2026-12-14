import { afterEach, describe, expect, it, vi } from 'vitest'
import { startDesktopActivity } from './activity'

afterEach(() => {
  vi.useRealTimers()
})

describe('startDesktopActivity', () => {
  it('reports active heartbeats and reports inactive once idle passes the timeout', () => {
    vi.useFakeTimers()
    let idle = 0
    let timeout = 10
    const sent: boolean[] = []
    const activity = startDesktopActivity({
      idleSeconds: () => idle,
      timeoutMinutes: () => timeout,
      connected: () => true,
      send: (active) => sent.push(active),
      intervalMs: 30_000,
    })
    expect(sent).toEqual([true])

    vi.advanceTimersByTime(30_000)
    expect(sent).toEqual([true, true])

    idle = 600
    vi.advanceTimersByTime(30_000)
    expect(sent).toEqual([true, true, false])

    timeout = 30
    vi.advanceTimersByTime(30_000)
    expect(sent).toEqual([true, true, false, true])

    activity.stop()
    expect(sent).toEqual([true, true, false, true, false])
  })

  it('sends the current state after a reconnect and stops its timer', () => {
    vi.useFakeTimers()
    let connected = false
    const sent: boolean[] = []
    const activity = startDesktopActivity({
      idleSeconds: () => 0,
      timeoutMinutes: () => 10,
      connected: () => connected,
      send: (active) => sent.push(active),
      intervalMs: 30_000,
    })
    expect(sent).toEqual([])

    connected = true
    activity.poke()
    expect(sent).toEqual([true])

    activity.stop()
    vi.advanceTimersByTime(120_000)
    expect(sent).toEqual([true, false])
  })
})
