// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  Agent,
  AssistantApi,
  AssistantIndex,
  AssistantPush,
  Message,
  SendInput,
} from '../../shared/assistant'
import { SERVER_TEAM, seatSessionKey, teamSessionKey, type ServerTeam } from '../../shared/teams'
import { followServerTeams, getBotTeam, loadBotTeams, resetBotTeamsCache } from './teams'
import { seedGroup } from './teamFixture.test-util'
import { createAssistantStore, selectTimeline, type AssistantState } from './store'

const TEAM_KEY = teamSessionKey('lead', 'desk')

const bot = (id: string): Agent => ({
  id,
  name: id[0]?.toUpperCase() + id.slice(1),
  emoji: null,
  title: null,
  isDefault: false,
  status: 'idle',
  unread: 0,
  activity: null,
})

const row = (id: string, role: Message['role'], text: string, timestamp: number): Message => ({
  id,
  role,
  text,
  timestamp,
  attachments: [],
  error: false,
  tool: null,
})

const team: ServerTeam = {
  id: 'desk',
  name: 'Research desk',
  coordinatorId: 'lead',
  memberIds: ['lead', 'scout', 'writer'],
  sessionKey: TEAM_KEY,
  createdAt: 0,
  updatedAt: 0,
  backend: SERVER_TEAM,
}

const index: AssistantIndex = {
  server: { kind: 'connected' },
  agents: [bot('chief'), bot('lead'), bot('scout'), bot('writer')],
  sessions: [],
  routines: [],
  serverPaired: true,
  serverTeams: [team],
}

function teamApi(histories: Record<string, Message[]>) {
  let push: (event: AssistantPush) => void = () => undefined
  const api = {
    snapshot: vi.fn(async () => ({ index, runs: [], subagents: [] })),
    openSession: vi.fn(async (key: string | null) => (key ? (histories[key] ?? []) : [])),
    readSession: vi.fn(async (key: string) => histories[key] ?? []),
    send: vi.fn(async (_input: SendInput) => ({ ok: true as const, runId: 'turn-1' })),
    abort: vi.fn(async () => undefined),
    controls: vi.fn(() => new Promise<never>(() => undefined)),
    patchSession: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
    react: vi.fn(async () => ({ ok: true as const, reactions: [] })),
    listReactions: vi.fn(async () => ({})),
    setRoutineEnabled: vi.fn(async () => ({ ok: true as const })),
    updateRoutineSchedule: vi.fn(async () => ({ ok: true as const })),
    runRoutine: vi.fn(async () => ({ ok: true as const })),
    deleteAgent: vi.fn(async () => ({ ok: false as const, error: 'unavailable' })),
    createTeam: vi.fn(async () => ({ ok: true as const })),
    updateTeam: vi.fn(async () => ({ ok: true as const })),
    deleteTeam: vi.fn(async () => ({ ok: true as const })),
    openRoutineSession: vi.fn(async () => ({ ok: false as const, error: 'No session yet' })),
    subscribe: vi.fn((listener: (event: AssistantPush) => void) => {
      push = listener
      return () => undefined
    }),
  } satisfies AssistantApi
  return { api, push: (event: AssistantPush) => push(event) }
}

function bubbles(state: AssistantState) {
  return selectTimeline(state, 10_000).flatMap((item) =>
    item.kind === 'bubble'
      ? [[item.message.id, item.speakerAgentId ?? null, item.message.text] as const]
      : [],
  )
}

async function openTeam(histories: Record<string, Message[]>) {
  const { api, push } = teamApi(histories)
  const store = createAssistantStore(api)
  store.start()
  await vi.waitFor(() => expect(getBotTeam('desk')).toEqual(team))
  store.dispatch({
    type: 'select-group',
    groupId: 'desk',
    coordinatorId: 'lead',
    sessionKey: TEAM_KEY,
  })
  return { api, push, store }
}

afterEach(() => {
  resetBotTeamsCache()
  window.localStorage.clear()
})

