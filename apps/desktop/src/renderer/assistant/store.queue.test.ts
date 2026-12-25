// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  Agent,
  AssistantApi,
  AssistantIndex,
  AssistantPush,
  Message,
  Run,
  SendInput,
  SendResult,
} from '../../shared/assistant'
import { SERVER_TEAM, teamSessionKey } from '../../shared/teams'
import { createFakeAssistant } from './fake'
import { createAssistantStore, selectQueue, selectTimeline, selectWorking } from './store'

const KEY = 'agent:research:battery'

afterEach(() => {
  vi.useRealTimers()
  window.localStorage.clear()
})

async function opened() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const api = createFakeAssistant()
  const send = vi.spyOn(api, 'send')
  const store = createAssistantStore(api)
  store.start()
  await vi.waitFor(() => expect(store.getState().synced).toBe(true))
  store.dispatch({ type: 'select-session', sessionKey: KEY })
  await vi.waitFor(() => expect(store.getState().transcripts[KEY]?.status).toBe('ready'))
  return { store, send }
}

const userTexts = (store: ReturnType<typeof createAssistantStore>) =>
  selectTimeline(store.getState(), Date.now()).flatMap((item) =>
    'message' in item && item.message.role === 'user' ? [item.message.text] : [],
  )

describe('server-owned message queue', () => {
  it('queues behind a turn this desktop did not start and Send now interrupts it', async () => {
    const { store, send } = await opened()
    expect(selectWorking(store.getState(), KEY)).toBe(true)
    const running = Object.values(store.getState().runs).find(
      (run) => run.sessionKey === KEY && run.state === 'running',
    )
    expect(running).toBeDefined()

    await store.send('Stop and do this', [], KEY)
    expect(send).toHaveBeenCalledOnce()
    const [queued] = selectQueue(store.getState(), KEY)
    expect(queued?.text).toBe('Stop and do this')
    expect(userTexts(store)).not.toContain('Stop and do this')

    await store.queue(KEY, { kind: 'send-now', turnId: queued?.turnId ?? '' })
    expect(selectQueue(store.getState(), KEY)).toEqual([])
    expect(store.getState().runs[running?.runId ?? '']?.state).toBe('aborted')
    await vi.advanceTimersByTimeAsync(2000)
    const next = Object.values(store.getState().runs).find(
      (run) => run.sessionKey === KEY && run.runId !== running?.runId,
    )
    expect(next?.state).toBe('running')
    expect(userTexts(store)).toContain('Stop and do this')
  })

  it('reports delivery for a queued send through onDelivery', async () => {
    const { store } = await opened()
    const onDelivery = vi.fn()
    await store.send('Queued from Home', [], KEY, { onDelivery })
    expect(onDelivery).toHaveBeenCalledOnce()
    expect(onDelivery).toHaveBeenCalledWith({ state: 'delivered' })
  })

  it('keeps a post another member already has in the thread while its delivery waits', async () => {
    const { store } = await opened()
    const transcript = store.getState().transcripts[KEY]
    const post =
      transcript?.status === 'ready'
        ? transcript.messages.find((message) => message.role === 'user')
        : undefined
    if (!post) throw new Error('no user message')
    const item = { turnId: 'turn-waiting', messageId: post.id, text: post.text }

    store.dispatch({ type: 'queue', sessionKey: KEY, items: [{ ...item, waitingFor: 'chief' }] })
    expect(userTexts(store)).toContain(post.text)

    store.dispatch({ type: 'queue', sessionKey: KEY, items: [item] })
    expect(userTexts(store)).not.toContain(post.text)
  })

  it('puts the strip back when the server refuses a change', async () => {
    const { store } = await opened()
    await store.send('Later', [], KEY)
    const before = selectQueue(store.getState(), KEY)
    await store.queue(KEY, { kind: 'remove', turnId: 'not-a-queued-turn' })
    expect(selectQueue(store.getState(), KEY)).toEqual(before)
  })

  it('discards and retries a failed queued send locally', async () => {
    const { store, send } = await opened()

    send.mockResolvedValueOnce({ ok: false, error: 'offline' } as never)
    await store.send('Later note', [], KEY)
    const failed = store.getState().outbox[KEY]?.[0]
    expect(failed?.delivery).toEqual({ state: 'failed', error: 'offline', retryable: true })
    expect(selectQueue(store.getState(), KEY)).toEqual([])
    store.discardFailed(KEY, failed?.message.id ?? '')
    expect(store.getState().outbox[KEY] ?? []).toEqual([])
    expect(userTexts(store)).not.toContain('Later note')

    send.mockResolvedValueOnce({ ok: false, error: 'offline' } as never)
    await store.send('Retry me', [], KEY)
    const retryEntry = store.getState().outbox[KEY]?.[0]
    const clientKey = retryEntry?.clientKey ?? ''
    send.mockResolvedValueOnce({ ok: true, runId: 'run-queued' } as never)
    await store.resend(KEY, retryEntry?.message.id ?? '')
    const inputs = send.mock.calls.map(([input]) => input)
    expect(inputs.at(-1)?.text).toBe('Retry me')
    expect(inputs.at(-1)?.clientKey).toBe(clientKey)
    expect(store.getState().outbox[KEY] ?? []).toEqual([])
  })
})

