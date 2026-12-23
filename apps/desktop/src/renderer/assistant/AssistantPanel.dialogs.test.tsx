// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssistantApi, AssistantIndex } from '../../shared/assistant'
import type { AppMenuAction } from '../../shared/app-menu'
import {
  UPDATE_GATE_HIDDEN,
  UPDATER_DEFAULTS,
  type UpdaterApi,
  type UpdaterSnapshot,
} from '../../shared/updater'
import { AssistantApp } from './AssistantPanel'
import { createFakeConnectors } from './fakeConnectors'
import { resetToasts } from './toasts'
import { STABLE_CHANGELOG_FIXTURE } from './whatsNew.fixture'

vi.mock('./SettingsModal', () => ({
  SettingsModal: () => <p>Settings ready</p>,
}))

const index: AssistantIndex = {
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
      title: 'Plans',
      preview: '',
      updatedAt: Date.now(),
      unread: false,
      unreadCount: 0,
      readThrough: null,
      running: false,
      briefing: false,
    },
  ],
  routines: [],
}

function stubApi(): AssistantApi {
  return {
    snapshot: vi.fn(async () => ({ index, runs: [], subagents: [] })),
    openSession: vi.fn(async () => []),
    readSession: vi.fn(async () => []),
    send: vi.fn(async () => ({ ok: true as const, runId: 'run-1' })),
    abort: vi.fn(async () => undefined),
    controls: vi.fn(() => new Promise<never>(() => undefined)),
    patchSession: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
    react: vi.fn(async () => ({ ok: true as const, reactions: [] })),
    listReactions: vi.fn(async () => ({})),
    setRoutineEnabled: vi.fn(async () => ({ ok: true as const })),
    updateRoutineSchedule: vi.fn(async () => ({ ok: true as const })),
    runRoutine: vi.fn(async () => ({ ok: true as const })),
    deleteAgent: vi.fn(async () => ({ ok: false as const, error: 'unavailable' })),
    openRoutineSession: vi.fn(async () => ({ ok: false as const, error: 'No session yet' })),
    subscribe: vi.fn(() => () => undefined),
  }
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  window.localStorage.clear()
  resetToasts()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  delete (window as { classify?: unknown }).classify
})

function updaterSnapshot(version: string, notes: string): UpdaterSnapshot {
  return {
    status: { kind: 'idle' },
    settings: UPDATER_DEFAULTS,
    currentVersion: version,
    releaseNotes: notes,
    allowed: true,
    gate: UPDATE_GATE_HIDDEN,
    server: null,
    devices: [],
  }
}

function installUpdater(snapshot: UpdaterSnapshot) {
  let menuListener: ((action: AppMenuAction) => void) | null = null
  let updaterListener: ((next: UpdaterSnapshot) => void) | null = null
  const updater: UpdaterApi = {
    get: vi.fn(async () => snapshot),
    settings: vi.fn(async () => UPDATER_DEFAULTS),
    saveSettings: vi.fn(async (settings) => settings),
    check: vi.fn(async () => snapshot),
    restartToUpdate: vi.fn(async () => ({ ok: true as const })),
    updateServer: vi.fn(async () => ({ ok: true as const })),
    updateDevices: vi.fn(async () => ({ ok: true as const })),
    updateDevice: vi.fn(async () => ({ ok: true as const })),
    onChange: vi.fn((listener: (next: UpdaterSnapshot) => void) => {
      updaterListener = listener
      listener(snapshot)
      return () => undefined
    }),
  }
  ;(window as { classify?: unknown }).classify = {
    platform: 'linux',
    runs: {
      list: async () => ({ locations: [], runs: [], terminals: [] }),
      onChanged: () => () => undefined,
    },
    appMenu: {
      onAction: (next: (action: AppMenuAction) => void) => {
        menuListener = next
        return () => undefined
      },
      onInvite: () => () => undefined,
      takeInvite: async () => null,
      onPairLink: () => () => undefined,
      takePairLink: async () => null,
    },
    updater,
  }
  return {
    menu: (action: AppMenuAction) => menuListener?.(action),
    change: (next: UpdaterSnapshot) => updaterListener?.(next),
  }
}

async function renderPanel() {
  render(
    <AssistantApp
      api={stubApi()}
      platform="linux"
      versions={null}
      hasApprovals={false}
      connection={null}
    />,
  )
  await screen.findByLabelText('Chief', { selector: '.context-chip' })
}

describe('loaded dialogs', () => {
  it('shows Settings in the commit after its import resolves without advancing timers', async () => {
    await renderPanel()
    vi.useFakeTimers()
    fireEvent.keyDown(window, { key: ',', code: 'Comma', ctrlKey: true })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(vi.isFakeTimers()).toBe(true)
    expect(screen.getByText('Settings ready')).toBeTruthy()
  })

  it('opens Connect apps when a connector sign-in returns', async () => {
    let listener: ((action: AppMenuAction) => void) | null = null
    ;(window as { classify?: unknown }).classify = {
      platform: 'linux',
      runs: {
        list: async () => ({ locations: [], runs: [], terminals: [] }),
        onChanged: () => () => undefined,
      },
      appMenu: {
        onAction: (next: (action: AppMenuAction) => void) => {
          listener = next
          return () => undefined
        },
        onInvite: () => () => undefined,
        takeInvite: async () => null,
        onPairLink: () => () => undefined,
        takePairLink: async () => null,
      },
    }
    try {
      render(
        <AssistantApp
          api={stubApi()}
          platform="linux"
          versions={null}
          hasApprovals={false}
          connection={null}
          serverConnectors={createFakeConnectors()}
        />,
      )
      await screen.findByLabelText('Chief', { selector: '.context-chip' })
      await act(async () => {
        listener?.('sign-in-connectors')
      })
      expect(await screen.findByRole('dialog', { name: 'Connected' })).toBeTruthy()
      expect(screen.queryByText('Settings ready')).toBeNull()
    } finally {
      delete (window as { classify?: unknown }).classify
    }
  })

  it('does not open What’s new by itself after the version changes', async () => {
    window.localStorage.setItem('maru.whatsNew.seenVersion', '20261214.0')
    const bridge = installUpdater(updaterSnapshot('20261218.0', STABLE_CHANGELOG_FIXTURE))
    await renderPanel()
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    expect(screen.queryByRole('dialog')).toBeNull()
    await act(async () => {
      bridge.change(updaterSnapshot('20261218.1', STABLE_CHANGELOG_FIXTURE))
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(window.localStorage.getItem('maru.whatsNew.seenVersion')).toBe('20261214.0')
  })

  it('opens What’s new from the Help menu with cleaned notes', async () => {
    const bridge = installUpdater(updaterSnapshot('20261218.0', STABLE_CHANGELOG_FIXTURE))
    await renderPanel()
    await act(async () => {
      bridge.menu('whats-new')
    })
    const dialog = await screen.findByRole('dialog', { name: "What's new" })
    expect(await screen.findByText('Add maru team memory commands')).toBeTruthy()
    expect(dialog.textContent).not.toContain('##')
    expect(dialog.textContent).not.toContain('](')
    expect(dialog.textContent).not.toContain('94cee69')
  })
})
