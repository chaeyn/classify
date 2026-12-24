// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest, ApprovalsSnapshot } from '../../shared/approvals'
import { setCurrentLanguage } from '../../shared/i18n'
import { ApprovalsSection } from './ApprovalsSection'

function stub(snapshot: ApprovalsSnapshot) {
  vi.stubGlobal('classify', {
    approvals: {
      onChange: () => () => undefined,
      snapshot: () => Promise.resolve(snapshot),
    },
  })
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

  it('shows the device, folder, and terminal target on a terminal approval card', async () => {
    const request: ApprovalRequest = {
      id: 'ap-1',
      kind: 'plugin',
      agentId: 'scout',
      sessionKey: null,
      action: 'Open a Maru Terminal tab on test-box: sh ./run-switch.sh',
      detail:
        'Device: test-box\nFolder: ~/work\nOpens in: Maru Terminal tab\nCommand: sh ./run-switch.sh',
      target: 'terminal.new',
      severity: null,
      createdAtMs: null,
      expiresAtMs: Date.now() + 600_000,
    }
    stub({ state: 'connected', pending: [request] })
    render(<ApprovalsSection />)
    expect(await screen.findByText(request.action)).toBeTruthy()
    const detail = screen.getByText(/Opens in: Maru Terminal tab/)
    expect(detail.textContent).toContain('Device: test-box')
    expect(detail.textContent).toContain('Folder: ~/work')
    expect(detail.textContent).toContain('Command: sh ./run-switch.sh')
  })
})
