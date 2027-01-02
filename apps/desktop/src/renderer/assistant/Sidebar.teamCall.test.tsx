// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Agent, AssistantApi, AssistantIndex } from '../../shared/assistant'
import { SERVER_TEAM, teamSessionKey, type ServerTeam } from '../../shared/teams'
import { AssistantContext } from './context'
import { resetBotOrderCache } from './botOrder'
import { resetHiddenBotsCache } from './hiddenBots'
import { resetPinnedBotsCache } from './pinnedBots'
import { resetTeamOrderCache } from './teamOrder'
import { resetBotTeamsCache } from './teams'
import { SIDEBAR_WIDTH } from './panelWidths'
import { Sidebar } from './Sidebar'
import { createAssistantStore } from './store'
import { resetToasts } from './toasts'
import { ToastHost } from './ToastHost'
import { UiProvider } from './ui'
import { reportCallPresence } from '../voice/callPresence'

const TEAM_ID = 'desk'
const TEAM_KEY = teamSessionKey('chief', TEAM_ID)
const TEAM: ServerTeam = {
  id: TEAM_ID,
  name: 'Desk',
  coordinatorId: 'chief',
  memberIds: ['chief', 'research'],
  sessionKey: TEAM_KEY,
  createdAt: 1_000,
  updatedAt: 1_000,
  backend: SERVER_TEAM,
}

function agent(id: string, name: string, isDefault = false): Agent {
  return {
    id,
    name,
    emoji: null,
    title: null,
    isDefault,
    status: 'idle',
    unread: 0,
    activity: null,
  }
}

function sessionSeed(key: string, agentId: string, title: string) {
  return {
    key,
    agentId,
    title,
    preview: '',
    updatedAt: 1,
    unread: false,
    unreadCount: 0,
    readThrough: null,
    running: false,
    briefing: false,
  }
}

function stubApi(index: AssistantIndex): AssistantApi {
  return {
    snapshot: vi.fn(async () => ({ index, runs: [], subagents: [] })),
    openSession: vi.fn(async () => []),
    readSession: vi.fn(async () => []),
    send: vi.fn(async () => ({ ok: true as const, runId: 'r' })),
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

afterEach(() => {
  cleanup()
  reportCallPresence({ active: false, failed: false, sessionKey: null })
  resetBotTeamsCache()
  resetBotOrderCache()
  resetHiddenBotsCache()
  resetPinnedBotsCache()
  resetTeamOrderCache()
  resetToasts()
  vi.restoreAllMocks()
  window.localStorage.clear()
  Reflect.deleteProperty(window, 'classify')
})

describe('sidebar team call indicator', () => {
  it('shows the leader and team and opens the team chat', async () => {
    const index: AssistantIndex = {
      agents: [agent('chief', 'Chief', true), agent('research', 'Research')],
      sessions: [
        sessionSeed('agent:chief:main', 'chief', 'Chief'),
        sessionSeed(TEAM_KEY, 'chief', 'Desk'),
      ],
      routines: [],
      server: { kind: 'connected' },
      serverTeams: [TEAM],
    }
    const api = stubApi(index)
    const store = createAssistantStore(api)
    store.start()
    await waitFor(() => expect(store.getState().view?.session?.key).toBe('agent:chief:main'))
    reportCallPresence({ active: true, failed: false, sessionKey: TEAM_KEY })
    render(
      <AssistantContext.Provider
        value={{
          store,
          platform: 'linux',
          versions: null,
          hasApprovals: false,
          connection: null,
          memory: null,
          workers: null,
          workspaceLayout: null,
        }}
      >
        <UiProvider container={document.body}>
          <Sidebar
            collapsed={false}
            onOpenSettings={() => {}}
            width={272}
            widthMin={SIDEBAR_WIDTH.min}
            widthMax={SIDEBAR_WIDTH.max}
            onWidthChange={() => {}}
            onWidthReset={() => {}}
            onCollapseToRail={() => {}}
            onResizeDragChange={() => {}}
          />
          <ToastHost />
        </UiProvider>
      </AssistantContext.Provider>,
    )
    const indicator = await screen.findByRole('button', { name: /Voice call in progress/ })
    expect(indicator.textContent).toContain('Desk')
    fireEvent.click(indicator)
    await waitFor(() =>
      expect(store.getState().view).toMatchObject({
        kind: 'group',
        groupId: TEAM_ID,
        session: { key: TEAM_KEY },
      }),
    )
  })
})
