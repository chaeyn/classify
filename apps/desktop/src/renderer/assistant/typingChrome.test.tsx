// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssistantApi, AssistantIndex } from '../../shared/assistant'
import { resetWorkspaceState } from '../workspace/workspaceStore'
import { AssistantApp } from './AssistantPanel'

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
      title: 'Weekly plan',
      preview: '',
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
  resetWorkspaceState()
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  }))
})

afterEach(() => {
  cleanup()
  resetWorkspaceState()
  vi.unstubAllGlobals()
})

describe('typing in the composer', () => {
  it('keeps the sidebar, title bar, composer, and highlight mounted while typing', async () => {
    const { container } = render(
      <AssistantApp
        api={stubApi()}
        platform="linux"
        versions={null}
        hasApprovals={false}
        connection={null}
      />,
    )
    const input = (await screen
      .findByPlaceholderText(/Message|Write|Ask/i, { exact: false })
      .catch(
        async () => (await screen.findByRole('textbox')) as HTMLTextAreaElement,
      )) as HTMLTextAreaElement
    const sidebar = container.querySelector('.sidebar')
    const titlebar = container.querySelector('.titlebar')
    const composer = container.querySelector('.composer')
    const dock = container.querySelector('.composer-dock')
    const bar = container.querySelector('.composer-bar')
    const field = container.querySelector('.composer-field')
    const highlight = container.querySelector('.composer-highlight')
    expect(sidebar && titlebar && composer && dock && bar && field).toBeTruthy()

    const observer = new MutationObserver(() => undefined)
    observer.observe(container, { childList: true, subtree: true })
    input.focus()
    for (const value of ['h', 'he', 'hel', 'hell', 'hello', 'hello ', 'hello w']) {
      fireEvent.change(input, { target: { value } })
    }
    await act(async () => {
      await Promise.resolve()
    })
    observer.disconnect()

    expect(container.querySelector('.sidebar')).toBe(sidebar)
    expect(container.querySelector('.titlebar')).toBe(titlebar)
    expect(container.querySelector('.composer')).toBe(composer)
    expect(container.querySelector('.composer-dock')).toBe(dock)
    expect(container.querySelector('.composer-bar')).toBe(bar)
    expect(container.querySelector('.composer-field')).toBe(field)
    if (highlight) expect(container.querySelector('.composer-highlight')).toBe(highlight)
    expect(sidebar?.isConnected).toBe(true)
    expect(titlebar?.isConnected).toBe(true)
    expect(input.isConnected).toBe(true)
  })

  it('does not inject third-party global styles that invalidate the chrome', async () => {
    render(
      <AssistantApp
        api={stubApi()}
        platform="linux"
        versions={null}
        hasApprovals={false}
        connection={null}
      />,
    )
    await screen.findByRole('banner', { name: 'Toolbar' })
    expect(document.getElementById('glisse-styles')).toBeNull()
    for (const style of document.querySelectorAll('style')) {
      expect(style.textContent ?? '').not.toContain('.lg-dialog-actions')
    }
  })
})
