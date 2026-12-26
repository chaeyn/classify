// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  Agent,
  AssistantApi,
  AssistantIndex,
  AssistantPush,
  Message,
  QueueAction,
  QueueResult,
  Run,
  SendInput,
  SendResult,
} from '../../shared/assistant'
import { setCurrentLanguage } from '../../shared/i18n'
import { TEAM_BOT_RECORD_FEATURE } from '@chaeyn/classify-protocol'
import { SERVER_TEAM, seatSessionKey, teamSessionKey, type ServerTeam } from '../../shared/teams'
import { Conversation } from './Conversation'
import { AssistantContext } from './context'
import { createAssistantStore, type AssistantStore } from './store'
import { resetBotTeamsCache } from './teams'
import { UiProvider } from './ui'

const TEAM_ID = 'desk'
const TEAM_KEY = teamSessionKey('lead', TEAM_ID)
const LEAD_SEAT = seatSessionKey('lead', TEAM_ID)
const ADA_SEAT = seatSessionKey('ada', TEAM_ID)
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

function teamPost(id: string, text: string, timestamp: number): Message {
  return userMessage(id, text, timestamp, {
    team: { conversation: TEAM_ID, post: id, turn: null },
    teamRoute: { backend: 'jev', roles: [{ bot: 'ada', role: 'answer' }], done: [] },
  })
}

function seatPost(
  id: string,
  text: string,
  post: string,
  turn: string,
  timestamp: number,
): Message {
  return userMessage(id, text, timestamp, { team: { conversation: TEAM_ID, post, turn } })
}

