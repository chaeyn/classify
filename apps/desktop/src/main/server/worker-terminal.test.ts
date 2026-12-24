import { describe, expect, it } from 'vitest'
import { createServerWorkerTerminals } from './worker-terminal'

const input = {
  agentId: 'chief',
  workerId: 'wrk-1',
  mode: 'watch' as const,
  cols: 80,
  rows: 24,
}

describe('createServerWorkerTerminals', () => {
  it('returns and logs when Classify Server is not paired', async () => {
    const logs: string[] = []
    const terminals = createServerWorkerTerminals({
      call: () => Promise.reject(new Error('unused')),
      serverUrl: () => null,
      canOpen: () => ({ ok: true }),
      log: (message) => logs.push(message),
    })
    const result = await terminals.attach(input, { data: () => undefined, status: () => undefined })
    expect(result).toEqual({ ok: false, error: 'Classify Server is not paired.' })
    expect(logs).toContain(
      'worker terminal attach for wrk-1 failed: Classify Server is not paired.',
    )
  })

  it('returns and logs a failed terminal open call', async () => {
    const logs: string[] = []
    const terminals = createServerWorkerTerminals({
      call: () => Promise.reject(new Error('worker has no terminal')),
      hasFeature: () => true,
      serverUrl: () => 'http://127.0.0.1:9',
      canOpen: () => ({ ok: true }),
      log: (message) => logs.push(message),
    })
    const result = await terminals.attach(input, { data: () => undefined, status: () => undefined })
    expect(result).toEqual({ ok: false, error: 'worker has no terminal' })
    expect(logs).toContain('worker terminal attach for wrk-1 failed: worker has no terminal')
  })

  it('returns and logs when the terminal socket cannot connect', async () => {
    const logs: string[] = []
    const terminals = createServerWorkerTerminals({
      call: (() =>
        Promise.resolve({
          ticket: 'ticket',
          path: '/terminal/ticket',
          expiresAt: new Date().toISOString(),
        })) as never,
      hasFeature: () => true,
      serverUrl: () => 'http://127.0.0.1:9',
      canOpen: () => ({ ok: true }),
      log: (message) => logs.push(message),
    })
    const result = await terminals.attach(input, { data: () => undefined, status: () => undefined })
    expect(result.ok).toBe(false)
    expect(logs.some((line) => line.startsWith('worker terminal attach for wrk-1 failed:'))).toBe(
      true,
    )
  })
})