describe('server team chat', () => {
  it('takes members from the server and shows the leader answer and a named member answer', async () => {
    const { store, api } = await openTeam({
      [TEAM_KEY]: [row('t1', 'user', 'Status?', 100), row('t2', 'assistant', 'All good.', 200)],
      'agent:scout:main': [
        row('s0', 'user', 'A private note', 50),
        row('s1', 'user', '@scout find the logs', 300),
        row('s2', 'assistant', 'Found them.', 400),
      ],
      'agent:writer:main': [],
    })
    await vi.waitFor(() =>
      expect(bubbles(store.getState())).toEqual([
        ['t1', null, 'Status?'],
        ['t2', 'lead', 'All good.'],
        ['s1', null, '@scout find the logs'],
        ['s2', 'scout', 'Found them.'],
      ]),
    )
    expect(api.readSession).toHaveBeenCalledWith('agent:scout:main')
    expect(api.readSession).toHaveBeenCalledWith('agent:writer:main')
  })

  it('sends the user words with no preamble and no local member list', async () => {
    const { store, api } = await openTeam({ [TEAM_KEY]: [] })
    await store.send('@scout check the deploy', [])
    expect(api.send).toHaveBeenCalledTimes(1)
    expect(api.send.mock.calls[0]?.[0]).toEqual({
      sessionKey: TEAM_KEY,
      clientKey: expect.any(String),
      text: '@scout check the deploy',
      attachments: [],
    })
  })

  it('drops the optimistic post once the named member main stores it', async () => {
    const { store, push } = await openTeam({ [TEAM_KEY]: [], 'agent:scout:main': [] })
    await vi.waitFor(() =>
      expect(store.getState().transcripts['agent:scout:main']?.status).toBe('ready'),
    )
    await store.send('@scout check the deploy', [])
    expect(store.getState().outbox[TEAM_KEY]).toHaveLength(1)
    push({
      type: 'message',
      sessionKey: 'agent:scout:main',
      message: row('s1', 'user', '@scout check the deploy', Date.now()),
    })
    expect(store.getState().outbox[TEAM_KEY]).toBeUndefined()
    expect(bubbles(store.getState()).map(([id]) => id)).toEqual(['s1'])
  })

  it('opens a team notice as the team chat, not the leader chat', async () => {
    const { api, push } = teamApi({ [TEAM_KEY]: [row('t1', 'assistant', 'Done.', 100)] })
    const store = createAssistantStore(api)
    store.start()
    await vi.waitFor(() => expect(store.getState().index.serverTeams).toEqual([team]))
    store.dispatch({ type: 'select-agent', agentId: 'scout' })
    push({ type: 'open-session', sessionKey: TEAM_KEY })
    expect(store.getState().view).toMatchObject({
      kind: 'group',
      groupId: 'desk',
      coordinatorId: 'lead',
      session: { key: TEAM_KEY },
    })
    push({ type: 'open-session', sessionKey: 'agent:scout:main' })
    expect(store.getState().view).toMatchObject({
      kind: 'agent',
      agentId: 'scout',
      session: { key: 'agent:scout:main' },
    })
  })

  it('opens a seated team with older history at the loaded team rows, not at an older member reply', async () => {
    const day = 24 * 60 * 60 * 1000
    const now = 10 * day
    const seated: ServerTeam = { ...team, seatKeys: { scout: seatSessionKey('scout', 'desk') } }
    const seatedIndex: AssistantIndex = {
      ...index,
      serverTeams: [seated],
      sessions: [
        {
          key: TEAM_KEY,
          agentId: 'lead',
          title: 'Research desk',
          preview: '',
          updatedAt: now,
          unread: true,
          unreadCount: 3,
          readThrough: null,
          readSeq: 10,
          running: false,
          briefing: false,
        },
      ],
    }
    const seq = (message: Message, at: number): Message => ({ ...message, seq: at })
    const histories: Record<string, { messages: Message[]; hasMore: boolean }> = {
      [TEAM_KEY]: {
        messages: [
          seq(row('t-post', 'user', 'Status?', now - 60_000), 300),
          seq(row('t-reply', 'assistant', 'All good.', now - 50_000), 301),
          seq(row('t-later', 'assistant', 'Shipped.', now), 302),
        ],
        hasMore: true,
      },
      [seatSessionKey('scout', 'desk')]: {
        messages: [
          seq(row('s-old', 'assistant', 'Old design note.', now - 7 * day), 40),
          seq(row('s-new', 'assistant', 'Found them.', now - 40_000), 41),
        ],
        hasMore: false,
      },
    }
    const empty = { messages: [], hasMore: false }
    const store = createAssistantStore({
      ...teamApi({}).api,
      snapshot: async () => ({ index: seatedIndex, runs: [], subagents: [] }),
      openSession: async (key: string | null) => (key ? (histories[key] ?? empty) : empty),
      readSession: async (key: string) => histories[key] ?? empty,
      loadOlder: async () => ({
        messages: [seq(row('t-old', 'assistant', 'Last week.', now - 8 * day), 20)],
        hasMore: false,
      }),
    })
    store.start()
    await vi.waitFor(() => expect(getBotTeam('desk')).toEqual(seated))
    store.dispatch({
      type: 'select-group',
      groupId: 'desk',
      coordinatorId: 'lead',
      sessionKey: TEAM_KEY,
    })

    const order = () =>
      selectTimeline(store.getState(), now).flatMap((item) =>
        item.kind === 'bubble' ? [item.message.id] : item.kind === 'new-divider' ? ['NEW'] : [],
      )
    await vi.waitFor(() => expect(order()).toContain('s-new'))
    expect(order()).toEqual(['t-post', 'NEW', 't-reply', 's-new', 't-later'])

    store.loadOlder(TEAM_KEY)
    await vi.waitFor(() => expect(store.getState().historyPaging[TEAM_KEY]?.older).toBe('start'))
    expect(order()).toEqual(['t-old', 's-old', 't-post', 'NEW', 't-reply', 's-new', 't-later'])
  })

  it('shows a handed-over team once, as the server team with the session key', () => {
    const stored = seedGroup({
      name: 'Ops',
      coordinatorId: 'lead',
      memberIds: ['lead', 'scout'],
    })
    expect(stored).not.toBeNull()
    const sessionKey = stored?.sessionKey ?? ''
    const handed: ServerTeam = {
      id: sessionKey,
      name: 'Ops',
      coordinatorId: 'lead',
      memberIds: ['lead', 'scout'],
      sessionKey: teamSessionKey('lead', sessionKey),
      createdAt: 0,
      updatedAt: 0,
      backend: SERVER_TEAM,
    }
    followServerTeams([handed])
    expect(handed.sessionKey).toBe(sessionKey)
    expect(loadBotTeams()).toEqual([handed])
  })
})