const TEAM = 'conv-team'
const TEAM_KEY = teamSessionKey('maru-pm', TEAM)
const APP_SEAT = 'agent:maru-app:seat-conv-team'

function queueAgent(id: string, name: string): Agent {
  return {
    id,
    name,
    emoji: null,
    title: null,
    isDefault: false,
    status: 'working',
    unread: 0,
    activity: null,
  }
}

function queueMessage(id: string, text: string, at = 900): Message {
  return { id, role: 'user', text, timestamp: at, attachments: [], error: false, tool: null }
}

function queueRun(runId: string, sessionKey: string, agentId: string): Run {
  return {
    runId,
    sessionKey,
    agentId,
    state: 'running',
    startedAt: 1_000,
    endedAt: null,
    draft: '',
    progress: null,
    steps: [],
    error: null,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

async function openedTeam() {
  const index: AssistantIndex = {
    agents: [queueAgent('maru-pm', 'Classify PM'), queueAgent('maru-app', 'Classify App')],
    sessions: [
      {
        key: TEAM_KEY,
        agentId: 'maru-pm',
        title: 'Maru Team',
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
    serverPaired: true,
    server: { kind: 'connected' },
    serverTeams: [
      {
        id: TEAM,
        name: 'Maru Team',
        coordinatorId: 'maru-pm',
        memberIds: ['maru-pm', 'maru-app'],
        sessionKey: TEAM_KEY,
        createdAt: 1,
        updatedAt: 1,
        backend: SERVER_TEAM,
        seatKeys: { 'maru-pm': 'agent:maru-pm:seat-conv-team', 'maru-app': APP_SEAT },
      },
    ],
  }
  const listeners = new Set<(event: AssistantPush) => void>()
  let sent: SendInput | null = null
  let reply = deferred<SendResult>()
  const api: AssistantApi = {
    snapshot: vi.fn(async () => ({
      index,
      runs: [queueRun('leader-turn', TEAM_KEY, 'maru-pm')],
      subagents: [],
    })),
    openSession: vi.fn(async () => [queueMessage('m1', 'Earlier message')]),
    readSession: vi.fn(async () => ({
      messages: [queueMessage('m1', 'Earlier message')],
      hasMore: false,
    })),
    send: vi.fn((input: SendInput) => {
      sent = input
      reply = deferred<SendResult>()
      return reply.promise
    }),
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
  store.dispatch({ type: 'select-session', sessionKey: TEAM_KEY })
  await vi.waitFor(() => expect(store.getState().transcripts[TEAM_KEY]?.status).toBe('ready'))
  const answer = (runId = 'member-turn') => reply.resolve({ ok: true, runId })
  const sentKey = () => sent?.clientKey ?? ''
  return { store, push, sentKey, answer, stop }
}

describe('team post routed to another member', () => {
  it('leaves no queued row once the server reports the post and after the routed member answers', async () => {
    const h = await openedTeam()
    try {
      const sending = h.store.send('@Classify App hello', [], TEAM_KEY)
      await vi.waitFor(() => expect(h.sentKey()).not.toBe(''))
      const clientKey = h.sentKey()
      expect(selectQueue(h.store.getState(), TEAM_KEY)).toHaveLength(1)

      h.push({
        type: 'message',
        sessionKey: TEAM_KEY,
        message: {
          ...queueMessage(clientKey, '@Classify App hello', 2_000),
          team: { conversation: TEAM, post: clientKey, turn: null },
          teamRoute: {
            backend: 'jev',
            roles: [{ bot: 'maru-app', role: 'answer' }],
            done: [],
          },
        },
      })
      expect(selectQueue(h.store.getState(), TEAM_KEY)).toEqual([])
      expect(userTexts(h.store)).toContain('@Classify App hello')

      h.answer()
      await sending
      expect(selectQueue(h.store.getState(), TEAM_KEY)).toEqual([])
      h.push({ type: 'run', run: queueRun('member-turn', APP_SEAT, 'maru-app') })
      expect(selectQueue(h.store.getState(), TEAM_KEY)).toEqual([])
      h.push({
        type: 'run',
        run: { ...queueRun('member-turn', APP_SEAT, 'maru-app'), state: 'done', endedAt: 3_000 },
      })
      h.push({
        type: 'message',
        sessionKey: TEAM_KEY,
        message: {
          ...queueMessage(clientKey, '@Classify App hello', 2_000),
          team: { conversation: TEAM, post: clientKey, turn: null },
          teamRoute: {
            backend: 'jev',
            roles: [{ bot: 'maru-app', role: 'answer' }],
            done: ['maru-app'],
          },
        },
      })
      h.push({
        type: 'run',
        run: { ...queueRun('leader-turn', TEAM_KEY, 'maru-pm'), state: 'done', endedAt: 3_500 },
      })
      expect(selectQueue(h.store.getState(), TEAM_KEY)).toEqual([])
    } finally {
      h.stop()
    }
  })

  it('keeps a team post the leader answers in the team until its queued turn confirms it', async () => {
    const h = await openedTeam()
    try {
      const sending = h.store.send('@Classify PM hello', [], TEAM_KEY)
      await vi.waitFor(() => expect(h.sentKey()).not.toBe(''))
      const clientKey = h.sentKey()
      h.push({
        type: 'message',
        sessionKey: TEAM_KEY,
        message: {
          ...queueMessage(clientKey, '@Classify PM hello', 2_000),
          teamRoute: {
            backend: 'jev',
            roles: [{ bot: 'maru-pm', role: 'answer' }],
            done: [],
          },
        },
      })
      expect(selectQueue(h.store.getState(), TEAM_KEY)).toHaveLength(1)
      h.push({
        type: 'queue',
        sessionKey: TEAM_KEY,
        items: [{ turnId: 'leader-answer', messageId: clientKey, text: '@Classify PM hello' }],
      })
      expect(selectQueue(h.store.getState(), TEAM_KEY)).toHaveLength(1)
      h.answer('leader-answer')
      await sending
      expect(selectQueue(h.store.getState(), TEAM_KEY)).toHaveLength(1)
      h.push({ type: 'queue', sessionKey: TEAM_KEY, items: [] })
      expect(selectQueue(h.store.getState(), TEAM_KEY)).toEqual([])
    } finally {
      h.stop()
    }
  })
})
