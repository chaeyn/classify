// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  Agent,
  AssistantApi,
  AssistantIndex,
  AssistantPush,
  Message,
  VoiceCallRecap,
} from '../../shared/assistant'
import { setCurrentLanguage } from '../../shared/i18n'
import {
  SERVER_TEAM,
  seatSessionKey,
  teamSessionKey,
  type ServerTeam,
  type TeamResult,
} from '../../shared/teams'
import { VOICE_CALL_DUPLEX_FEATURE, VOICE_CALL_TEAM_FEATURE } from '../../shared/voice'
import { Conversation } from './Conversation'
import { AssistantContext } from './context'
import { createAssistantStore, type AssistantStore } from './store'
import { seedGroup } from './teamFixture.test-util'
import { resetBotTeamsCache } from './teams'
import { resetToasts } from './toasts'
import { UiProvider } from './ui'

const TEAM_ID = 'desk'
const TEAM_KEY = teamSessionKey('lead', TEAM_ID)
const LEAD_SEAT = seatSessionKey('lead', TEAM_ID)
const ADA_SEAT = seatSessionKey('ada', TEAM_ID)
const LOCAL_KEY = teamSessionKey('lead', 'local')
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

const RECAP: VoiceCallRecap = {
  callId: 'call-team-1',
  startedAt: Date.parse('2027-01-02T09:00:00.000Z'),
  endedAt: Date.parse('2027-01-02T09:00:18.000Z'),
  durationSeconds: 18,
  durationMs: 18_000,
  transcript: [
    {
      role: 'user',
      text: 'What is on the launch checklist?',
      at: Date.parse('2027-01-02T09:00:00.000Z'),
    },
    {
      role: 'assistant',
      text: 'The launch note is drafted.',
      at: Date.parse('2027-01-02T09:00:04.000Z'),
    },
  ],
}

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

function userMessage(id: string, text: string, timestamp = 900): Message {
  return {
    id,
    role: 'user',
    text,
    timestamp,
    attachments: [],
    error: false,
    tool: null,
  }
}

