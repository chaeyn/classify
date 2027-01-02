// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AssistantApi,
  AssistantIndex,
  ChoiceCard,
  Message,
  ReactResult,
} from '../../shared/assistant'
import { AssistantApp } from './AssistantPanel'

const MAIN = 'agent:chief:main'
const now = Date.now()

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
      key: MAIN,
      agentId: 'chief',
      title: 'Plans',
      preview: '',
      updatedAt: now,
      unread: false,
      unreadCount: 0,
      readThrough: null,
      running: false,
      briefing: false,
    },
  ],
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

const options: ChoiceCard['options'] = [
  { key: 'A', label: 'Merge' },
  { key: 'B', label: 'Wait', description: 'until CI is green' },
  { key: 'C', label: 'Close' },
]

const card = (answer: ChoiceCard['answer']): ChoiceCard => ({
  question: 'Pick one',
  options,
  answer,
})

let history: Message[] = []

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  history = [
    message('m1', 'user', 'Plan my week', 30),
    message('c1', 'assistant', 'Pick one\n\nA. Merge\nB. Wait\nC. Close', 29, {
      choice: card(null),
    }),
  ]
})

afterEach(cleanup)

function stubApi(
  react: (input: unknown) => Promise<ReactResult> = async () => ({ ok: true, reactions: [] }),
) {
  return {
    snapshot: vi.fn(async () => ({ index, runs: [], subagents: [] })),
    openSession: vi.fn(async () => history),
    readSession: vi.fn(async () => []),
    send: vi.fn(async () => ({ ok: true as const, runId: 'run-2' })),
    abort: vi.fn(async () => undefined),
    react: vi.fn(react),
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

async function renderPanel(api = stubApi()) {
  render(
    <AssistantApp
      api={api}
      platform="linux"
      versions={null}
      hasApprovals={false}
      connection={null}
    />,
  )
  const log = await screen.findByRole('log', { name: 'Conversation' })
  const cardEl = await within(log).findByRole('article', { name: 'Pick one' })
  const composer = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Chief' })
  return { api, cardEl, composer }
}

describe('choice card', () => {
  it('shows one row per option with its key and sends the picked label once', async () => {
    const { api, cardEl } = await renderPanel()
    const rows = within(cardEl).getAllByRole('button')
    expect(rows.map((row) => row.textContent)).toEqual([
      'AMerge',
      'BWaituntil CI is green',
      'CClose',
    ])
    await act(async () => {
      fireEvent.click(rows[1] as HTMLElement)
      fireEvent.click(rows[1] as HTMLElement)
    })
    expect(api.send).toHaveBeenCalledTimes(1)
    expect(api.send).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Wait', replyToId: 'c1' }),
    )
    for (const row of within(cardEl).getAllByRole('button'))
      expect((row as HTMLButtonElement).disabled).toBe(true)
    const picked = within(cardEl).getByRole('button', { name: /Wait/ })
    expect(picked.getAttribute('aria-pressed')).toBe('true')
  })

  it('never answers from the composer after Reply starts a reply', async () => {
    history = [
      message('m1', 'user', 'Plan my week', 30),
      message('a1', 'assistant', 'Which pull request first?', 29),
      message('c1', 'assistant', 'Pick one\n\nA. Merge\nB. Wait\nC. Close', 28, {
        choice: card(null),
      }),
    ]
    const { api, composer } = await renderPanel()
    const log = screen.getByRole('log', { name: 'Conversation' })
    const earlier = within(log).getByText('Which pull request first?').closest('article')
    if (!earlier) throw new Error('expected the earlier message')
    fireEvent.pointerEnter(earlier)
    fireEvent.click(within(earlier).getByRole('button', { name: 'Reply (R)' }))
    expect(screen.getByRole('status', { name: 'Replying to Chief' })).toBeTruthy()
    expect(document.activeElement).toBe(composer)
    await act(async () => {
      fireEvent.keyDown(composer, { key: 'c' })
    })
    expect(api.send).not.toHaveBeenCalled()
  })

  it('answers with a key only from an empty composer', async () => {
    const { api, composer } = await renderPanel()
    fireEvent.change(composer, { target: { value: 'c' } })
    fireEvent.keyDown(composer, { key: 'c' })
    expect(api.send).not.toHaveBeenCalled()
    fireEvent.change(composer, { target: { value: '' } })
    await act(async () => {
      fireEvent.keyDown(composer, { key: 'c' })
    })
    expect(api.send).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Close', replyToId: 'c1' }),
    )
  })

  it.each([
    ['older', 'c1', 'c2'],
    ['newer', 'c2', 'c1'],
  ])(
    'keeps the other open card answerable after the %s one is picked',
    async (_name, first, second) => {
      history = [
        message('m1', 'user', 'Plan my week', 30),
        message('c1', 'assistant', 'Pick one', 29, { choice: card(null) }),
        message('c2', 'assistant', 'Pick another', 28, {
          choice: { ...card(null), question: 'Pick another' },
        }),
      ]
      const { api } = await renderPanel()
      const log = screen.getByRole('log', { name: 'Conversation' })
      const cards = new Map([
        ['c1', within(log).getByRole('article', { name: 'Pick one' })],
        ['c2', within(log).getByRole('article', { name: 'Pick another' })],
      ])
      const rowOf = (id: string, label: RegExp) =>
        within(cards.get(id) as HTMLElement).getByRole('button', { name: label })
      await act(async () => {
        fireEvent.click(rowOf(first, /Merge/))
      })
      expect((rowOf(second, /Close/) as HTMLButtonElement).disabled).toBe(false)
      await act(async () => {
        fireEvent.click(rowOf(second, /Close/))
      })
      expect(api.send).toHaveBeenCalledTimes(2)
      expect(api.send).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ text: 'Merge', replyToId: first }),
      )
      expect(api.send).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ text: 'Close', replyToId: second }),
      )
    },
  )

  it('shows a card answered in chat as locked with no row chosen', async () => {
    history = [
      message('m1', 'user', 'Plan my week', 30),
      message('c1', 'assistant', 'Pick one', 29, { choice: card({ by: 'text' }) }),
      message('m2', 'user', 'Do both', 28),
    ]
    const { cardEl } = await renderPanel()
    expect(within(cardEl).queryByText('Answered in chat')).not.toBeNull()
    for (const row of within(cardEl).getAllByRole('button')) {
      expect((row as HTMLButtonElement).disabled).toBe(true)
      expect(row.getAttribute('aria-pressed')).toBe('false')
    }
  })
})
