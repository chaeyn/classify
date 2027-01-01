// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest, ApprovalsSnapshot, ResolveResult } from '../../shared/approvals'
import type { ClassifyServerStatus, ClassifyServerView } from '../../shared/connection'
import { TERMINAL_APP_ONLY_FEATURE } from '@chaeyn/classify-protocol'
import { ApprovalDock } from './ApprovalDock'

const ALLOWED_SERVER: ClassifyServerStatus = {
  kind: 'connected',
  features: ['hello', 'app.version', 'terminal.new', TERMINAL_APP_ONLY_FEATURE],
}

const TERMINAL_GUIDANCE = 'Update or reconnect Classify Server to use the in-app Classify terminal.'

function serverApi(initial: ClassifyServerStatus) {
  let view: ClassifyServerView = {
    reach: { kind: 'address', url: 'wss://server.example.com' },
    status: initial,
  }
  const listeners = new Set<(next: ClassifyServerView) => void>()
  return {
    api: {
      get: async () => view,
      onChange: (listener: (next: ClassifyServerView) => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    },
    setStatus(status: ClassifyServerStatus) {
      view = { ...view, status }
      for (const listener of listeners) listener(view)
    },
  }
}

type ServerControl = ReturnType<typeof serverApi>

function request(id: string, sessionKey: string, action: string): ApprovalRequest {
  return {
    id,
    kind: 'plugin',
    agentId: 'scout',
    sessionKey,
    action,
    detail: null,
    target: 'shell',
    severity: null,
    createdAtMs: null,
    expiresAtMs: Date.now() + 600_000,
  }
}

function stub(snapshot: ApprovalsSnapshot, server?: ClassifyServerStatus | ServerControl) {
  const resolve = vi.fn((): Promise<ResolveResult> => Promise.resolve({ ok: true }))
  const control = server === undefined ? null : 'api' in server ? server : serverApi(server)
  vi.stubGlobal('classify', {
    approvals: {
      onChange: () => () => undefined,
      snapshot: () => Promise.resolve(snapshot),
      resolve,
    },
    ...(control === null ? {} : { connection: { classifyServer: control.api } }),
  })
  return resolve
}

function terminalRequest(id: string, sessionKey: string): ApprovalRequest {
  return {
    ...request(id, sessionKey, 'Open the Classify Terminal on test-box: sh ./run-switch.sh'),
    detail:
      'Device: test-box\nFolder: ~/work\nOpens in: Classify Terminal tab (connect the Classify app on test-box)\nCommand: sh ./run-switch.sh',
    target: 'terminal.new',
  }
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('ApprovalDock', () => {
  it('shows the request that waits in the open conversation and sends the answer', async () => {
    const resolve = stub({
      state: 'connected',
      pending: [
        request('ap-1', 'agent:scout:main', 'npm test'),
        request('ap-2', 'agent:other:main', 'make build'),
      ],
    })
    render(<ApprovalDock sessionKeys={['agent:scout:main']} botName="Scout" />)

    expect(await screen.findByText('Scout is waiting for your approval')).toBeTruthy()
    expect(screen.getByText('npm test')).toBeTruthy()
    expect(screen.queryByText('make build')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Approve once' }))
    await vi.waitFor(() => expect(resolve).toHaveBeenCalledWith('ap-1', 'allow-once'))
  })

  it('shows a request raised in a team member seat in the team chat, under that member', async () => {
    stub({
      state: 'connected',
      pending: [
        { ...request('ap-1', 'agent:ada:seat-team-1', 'npm test'), agentId: 'ada' },
        request('ap-2', 'agent:ada:main', 'make build'),
      ],
    })
    render(
      <ApprovalDock
        sessionKeys={['agent:lead:group-team-1', 'agent:ada:seat-team-1']}
        botName="Lead"
        botNames={{ ada: 'Ada' }}
      />,
    )

    expect(await screen.findByText('Ada is waiting for your approval')).toBeTruthy()
    expect(screen.getByText('npm test')).toBeTruthy()
    expect(screen.queryByText('make build')).toBeNull()
  })

  it('asks twice before approving a command that looks destructive', async () => {
    const resolve = stub({
      state: 'connected',
      pending: [request('ap-1', 'agent:scout:main', 'rm -rf build')],
    })
    render(<ApprovalDock sessionKeys={['agent:scout:main']} botName={null} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Approve once' }))
    expect(resolve).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Approve anyway?' }))
    await vi.waitFor(() => expect(resolve).toHaveBeenCalledWith('ap-1', 'allow-once'))
  })

  it('keeps the buttons off while Classify Server is offline, and draws nothing with no request', async () => {
    stub({ state: 'offline', pending: [request('ap-1', 'agent:scout:main', 'npm test')] })
    const { unmount } = render(<ApprovalDock sessionKeys={['agent:scout:main']} botName="Scout" />)
    const deny = await screen.findByRole('button', { name: 'Deny' })
    expect((deny as HTMLButtonElement).disabled).toBe(true)
    unmount()

    stub({ state: 'connected', pending: [] })
    const { container } = render(
      <ApprovalDock sessionKeys={['agent:scout:main']} botName="Scout" />,
    )
    await Promise.resolve()
    expect(container.firstChild).toBeNull()
  })

  it('runs no clock while no approval is pending', async () => {
    vi.useFakeTimers()
    const setIntervalSpy = vi.spyOn(window, 'setInterval')
    try {
      stub({ state: 'connected', pending: [] })
      const { container } = render(
        <ApprovalDock sessionKeys={['agent:scout:main']} botName="Scout" />,
      )
      await act(async () => {
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(container.firstChild).toBeNull()
      expect(setIntervalSpy).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
      vi.restoreAllMocks()
    }
  })

  it('shows readable words for a tool id and keeps the raw id in the tooltip', async () => {
    stub({
      state: 'connected',
      pending: [
        {
          ...request('ap-3', 'agent:scout:main', 'gmail/work send_message'),
          target: 'gmail/work send_message',
        },
      ],
    })
    render(<ApprovalDock sessionKeys={['agent:scout:main']} botName="Scout" />)

    const words = await screen.findAllByText('Gmail (work): send message')
    expect(words.length).toBeGreaterThan(0)
    expect(words[0]?.getAttribute('title')).toBe('gmail/work send_message')
    expect(screen.queryByText('gmail/work send_message')).toBeNull()
  })

  it('shows the device, folder, and Classify Terminal requirement of a terminal request verbatim', async () => {
    const terminal = terminalRequest('ap-4', 'agent:scout:main')
    stub({ state: 'connected', pending: [terminal] }, ALLOWED_SERVER)
    render(<ApprovalDock sessionKeys={['agent:scout:main']} botName="Scout" />)

    const detail = await screen.findByText(/Opens in: Classify Terminal tab/)
    expect(detail.textContent).toBe(terminal.detail)
  })

  it('disables Approve once with update guidance for a terminal request on a server without terminal-app-only', async () => {
    const resolve = stub(
      { state: 'connected', pending: [terminalRequest('ap-4', 'agent:scout:main')] },
      { kind: 'connected', features: ['hello', 'app.version', 'terminal.new'] },
    )
    render(<ApprovalDock sessionKeys={['agent:scout:main']} botName="Scout" />)

    expect(await screen.findByText(TERMINAL_GUIDANCE)).toBeTruthy()
    const approve = screen.getByRole<HTMLButtonElement>('button', { name: 'Approve once' })
    expect(approve.disabled).toBe(true)
    fireEvent.click(approve)
    expect(resolve).not.toHaveBeenCalled()
    const deny = screen.getByRole<HTMLButtonElement>('button', { name: 'Deny' })
    expect(deny.disabled).toBe(false)
    await act(async () => {
      fireEvent.click(deny)
    })
    expect(resolve).toHaveBeenCalledTimes(1)
    expect(resolve).toHaveBeenCalledWith('ap-4', 'deny')
  })

  it('disables Approve once for a terminal request when the server sends no feature list', async () => {
    const resolve = stub(
      { state: 'connected', pending: [terminalRequest('ap-4', 'agent:scout:main')] },
      { kind: 'connected' },
    )
    render(<ApprovalDock sessionKeys={['agent:scout:main']} botName="Scout" />)

    expect(await screen.findByText(TERMINAL_GUIDANCE)).toBeTruthy()
    const approve = screen.getByRole<HTMLButtonElement>('button', { name: 'Approve once' })
    expect(approve.disabled).toBe(true)
    fireEvent.click(approve)
    expect(resolve).not.toHaveBeenCalled()
  })

  it('disables Approve once while reconnecting or after reconnecting without the feature', async () => {
    const server = serverApi(ALLOWED_SERVER)
    const resolve = stub(
      { state: 'connected', pending: [terminalRequest('ap-4', 'agent:scout:main')] },
      server,
    )
    render(<ApprovalDock sessionKeys={['agent:scout:main']} botName="Scout" />)

    const approve = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Approve once' })
    await vi.waitFor(() => expect(approve().disabled).toBe(false))
    act(() => {
      server.setStatus({ kind: 'reconnecting', retryInMs: 1000, reason: 'connection dropped' })
    })
    expect(await screen.findByText(TERMINAL_GUIDANCE)).toBeTruthy()
    expect(approve().disabled).toBe(true)
    fireEvent.click(approve())
    act(() => {
      server.setStatus({ kind: 'connected', features: ['hello', 'terminal.new'] })
    })
    await vi.waitFor(() => expect(approve().disabled).toBe(true))
    expect(screen.getByText(TERMINAL_GUIDANCE)).toBeTruthy()
    fireEvent.click(approve())
    expect(resolve).not.toHaveBeenCalled()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Deny' }).disabled).toBe(false)
  })

  it('approves a terminal request once when the server advertises terminal-app-only', async () => {
    const resolve = stub(
      { state: 'connected', pending: [terminalRequest('ap-4', 'agent:scout:main')] },
      ALLOWED_SERVER,
    )
    render(<ApprovalDock sessionKeys={['agent:scout:main']} botName="Scout" />)

    const approve = await screen.findByRole<HTMLButtonElement>('button', { name: 'Approve once' })
    await vi.waitFor(() => expect(approve.disabled).toBe(false))
    await act(async () => {
      fireEvent.click(approve)
    })
    expect(resolve).toHaveBeenCalledTimes(1)
    expect(resolve).toHaveBeenCalledWith('ap-4', 'allow-once')
  })
})
