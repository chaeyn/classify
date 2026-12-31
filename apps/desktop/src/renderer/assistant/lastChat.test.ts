import { describe, expect, it, vi } from 'vitest'
import type {
  Agent,
  AssistantApi,
  AssistantIndex,
  AssistantPush,
  Session,
} from '../../shared/assistant'
import { LAST_CHAT_KEY, createLastChatStore, lastChatSelect, restoreReadiness } from './lastChat'
import { createAssistantStore } from './store'

const agent = (id: string, isDefault = false): Agent => ({
  id,
  name: id,
  emoji: null,
  title: null,
  isDefault,
  status: 'idle',
  unread: 0,
  activity: null,
})

const session = (key: string, agentId: string): Session => ({
  key,
  agentId,
  title: key,
  preview: '',
  updatedAt: 1,
  unread: false,
  unreadCount: 0,
  readThrough: null,
  running: false,
  briefing: false,
})

function roster(dataId: string | null, agents = ['chief', 'research']): AssistantIndex {
  return {
    agents: agents.map((id, n) => agent(id, n === 0)),
    sessions: agents.map((id) => session(`agent:${id}:main`, id)),
    routines: [],
    serverPaired: true,
    server: { kind: 'connected' },
    ...(dataId ? { serverDataId: dataId } : {}),
  }
}

const connecting: AssistantIndex = {
  agents: [],
  sessions: [],
  routines: [],
  serverPaired: true,
  server: { kind: 'connecting' },
}

function memoryStorage(): Storage {
  const rows = new Map<string, string>()
  return {
    get length() {
      return rows.size
    },
    clear: () => rows.clear(),
    getItem: (key) => rows.get(key) ?? null,
    key: (n) => [...rows.keys()][n] ?? null,
    removeItem: (key) => rows.delete(key),
    setItem: (key, value) => rows.set(key, value),
  }
}

function launch(storage: Storage) {
  let push: (event: AssistantPush) => void = () => undefined
  const api = {
    snapshot: vi.fn(async () => ({ index: connecting, runs: [] })),
    openSession: vi.fn(async (_key: string | null) => []),
    readSession: vi.fn(async () => []),
    send: vi.fn(async () => ({ ok: true as const, runId: 'run' })),
    abort: vi.fn(async () => undefined),
    controls: vi.fn(() => new Promise<never>(() => undefined)),
    patchSession: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
    react: vi.fn(async () => ({ ok: true as const, reactions: [] })),
    listReactions: vi.fn(async () => ({})),
    setRoutineEnabled: vi.fn(async () => ({ ok: true as const })),
    updateRoutineSchedule: vi.fn(async () => ({ ok: true as const })),
    runRoutine: vi.fn(async () => ({ ok: true as const })),
    deleteAgent: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
    openRoutineSession: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
    subscribe: vi.fn((listener: (event: AssistantPush) => void) => {
      push = listener
      return () => undefined
    }),
  } satisfies AssistantApi
  const store = createAssistantStore(api, undefined, createLastChatStore(storage))
  store.start()
  return { api, store, push: (event: AssistantPush) => push(event) }
}

const openKey = (app: ReturnType<typeof launch>) => app.store.getState().view?.session?.key

