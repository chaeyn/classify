// @vitest-environment jsdom
import type { TeamPlanState } from '@chaeyn/classify-protocol'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  Agent,
  AssistantApi,
  AssistantIndex,
  AssistantPush,
  Message,
  Run,
} from '../../shared/assistant'
import { setCurrentLanguage } from '../../shared/i18n'
import {
  SERVER_TEAM,
  seatSessionKey,
  teamSessionKey,
  type ServerTeam,
  type TeamResult,
} from '../../shared/teams'
import { Conversation } from './Conversation'
import { AssistantContext } from './context'
import { activeTeamPlan } from './teamPlanState'
import { createAssistantStore, type AssistantStore } from './store'
import { resetBotTeamsCache } from './teams'
import { listToasts, resetToasts } from './toasts'
import { UiProvider } from './ui'

const TEAM_ID = 'desk'
const TEAM_KEY = teamSessionKey('lead', TEAM_ID)
const LEAD_SEAT = seatSessionKey('lead', TEAM_ID)
const ADA_SEAT = seatSessionKey('ada', TEAM_ID)
const MAIN_KEY = 'agent:lead:main'
const TEAM: ServerTeam = {
  id: TEAM_ID,
  name: 'Desk',
  coordinatorId: 'lead',
  memberIds: ['lead', 'ada'],
  sessionKey: TEAM_KEY,
  createdAt: 1_000,
  updatedAt: 1_000,
  backend: SERVER_TEAM,
  seatKeys: { lead: LEAD_SEAT, ada: ADA_SEAT },
}

const PAUSED_MESSAGE = 'Plan paused. Your next reply continues the plan.'
const CANCEL_LABEL = 'Cancel plan'

