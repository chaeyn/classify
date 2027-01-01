// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest, ApprovalsSnapshot, ResolveResult } from '../../shared/approvals'
import type { ClassifyServerStatus, ClassifyServerView } from '../../shared/connection'
import { setCurrentLanguage } from '../../shared/i18n'
import { TERMINAL_APP_ONLY_FEATURE } from '@chaeyn/classify-protocol'
import { ApprovalsSection } from './ApprovalsSection'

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

function terminalRequest(): ApprovalRequest {
  return {
    id: 'ap-1',
    kind: 'plugin',
    agentId: 'scout',
    sessionKey: null,
    action: 'Open the Classify Terminal on test-box: sh ./run-switch.sh',
    detail:
      'Device: test-box\nFolder: ~/work\nOpens in: Classify Terminal tab (connect the Classify app on test-box)\nCommand: sh ./run-switch.sh',
    target: 'terminal.new',
    severity: null,
    createdAtMs: null,
    expiresAtMs: Date.now() + 600_000,
  }
}

afterEach(() => {
  cleanup()
  setCurrentLanguage('en', ['en-US'])
  vi.unstubAllGlobals()
})

describe('ApprovalsSection', () => {
  it('says when Classify Server is offline', async () => {
    stub({ state: 'offline', pending: [] })
    render(<ApprovalsSection />)
    expect((await screen.findByRole('status')).textContent).toContain('Classify Server is offline.')
  })

  it('shows no status while Classify Server is connected', async () => {
    stub({ state: 'connected', pending: [] })
    render(<ApprovalsSection />)
    await act(() => Promise.resolve())
    expect(screen.getByText('Nothing is waiting for your approval.')).toBeTruthy()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('shows the empty state in Korean', async () => {
    setCurrentLanguage('ko', ['ko-KR'])
    stub({ state: 'connected', pending: [] })
    render(<ApprovalsSection />)
    await act(() => Promise.resolve())
    expect(screen.getByRole('heading').textContent).toBe('승인')
    expect(screen.getByText('승인을 기다리는 요청이 없어요.')).toBeTruthy()
  })

  it('shows the device, folder, and Classify Terminal requirement on a terminal approval card verbatim', async () => {
    const request = terminalRequest()
    stub({ state: 'connected', pending: [request] }, ALLOWED_SERVER)
    render(<ApprovalsSection />)
    expect(await screen.findByText(request.action)).toBeTruthy()
    const detail = screen.getByText(/Opens in: Classify Terminal tab/)
    expect(detail.textContent).toBe(request.detail)
  })

  it('disables Approve once with update guidance for a terminal request on a server without terminal-app-only', async () => {
    const resolve = stub(
      { state: 'connected', pending: [terminalRequest()] },
      { kind: 'connected', features: ['hello', 'app.version', 'terminal.new'] },
    )
    render(<ApprovalsSection />)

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
    expect(resolve).toHaveBeenCalledWith('ap-1', 'deny')
  })

  it('disables Approve once for a terminal request when the server sends no feature list', async () => {
    const resolve = stub(
      { state: 'connected', pending: [terminalRequest()] },
      { kind: 'connected' },
    )
    render(<ApprovalsSection />)

    expect(await screen.findByText(TERMINAL_GUIDANCE)).toBeTruthy()
    const approve = screen.getByRole<HTMLButtonElement>('button', { name: 'Approve once' })
    expect(approve.disabled).toBe(true)
    fireEvent.click(approve)
    expect(resolve).not.toHaveBeenCalled()
  })

  it('approves a terminal request once when the server advertises terminal-app-only', async () => {
    const resolve = stub({ state: 'connected', pending: [terminalRequest()] }, ALLOWED_SERVER)
    render(<ApprovalsSection />)

    const approve = await screen.findByRole<HTMLButtonElement>('button', {
      name: 'Approve once',
    })
    await vi.waitFor(() => expect(approve.disabled).toBe(false))
    await act(async () => {
      fireEvent.click(approve)
    })
    expect(resolve).toHaveBeenCalledTimes(1)
    expect(resolve).toHaveBeenCalledWith('ap-1', 'allow-once')
  })
})
