// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { Account } from '@chaeyn/classify-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssistantApi, AssistantIndex } from '../../shared/assistant'
import {
  buildSubscriptionsSnapshot,
  engineCliState,
  type ConnectedServerSummary,
  type ServerAccountEntry,
  type SubscriptionsApi,
  type SubscriptionsSnapshot,
} from '../../shared/subscriptions'
import { AssistantContext } from './context'
import { SIDEBAR_WIDTH } from './panelWidths'
import { Sidebar } from './Sidebar'
import { createAssistantStore } from './store'
import { SubscriptionsSettings } from './SubscriptionsSettings'
import { formatStamp } from './timeline'
import { UiProvider } from './ui'

const panelCss = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'panel.css'), 'utf8')

const SERVERS: readonly ConnectedServerSummary[] = [
  { serverId: 'mac', deviceName: 'This Mac', url: 'ws://127.0.0.1:4777', connected: true },
  { serverId: 'gpu', deviceName: 'GPU server', url: 'wss://gpu.example.test', connected: true },
]

const baseIndex: AssistantIndex = {
  server: { kind: 'connected' },
  agents: [
    {
      id: 'chief',
      name: 'Chief',
      emoji: null,
      title: null,
      isDefault: true,
      status: 'idle',
      unread: 0,
      activity: null,
    },
  ],
  sessions: [
    {
      key: 'agent:chief:main',
      agentId: 'chief',
      title: 'Main',
      preview: 'Ready',
      updatedAt: 1,
      unread: false,
      unreadCount: 0,
      readThrough: null,
      running: false,
      briefing: false,
    },
  ],
  routines: [],
}

function stubAssistantApi(): AssistantApi {
  return {
    snapshot: vi.fn(async () => ({ index: baseIndex, runs: [], subagents: [] })),
    openSession: vi.fn(async () => []),
    readSession: vi.fn(async () => []),
    send: vi.fn(async () => ({ ok: true as const, runId: 'r1' })),
    abort: vi.fn(async () => undefined),
    controls: vi.fn(() => new Promise<never>(() => undefined)),
    patchSession: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
    react: vi.fn(async () => ({ ok: true as const, reactions: [] })),
    listReactions: vi.fn(async () => ({})),
    setRoutineEnabled: vi.fn(async () => ({ ok: true as const })),
    updateRoutineSchedule: vi.fn(async () => ({ ok: true as const })),
    runRoutine: vi.fn(async () => ({ ok: true as const })),
    openRoutineSession: vi.fn(async () => ({ ok: false as const, error: 'none' })),
    deleteAgent: vi.fn(async () => ({ ok: true as const })),
    subscribe: vi.fn(() => () => undefined),
  }
}

function createHarnessApi(initial: ServerAccountEntry[]) {
  let entries = [...initial]
  const listeners = new Set<(snapshot: SubscriptionsSnapshot) => void>()
  const snapshot = () => buildSubscriptionsSnapshot(SERVERS, entries)
  const emit = () => {
    const next = snapshot()
    for (const listener of listeners) listener(next)
  }

  const signIn = vi.fn(async () => ({ ok: true as const, message: 'Signed in.' }))
  const signOut = vi.fn(async () => ({ ok: true as const, message: 'Signed out.' }))
  const test = vi.fn(async () => ({ ok: true as const, message: 'OK.' }))
  const add = vi.fn(async () => ({ ok: true as const, message: 'Added.' }))
  const cancel = vi.fn(async () => ({ ok: true as const }))
  const submitCode = vi.fn(async () => ({ ok: true as const }))
  const submitKey = vi.fn(async () => ({ ok: true as const }))
  const check = vi.fn(async () => ({ ok: true as const }))
  const rename = vi.fn(async () => ({ ok: true as const }))

  const api: SubscriptionsApi = {
    snapshot: vi.fn(async () => snapshot()),
    onChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    signIn,
    signOut,
    test,
    add,
    cancel,
    submitCode,
    submitKey,
    check,
    rename,
  }

  return {
    api,
    signIn,
    signOut,
    test,
    add,
    rename,
    pushAccount(serverId: string, deviceName: string, account: Account) {
      const idx = entries.findIndex(
        (entry) => entry.serverId === serverId && entry.account.id === account.id,
      )
      const nextEntry: ServerAccountEntry = { serverId, deviceName, account }
      if (idx >= 0) entries = entries.map((entry, i) => (i === idx ? nextEntry : entry))
      else entries = [...entries, nextEntry]
      emit()
    },
  }
}