function bot(id: string, name: string, isDefault = false): Agent {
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

function userMessage(
  id: string,
  text: string,
  timestamp = 900,
  extra: Partial<Message> = {},
): Message {
  return {
    id,
    role: 'user',
    text,
    timestamp,
    attachments: [],
    error: false,
    tool: null,
    ...extra,
  }
}

function planMessage(id: string, state: TeamPlanState, timestamp: number): Message {
  return userMessage(id, `Plan ${id}`, timestamp, {
    team: { conversation: TEAM_ID, post: id, turn: null },
    teamPlan: {
      answerer: 'lead',
      state,
      source: 'leader',
      steps: [
        {
          id: 's0',
          bot: 'ada',
          task: 'Draft the follow-up',
          after: [],
          state: state === 'paused' ? 'blocked' : 'waiting',
        },
      ],
    },
  })
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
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

async function openTeam(
  histories: Record<string, Message[]>,
  options: {
    runs?: Run[]
    cancelTeamPlan?: (post: string) => Promise<TeamResult>
  } = {},
) {
  const index: AssistantIndex = {
    agents: [bot('lead', 'Lead', true), bot('ada', 'Ada')],
    sessions: [sessionSeed(TEAM_KEY, 'lead', TEAM.name)],
    routines: [],
    serverPaired: true,
    server: { kind: 'connected' },
    serverTeams: [TEAM],
  }
  return openStore(index, histories, options)
}

async function openDirect(
  histories: Record<string, Message[]>,
  options: {
    runs?: Run[]
    cancelTeamPlan?: (post: string) => Promise<TeamResult>
  } = {},
) {
  const index: AssistantIndex = {
    agents: [bot('lead', 'Lead', true)],
    sessions: [sessionSeed(MAIN_KEY, 'lead', 'Lead')],
    routines: [],
    serverPaired: true,
    server: { kind: 'connected' },
  }
  return openStore(index, histories, options)
}

async function openStore(
  index: AssistantIndex,
  histories: Record<string, Message[]>,
  options: {
    runs?: Run[]
    cancelTeamPlan?: (post: string) => Promise<TeamResult>
  },
) {
  const listeners = new Set<(event: AssistantPush) => void>()
  const cancelTeamPlan: (post: string) => Promise<TeamResult> =
    options.cancelTeamPlan ?? vi.fn(async () => ({ ok: true as const }))
  const api: AssistantApi = {
    snapshot: vi.fn(async () => ({ index, runs: options.runs ?? [], subagents: [] })),
    openSession: vi.fn(async (key: string | null) => (key ? (histories[key] ?? []) : [])),
    readSession: vi.fn(async (key: string) => ({
      messages: histories[key] ?? [],
      hasMore: false,
    })),
    send: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
    abort: vi.fn(async () => undefined),
    queue: vi.fn(async () => ({ ok: true as const })),
    controls: vi.fn(() => new Promise<never>(() => undefined)),
    patchSession: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
    react: vi.fn(async () => ({ ok: true as const, reactions: [] })),
    listReactions: vi.fn(async () => ({})),
    setRoutineEnabled: vi.fn(async () => ({ ok: true as const })),
    updateRoutineSchedule: vi.fn(async () => ({ ok: true as const })),
    runRoutine: vi.fn(async () => ({ ok: true as const })),
    openRoutineSession: vi.fn(async () => ({ ok: false as const, error: 'none' })),
    deleteAgent: vi.fn(async () => ({ ok: true as const })),
    cancelTeamPlan,
    subscribe: vi.fn((listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }),
  }
  const push = (event: AssistantPush) => {
    for (const listener of listeners) listener(event)
  }
  const store = createAssistantStore(api)
  const stop = store.start()
  await vi.waitFor(() => expect(store.getState().synced).toBe(true))
  return { store, push, cancelTeamPlan, stop }
}

async function openTeamView(
  histories: Record<string, Message[]>,
  options?: { cancelTeamPlan?: (post: string) => Promise<TeamResult> },
) {
  const harness = await openTeam(histories, options)
  harness.store.dispatch({
    type: 'select-group',
    groupId: TEAM.id,
    coordinatorId: TEAM.coordinatorId,
    sessionKey: TEAM_KEY,
  })
  await vi.waitFor(() =>
    expect(harness.store.getState().transcripts[TEAM_KEY]?.status).toBe('ready'),
  )
  await vi.waitFor(() =>
    expect(harness.store.getState().transcripts[ADA_SEAT]?.status).toBe('ready'),
  )
  await vi.waitFor(() =>
    expect(harness.store.getState().transcripts[LEAD_SEAT]?.status).toBe('ready'),
  )
  return harness
}

function renderConversation(store: AssistantStore) {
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
        workspaceLayout: null,
      }}
    >
      <UiProvider container={null}>
        <Conversation onOpenConnection={vi.fn()} />
      </UiProvider>
    </AssistantContext.Provider>,
  )
}

function connectedTo(features: readonly string[]) {
  const get = vi.fn(async () => ({
    reach: { kind: 'address', url: 'http://test-box.example.com:8787' },
    status: { kind: 'connected', features },
  }))
  Object.defineProperty(window, 'classify', {
    value: {
      connection: {
        classifyServer: {
          get,
          onChange: () => () => undefined,
        },
      },
      runs: {
        onChanged: () => () => undefined,
        list: async () => ({ locations: [], runs: [], terminals: [] }),
      },
    },
    configurable: true,
    writable: true,
  })
  return get
}

beforeEach(() => {
  resetToasts()
})

afterEach(() => {
  cleanup()
  resetBotTeamsCache()
  setCurrentLanguage('en')
  vi.restoreAllMocks()
  window.localStorage.clear()
  Reflect.deleteProperty(window, 'classify')
})

