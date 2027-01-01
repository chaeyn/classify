// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Message, RunCard as RunCardData } from '../../shared/assistant'
import type { ResolveResult } from '../../shared/approvals'
import type { ClassifyServerStatus, ClassifyServerView } from '../../shared/connection'
import type { ServerDevicesSnapshot } from '../../shared/server-devices'
import { TERMINAL_APP_ONLY_FEATURE } from '@chaeyn/classify-protocol'
import { RunCard } from './RunCard'
import { buildTimeline } from './timeline'

vi.mock('./ServerWorkerTerminal', () => ({
  ServerWorkerTerminal: ({ execId, label }: { execId?: string; label: string }) => (
    <section aria-label={label} data-exec={execId} />
  ),
}))

const COMMAND = 'maru profile write --text "Likes tea"'
const REASON = 'Save a preference'
const now = Date.now()

const message = (
  id: string,
  role: Message['role'],
  text: string,
  minutesAgo: number,
  extra: Partial<Message> = {},
): Message => ({
  id,
  role,
  text,
  timestamp: now - minutesAgo * 60_000,
  attachments: [],
  error: false,
  tool: null,
  ...extra,
})

const card = (outcome: RunCardData['outcome']): RunCardData => ({
  command: COMMAND,
  reason: REASON,
  binding: 'a'.repeat(64),
  approval: 'appr-1',
  outcome,
  device: null,
  exec: null,
})

afterEach(() => {
  cleanup()
  Reflect.deleteProperty(window, 'classify')
})

function installBridge(patch: Record<string, unknown>) {
  const current = (window as unknown as { classify?: Record<string, unknown> }).classify ?? {}
  Object.defineProperty(window, 'classify', {
    configurable: true,
    value: { ...current, ...patch },
  })
}

function install(resolve: (id: string, decision: string) => Promise<ResolveResult>) {
  installBridge({ approvals: { resolve } })
}

function renderCard(outcome: RunCardData['outcome']) {
  const row = message('run-1', 'assistant', `${REASON}\n\n${COMMAND}`, 1, { run: card(outcome) })
  render(<RunCard message={row} card={card(outcome)} />)
  return screen.getByRole('article', { name: REASON })
}

function installDevicesSnapshot(appState: 'online' | null | 'unknown'): void {
  const part = {
    id: 'dev-main',
    kind: 'primary' as const,
    lastSeenAt: null,
    state: 'online' as const,
    version: null,
    sshAlias: null,
  }
  const snapshot: ServerDevicesSnapshot = {
    state: 'ready',
    devices: [
      {
        id: 'dev-main',
        kind: 'primary',
        name: 'primary',
        sshAlias: null,
        pairedAt: null,
        lastSeenAt: null,
        online: true,
        self: false,
      },
    ],
    ...(appState === 'unknown'
      ? {}
      : {
          machines: [
            {
              id: 'machine-1',
              name: 'test-box',
              merged: appState === 'online',
              state: 'online' as const,
              version: null,
              self: false,
              app:
                appState === 'online'
                  ? {
                      id: 'dev-app',
                      kind: 'client' as const,
                      lastSeenAt: null,
                      state: appState,
                      version: null,
                      sshAlias: null,
                    }
                  : null,
              daemon: part,
            },
          ],
        }),
    main: { reach: null, previous: null, handover: null, move: null },
  }
  installBridge({
    serverDevices: { snapshot: async () => snapshot, onChange: () => () => undefined },
  })
}

function installServerStatus(initial: ClassifyServerStatus) {
  let view: ClassifyServerView = {
    reach: { kind: 'address', url: 'wss://server.example.com' },
    status: initial,
  }
  const listeners = new Set<(next: ClassifyServerView) => void>()
  installBridge({
    connection: {
      classifyServer: {
        get: async () => view,
        onChange: (listener: (next: ClassifyServerView) => void) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
      },
    },
  })
  return {
    setStatus(status: ClassifyServerStatus) {
      view = { ...view, status }
      for (const listener of listeners) listener(view)
    },
  }
}

