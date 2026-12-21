// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TerminalTransport } from '../runs/terminal/transport'
import { ServerWorkerTerminal } from './ServerWorkerTerminal'

const transports: TerminalTransport[] = []

vi.mock('../runs/terminal/useGhosttyTerminal', () => ({
  useGhosttyTerminal: (transport: TerminalTransport) => {
    if (transports.at(-1) !== transport) transports.push(transport)
    return {
      session: { kind: 'connecting' },
      find: { open: false },
      mount: () => undefined,
      screenReader: false,
      announcement: '',
      background: '#000000',
      linkMenu: null,
    }
  },
}))

vi.mock('../runs/terminal/TerminalScreen', () => ({ TerminalScreen: () => null }))

const workersApi = {
  terminalAttach: vi.fn(async () => ({
    ok: true as const,
    sessionId: 's1',
    mode: 'watch' as const,
  })),
  terminalDetach: vi.fn(),
  onTerminalData: vi.fn(() => () => undefined),
  onTerminalStatus: vi.fn(() => () => undefined),
}

vi.mock('./context', async () => {
  const actual = await vi.importActual<typeof import('./context')>('./context')
  return { ...actual, useAssistant: () => ({ workers: workersApi }) }
})

afterEach(() => {
  cleanup()
  transports.length = 0
  workersApi.terminalAttach.mockReset()
  workersApi.terminalAttach.mockResolvedValue({
    ok: true as const,
    sessionId: 's1',
    mode: 'watch' as const,
  })
})

function view(onError: (error: string | null) => void, onControlChange: () => void) {
  return (
    <ServerWorkerTerminal
      agentId="bot-1"
      workerId="w1"
      label="Terminal"
      screenLabel="Terminal for Worker"
      controlRequest="watching"
      onControlChange={onControlChange}
      onError={onError}
    />
  )
}

describe('ServerWorkerTerminal', () => {
  it('keeps one transport while the parent passes new callbacks on every render', async () => {
    const { rerender } = render(
      view(
        () => undefined,
        () => undefined,
      ),
    )
    for (let tick = 0; tick < 5; tick += 1)
      rerender(
        view(
          () => undefined,
          () => undefined,
        ),
      )
    expect(transports).toHaveLength(1)

    const latestError = vi.fn()
    rerender(view(latestError, () => undefined))
    await transports[0]?.attach(80, 24)
    expect(latestError).toHaveBeenCalledWith(null)
  })

  it('turns a rejected attach call into a visible error result', async () => {
    workersApi.terminalAttach.mockRejectedValueOnce(new Error('Classify Server is not paired.'))
    const onError = vi.fn()
    render(view(onError, () => undefined))
    const result = await transports[0]?.attach(80, 24)
    expect(result).toEqual({ kind: 'error', reason: 'Classify Server is not paired.' })
    expect(onError).toHaveBeenCalledWith('Classify Server is not paired.')
  })
})