async function mountWithSubscriptions(api: SubscriptionsApi, ui: React.ReactElement) {
  const store = createAssistantStore(stubAssistantApi())
  store.start()
  await vi.waitFor(() => expect(store.getState().view?.session?.key).toBe('agent:chief:main'))
  return render(
    <AssistantContext.Provider
      value={{
        store,
        platform: 'linux',
        versions: null,
        hasApprovals: false,
        connection: null,
        memory: null,
        workers: null,
        subscriptions: api,
        workspaceLayout: null,
      }}
    >
      <UiProvider container={document.body}>{ui}</UiProvider>
    </AssistantContext.Provider>,
  )
}

describe('Subscriptions UI', () => {
  afterEach(() => {
    cleanup()
  })

  it('shows one entry with two devices when two servers report the same account, and two entries for different accounts', async () => {
    const harness = createHarnessApi([
      {
        serverId: 'mac',
        deviceName: 'This Mac',
        account: {
          kind: 'chatgpt',
          id: 'plan-mac',
          label: 'alex@example.com',
          status: 'signed-in',
          skipUntil: null,
          error: null,
          clientId: 'oaiapp_mac',
        },
      },
      {
        serverId: 'gpu',
        deviceName: 'GPU server',
        account: {
          kind: 'chatgpt',
          id: 'plan-gpu',
          label: 'alex@example.com',
          status: 'needs-sign-in',
          skipUntil: null,
          error: null,
          clientId: 'oaiapp_gpu',
        },
      },
      {
        serverId: 'mac',
        deviceName: 'This Mac',
        account: {
          kind: 'chatgpt',
          id: 'plan-work',
          label: 'team@example.com',
          status: 'signed-in',
          skipUntil: null,
          error: null,
          clientId: 'oaiapp_work',
        },
      },
    ])

    await mountWithSubscriptions(harness.api, <SubscriptionsSettings />)

    await vi.waitFor(() => {
      expect(screen.getByText('alex@example.com')).toBeTruthy()
      expect(screen.getByText('team@example.com')).toBeTruthy()
    })

    const cards = document.querySelectorAll('.subscription-account-card')
    expect(cards).toHaveLength(2)

    const alexDevices = screen.getByRole('list', { name: 'alex@example.com devices' })
    const alexRows = within(alexDevices).getAllByRole('listitem')
    expect(alexRows).toHaveLength(2)
    expect(within(alexDevices).getByText('This Mac')).toBeTruthy()
    expect(within(alexDevices).getByText('GPU server')).toBeTruthy()
    expect(within(alexDevices).getByText('Signed in')).toBeTruthy()
    expect(within(alexDevices).getByText('Needs sign-in')).toBeTruthy()

    const teamDevices = screen.getByRole('list', { name: 'team@example.com devices' })
    expect(within(teamDevices).getAllByRole('listitem')).toHaveLength(1)
  })

  it('does not render subscription rings in the sidebar', async () => {
    const harness = createHarnessApi([
      {
        serverId: 'mac',
        deviceName: 'This Mac',
        account: {
          kind: 'chatgpt',
          id: 'plan-mac',
          label: 'alex@example.com',
          status: 'signed-in',
          skipUntil: null,
          error: null,
          clientId: 'oaiapp_mac',
        },
      },
    ])

    await mountWithSubscriptions(
      harness.api,
      <Sidebar
        collapsed={false}
        onOpenSettings={() => undefined}
        width={272}
        widthMin={SIDEBAR_WIDTH.min}
        widthMax={SIDEBAR_WIDTH.max}
        onWidthChange={() => undefined}
        onWidthReset={() => undefined}
        onCollapseToRail={() => undefined}
        onResizeDragChange={() => undefined}
      />,
    )

    await screen.findByRole('button', { name: 'Account menu' })
    expect(screen.queryByRole('region', { name: 'Subscriptions' })).toBeNull()
  })

  it('does not render a collapsed subscription rail', async () => {
    const harness = createHarnessApi([])

    await mountWithSubscriptions(
      harness.api,
      <Sidebar
        collapsed
        onOpenSettings={() => undefined}
        width={272}
        widthMin={SIDEBAR_WIDTH.min}
        widthMax={SIDEBAR_WIDTH.max}
        onWidthChange={() => undefined}
        onWidthReset={() => undefined}
        onCollapseToRail={() => undefined}
        onResizeDragChange={() => undefined}
      />,
    )

    await screen.findByRole('button', { name: 'Account menu' })
    expect(screen.queryByRole('button', { name: /No connected subscriptions/i })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Subscriptions' })).toBeNull()
  })

  it('shows empty state with add action in Settings and calls device sign-in/sign-out actions', async () => {
    const emptyHarness = createHarnessApi([])
    await mountWithSubscriptions(emptyHarness.api, <SubscriptionsSettings />)
    await vi.waitFor(() => {
      expect(screen.getByText(/No connected subscriptions yet/i)).toBeTruthy()
    })
    expect(screen.getAllByRole('button', { name: 'Add subscription' }).length).toBeGreaterThan(0)
    cleanup()

    const activeHarness = createHarnessApi([
      {
        serverId: 'mac',
        deviceName: 'This Mac',
        account: {
          kind: 'chatgpt',
          id: 'plan-mac',
          label: 'alex@example.com',
          status: 'signed-in',
          skipUntil: null,
          error: null,
          clientId: 'oaiapp_mac',
        },
      },
      {
        serverId: 'gpu',
        deviceName: 'GPU server',
        account: {
          kind: 'chatgpt',
          id: 'plan-gpu',
          label: 'alex@example.com',
          status: 'signed-out',
          skipUntil: null,
          error: null,
          clientId: 'oaiapp_gpu',
        },
      },
    ])
    await mountWithSubscriptions(activeHarness.api, <SubscriptionsSettings />)
    await vi.waitFor(() => {
      expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    await vi.waitFor(() => {
      expect(activeHarness.signOut).toHaveBeenCalledWith({ serverId: 'mac', accountId: 'plan-mac' })
      expect(screen.getByRole('button', { name: 'Sign in' }).hasAttribute('disabled')).toBe(false)
    })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    await vi.waitFor(() => {
      expect(activeHarness.signIn).toHaveBeenCalledWith({ serverId: 'gpu', accountId: 'plan-gpu' })
    })
  })

  it('shows per device whether the engine CLI is installed and signed in, with the install command when it is missing', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const harness = createHarnessApi([
      {
        serverId: 'mac',
        deviceName: 'This Mac',
        account: {
          kind: 'subscription',
          id: 'claude-mac',
          label: 'Claude Pro',
          engine: 'claude',
          status: 'signed-in',
          skipUntil: null,
          error: null,
        },
        cli: engineCliState('claude', { version: '2.1.0', signedIn: true }),
      },
      {
        serverId: 'gpu',
        deviceName: 'GPU server',
        account: {
          kind: 'subscription',
          id: 'claude-gpu',
          label: 'Claude Pro',
          engine: 'claude',
          status: 'signed-in',
          skipUntil: null,
          error: null,
        },
        cli: engineCliState('claude', null),
      },
    ])
    await mountWithSubscriptions(harness.api, <SubscriptionsSettings />)

    const installed = await screen.findByText('Installed, signed in')
    const installedLine = installed.closest('.subscription-device-cli') as HTMLElement
    expect(installedLine.getAttribute('data-installed')).toBe('true')
    expect(within(installedLine).getByText('2.1.0')).toBeTruthy()
    const missing = screen.getByText('Not installed').closest('.subscription-device-cli')
    expect(missing?.getAttribute('data-installed')).toBe('false')
    const line = within(missing as HTMLElement)
    expect(line.getByText('curl -fsSL https://claude.ai/install.sh | bash')).toBeTruthy()
    fireEvent.click(line.getByRole('button', { name: 'Copy command' }))
    await vi.waitFor(() =>
      expect(writeText).toHaveBeenCalledWith('curl -fsSL https://claude.ai/install.sh | bash'),
    )
  })

  it('lists each usage window with its reset time on the account card', async () => {
    const started = Date.now()
    const reset = new Date(started + 2 * 60 * 60 * 1000)
    const week = new Date(started + 3 * 24 * 60 * 60 * 1000)
    const passed = new Date(started - 60_000)
    const retry = new Date(started + 10 * 60 * 1000)
    const harness = createHarnessApi([
      {
        serverId: 'mac',
        deviceName: 'This Mac',
        account: {
          kind: 'chatgpt',
          id: 'plan-mac',
          label: 'alex@example.com',
          status: 'signed-in',
          skipUntil: null,
          error: null,
          clientId: 'oaiapp_mac',
          usage: {
            windows: [
              {
                id: 'primary',
                label: '5-hour limit',
                usedPercent: 41.6,
                resetsAt: reset.toISOString(),
              },
              {
                id: 'secondary',
                label: 'Weekly limit',
                usedPercent: 12,
                resetsAt: week.toISOString(),
              },
              {
                id: 'old',
                label: 'Daily limit',
                usedPercent: 99,
                resetsAt: passed.toISOString(),
              },
              { id: 'undated', label: 'Primary limit', usedPercent: 3, resetsAt: null },
            ],
            updatedAt: new Date().toISOString(),
          },
        },
      },
      {
        serverId: 'gpu',
        deviceName: 'GPU server',
        account: {
          kind: 'subscription',
          id: 'claude-gpu',
          label: 'Claude',
          engine: 'claude',
          status: 'signed-in',
          skipUntil: retry.toISOString(),
          error: null,
        },
      },
    ])
    await mountWithSubscriptions(harness.api, <SubscriptionsSettings />)
    const list = await screen.findByRole('list', { name: 'Usage on This Mac' })
    const rows = within(list).getAllByRole('listitem')
    expect(rows.map((row) => row.textContent)).toEqual([
      `5-hour limit42% used \u00b7 resets ${formatStamp(reset.getTime(), started)}`,
      `Weekly limit12% used \u00b7 resets ${formatStamp(week.getTime(), started)}`,
      'Primary limit3% used',
    ])
    const accountStatus = document.querySelector('.subscription-account-head .status-line')
    expect(accountStatus?.textContent).toContain('Signed in')
    expect(accountStatus?.textContent).toContain('42% used')
    expect(screen.queryByText(/Daily limit/)).toBeNull()
    expect(screen.queryByRole('list', { name: 'Usage on GPU server' })).toBeNull()
    expect(screen.getByText(`Tries again ${formatStamp(retry.getTime(), started)}`)).toBeTruthy()
    cleanup()

    await mountWithSubscriptions(
      harness.api,
      <Sidebar
        collapsed={false}
        onOpenSettings={() => undefined}
        width={272}
        widthMin={SIDEBAR_WIDTH.min}
        widthMax={SIDEBAR_WIDTH.max}
        onWidthChange={() => undefined}
        onWidthReset={() => undefined}
        onCollapseToRail={() => undefined}
        onResizeDragChange={() => undefined}
      />,
    )
    await screen.findByRole('button', { name: 'Account menu' })
    expect(screen.queryByRole('region', { name: 'Subscriptions' })).toBeNull()
    expect(screen.queryByRole('button', { name: /42% used/ })).toBeNull()
  })

  it('keeps forced-colors outlines for subscription rings in panel.css', () => {
    expect(panelCss).toMatch(/@media \(forced-colors: active\)\s*\{[\s\S]*\.subscription-avatar/)
    expect(panelCss).toContain('outline: var(--hairline) solid CanvasText')
  })
})