const ALLOWED_SERVER: ClassifyServerStatus = {
  kind: 'connected',
  features: ['hello', 'app.version', 'terminal.new', TERMINAL_APP_ONLY_FEATURE],
}

const TERMINAL_GUIDANCE = 'Update or reconnect Classify Server to use the in-app Classify terminal.'

function deviceNote(): string | null | undefined {
  return screen.getByRole('article', { name: REASON }).querySelector('.run-card-note')?.textContent
}

describe('run card', () => {
  it('shows the exact command and Run and Dismiss while it is open', () => {
    const article = renderCard(null)
    expect(article.getAttribute('data-state')).toBe('open')
    expect(article.querySelector('pre.run-card-command')?.textContent).toBe(COMMAND)
    expect(screen.getByRole('button', { name: 'Run' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeTruthy()
  })

  it('runs the bound approval once, even from a double click', async () => {
    const resolve = vi.fn(async () => ({ ok: true as const }))
    install(resolve)
    renderCard(null)
    const run = screen.getByRole('button', { name: 'Run' })
    await act(async () => {
      fireEvent.click(run)
      fireEvent.click(run)
    })
    expect(resolve).toHaveBeenCalledTimes(1)
    expect(resolve).toHaveBeenCalledWith('appr-1', 'allow-once')
    expect((screen.getByRole('button', { name: 'Running…' }) as HTMLButtonElement).disabled).toBe(
      true,
    )
  })

  it('dismisses with deny', async () => {
    const resolve = vi.fn(async () => ({ ok: true as const }))
    install(resolve)
    renderCard(null)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    })
    expect(resolve).toHaveBeenCalledWith('appr-1', 'deny')
    expect(screen.getByRole('button', { name: 'Dismissing…' })).toBeTruthy()
  })

  it('shows a refusal and lets the person try again', async () => {
    const resolve = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false as const,
        reason: 'failed' as const,
        message: 'the command on this card changed',
      })
      .mockResolvedValueOnce({ ok: true as const })
    install(resolve)
    renderCard(null)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Run' }))
    })
    expect(screen.getByRole('alert').textContent).toBe('the command on this card changed')
    expect((screen.getByRole('button', { name: 'Run' }) as HTMLButtonElement).disabled).toBe(false)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Run' }))
    })
    expect(resolve).toHaveBeenCalledTimes(2)
  })

  it('reads a successful run as done, with its output and no buttons', () => {
    const article = renderCard({ by: 'ran', exitCode: 0, output: 'wrote profile' })
    expect(article.getAttribute('data-state')).toBe('ran')
    expect(screen.getByText('Done')).toBeTruthy()
    expect(screen.queryByText('Exit 0')).toBeNull()
    expect(article.querySelector('pre.run-card-output')?.textContent).toBe('wrote profile')
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('locks a failed card with its exit code and its output', () => {
    const article = renderCard({
      by: 'failed',
      exitCode: 2,
      output: 'unknown command not-a-command',
    })
    expect(article.getAttribute('data-state')).toBe('failed')
    expect(screen.getByText('Exit 2')).toBeTruthy()
    expect(article.querySelector('pre.run-card-output')?.textContent).toBe(
      'unknown command not-a-command',
    )
  })

  it('shows a finished device command as its result, with no terminal left behind', () => {
    const ended = {
      ...card({ by: 'failed', exitCode: 1, output: 'read 3 characters' }),
      device: 'dev-1',
      exec: 'exec-1',
    }
    render(<RunCard message={message('run-3', 'assistant', '', 1)} card={ended} />)
    const article = screen.getByRole('article', { name: REASON })
    expect(article.querySelector('[data-exec]')).toBeNull()
    expect(screen.queryByText('Waiting for your answer in this terminal')).toBeNull()
    expect(screen.getByText('Exit 1')).toBeTruthy()
    expect(article.querySelector('pre.run-card-output')?.textContent).toBe('read 3 characters')
  })

  it('says the result waits on the card while the bot is still replying', () => {
    const outcome = { by: 'ran' as const, exitCode: 0, output: 'wrote profile' }
    const row = message('run-1', 'assistant', `${REASON}\n\n${COMMAND}`, 1, { run: card(outcome) })
    render(<RunCard message={row} card={card(outcome)} pending />)
    expect(screen.getByText('Sends to the bot when its current reply ends')).toBeTruthy()
  })

  it('shows a dismissed card as Dismissed', () => {
    const article = renderCard({ by: 'dismissed' })
    expect(article.getAttribute('data-state')).toBe('dismissed')
    expect(screen.getByText('Dismissed')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('offers Run in Classify terminal for a device card and asks to connect the Classify app when no snapshot is known', async () => {
    installServerStatus(ALLOWED_SERVER)
    const device = { ...card(null), command: 'gh secret set TEST_KEY', device: 'dev-1' }
    render(<RunCard message={message('run-2', 'assistant', '', 1)} card={device} />)
    await waitFor(() =>
      expect(deviceNote()).toBe(
        'Connect the Classify app on the device to run the command in its Classify terminal. What you type there stays out of the chat.',
      ),
    )
    const run = screen.getByRole<HTMLButtonElement>('button', { name: 'Run in Classify terminal' })
    expect(run.disabled).toBe(false)
  })

  it('names the device and opens in a Classify Terminal tab when the machine has an online app', async () => {
    installServerStatus(ALLOWED_SERVER)
    installDevicesSnapshot('online')
    const device = { ...card(null), command: 'crontab -l', device: 'dev-main' }
    render(<RunCard message={message('run-3', 'assistant', '', 1)} card={device} />)
    await waitFor(() =>
      expect(deviceNote()).toBe(
        'Opens in a Classify Terminal tab on test-box. What you type there stays out of the chat.',
      ),
    )
    const run = screen.getByRole<HTMLButtonElement>('button', { name: 'Run in Classify terminal' })
    expect(run.disabled).toBe(false)
  })

  it('asks to connect the Classify app on the device when the machine has no online app', async () => {
    installServerStatus(ALLOWED_SERVER)
    installDevicesSnapshot(null)
    const device = { ...card(null), command: 'crontab -l', device: 'dev-main' }
    render(<RunCard message={message('run-3', 'assistant', '', 1)} card={device} />)
    await waitFor(() =>
      expect(deviceNote()).toBe(
        'Connect the Classify app on test-box to run the command in its Classify terminal. What you type there stays out of the chat.',
      ),
    )
  })

  it('asks to connect the Classify app on the device when the app state is unknown', async () => {
    installServerStatus(ALLOWED_SERVER)
    installDevicesSnapshot('unknown')
    const device = { ...card(null), command: 'crontab -l', device: 'dev-main' }
    render(<RunCard message={message('run-3', 'assistant', '', 1)} card={device} />)
    await waitFor(() =>
      expect(deviceNote()).toBe(
        'Connect the Classify app on primary to run the command in its Classify terminal. What you type there stays out of the chat.',
      ),
    )
  })

  it('disables Run and shows update guidance when the server advertises only terminal.new', async () => {
    const resolve = vi.fn(async () => ({ ok: true as const }))
    install(resolve)
    installServerStatus({ kind: 'connected', features: ['hello', 'app.version', 'terminal.new'] })
    const device = { ...card(null), command: 'crontab -l', device: 'dev-main' }
    render(<RunCard message={message('run-gate-1', 'assistant', '', 1)} card={device} />)
    await waitFor(() => expect(deviceNote()).toBe(TERMINAL_GUIDANCE))
    const run = screen.getByRole<HTMLButtonElement>('button', { name: 'Run in Classify terminal' })
    expect(run.disabled).toBe(true)
    fireEvent.click(run)
    expect(resolve).not.toHaveBeenCalled()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    })
    expect(resolve).toHaveBeenCalledTimes(1)
    expect(resolve).toHaveBeenCalledWith('appr-1', 'deny')
  })

  it('disables Run and shows update guidance when the server sends no feature list', async () => {
    const resolve = vi.fn(async () => ({ ok: true as const }))
    install(resolve)
    installServerStatus({ kind: 'connected' })
    const device = { ...card(null), command: 'crontab -l', device: 'dev-main' }
    render(<RunCard message={message('run-gate-2', 'assistant', '', 1)} card={device} />)
    await waitFor(() => expect(deviceNote()).toBe(TERMINAL_GUIDANCE))
    const run = screen.getByRole<HTMLButtonElement>('button', { name: 'Run in Classify terminal' })
    expect(run.disabled).toBe(true)
    fireEvent.click(run)
    expect(resolve).not.toHaveBeenCalled()
  })

  it('disables Run while the server reconnects without the feature, keeping Dismiss available', async () => {
    const resolve = vi.fn(async () => ({ ok: true as const }))
    install(resolve)
    const server = installServerStatus(ALLOWED_SERVER)
    const device = { ...card(null), command: 'crontab -l', device: 'dev-main' }
    render(<RunCard message={message('run-gate-3', 'assistant', '', 1)} card={device} />)
    const run = () =>
      screen.getByRole<HTMLButtonElement>('button', { name: 'Run in Classify terminal' })
    await waitFor(() => expect(run().disabled).toBe(false))
    act(() => {
      server.setStatus({ kind: 'reconnecting', retryInMs: 1000, reason: 'connection dropped' })
    })
    await waitFor(() => expect(deviceNote()).toBe(TERMINAL_GUIDANCE))
    expect(run().disabled).toBe(true)
    fireEvent.click(run())
    act(() => {
      server.setStatus({ kind: 'connected', features: ['hello', 'terminal.new'] })
    })
    await waitFor(() => expect(run().disabled).toBe(true))
    expect(deviceNote()).toBe(TERMINAL_GUIDANCE)
    fireEvent.click(run())
    expect(resolve).not.toHaveBeenCalled()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Dismiss' }).disabled).toBe(false)
  })

  it('runs a device card once when the server advertises terminal-app-only', async () => {
    const resolve = vi.fn(async () => ({ ok: true as const }))
    install(resolve)
    installServerStatus(ALLOWED_SERVER)
    const device = { ...card(null), command: 'crontab -l', device: 'dev-main' }
    render(<RunCard message={message('run-gate-4', 'assistant', '', 1)} card={device} />)
    const run = screen.getByRole<HTMLButtonElement>('button', { name: 'Run in Classify terminal' })
    await waitFor(() => expect(run.disabled).toBe(false))
    await act(async () => {
      fireEvent.click(run)
      fireEvent.click(run)
    })
    expect(resolve).toHaveBeenCalledTimes(1)
    expect(resolve).toHaveBeenCalledWith('appr-1', 'allow-once')
  })

  it('shows the server connection guidance verbatim on a failed device card with no way to run it again', () => {
    const output =
      'No Classify app is connected on test-box. Open Classify there to connect the app, then run this command in its Classify terminal.'
    const failed = { ...card({ by: 'failed', exitCode: 1, output }), device: 'dev-1' }
    render(<RunCard message={message('run-4', 'assistant', '', 1)} card={failed} />)
    const article = screen.getByRole('article', { name: REASON })
    expect(article.getAttribute('data-state')).toBe('failed')
    expect(screen.getByText('Exit 1')).toBeTruthy()
    expect(article.querySelector('pre.run-card-output')?.textContent).toBe(output)
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.queryByText(/Could not run the command/)).toBeNull()
  })

  it('shows the server uncertain-execution warning verbatim on a failed device card', () => {
    const output =
      'Execution may be uncertain: the request was sent to test-box, but the Classify app did not answer. Check the Classify Terminal on test-box before running the command again.'
    const failed = { ...card({ by: 'failed', exitCode: 1, output }), device: 'dev-1' }
    render(<RunCard message={message('run-5', 'assistant', '', 1)} card={failed} />)
    const article = screen.getByRole('article', { name: REASON })
    expect(article.getAttribute('data-state')).toBe('failed')
    expect(article.querySelector('pre.run-card-output')?.textContent).toBe(output)
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.queryByText(/Could not run the command/)).toBeNull()
  })

  it('shows the terminal of a running device command with a Skip button and the chat hint', async () => {
    const live = { ...card(null), device: 'dev-1', exec: 'exec-1' }
    render(<RunCard message={message('run-3', 'assistant', '', 1)} card={live} />)
    const article = screen.getByRole('article', { name: REASON })
    expect(article.getAttribute('data-state')).toBe('running')
    expect(screen.getByText('Waiting for your answer in this terminal')).toBeTruthy()
    expect(screen.getByText('Replying in chat also cancels it.')).toBeTruthy()
    await waitFor(() => expect(article.querySelector('[data-exec="exec-1"]')).toBeTruthy())
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Skip'])
  })

  it('skips the running command once, even from a double click', async () => {
    const skipExec = vi.fn(async () => ({ ok: true as const }))
    Object.defineProperty(window, 'classify', {
      configurable: true,
      value: { workers: { skipExec } },
    })
    const live = { ...card(null), device: 'dev-1', exec: 'exec-1' }
    render(<RunCard message={message('run-3', 'assistant', '', 1)} card={live} />)
    const skip = screen.getByRole('button', { name: 'Skip' })
    await act(async () => {
      fireEvent.click(skip)
      fireEvent.click(skip)
    })
    expect(skipExec).toHaveBeenCalledTimes(1)
    expect(skipExec).toHaveBeenCalledWith('exec-1')
  })

  it('shows why a skip failed and lets the person try again', async () => {
    const skipExec = vi
      .fn()
      .mockResolvedValueOnce({ ok: false as const, error: 'no command is waiting' })
      .mockResolvedValueOnce({ ok: true as const })
    Object.defineProperty(window, 'classify', {
      configurable: true,
      value: { workers: { skipExec } },
    })
    const live = { ...card(null), device: 'dev-1', exec: 'exec-1' }
    render(<RunCard message={message('run-3', 'assistant', '', 1)} card={live} />)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Skip' }))
    })
    expect(screen.getByRole('alert').textContent).toBe('no command is waiting')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Skip' }))
    })
    expect(skipExec).toHaveBeenCalledTimes(2)
  })

  it('is a timeline row in place of the bubble', () => {
    const row = message('run-1', 'assistant', `${REASON}\n\n${COMMAND}`, 1, { run: card(null) })
    const items = buildTimeline({
      entries: [{ message: row, delivery: { state: 'delivered' } }],
      firstUnreadId: null,
      runs: [],
      draft: null,
      subagents: [],
      now,
    })
    expect(items.some((item) => item.kind === 'bubble')).toBe(false)
    const found = items.find((item) => item.kind === 'run-card')
    expect(found?.kind === 'run-card' ? found.card.approval : null).toBe('appr-1')
  })

  it('keeps the run result off the thread and marks the card pending until it is delivered', () => {
    const outcome = { by: 'ran' as const, exitCode: 0, output: 'wrote profile', result: 'result-1' }
    const row = message('run-1', 'assistant', `${REASON}\n\n${COMMAND}`, 2, { run: card(outcome) })
    const build = (rows: Message[]) =>
      buildTimeline({
        entries: rows.map((entry) => ({
          message: entry,
          delivery: { state: 'delivered' as const },
        })),
        firstUnreadId: null,
        runs: [],
        draft: null,
        subagents: [],
        now,
      })
    const pendingCard = build([row]).find((item) => item.kind === 'run-card')
    expect(pendingCard?.kind === 'run-card' ? pendingCard.pending : null).toBe(true)

    const result = message('result-1', 'user', 'wrote profile', 1, {
      runResult: 'appr-1',
      display: false,
    })
    const delivered = build([row, result])
    expect(delivered.map((item) => item.kind)).toEqual(['day-stamp', 'run-card'])
    const sentCard = delivered.find((item) => item.kind === 'run-card')
    expect(sentCard?.kind === 'run-card' ? sentCard.pending : null).toBe(false)

    const answered = { by: 'ran' as const, exitCode: 0, output: 'read 3 characters' }
    const own = build([{ ...row, run: card(answered) }]).find((item) => item.kind === 'run-card')
    expect(own?.kind === 'run-card' ? own.pending : null).toBe(false)
  })
})