function recapMessage(): Message {
  return {
    id: 'team-recap-1',
    role: 'assistant',
    text: '',
    timestamp: Date.parse('2027-01-02T09:00:20.000Z'),
    attachments: [],
    error: false,
    tool: null,
    voiceCall: RECAP,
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

function connectedTo(features: readonly string[] | undefined) {
  const get = vi.fn(async () => ({
    reach: { kind: 'address', url: 'http://test-box.example.com:8787' },
    status: { kind: 'connected' as const, ...(features === undefined ? {} : { features }) },
  }))
  const voice = {
    status: vi.fn(async () => ({ ok: false as const, code: 'offline' as const, error: 'unused' })),
    open: vi.fn(async () => ({ ok: false as const, code: 'offline' as const, error: 'unused' })),
    push: vi.fn(async () => ({ ok: false as const, code: 'offline' as const, error: 'unused' })),
    close: vi.fn(async () => ({ ok: false as const, code: 'offline' as const, error: 'unused' })),
    cancel: vi.fn(async () => ({ ok: false as const, code: 'offline' as const, error: 'unused' })),
    microphone: vi.fn(async () => false),
    ttsOpen: vi.fn(async () => ({ ok: false as const, code: 'offline' as const, error: 'unused' })),
    ttsRead: vi.fn(async () => ({ ok: false as const, code: 'offline' as const, error: 'unused' })),
    ttsCancel: vi.fn(async () => ({
      ok: false as const,
      code: 'offline' as const,
      error: 'unused',
    })),
    setExternal: vi.fn(async () => ({
      ok: false as const,
      code: 'offline' as const,
      error: 'unused',
    })),
    install: vi.fn(async () => ({ ok: false as const, code: 'offline' as const, error: 'unused' })),
    setVoice: vi.fn(async () => ({
      ok: false as const,
      code: 'offline' as const,
      error: 'unused',
    })),
  }
  Object.defineProperty(window, 'classify', {
    value: {
      connection: {
        classifyServer: {
          get,
          onChange: () => () => undefined,
        },
      },
      voice,
      voiceCall: {
        duplexStatus: vi.fn(async () => ({
          ok: true as const,
          value: { available: true, reason: null, message: null },
        })),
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

async function openTeamView(
  histories: Record<string, Message[]>,
  options: { runs?: []; cancelTeamPlan?: (post: string) => Promise<TeamResult> } = {},
) {
  const index: AssistantIndex = {
    agents: [bot('lead', 'Lead', true), bot('ada', 'Ada')],
    sessions: [sessionSeed(TEAM_KEY, 'lead', TEAM.name), sessionSeed(LOCAL_KEY, 'lead', 'Local')],
    routines: [],
    serverPaired: true,
    server: { kind: 'connected' },
    serverTeams: [TEAM],
  }
  const listeners = new Set<(event: AssistantPush) => void>()
  const api: AssistantApi = {
    snapshot: vi.fn(async () => ({ index, runs: [], subagents: [] })),
    openSession: vi.fn(async (key: string | null) => (key ? (histories[key] ?? []) : [])),
    readSession: vi.fn(async (key: string) => ({ messages: histories[key] ?? [], hasMore: false })),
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
    cancelTeamPlan: options.cancelTeamPlan ?? vi.fn(async () => ({ ok: true as const })),
    subscribe: vi.fn((listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }),
  }
  const store = createAssistantStore(api)
  const stop = store.start()
  await waitFor(() => expect(store.getState().synced).toBe(true))
  store.dispatch({
    type: 'select-group',
    groupId: TEAM.id,
    coordinatorId: TEAM.coordinatorId,
    sessionKey: TEAM_KEY,
  })
  await waitFor(() => expect(store.getState().transcripts[TEAM_KEY]?.status).toBe('ready'))
  return { store, stop }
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

afterEach(() => {
  cleanup()
  resetBotTeamsCache()
  resetToasts()
  setCurrentLanguage('en')
  window.history.replaceState({}, '', '/')
  vi.restoreAllMocks()
  window.localStorage.clear()
  Reflect.deleteProperty(window, 'classify')
})

describe('team calls in Conversation', () => {
  it('shows the composer call control in a server team chat when the server supports team calls', async () => {
    connectedTo([VOICE_CALL_TEAM_FEATURE, VOICE_CALL_DUPLEX_FEATURE])
    const h = await openTeamView({ [TEAM_KEY]: [userMessage('u-1', 'Start the launch call')] })
    try {
      renderConversation(h.store)
      await screen.findByRole('log', { name: 'Conversation' })
      expect(await screen.findByRole('button', { name: 'Start call' })).toBeTruthy()
      expect(await screen.findByRole('button', { name: 'Call options' })).toBeTruthy()
    } finally {
      h.stop()
    }
  })

  it('hides the call control for an old server, a local team, and a fake unsupported server', async () => {
    connectedTo([VOICE_CALL_DUPLEX_FEATURE])
    const old = await openTeamView({ [TEAM_KEY]: [userMessage('u-1', 'No team calls yet')] })
    try {
      renderConversation(old.store)
      await screen.findByRole('log', { name: 'Conversation' })
      await act(async () => {
        await Promise.resolve()
      })
      expect(screen.queryByRole('button', { name: 'Start call' })).toBeNull()
      expect(screen.queryByText(/voice calls support direct chats only/i)).toBeNull()
    } finally {
      old.stop()
      cleanup()
    }

    connectedTo([VOICE_CALL_TEAM_FEATURE])
    const local = seedGroup({ name: 'Local', coordinatorId: 'lead', memberIds: ['lead', 'ada'] })
    expect(local?.sessionKey).toBe(LOCAL_KEY)
    const localView = await openTeamView({
      [TEAM_KEY]: [userMessage('u-1', 'Team')],
      [LOCAL_KEY]: [userMessage('u-2', 'Local team message')],
    })
    try {
      act(() => {
        localView.store.dispatch({
          type: 'select-group',
          groupId: 'local',
          coordinatorId: 'lead',
          sessionKey: LOCAL_KEY,
        })
      })
      await waitFor(() =>
        expect(localView.store.getState().transcripts[LOCAL_KEY]?.status).toBe('ready'),
      )
      renderConversation(localView.store)
      await screen.findByText('Local team message')
      await act(async () => {
        await Promise.resolve()
      })
      expect(screen.queryByRole('button', { name: 'Start call' })).toBeNull()
    } finally {
      localView.stop()
      cleanup()
    }

    window.history.replaceState({}, '', '/?fake=1&fakeVoiceCallTeam=unsupported')
    const fake = await openTeamView({ [TEAM_KEY]: [userMessage('u-1', 'Fake old server')] })
    try {
      renderConversation(fake.store)
      await screen.findByRole('log', { name: 'Conversation' })
      await act(async () => {
        await Promise.resolve()
      })
      expect(screen.queryByRole('button', { name: 'Start call' })).toBeNull()
    } finally {
      fake.stop()
    }
  })

  it('renders the team recap card and transcript with the leader and team context', async () => {
    connectedTo([VOICE_CALL_TEAM_FEATURE])
    const h = await openTeamView({
      [TEAM_KEY]: [userMessage('u-1', 'Call the leader'), recapMessage()],
    })
    try {
      renderConversation(h.store)
      const recap = await waitFor(() => {
        const element = document.querySelector('.voice-recap') as HTMLElement | null
        if (!element) throw new Error('recap not rendered')
        return element
      })
      expect(within(recap).getByText('recap of our 0:18 voice call')).toBeTruthy()
      expect(within(recap).getByText('Call with Lead in Desk')).toBeTruthy()
      fireEvent.click(within(recap).getByRole('button', { name: 'View transcript' }))
      const dialog = screen.getByRole('dialog', { name: 'Voice call transcript' })
      expect(within(dialog).getByText('Lead')).toBeTruthy()
      expect(within(dialog).getByText('What is on the launch checklist?')).toBeTruthy()
      expect(within(dialog).getByText('The launch note is drafted.')).toBeTruthy()
    } finally {
      h.stop()
    }
  })
})