describe('activeTeamPlan', () => {
  it('takes the newest running or paused plan', () => {
    expect(
      activeTeamPlan([
        planMessage('old', 'paused', 1_000),
        planMessage('new', 'running', 2_000),
        planMessage('future', 'done', 3_000),
      ]),
    ).toMatchObject({ postId: 'new', plan: { state: 'running' } })
    expect(
      activeTeamPlan([planMessage('old', 'running', 1_000), planMessage('new', 'paused', 2_000)]),
    ).toMatchObject({ postId: 'new', plan: { state: 'paused' } })
    expect(
      activeTeamPlan([planMessage('old', 'paused', 1_000), planMessage('new', 'stopped', 2_000)]),
    ).toMatchObject({ postId: 'old', plan: { state: 'paused' } })
    expect(
      activeTeamPlan([planMessage('a', 'done', 1_000), planMessage('b', 'stopped', 2_000)]),
    ).toBeNull()
  })
})

describe('team paused plan banner', () => {
  it('shows the banner for a paused plan and clears as the plan state changes', async () => {
    const h = await openTeamView({ [TEAM_KEY]: [planMessage('plan-1', 'paused', 1_000)] })
    try {
      renderConversation(h.store)
      const banner = await screen.findByTestId('team-plan-banner')
      expect(banner.getAttribute('role')).toBe('status')
      expect(screen.getByRole('status', { name: 'Paused plan' })).toBeTruthy()
      expect(screen.getByText(PAUSED_MESSAGE)).toBeTruthy()
      const cancel = screen.getByRole('button', { name: CANCEL_LABEL })
      expect(document.activeElement).not.toBe(cancel)

      for (const state of ['running', 'done', 'stopped'] as const) {
        act(() => {
          h.push({
            type: 'message',
            sessionKey: TEAM_KEY,
            message: planMessage('plan-1', 'paused', 1_000),
          })
        })
        act(() => {
          h.push({
            type: 'message',
            sessionKey: TEAM_KEY,
            message: planMessage('plan-1', state, 1_000),
          })
        })
        await waitFor(() => expect(screen.queryByTestId('team-plan-banner')).toBeNull())
      }

      act(() => {
        h.push({
          type: 'message',
          sessionKey: TEAM_KEY,
          message: planMessage('plan-1', 'paused', 1_000),
        })
      })
      expect(await screen.findByTestId('team-plan-banner')).toBeTruthy()
    } finally {
      h.stop()
    }
  })

  it('is absent when a newer active plan shadows an older paused plan', async () => {
    const h = await openTeamView({
      [TEAM_KEY]: [planMessage('old', 'paused', 1_000), planMessage('new', 'running', 2_000)],
    })
    try {
      renderConversation(h.store)
      await screen.findByRole('log', { name: 'Conversation' })
      expect(screen.queryByTestId('team-plan-banner')).toBeNull()
    } finally {
      h.stop()
    }
  })

  it('is absent in a 1:1 chat and in a member seat view', async () => {
    const direct = await openDirect({ [MAIN_KEY]: [planMessage('direct-plan', 'paused', 1_000)] })
    try {
      direct.store.dispatch({ type: 'select-session', sessionKey: MAIN_KEY })
      await vi.waitFor(() =>
        expect(direct.store.getState().transcripts[MAIN_KEY]?.status).toBe('ready'),
      )
      renderConversation(direct.store)
      await screen.findByRole('log', { name: 'Conversation' })
      expect(screen.queryByTestId('team-plan-banner')).toBeNull()
    } finally {
      direct.stop()
      cleanup()
    }

    const team = await openTeamView({
      [TEAM_KEY]: [planMessage('team-plan', 'paused', 1_000)],
      [ADA_SEAT]: [planMessage('seat-plan', 'paused', 1_000)],
    })
    try {
      team.store.dispatch({ type: 'select-session', sessionKey: ADA_SEAT })
      await vi.waitFor(() => expect(team.store.getState().view?.session?.key).toBe(ADA_SEAT))
      renderConversation(team.store)
      await screen.findByRole('log', { name: 'Conversation' })
      expect(screen.queryByTestId('team-plan-banner')).toBeNull()
    } finally {
      team.stop()
    }
  })

  it('calls cancel once, disables while pending, and waits for the server update to clear', async () => {
    const reply = deferred<TeamResult>()
    const cancelTeamPlan = vi.fn(() => reply.promise)
    const h = await openTeamView(
      { [TEAM_KEY]: [planMessage('plan-1', 'paused', 1_000)] },
      { cancelTeamPlan },
    )
    try {
      renderConversation(h.store)
      const button = await screen.findByRole<HTMLButtonElement>('button', { name: CANCEL_LABEL })
      fireEvent.click(button)
      expect(cancelTeamPlan).toHaveBeenCalledTimes(1)
      expect(cancelTeamPlan).toHaveBeenCalledWith('plan-1')
      expect(button.disabled).toBe(true)
      fireEvent.click(button)
      expect(cancelTeamPlan).toHaveBeenCalledTimes(1)

      await act(async () => {
        reply.resolve({ ok: true })
        await reply.promise
      })
      await waitFor(() => expect(button.disabled).toBe(false))
      expect(screen.getByTestId('team-plan-banner')).toBeTruthy()

      act(() => {
        h.push({
          type: 'message',
          sessionKey: TEAM_KEY,
          message: planMessage('plan-1', 'stopped', 1_000),
        })
      })
      await waitFor(() => expect(screen.queryByTestId('team-plan-banner')).toBeNull())
    } finally {
      h.stop()
    }
  })

  it('keeps the banner and toasts the error when cancel fails', async () => {
    const cancelTeamPlan = vi.fn(async () => ({ ok: false as const, error: 'Server offline' }))
    const h = await openTeamView(
      { [TEAM_KEY]: [planMessage('plan-1', 'paused', 1_000)] },
      { cancelTeamPlan },
    )
    try {
      renderConversation(h.store)
      fireEvent.click(await screen.findByRole('button', { name: CANCEL_LABEL }))
      await waitFor(() =>
        expect(listToasts().map((toast) => toast.message)).toEqual([
          "Couldn't cancel the plan: Server offline",
        ]),
      )
      expect(screen.getByTestId('team-plan-banner')).toBeTruthy()
      expect(screen.getByRole<HTMLButtonElement>('button', { name: CANCEL_LABEL }).disabled).toBe(
        false,
      )
    } finally {
      h.stop()
    }
  })

  it('hides the cancel button when the server lacks team.plan.cancel', async () => {
    const get = connectedTo([])
    const h = await openTeamView({ [TEAM_KEY]: [planMessage('plan-1', 'paused', 1_000)] })
    try {
      renderConversation(h.store)
      await screen.findByTestId('team-plan-banner')
      await waitFor(() => expect(get).toHaveBeenCalled())
      expect(screen.queryByRole('button', { name: CANCEL_LABEL })).toBeNull()
    } finally {
      h.stop()
    }
  })

  it('shows the cancel button when the server lists team.plan.cancel', async () => {
    const get = connectedTo(['team.plan.cancel'])
    const h = await openTeamView({ [TEAM_KEY]: [planMessage('plan-1', 'paused', 1_000)] })
    try {
      renderConversation(h.store)
      expect(await screen.findByRole('button', { name: CANCEL_LABEL })).toBeTruthy()
      await waitFor(() => expect(get).toHaveBeenCalled())
    } finally {
      h.stop()
    }
  })

  it('renders Korean copy', async () => {
    setCurrentLanguage('ko')
    const h = await openTeamView({ [TEAM_KEY]: [planMessage('plan-1', 'paused', 1_000)] })
    try {
      renderConversation(h.store)
      expect(
        await screen.findByText('계획이 답변을 기다리고 있어요. 다음 메시지가 계획을 이어가요.'),
      ).toBeTruthy()
      expect(screen.getByRole('status', { name: '대기 중인 계획' })).toBeTruthy()
      expect(screen.getByRole('button', { name: '계획 취소' })).toBeTruthy()
    } finally {
      h.stop()
    }
  })
})