describe('server team mirror rows', () => {
  it('renders a team mirror bot message once with team-bot-record and keeps the seat row without it', async () => {
    const seatKey = seatSessionKey('scout', 'desk')
    const seated: ServerTeam = {
      ...team,
      memberIds: ['lead', 'scout'],
      seatKeys: { scout: seatKey },
    }
    const at = Date.parse('2026-12-01T10:00:00.000Z')
    const stamp = new Date(at).toISOString()
    const exchange = { id: 'ex-1', bots: ['scout', 'lead'] as const }
    const mirror: Message = {
      ...row('mirror', 'user', 'Check the deploy.', at),
      senderName: 'Scout',
      senderId: 'scout',
      from: 'scout',
      to: 'lead',
      createdAt: stamp,
      exchange,
      provenance: {
        kind: 'inter_session',
        sourceTool: 'bot.message',
        sourceSessionKey: 'agent:scout:main',
      },
    }
    const seat: Message = {
      ...row('seat', 'assistant', 'Check the deploy.', at),
      senderName: 'Scout',
      from: 'scout',
      to: 'lead',
      createdAt: stamp,
      exchange,
    }
    const seatedIndex: AssistantIndex = {
      ...index,
      agents: [bot('chief'), bot('lead'), bot('scout')],
      serverTeams: [seated],
    }
    const empty = { messages: [], hasMore: false }
    const history = (key: string) =>
      key === TEAM_KEY
        ? { messages: [mirror], hasMore: false }
        : key === seatKey
          ? { messages: [seat], hasMore: false }
          : empty
    const { api } = teamApi({})
    const store = createAssistantStore({
      ...api,
      snapshot: async () => ({ index: seatedIndex, runs: [], subagents: [] }),
      openSession: async (key: string | null) => (key ? history(key) : empty),
      readSession: async (key: string) => history(key),
    })
    store.start()
    await vi.waitFor(() => expect(getBotTeam('desk')).toEqual(seated))
    store.dispatch({
      type: 'select-group',
      groupId: 'desk',
      coordinatorId: 'lead',
      sessionKey: TEAM_KEY,
    })
    const bubbleIds = (teamBotRecord: boolean) =>
      selectTimeline(store.getState(), 10_000, teamBotRecord).flatMap((item) =>
        item.kind === 'bubble' ? [item.message.id] : [],
      )
    await vi.waitFor(() => expect(store.getState().transcripts[seatKey]?.status).toBe('ready'))
    await vi.waitFor(() => expect(bubbleIds(true)).toEqual(['mirror']))
    expect(bubbleIds(false)).toEqual(['seat'])
  })
})
