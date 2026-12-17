// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssistantApi, AssistantIndex } from '../../shared/assistant'
import type { AppMenuAction } from '../../shared/app-menu'
import { AssistantApp } from './AssistantPanel'
import { createFakeConnectors } from './fakeConnectors'
import { resetToasts } from './toasts'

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
})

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
    ;(window as { maru?: unknown }).maru = {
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
      delete (window as { maru?: unknown }).maru
    }
  })
})
