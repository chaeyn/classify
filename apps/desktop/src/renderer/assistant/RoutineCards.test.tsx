// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssistantApi, AssistantIndex, Message, Session } from '../../shared/assistant'
import { AssistantApp } from './AssistantPanel'

const MAIN = 'agent:jarvis:main'
const ROUTINE = 'agent:jarvis:cron:evening'
const now = Date.now()

const session = (key: string, extra: Partial<Session> = {}): Session => ({
  key,
  agentId: 'jarvis',
  title: key,
  preview: '',
  updatedAt: now,
  unread: false,
  unreadCount: 0,
  readThrough: null,
  running: false,
  briefing: false,
  ...extra,
})

const index: AssistantIndex = {
  server: { kind: 'connected' },
  agents: [
    {
      id: 'jarvis',
      name: 'Chief of Staff',
      emoji: null,
      title: null,
      isDefault: true,
      status: 'idle',
      unread: 0,
      activity: null,
    },
  ],
  sessions: [session(MAIN), session(ROUTINE, { briefing: true, unread: true, unreadCount: 1 })],
  routines: [],
}

const message = (
  id: string,
  role: Message['role'],
  text: string,
  minutesAgo: number,
  extra: Partial<Message> = {},
): Message => ({
  id,
  role,
  text,
  timestamp: now - minutesAgo * 60_000,
  attachments: [],
  error: false,
  tool: null,
  ...extra,
})

const cron = (id: string, job: string, minutesAgo: number): Message =>
  message(id, 'user', `[cron:${job} ${job}] run`, minutesAgo, {
    provenance: { kind: 'internal_system', sourceTool: 'cron', jobId: job },
    display: false,
  })

const transcripts: Record<string, Message[]> = {
  [MAIN]: [message('m1', 'user', 'Plan my week', 30), message('m2', 'user', 'Thanks', 5)],
  [ROUTINE]: [
    cron('b1', 'brief-evening', 20),
    message('b2', 'assistant', 'Evening briefing: two new mails', 19),
    cron('b3', 'brief-alerts', 10),
    message('b4', 'assistant', 'NO_REPLY', 9),
  ],
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(cleanup)

function stubApi(
  snapshot: AssistantIndex = index,
  history: Record<string, Message[]> = transcripts,
) {
  return {
    snapshot: vi.fn(async () => ({ index: snapshot, runs: [], subagents: [] })),
    openSession: vi.fn(async (key: string) => history[key] ?? []),
    readSession: vi.fn(async (key: string) => history[key] ?? []),
    send: vi.fn(async () => ({ ok: true as const, runId: 'run-2' })),
    abort: vi.fn(async () => undefined),
    react: vi.fn(async () => ({ ok: true as const, reactions: [] })),
    listReactions: vi.fn(async () => ({})),
    setRoutineEnabled: vi.fn(async () => ({ ok: true as const })),
    updateRoutineSchedule: vi.fn(async () => ({ ok: true as const })),
    runRoutine: vi.fn(async () => ({ ok: true as const })),
    deleteAgent: vi.fn(async () => ({ ok: false as const, error: 'unavailable' })),
    openRoutineSession: vi.fn(async () => ({ ok: false as const, error: 'No session yet' })),
    controls: vi.fn(() => new Promise<never>(() => undefined)),
    patchSession: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
    subscribe: vi.fn(() => () => undefined),
  } satisfies AssistantApi
}

function renderApp(api = stubApi()) {
  render(
    <AssistantApp
      api={api}
      platform="linux"
      versions={null}
      hasApprovals={false}
      connection={null}
    />,
  )
}

describe('Routine cards in the bot conversation', () => {
  it('shows a routine run as a card in the main chat in time order, and a quiet run not at all', async () => {
    renderApp()
    const chat = await screen.findByRole('log', { name: 'Conversation' })
    await within(chat).findByText(/Evening briefing/)

    const order = [...chat.querySelectorAll('[data-message-id]')].map((node) =>
      node.getAttribute('data-message-id'),
    )
    expect(order).toEqual(['m1', 'b2', 'm2'])
    expect(within(chat).getByRole('article', { name: /brief-evening/ })).toBeTruthy()

    expect(within(chat).queryByText('NO_REPLY')).toBeNull()
    expect(within(chat).queryByText('Nothing new')).toBeNull()
    expect(within(chat).queryByText(/brief-alerts/)).toBeNull()

    expect(within(chat).queryByRole('button', { name: 'Ask about this' })).toBeNull()
    expect(screen.getByRole('textbox', { name: 'Message Chief of Staff' })).toBeTruthy()
  })

  it('has no Briefings tab', async () => {
    renderApp()
    await screen.findByRole('log', { name: 'Conversation' })
    expect(screen.queryByRole('button', { name: /Briefings/ })).toBeNull()
    expect(screen.queryByRole('log', { name: 'Routines only' })).toBeNull()
  })

  it('counts an unread routine card on its bot, and not while that bot main chat is open', async () => {
    const twoBots: AssistantIndex = {
      ...index,
      agents: index.agents.flatMap((jarvis) => [
        { ...jarvis, isDefault: false },
        { ...jarvis, id: 'other', name: 'Other', isDefault: true },
      ]),
      sessions: [
        session('agent:other:main', { agentId: 'other' }),
        session(MAIN),
        session(ROUTINE, { briefing: true, unread: true, unreadCount: 1 }),
      ],
    }
    renderApp(stubApi(twoBots))
    const badge = await screen.findByLabelText('1 unread')
    const row = badge.closest('button')
    if (!row) throw new Error('unread badge sits outside a bot row')
    fireEvent.click(row)
    const chat = await screen.findByRole('log', { name: 'Conversation' })
    await within(chat).findByText(/Evening briefing/)
    expect(screen.queryByLabelText('1 unread')).toBeNull()
  })
})