describe('reopening the last chat', () => {
  it('opens the chat that was open before a restart', () => {
    const storage = memoryStorage()
    const first = launch(storage)
    first.push({ type: 'index', index: roster('data-1') })
    expect(openKey(first)).toBe('agent:chief:main')
    first.store.dispatch({ type: 'select-agent', agentId: 'research' })

    const second = launch(storage)
    second.push({ type: 'index', index: connecting })
    expect(openKey(second)).toBeUndefined()
    second.push({ type: 'index', index: roster('data-1') })
    expect(openKey(second)).toBe('agent:research:main')
    expect(second.api.openSession.mock.calls.map(([key]) => key)).toEqual(['agent:research:main'])
  })

  it('starts with the first regular bot without overriding a saved Designer chat', () => {
    const storage = memoryStorage()
    const index = roster('data-1', ['classify-designer', 'coder'])
    const bots = { ...index, agents: index.agents.map((bot) => ({ ...bot, isDefault: false })) }
    const first = launch(storage)
    first.push({ type: 'index', index: bots })
    expect(openKey(first)).toBe('agent:coder:main')
    first.store.dispatch({ type: 'select-agent', agentId: 'classify-designer' })
    const second = launch(storage)
    second.push({ type: 'index', index: bots })
    expect(openKey(second)).toBe('agent:classify-designer:main')
  })

  it('falls back to the default bot when the saved bot was deleted', () => {
    const storage = memoryStorage()
    const first = launch(storage)
    first.push({ type: 'index', index: roster('data-1') })
    first.store.dispatch({ type: 'select-agent', agentId: 'research' })

    const second = launch(storage)
    second.push({ type: 'index', index: roster('data-1', ['chief']) })
    expect(openKey(second)).toBe('agent:chief:main')
  })

  it('falls back to the default bot on a different server', () => {
    const storage = memoryStorage()
    const first = launch(storage)
    first.push({ type: 'index', index: roster('data-1') })
    first.store.dispatch({ type: 'select-agent', agentId: 'research' })

    const second = launch(storage)
    second.push({ type: 'index', index: roster('data-2') })
    expect(openKey(second)).toBe('agent:chief:main')
    second.store.dispatch({ type: 'select-agent', agentId: 'research' })
    expect(JSON.parse(storage.getItem(LAST_CHAT_KEY) ?? 'null')).toMatchObject({
      dataId: 'data-2',
    })
  })

  it('keeps a chat the person picked before the roster was ready', () => {
    const storage = memoryStorage()
    const first = launch(storage)
    first.push({ type: 'index', index: roster('data-1') })
    first.store.dispatch({ type: 'select-agent', agentId: 'research' })

    const second = launch(storage)
    second.push({ type: 'index', index: { ...roster('data-1'), server: { kind: 'connecting' } } })
    second.store.dispatch({ type: 'select-agent', agentId: 'chief' })
    second.push({ type: 'index', index: roster('data-1') })
    expect(openKey(second)).toBe('agent:chief:main')
  })

  it('keeps the last chat when Home is opened and never restores Home', () => {
    const storage = memoryStorage()
    const first = launch(storage)
    first.push({ type: 'index', index: roster('data-1') })
    first.store.dispatch({ type: 'select-agent', agentId: 'research' })

    const second = launch(storage)
    second.push({ type: 'index', index: roster('data-1') })
    expect(openKey(second)).toBe('agent:research:main')
    second.store.dispatch({ type: 'select-home' })
    expect(second.store.getState().view?.kind).toBe('home')
    expect(JSON.parse(storage.getItem(LAST_CHAT_KEY) ?? 'null')).toMatchObject({
      target: { kind: 'agent', agentId: 'research' },
    })

    const third = launch(storage)
    third.push({ type: 'index', index: roster('data-1') })
    expect(openKey(third)).toBe('agent:research:main')
  })

  it('ignores a saved value that does not parse', () => {
    const storage = memoryStorage()
    storage.setItem(LAST_CHAT_KEY, '{"dataId":3}')
    const app = launch(storage)
    app.push({ type: 'index', index: roster(null) })
    expect(openKey(app)).toBe('agent:chief:main')
  })
})

describe('lastChatSelect', () => {
  const chat = (sessionKey: string) => ({
    dataId: null,
    target: { kind: 'agent' as const, agentId: 'chief', sessionKey },
  })

  it('needs the conversation to still exist', () => {
    expect(lastChatSelect(chat('agent:chief:team:gone'), roster(null), [])).toBeNull()
    const index = roster(null)
    index.sessions.push(session('agent:chief:team:t1', 'chief'))
    expect(lastChatSelect(chat('agent:chief:team:t1'), index, [])).toEqual({
      type: 'select-session',
      sessionKey: 'agent:chief:team:t1',
    })
  })

  it('reopens a group only while it and its coordinator exist', () => {
    const saved = { dataId: null, target: { kind: 'group' as const, groupId: 'desk' } }
    const group = {
      id: 'desk',
      name: 'Desk',
      coordinatorId: 'chief',
      memberIds: ['chief', 'research'],
      sessionKey: 'agent:chief:group:desk',
      createdAt: 1,
      updatedAt: 1,
    }
    expect(lastChatSelect(saved, roster(null), [])).toBeNull()
    expect(lastChatSelect(saved, roster(null), [group])).toEqual({
      type: 'select-group',
      groupId: 'desk',
      coordinatorId: 'chief',
      sessionKey: 'agent:chief:group:desk',
    })
    expect(lastChatSelect(saved, roster(null, ['research']), [group])).toBeNull()
  })
})

describe('restoreReadiness', () => {
  it('waits for the connection and the roster', () => {
    expect(restoreReadiness(connecting)).toBe('wait')
    expect(restoreReadiness({ ...roster(null), agents: [] })).toBe('wait')
    expect(restoreReadiness(roster(null))).toBe('ready')
    expect(restoreReadiness({ agents: [agent('chief')], sessions: [], routines: [] })).toBe('ready')
    expect(
      restoreReadiness({
        ...roster(null),
        server: { kind: 'refused', code: 'revoked', reason: '' },
      }),
    ).toBe('skip')
  })
})
