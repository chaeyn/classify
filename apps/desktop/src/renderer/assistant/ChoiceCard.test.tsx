// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AssistantApi,
  AssistantIndex,
  AssistantPush,
  ChoiceCard,
  Message,
  ReactResult,
} from '../../shared/assistant'
import { setCurrentLanguage } from '../../shared/i18n'
import { AssistantApp } from './AssistantPanel'
import { AssistantContext, type AssistantEnvironment } from './context'
import type { AssistantState, AssistantStore } from './store'
import { Thread, type ThreadItem } from './Thread'
import type { MessageActions } from './thread-context'
import { UiProvider } from './ui'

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
let pushes = new Set<(push: AssistantPush) => void>()

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  pushes = new Set()
  history = [
    message('m1', 'user', 'Plan my week', 30),
    message('c1', 'assistant', 'Pick one\n\nA. Merge\nB. Wait\nC. Close', 29, {
      choice: card(null),
    }),
  ]
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  setCurrentLanguage('en')
})

function push(event: AssistantPush) {
  for (const listener of pushes) listener(event)
}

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
    subscribe: vi.fn((listener: (push: AssistantPush) => void) => {
      pushes.add(listener)
      return () => {
        pushes.delete(listener)
      }
    }),
  } satisfies AssistantApi
}

async function renderPanel(api = stubApi()) {
  const view = render(
    <AssistantApp
      api={api}
      platform="linux"
      versions={null}
      hasApprovals={false}
      connection={null}
    />,
  )
  const log = await screen.findByRole('log')
  const cardEl = await within(log).findByRole('article', { name: 'Pick one' })
  const composer = screen.getByRole<HTMLTextAreaElement>('textbox', { name: /Chief/ })
  return { api, cardEl, composer, unmount: view.unmount }
}

function optionRows(cardEl: HTMLElement): HTMLButtonElement[] {
  return Array.from(cardEl.querySelectorAll<HTMLButtonElement>('.choice-card-option'))
}

async function advanceUndo(ms = 3000) {
  await act(async () => {
    vi.advanceTimersByTime(ms)
  })
}

function threadFixture() {
  const cardMessage = history[1] as Message
  const running: ThreadItem = {
    kind: 'work',
    key: 'work-1',
    work: {
      state: 'running',
      startedAt: cardMessage.timestamp - 1000,
      endedAt: null,
      steps: [],
      subagents: [],
    },
  }
  const finished: ThreadItem = {
    ...running,
    work: { ...running.work, state: 'done', endedAt: cardMessage.timestamp + 500 },
  }
  const userMessage = history[0] as Message
  const cardItem: ThreadItem = {
    kind: 'choice-card',
    key: 'c1',
    message: cardMessage,
    card: card(null),
  }
  const userItem: ThreadItem = {
    kind: 'bubble',
    key: 'm1',
    message: userMessage,
    delivery: { state: 'delivered' },
  }
  const send = vi.fn(async () => undefined)
  const state = {
    index: { agents: [], sessions: [], server: { kind: 'connected' }, routines: [] },
  } as unknown as AssistantState
  const store = {
    getState: () => state,
    subscribe: () => () => undefined,
    send,
  } as unknown as AssistantStore
  const env = { store } as AssistantEnvironment
  const actions: MessageActions = {
    senderName: () => 'Chief',
    reply: vi.fn(),
    edit: vi.fn(),
    regenerate: vi.fn(),
    react: vi.fn(),
    targets: { editable: null, regenerable: null },
    reactions: {},
  }
  const tree = (work: ThreadItem, conversationKey = MAIN) => (
    <AssistantContext.Provider value={env}>
      <UiProvider container={null}>
        <Thread
          items={[userItem, work, cardItem]}
          label="Conversation"
          conversationKey={conversationKey}
          actions={actions}
        />
      </UiProvider>
    </AssistantContext.Provider>
  )
  return { tree, running, finished, send }
}