function runningTurn(runId: string, sessionKey: string, agentId: string): Run {
  return {
    runId,
    sessionKey,
    agentId,
    state: 'running',
    startedAt: 500,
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

async function openTeam(histories: Record<string, Message[]>, runs: Run[] = []) {
  const index: AssistantIndex = {
    agents: [bot('lead', 'Lead', true), bot('ada', 'Ada')],
    sessions: [
      {
        key: TEAM_KEY,
        agentId: 'lead',
        title: TEAM.name,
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
    serverTeams: [TEAM],
  }
  const listeners = new Set<(event: AssistantPush) => void>()
  const pendingSends: { input: SendInput; reply: ReturnType<typeof deferred<SendResult>> }[] = []
  const send = vi.fn((input: SendInput) => {
    const reply = deferred<SendResult>()
    pendingSends.push({ input, reply })
    return reply.promise
  })
  const queue = vi.fn(async (_sessionKey: string, _action: QueueAction): Promise<QueueResult> => ({
    ok: true,
  }))
  const api: AssistantApi = {
    snapshot: vi.fn(async () => ({ index, runs, subagents: [] })),
    openSession: vi.fn(async (key: string | null) => (key ? (histories[key] ?? []) : [])),
    readSession: vi.fn(async (key: string) => ({
      messages: histories[key] ?? [],
      hasMore: false,
    })),
    send,
    abort: vi.fn(async () => undefined),
    queue,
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
  store.dispatch({
    type: 'select-group',
    groupId: TEAM.id,
    coordinatorId: TEAM.coordinatorId,
    sessionKey: TEAM_KEY,
  })
  await vi.waitFor(() => expect(store.getState().transcripts[TEAM_KEY]?.status).toBe('ready'))
  await vi.waitFor(() => expect(store.getState().transcripts[ADA_SEAT]?.status).toBe('ready'))
  await vi.waitFor(() => expect(store.getState().transcripts[LEAD_SEAT]?.status).toBe('ready'))
  return { store, push, queue, send, pendingSends, stop }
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

function submitComposer(text: string) {
  const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message team' })
  fireEvent.change(input, { target: { value: text } })
  fireEvent.keyDown(input, { key: 'Enter' })
}

afterEach(() => {
  cleanup()
  resetBotTeamsCache()
  setCurrentLanguage('en')
  vi.restoreAllMocks()
  window.localStorage.clear()
})

describe('team queue with a routed seat copy', () => {
  it('hides the seat queue item for a stored team post and keeps controls for the other rows', async () => {
    const postText = 'Check the deploy'
    const h = await openTeam({
      [TEAM_KEY]: [teamPost('p1', postText, 1_000)],
      [ADA_SEAT]: [
        seatPost('s1', postText, 'p1', 'seat-turn-1', 1_002),
        userMessage('s2', 'Internal follow up', 1_004),
        userMessage('s3', 'Second internal follow up', 1_006),
      ],
      [LEAD_SEAT]: [],
    })
    try {
      const items = [
        { turnId: 'seat-turn-1', messageId: 's1', text: postText },
        { turnId: 'seat-turn-2', messageId: 's2', text: 'Internal follow up' },
        { turnId: 'seat-turn-3', messageId: 's3', text: 'Second internal follow up' },
      ]
      act(() => {
        h.push({ type: 'queue', sessionKey: ADA_SEAT, items })
      })
      renderConversation(h.store)

      const log = await screen.findByRole('log', { name: 'Conversation' })
      expect(within(log).getAllByText(postText)).toHaveLength(1)

      const strip = await screen.findByTestId('message-queue')
      expect(within(strip).queryByDisplayValue(postText)).toBeNull()
      expect(within(strip).getByDisplayValue('Internal follow up')).toBeTruthy()
      expect(within(strip).getByDisplayValue('Second internal follow up')).toBeTruthy()
      const rows = () => Array.from(strip.querySelectorAll<HTMLElement>('.message-queue-item'))
      expect(rows()).toHaveLength(2)

      fireEvent.click(
        within(rows()[0] as HTMLElement).getByRole('button', { name: 'Edit queued message 1' }),
      )
      const editor = within(rows()[0] as HTMLElement).getByRole<HTMLTextAreaElement>('textbox', {
        name: 'Edit queued message 1',
      })
      fireEvent.change(editor, { target: { value: 'Edited internal follow up' } })
      fireEvent.keyDown(editor, { key: 'Enter' })
      await waitFor(() =>
        expect(h.queue).toHaveBeenLastCalledWith(ADA_SEAT, {
          kind: 'edit',
          turnId: 'seat-turn-2',
          text: 'Edited internal follow up',
        }),
      )

      act(() => {
        h.push({ type: 'queue', sessionKey: ADA_SEAT, items })
      })
      fireEvent.click(within(rows()[1] as HTMLElement).getByRole('button', { name: 'Move up' }))
      await waitFor(() =>
        expect(h.queue).toHaveBeenLastCalledWith(ADA_SEAT, {
          kind: 'move',
          turnId: 'seat-turn-3',
          index: 0,
        }),
      )

      act(() => {
        h.push({ type: 'queue', sessionKey: ADA_SEAT, items })
      })
      fireEvent.click(
        within(rows()[0] as HTMLElement).getByRole('button', { name: 'Remove from queue' }),
      )
      await waitFor(() =>
        expect(h.queue).toHaveBeenLastCalledWith(ADA_SEAT, {
          kind: 'remove',
          turnId: 'seat-turn-2',
        }),
      )

      act(() => {
        h.push({ type: 'queue', sessionKey: ADA_SEAT, items })
      })
      fireEvent.click(within(rows()[0] as HTMLElement).getByRole('button', { name: 'Send now' }))
      await waitFor(() =>
        expect(h.queue).toHaveBeenLastCalledWith(ADA_SEAT, {
          kind: 'send-now',
          turnId: 'seat-turn-2',
        }),
      )
    } finally {
      h.stop()
    }
  })

  it('keeps a pending local post until it is stored and moves a failed send into the thread', async () => {
    const postText = 'Check the deploy'
    const h = await openTeam(
      {
        [TEAM_KEY]: [teamPost('p1', postText, 1_000)],
        [ADA_SEAT]: [seatPost('s1', postText, 'p1', 'seat-turn-1', 1_002)],
        [LEAD_SEAT]: [],
      },
      [runningTurn('team-run', TEAM_KEY, 'lead')],
    )
    try {
      act(() => {
        h.push({
          type: 'queue',
          sessionKey: ADA_SEAT,
          items: [{ turnId: 'seat-turn-1', messageId: 's1', text: postText }],
        })
      })
      renderConversation(h.store)

      const log = await screen.findByRole('log', { name: 'Conversation' })
      expect(within(log).getAllByText(postText)).toHaveLength(1)
      expect(screen.queryByTestId('message-queue')).toBeNull()

      const pendingText = 'Write the release note'
      submitComposer(pendingText)
      const strip = await screen.findByTestId('message-queue')
      expect(within(strip).getByDisplayValue(pendingText)).toBeTruthy()
      expect(within(strip).queryByDisplayValue(postText)).toBeNull()
      expect(within(log).queryByText(pendingText)).toBeNull()

      await waitFor(() => expect(h.pendingSends).toHaveLength(1))
      const pending = h.pendingSends[0]
      if (!pending) throw new Error('expected pending send')
      await act(async () => {
        pending.reply.resolve({ ok: false, error: 'offline' })
        await pending.reply.promise
      })

      expect(screen.queryByTestId('message-queue')).toBeNull()
      expect(within(log).getByText(pendingText)).toBeTruthy()
      expect(within(log).getByText('Not sent: offline')).toBeTruthy()
      expect(within(log).getAllByText(postText)).toHaveLength(1)
    } finally {
      h.stop()
    }
  })

  it('hides a seat queue row when the reloaded seat transcript leaves its queued message out', async () => {
    const postText = 'Check the deploy'
    const h = await openTeam({
      [TEAM_KEY]: [teamPost('p1', postText, 1_000)],
      [ADA_SEAT]: [],
      [LEAD_SEAT]: [],
    })
    try {
      act(() => {
        h.push({
          type: 'queue',
          sessionKey: ADA_SEAT,
          items: [{ turnId: 'seat-turn-1', messageId: 's1', text: postText }],
        })
      })
      renderConversation(h.store)

      const log = await screen.findByRole('log', { name: 'Conversation' })
      expect(within(log).getAllByText(postText)).toHaveLength(1)
      expect(screen.queryByTestId('message-queue')).toBeNull()
    } finally {
      h.stop()
    }
  })
})

describe('team chat feature gate', () => {
  function connectedTo(features: readonly string[]) {
    const view = {
      reach: { kind: 'address', url: 'http://test-box.example.com:8787' },
      status: { kind: 'connected', features },
    }
    Object.defineProperty(window, 'classify', {
      value: {
        connection: {
          classifyServer: {
            get: async () => view,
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
  }

  it('suppresses a duplicate seat bot message only with team-bot-record', async () => {
    const text = 'Check the deploy.'
    const at = 1_000
    const exchange = { id: 'ex-1', bots: ['ada', 'lead'] as const }
    const mirror = userMessage('mirror', text, at, {
      senderName: 'Ada',
      senderId: 'ada',
      from: 'ada',
      to: 'lead',
      createdAt: new Date(at).toISOString(),
      exchange,
      provenance: {
        kind: 'inter_session',
        sourceTool: 'bot.message',
        sourceSessionKey: 'agent:ada:main',
      },
    })
    const seat: Message = {
      ...userMessage('seat', '', at),
      role: 'assistant',
      text,
      senderName: 'Ada',
      from: 'ada',
      to: 'lead',
      createdAt: new Date(at).toISOString(),
      exchange,
    }
    const h = await openTeam({ [TEAM_KEY]: [mirror], [ADA_SEAT]: [seat], [LEAD_SEAT]: [] })
    const ids = (log: HTMLElement) =>
      Array.from(log.querySelectorAll<HTMLElement>('.message[data-message-id]'), (node) => ({
        id: node.dataset.messageId,
        text: node.textContent,
      }))
    try {
      connectedTo([])
      const older = renderConversation(h.store)
      const olderLog = await screen.findByRole('log', { name: 'Conversation' })
      await waitFor(() => expect(ids(olderLog).map((row) => row.id)).toEqual(['seat']))
      expect(ids(olderLog)[0]?.text).toContain(text)
      older.unmount()

      connectedTo([TEAM_BOT_RECORD_FEATURE])
      renderConversation(h.store)
      const newerLog = await screen.findByRole('log', { name: 'Conversation' })
      await waitFor(() => expect(ids(newerLog).map((row) => row.id)).toEqual(['mirror']))
      expect(ids(newerLog)[0]?.text).toContain(text)
    } finally {
      Reflect.deleteProperty(window, 'classify')
    }
  })
})
