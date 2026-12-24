// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest, ApprovalsSnapshot, ResolveResult } from '../../shared/approvals'
import { ApprovalDock } from './ApprovalDock'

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

function stub(snapshot: ApprovalsSnapshot) {
  const resolve = vi.fn((): Promise<ResolveResult> => Promise.resolve({ ok: true }))
  vi.stubGlobal('classify', {
    approvals: {
      onChange: () => () => undefined,
      snapshot: () => Promise.resolve(snapshot),
      resolve,
    },
  })
  return resolve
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

  it('shows the device, folder, and terminal target of a terminal request', async () => {
    stub({
      state: 'connected',
      pending: [
        {
          ...request(
            'ap-4',
            'agent:scout:main',
            'Open the system terminal on test-box: sh ./run-switch.sh',
          ),
          detail:
            'Device: test-box\nFolder: ~/work\nOpens in: system terminal\nCommand: sh ./run-switch.sh',
          target: 'terminal.new',
        },
      ],
    })
    render(<ApprovalDock sessionKeys={['agent:scout:main']} botName="Scout" />)

    const detail = await screen.findByText(/Opens in: system terminal/)
    expect(detail.textContent).toContain('Device: test-box')
    expect(detail.textContent).toContain('Folder: ~/work')
    expect(detail.textContent).toContain('Command: sh ./run-switch.sh')
  })
})