describe('choice card', () => {
  it('shows one row per option with its key, lets Undo reopen it, and sends the pick once', async () => {
    const { api, cardEl } = await renderPanel()
    const rows = optionRows(cardEl)
    expect(rows.map((row) => row.textContent)).toEqual([
      'AMerge',
      'BWaituntil CI is green',
      'CClose',
    ])
    vi.useFakeTimers()
    await act(async () => {
      fireEvent.click(rows[1] as HTMLElement)
      fireEvent.click(rows[1] as HTMLElement)
    })
    expect(api.send).not.toHaveBeenCalled()
    expect(cardEl.dataset.state).toBe('picked')
    for (const row of optionRows(cardEl)) expect(row.disabled).toBe(true)
    const picked = within(cardEl).getByRole('button', { name: /Wait/ })
    expect(picked.getAttribute('aria-pressed')).toBe('true')
    expect(within(cardEl).getByRole('button', { name: 'Undo' })).toBeTruthy()
    expect(within(cardEl).queryByRole('button', { name: 'Reply' })).toBeNull()
    await act(async () => {
      fireEvent.click(within(cardEl).getByRole('button', { name: 'Undo' }))
    })
    expect(cardEl.dataset.state).toBe('open')
    for (const row of optionRows(cardEl)) expect(row.disabled).toBe(false)
    expect(within(cardEl).getByRole('button', { name: 'Reply' })).toBeTruthy()
    expect(within(cardEl).queryByRole('button', { name: 'Undo' })).toBeNull()
    await advanceUndo()
    expect(api.send).not.toHaveBeenCalled()
  })

  it('sends once after a double click', async () => {
    const { api, cardEl } = await renderPanel()
    vi.useFakeTimers()
    const row = optionRows(cardEl)[0] as HTMLElement
    await act(async () => {
      fireEvent.click(row)
      fireEvent.click(row)
    })
    await advanceUndo()
    expect(api.send).toHaveBeenCalledTimes(1)
    expect(api.send).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Merge', replyToId: 'c1' }),
    )
  })

  it('drops a pending pick and keeps the scroller when the thread changes conversation', async () => {
    const { tree, running, send } = threadFixture()
    const view = render(tree(running))
    const scroller = view.container.querySelector('.thread-scroll')
    const cardEl = () => screen.getByRole('article', { name: 'Pick one' })
    vi.useFakeTimers()
    await act(async () => {
      fireEvent.click(optionRows(cardEl())[0] as HTMLElement)
    })
    expect(cardEl().dataset.state).toBe('picked')
    await act(async () => {
      view.rerender(tree(running, 'agent:other:main'))
    })
    expect(cardEl().dataset.state).toBe('open')
    expect(view.container.querySelector('.thread-scroll')).toBe(scroller)
    await act(async () => {
      view.rerender(tree(running))
    })
    expect(cardEl().dataset.state).toBe('open')
    await advanceUndo()
    expect(send).not.toHaveBeenCalled()
  })

  it('keeps the pick and sends once when a running work item before the card finishes inside the undo time', async () => {
    const { tree, running, finished, send } = threadFixture()
    const view = render(tree(running))
    const log = screen.getByRole('log')
    const cardEl = within(log).getByRole('article', { name: 'Pick one' })
    vi.useFakeTimers()
    await act(async () => {
      fireEvent.click(optionRows(cardEl)[0] as HTMLElement)
    })
    expect(cardEl.dataset.state).toBe('picked')
    act(() => {
      view.rerender(tree(finished))
    })
    const cardAfter = within(screen.getByRole('log')).getByRole('article', { name: 'Pick one' })
    expect(cardAfter.dataset.state).toBe('picked')
    expect(
      within(cardAfter).getByRole('button', { name: /Merge/ }).getAttribute('aria-pressed'),
    ).toBe('true')
    expect(within(cardAfter).getByRole('button', { name: 'Undo' })).toBeTruthy()
    await advanceUndo(2999)
    expect(send).not.toHaveBeenCalled()
    await advanceUndo(1)
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith(
      'Merge',
      [],
      MAIN,
      expect.objectContaining({ replyTo: expect.objectContaining({ id: 'c1' }) }),
    )
    act(() => {
      view.rerender(tree(running))
    })
    const locked = within(screen.getByRole('log')).getByRole('article', { name: 'Pick one' })
    expect(locked.dataset.state).toBe('picked')
    expect(within(locked).queryByRole('button', { name: 'Undo' })).toBeNull()
    for (const row of optionRows(locked)) expect(row.disabled).toBe(true)
    await act(async () => {
      fireEvent.click(optionRows(locked)[1] as HTMLElement)
    })
    await advanceUndo()
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('moves focus to Undo after a keyboard pick and back to the chosen row after Undo', async () => {
    const { cardEl } = await renderPanel()
    vi.useFakeTimers()
    const chosen = within(cardEl).getByRole('button', { name: /Wait/ })
    chosen.focus()
    await act(async () => {
      fireEvent.keyDown(chosen, { key: 'b' })
    })
    expect(cardEl.dataset.state).toBe('picked')
    const undo = within(cardEl).getByRole('button', { name: 'Undo' })
    expect(document.activeElement).toBe(undo)
    await act(async () => {
      fireEvent.click(undo)
    })
    expect(cardEl.dataset.state).toBe('open')
    const row = within(cardEl).getByRole<HTMLButtonElement>('button', { name: /Wait/ })
    expect(row.disabled).toBe(false)
    expect(document.activeElement).toBe(row)
  })

  it('does not move focus from the composer when a row is picked or undone', async () => {
    const { cardEl, composer } = await renderPanel()
    vi.useFakeTimers()
    composer.focus()
    await act(async () => {
      fireEvent.click(optionRows(cardEl)[0] as HTMLElement)
    })
    expect(cardEl.dataset.state).toBe('picked')
    expect(document.activeElement).toBe(composer)
    await act(async () => {
      fireEvent.click(within(cardEl).getByRole('button', { name: 'Undo' }))
    })
    expect(cardEl.dataset.state).toBe('open')
    expect(document.activeElement).toBe(composer)
  })

  it('sends a typed message while a card is open without picking an option', async () => {
    const { api, cardEl, composer } = await renderPanel()
    fireEvent.change(composer, { target: { value: 'Do both' } })
    fireEvent.keyDown(composer, { key: 'Enter' })
    await vi.waitFor(() =>
      expect(api.send).toHaveBeenCalledWith({
        sessionKey: MAIN,
        clientKey: expect.any(String),
        text: 'Do both',
        attachments: [],
      }),
    )
    expect(api.send).toHaveBeenCalledTimes(1)
    expect(cardEl.dataset.state).toBe('open')
  })

  it('sends the picked label after three seconds with an Undo action and a screen reader announcement', async () => {
    const { api, cardEl } = await renderPanel()
    vi.useFakeTimers()
    await act(async () => {
      fireEvent.click(optionRows(cardEl)[1] as HTMLElement)
    })
    expect(screen.getByText('Wait chosen. Sending in 3 seconds.')).toBeTruthy()
    await advanceUndo(2999)
    expect(api.send).not.toHaveBeenCalled()
    await advanceUndo(1)
    expect(api.send).toHaveBeenCalledTimes(1)
    expect(api.send).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Wait', replyToId: 'c1' }),
    )
    expect(within(cardEl).queryByRole('button', { name: 'Undo' })).toBeNull()
    expect(cardEl.dataset.state).toBe('picked')
  })

  it('announces Undo and clears the pending send when Undo is pressed', async () => {
    const { api, cardEl } = await renderPanel()
    vi.useFakeTimers()
    await act(async () => {
      fireEvent.click(optionRows(cardEl)[0] as HTMLElement)
    })
    await act(async () => {
      fireEvent.click(within(cardEl).getByRole('button', { name: 'Undo' }))
    })
    expect(screen.getByText('Answer cancelled.')).toBeTruthy()
    await advanceUndo()
    expect(api.send).not.toHaveBeenCalled()
    expect(cardEl.dataset.state).toBe('open')
  })

  it('sends nothing and leaves the card open when the chat unmounts during the undo time', async () => {
    const api = stubApi()
    const { cardEl, unmount } = await renderPanel(api)
    vi.useFakeTimers()
    await act(async () => {
      fireEvent.click(optionRows(cardEl)[2] as HTMLElement)
    })
    act(() => {
      unmount()
    })
    await advanceUndo()
    expect(api.send).not.toHaveBeenCalled()
    vi.useRealTimers()
    const reopened = await renderPanel(api)
    expect(reopened.cardEl.dataset.state).toBe('open')
    for (const row of optionRows(reopened.cardEl)) expect(row.disabled).toBe(false)
  })

  it('lets a server answer that arrives during the undo time win', async () => {
    const { api, cardEl } = await renderPanel()
    vi.useFakeTimers()
    await act(async () => {
      fireEvent.click(optionRows(cardEl)[0] as HTMLElement)
    })
    const original = history[1] as Message
    await act(async () => {
      push({
        type: 'message',
        sessionKey: MAIN,
        message: { ...original, choice: card({ by: 'option', key: 'B' }) },
      })
    })
    expect(cardEl.dataset.state).toBe('picked')
    expect(within(cardEl).queryByRole('button', { name: 'Undo' })).toBeNull()
    expect(within(cardEl).getByRole('button', { name: /Wait/ }).getAttribute('aria-pressed')).toBe(
      'true',
    )
    expect(within(cardEl).getByRole('button', { name: /Merge/ }).getAttribute('aria-pressed')).toBe(
      'false',
    )
    await advanceUndo()
    expect(api.send).not.toHaveBeenCalled()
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

  it('answers with a letter key only while focus is inside the card', async () => {
    const { api, cardEl, composer } = await renderPanel()
    vi.useFakeTimers()
    composer.focus()
    await act(async () => {
      fireEvent.keyDown(composer, { key: 'c' })
    })
    expect(api.send).not.toHaveBeenCalled()
    expect(cardEl.dataset.state).toBe('open')
    const row = within(cardEl).getByRole('button', { name: /Close/ })
    row.focus()
    await act(async () => {
      fireEvent.keyDown(row, { key: 'c' })
    })
    expect(cardEl.dataset.state).toBe('picked')
    expect(within(cardEl).getByRole('button', { name: 'Undo' })).toBeTruthy()
    await advanceUndo()
    expect(api.send).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Close', replyToId: 'c1' }),
    )
  })

  it('starts a normal reply to the card without picking an option', async () => {
    const { api, cardEl, composer } = await renderPanel()
    fireEvent.click(within(cardEl).getByRole('button', { name: 'Reply' }))
    expect(screen.getByRole('status', { name: 'Replying to Chief' })).toBeTruthy()
    expect(document.activeElement).toBe(composer)
    expect(cardEl.dataset.state).toBe('open')
    await act(async () => {
      fireEvent.keyDown(composer, { key: 'c' })
    })
    expect(api.send).not.toHaveBeenCalled()
    fireEvent.change(composer, { target: { value: 'Do both' } })
    fireEvent.keyDown(composer, { key: 'Enter' })
    await vi.waitFor(() =>
      expect(api.send).toHaveBeenCalledWith(
        expect.objectContaining({ text: 'Do both', replyToId: 'c1' }),
      ),
    )
    expect(api.send).toHaveBeenCalledTimes(1)
    expect(cardEl.dataset.state).toBe('open')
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
      vi.useFakeTimers()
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
      await advanceUndo()
      expect(api.send).toHaveBeenCalledTimes(1)
      await act(async () => {
        fireEvent.click(rowOf(second, /Close/))
      })
      await advanceUndo()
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

  it('works with Korean labels', async () => {
    setCurrentLanguage('ko')
    const { api, cardEl } = await renderPanel()
    expect(within(cardEl).getByRole('button', { name: '답장' })).toBeTruthy()
    vi.useFakeTimers()
    await act(async () => {
      fireEvent.click(optionRows(cardEl)[0] as HTMLElement)
    })
    expect(within(cardEl).getByRole('button', { name: '실행 취소' })).toBeTruthy()
    expect(screen.getByText('Merge 선택함. 3초 뒤에 보내요.')).toBeTruthy()
    await advanceUndo()
    expect(api.send).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Merge', replyToId: 'c1' }),
    )
  })

  it('shows a card answered in chat as locked with no row chosen', async () => {
    history = [
      message('m1', 'user', 'Plan my week', 30),
      message('c1', 'assistant', 'Pick one', 29, { choice: card({ by: 'text' }) }),
      message('m2', 'user', 'Do both', 28),
    ]
    const { cardEl } = await renderPanel()
    expect(within(cardEl).queryByText('Answered in chat')).not.toBeNull()
    for (const row of optionRows(cardEl)) {
      expect(row.disabled).toBe(true)
      expect(row.getAttribute('aria-pressed')).toBe('false')
    }
  })
})
