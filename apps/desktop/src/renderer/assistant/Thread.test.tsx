// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { fileURLToPath, URL as NodeURL } from 'node:url'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Message, Run, RunStep } from '../../shared/assistant'
import { setCurrentLanguage } from '../../shared/i18n'
import { AssistantContext, type AssistantEnvironment } from './context'
import type { AssistantState, AssistantStore } from './store'
import type { OlderStatus } from './olderHistory'
import { MAX_MOUNTED_ROWS } from './progressiveRows'
import { isAtTrueBottom, PANE_SHOWN_EVENT } from './stickToBottom'
import { Thread, type ThreadItem } from './Thread'
import type { MentionTarget, MessageActions } from './thread-context'
import { buildTimeline, formatTime } from './timeline'
import { UiProvider } from './ui'

function stubEnvironment(): AssistantEnvironment {
  const state = {
    index: {
      agents: [],
      sessions: [],
      server: { kind: 'connected' },
      routines: [],
    },
  } as unknown as AssistantState
  const store = {
    getState: () => state,
    subscribe: () => () => undefined,
  } as unknown as AssistantStore
  return { store } as AssistantEnvironment
}

type ScrollBox = HTMLElement & {
  _scrollTop: number
  _scrollHeight: number
  _clientHeight: number
}

afterEach(cleanup)

const NOW = Date.UTC(2026, 10, 17, 12, 0, 0)

function message(id: string, role: Message['role'], text: string): Message {
  return {
    id,
    role,
    text,
    timestamp: NOW,
    attachments: [],
    error: false,
    tool: null,
  }
}

function run(draft: string): Run {
  return {
    runId: 'run-1',
    sessionKey: 'agent:test:main',
    agentId: 'test',
    state: 'running',
    startedAt: NOW,
    endedAt: null,
    progress: 'Writing…',
    draft,
    error: null,
    steps: [],
  }
}

function bubble(
  id: string,
  role: Message['role'],
  text: string,
  delivery: Extract<ThreadItem, { kind: 'bubble' }>['delivery'] = { state: 'delivered' },
): ThreadItem {
  return {
    kind: 'bubble',
    key: id,
    message: message(id, role, text),
    delivery,
  }
}

function streaming(draft: string): ThreadItem {
  return { kind: 'streaming-run', key: 'stream', run: run(draft) }
}

function bubbleWith(
  id: string,
  role: Message['role'],
  text: string,
  extra: {
    speakerAgentId?: string
    message?: Partial<Message>
    delivery?: Extract<ThreadItem, { kind: 'bubble' }>['delivery']
  } = {},
): ThreadItem {
  return {
    kind: 'bubble',
    key: id,
    message: { ...message(id, role, text), ...extra.message },
    delivery: extra.delivery ?? { state: 'delivered' },
    ...(extra.speakerAgentId ? { speakerAgentId: extra.speakerAgentId } : {}),
  }
}

function scrollerBox(): ScrollBox {
  const scroller = document.querySelector('.thread-scroll')
  if (!(scroller instanceof HTMLElement)) throw new Error('missing thread-scroll')
  return scroller as ScrollBox
}

function actionPersistentIds(container: HTMLElement): (string | undefined)[] {
  return Array.from(
    container.querySelectorAll('.message-actions[data-persistent]'),
    (actions) => actions.closest<HTMLElement>('[data-message-id]')?.dataset.messageId,
  )
}

function atTrueBottom(box: HTMLElement): boolean {
  return isAtTrueBottom({
    scrollTop: box.scrollTop,
    scrollHeight: box.scrollHeight,
    clientHeight: box.clientHeight,
  })
}

function controlScrollFrames() {
  let time = 0
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
  return (count = 1) => {
    act(() => {
      for (let frame = 0; frame < count && frames.length > 0; frame += 1) {
        time += 16
        for (const callback of frames.splice(0)) callback(time)
      }
    })
  }
}

type ThreadTestOptions = {
  reveal?: string
  conversationKey?: string
  onRevealed?: (id: string) => void
  older?: OlderStatus
  onLoadOlder?: () => void
  pinLatestReplyActions?: boolean
  compactWorkTrace?: boolean
  teamThread?: boolean
  actions?: MessageActions
  onOpenMention?: (target: MentionTarget) => void
  onFollowingChange?: (following: boolean) => void
  visible?: boolean
}

function renderThread(
  items: ThreadItem[],
  agentsOrProps: { id: string; name: string }[] | ThreadTestOptions = [],
  maybeProps: ThreadTestOptions = {},
) {
  const agents = Array.isArray(agentsOrProps) ? agentsOrProps : []
  const props = Array.isArray(agentsOrProps) ? maybeProps : agentsOrProps
  const environment = stubEnvironment()
  const state = environment.store.getState()
  state.index.agents = agents as typeof state.index.agents
  const tree = (next: ThreadItem[], extra: typeof props = props) => (
    <AssistantContext.Provider value={environment}>
      <UiProvider container={null}>
        <Thread
          items={next}
          label="Conversation"
          reveal={extra.reveal}
          conversationKey={extra.conversationKey}
          onRevealed={extra.onRevealed}
          older={extra.older}
          onLoadOlder={extra.onLoadOlder}
          pinLatestReplyActions={extra.pinLatestReplyActions}
          compactWorkTrace={extra.compactWorkTrace}
          teamThread={extra.teamThread}
          actions={extra.actions ?? null}
          onOpenMention={extra.onOpenMention}
          onFollowingChange={extra.onFollowingChange}
          visible={extra.visible}
        />
      </UiProvider>
    </AssistantContext.Provider>
  )
  const view = render(tree(items))
  const box = scrollerBox()
  return {
    ...view,
    box,
    rerenderItems: (next: ThreadItem[], extra?: typeof props) => view.rerender(tree(next, extra)),
  }
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  Element.prototype.scrollTo = vi.fn(function scrollTo(
    this: HTMLElement,
    options?: ScrollToOptions | number,
  ) {
    const top = typeof options === 'number' ? options : options?.top
    if (typeof top === 'number') this.scrollTop = top
  })
  let frameTime = 0
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frameTime += 16
    callback(frameTime)
    return 0
  })

  Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
    configurable: true,
    get(this: ScrollBox) {
      return this._scrollTop ?? 0
    },
    set(this: ScrollBox, value: number) {
      this._scrollTop = value
    },
  })
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
    configurable: true,
    get(this: ScrollBox) {
      return this._scrollHeight ?? 2000
    },
  })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get(this: ScrollBox) {
      return this._clientHeight ?? 400
    },
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

it('shows the outgoing bubble without a sending label and keeps delivery problems visible', () => {
  const row = {
    kind: 'bubble',
    key: 'local-1',
    message: message('local-1', 'user', 'Send this message.'),
  } as const
  const { rerenderItems } = renderThread([{ ...row, delivery: { state: 'sending' } }])
  const outgoing = screen.getByText('Send this message.').closest('[data-owner-turn]')

  expect(outgoing?.getAttribute('data-delivery')).toBe('sending')
  expect(screen.queryByText('Sending…')).toBeNull()

  rerenderItems([{ ...row, delivery: { state: 'unconfirmed', error: 'Offline' } }])
  expect(
    screen.getByText('Connection lost. Checking whether it was sent…').getAttribute('role'),
  ).toBe('status')

  rerenderItems([{ ...row, delivery: { state: 'failed', error: 'Offline' } }])
  expect(screen.getByText('Not sent: Offline').getAttribute('role')).toBe('status')
})

it('draws the model change as a divider while keeping other system lines plain', () => {
  renderThread([
    {
      kind: 'system-line',
      key: 'model',
      modelChange: {
        before: { name: 'GPT-6.2 Sol', provider: 'chatgpt' },
        after: { name: 'Claude Opus', provider: 'anthropic' },
      },
      message: message('model', 'system', 'Model changed from GPT-6.2 Sol to Claude Opus.'),
    },
    { kind: 'system-line', key: 'stop', message: message('stop', 'system', 'Stopped.') },
  ])

  const notice = screen.getByText('GPT-6.2 Sol').closest('.system-line-model-change')
  expect(notice?.textContent).toBe('Model changed from GPT-6.2 Sol to Claude Opus.')
  expect(
    notice?.querySelectorAll('.system-line-model-name > svg[aria-hidden="true"]'),
  ).toHaveLength(2)
  expect(screen.getByText('GPT-6.2 Sol').querySelector('path')?.getAttribute('d')).toContain(
    'M22.2819 9.8211',
  )
  expect(screen.getByText('Claude Opus').querySelector('path')?.getAttribute('d')).toContain(
    'm4.7144 15.9555',
  )
  expect(notice?.closest('button')).toBeNull()
  expect(screen.getByText('Stopped.').closest('.system-line-model-change')).toBeNull()
})

it('shows the loading row only while an older page is loading', () => {
  const rows = [bubble('a1', 'assistant', 'Only answer.')]
  const { container, rerenderItems } = renderThread(rows, { older: 'loading' })
  expect(container.querySelector('.history-older')).not.toBeNull()
  rerenderItems(rows, { older: 'more' })
  expect(container.querySelector('.history-older')).toBeNull()
  rerenderItems(rows, { older: 'loading' })
  rerenderItems(rows, { older: 'start' })
  expect(container.querySelector('.history-older')).toBeNull()
})

it('localizes only the server model fallback notice when the app language changes', () => {
  const text = 'Switched to test-model because the provider request failed'
  const fallback = { ...message('fallback', 'system', text), modelFallback: true } as const
  const other = message('other', 'system', text)
  const detail = {
    ...fallback,
    id: 'detail',
    text: 'Switched to test-model because HTTP 503: Service unavailable',
  }
  renderThread(
    [fallback, other, detail].map((message): ThreadItem => ({
      kind: 'system-line',
      key: message.id,
      message,
    })),
  )

  try {
    expect(screen.getAllByText(text)).toHaveLength(2)
    act(() => setCurrentLanguage('ko'))
    expect(screen.getByText('공급자 요청이 실패해 test-model 모델로 전환했어요.')).toBeTruthy()
    expect(
      screen.getByText('test-model 모델로 전환했어요. (HTTP 503: Service unavailable)'),
    ).toBeTruthy()
    expect(screen.getAllByText(text)).toHaveLength(1)
  } finally {
    act(() => setCurrentLanguage('en'))
  }
})

it('shows a folded routine quiet line with the name, time, and run count in both languages', () => {
  renderThread([
    {
      kind: 'routine-quiet',
      key: 'q1',
      routine: 'brief',
      name: 'Morning brief',
      at: NOW,
      stamp: 'Today 9:00 AM',
      runs: 3,
    },
  ])
  try {
    const line = document.querySelector('.routine-quiet-line')
    expect(line?.textContent).toBe('Routine: nothing new · Morning brief · Today 9:00 AM · 3 runs')
    act(() => setCurrentLanguage('ko'))
    expect(line?.textContent).toBe('Routine 결과 없음 · Morning brief · Today 9:00 AM · 3회')
  } finally {
    act(() => setCurrentLanguage('en'))
  }
})

describe('Thread streaming focus', () => {
  it('pins actions only to the newest completed reply in the main conversation', () => {
    const olderReply = bubble('a1', 'assistant', 'First answer.')
    const latestReply = bubble('a2', 'assistant', 'Second answer.')
    const ineligible: ThreadItem[] = [
      {
        kind: 'bubble',
        key: 'progress',
        message: { ...message('progress', 'assistant', 'Progress.'), progressNote: true },
        delivery: { state: 'delivered' },
      },
      {
        kind: 'bubble',
        key: 'error',
        message: { ...message('error', 'assistant', 'Error.'), error: true },
        delivery: { state: 'delivered' },
      },
      bubble('u1', 'user', 'Follow-up'),
      streaming('Still writing'),
    ]
    const { container, rerenderItems } = renderThread([olderReply, ...ineligible], {
      pinLatestReplyActions: true,
    })
    const pinnedMessageIds = () =>
      Array.from(
        container.querySelectorAll('.message-actions[data-persistent]'),
        (actions) => actions.closest<HTMLElement>('[data-message-id]')?.dataset.messageId,
      )

    expect(pinnedMessageIds()).toEqual(['a1'])
    rerenderItems([olderReply, latestReply, ...ineligible])
    expect(pinnedMessageIds()).toEqual(['a2'])
    rerenderItems([olderReply, latestReply], { pinLatestReplyActions: false })
    expect(pinnedMessageIds()).toEqual([])
  })

  it('pins the newest team user message and moves the pinned row as messages arrive', () => {
    const olderReply = bubbleWith('a1', 'assistant', 'First answer.', {
      speakerAgentId: 'research',
    })
    const userMessage = bubbleWith('u1', 'user', 'Follow-up')
    const newerReply = bubbleWith('a2', 'assistant', 'Second answer.', {
      speakerAgentId: 'research',
    })
    const { container, rerenderItems } = renderThread([olderReply], {
      pinLatestReplyActions: true,
      teamThread: true,
    })
    const pinnedMessageIds = () =>
      Array.from(
        container.querySelectorAll('.message-actions[data-persistent]'),
        (actions) => actions.closest<HTMLElement>('[data-message-id]')?.dataset.messageId,
      )
    const article = (id: string) => {
      const row = container.querySelector<HTMLElement>(`[data-message-id="${id}"]`)
      if (!row) throw new Error(`missing message ${id}`)
      return row
    }
    const expectBelowBubble = (id: string) => {
      const row = article(id)
      const bubbleNode = row.querySelector(':scope > .bubble')
      const actions = row.querySelector(':scope > .message-actions')
      if (!bubbleNode || !actions) throw new Error(`missing parts for ${id}`)
      expect(
        Boolean(bubbleNode.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING),
      ).toBe(true)
    }

    expect(pinnedMessageIds()).toEqual(['a1'])
    rerenderItems([olderReply, userMessage])
    expect(pinnedMessageIds()).toEqual(['u1'])
    expect(article('u1').hasAttribute('data-actions-aside')).toBe(false)
    expect(article('u1').querySelector('.message-actions')?.hasAttribute('data-persistent')).toBe(
      true,
    )
    expectBelowBubble('u1')
    expect(article('a1').hasAttribute('data-actions-aside')).toBe(true)
    expect(article('a1').querySelector('.message-actions')?.hasAttribute('data-persistent')).toBe(
      false,
    )

    rerenderItems([olderReply, userMessage, newerReply])
    expect(pinnedMessageIds()).toEqual(['a2'])
    expect(article('a2').hasAttribute('data-actions-aside')).toBe(false)
    expect(article('a2').querySelector('.message-actions')?.hasAttribute('data-persistent')).toBe(
      true,
    )
    expectBelowBubble('a2')
    expect(article('u1').hasAttribute('data-actions-aside')).toBe(true)
    expect(article('u1').querySelector('.message-actions')?.hasAttribute('data-persistent')).toBe(
      false,
    )
  })

  it('pins the newest team bot reply when it follows an unpinned user message', () => {
    const { container } = renderThread(
      [
        bubbleWith('u1', 'user', 'Question'),
        bubbleWith('a2', 'assistant', 'Answer.', { speakerAgentId: 'research' }),
      ],
      { pinLatestReplyActions: true, teamThread: true },
    )
    const actionsOf = (id: string) =>
      container.querySelector<HTMLElement>(`[data-message-id="${id}"] > .message-actions`)
    const messageOf = (id: string) =>
      container.querySelector<HTMLElement>(`[data-message-id="${id}"]`)
    expect(actionPersistentIds(container)).toEqual(['a2'])
    expect(messageOf('a2')?.hasAttribute('data-actions-aside')).toBe(false)
    expect(actionsOf('a2')?.hasAttribute('data-persistent')).toBe(true)
    const answerBubble = messageOf('a2')?.querySelector(':scope > .bubble')
    const answerActions = actionsOf('a2')
    if (!answerBubble || !answerActions) throw new Error('missing answer parts')
    expect(
      Boolean(
        answerBubble.compareDocumentPosition(answerActions) & Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true)
    expect(messageOf('u1')?.hasAttribute('data-actions-aside')).toBe(true)
    expect(actionsOf('u1')?.hasAttribute('data-persistent')).toBe(false)
  })

  it('pins a comment-only team user message and skips empty or failed latest bubbles', () => {
    const olderReply = bubbleWith('a1', 'assistant', 'First answer.', {
      speakerAgentId: 'research',
    })
    const commentOnly = bubbleWith('u-comments', 'user', '', {
      message: {
        comments: [
          {
            source: 'a1',
            quote: 'First answer',
            comment: 'Clarify this',
            occurrence: 0,
            sender: 'Research',
          },
        ],
      },
    })
    const { container, rerenderItems } = renderThread([olderReply, commentOnly], {
      pinLatestReplyActions: true,
      teamThread: true,
    })
    expect(actionPersistentIds(container)).toEqual(['u-comments'])
    rerenderItems([
      olderReply,
      commentOnly,
      bubbleWith('u-empty', 'user', ''),
      bubbleWith('u-progress', 'user', 'Working.', { message: { progressNote: true } }),
      bubbleWith('u-error', 'user', 'Failed.', { message: { error: true } }),
      bubbleWith('u-failure', 'user', 'Failed again.', {
        message: { failure: { error: 'failed', model: null } },
      }),
    ])
    expect(actionPersistentIds(container)).toEqual(['u-comments'])
    expect(
      container.querySelector('[data-message-id="u-comments"]')?.hasAttribute('data-actions-aside'),
    ).toBe(false)
  })

  it('keeps direct chat pinning on the latest assistant reply only', () => {
    const commentOnlyUser = bubbleWith('u2', 'user', '', {
      message: {
        comments: [
          {
            source: 'a1',
            quote: 'Answer',
            comment: 'Follow up',
            occurrence: 0,
            sender: 'Research',
          },
        ],
      },
    })
    const { container } = renderThread(
      [
        bubbleWith('a1', 'assistant', 'Answer.', { speakerAgentId: 'research' }),
        bubbleWith('u1', 'user', 'Follow-up'),
        commentOnlyUser,
      ],
      { pinLatestReplyActions: true, teamThread: false },
    )
    expect(actionPersistentIds(container)).toEqual(['a1'])
    expect(
      container
        .querySelector('[data-message-id="u1"] .message-actions')
        ?.hasAttribute('data-persistent'),
    ).toBe(false)
    expect(
      container
        .querySelector('[data-message-id="u2"] .message-actions')
        ?.hasAttribute('data-persistent'),
    ).toBe(false)
  })

  it('does not move document.activeElement or set an active outline while the draft grows', () => {
    const start = [bubble('u1', 'user', 'Hello'), streaming('Hi')]
    const { rerenderItems } = renderThread(start)
    const before = document.activeElement

    act(() => {
      rerenderItems([bubble('u1', 'user', 'Hello'), streaming('Hi there')])
    })
    act(() => {
      rerenderItems([bubble('u1', 'user', 'Hello'), streaming('Hi there, still writing')])
    })
    expect(document.activeElement).toBe(before)
    expect(document.querySelector('.message:focus')).toBeNull()
    expect(document.querySelector('.message[data-active]:focus-visible')).toBeNull()

    act(() => {
      rerenderItems([bubble('u1', 'user', 'Hello'), bubble('a1', 'assistant', 'Hi there, done')])
    })
    expect(document.activeElement).toBe(before)
    expect(document.querySelector('.message:focus')).toBeNull()
    const reply = document.querySelector('[data-message-id="a1"]')
    expect(reply).toBeTruthy()
    expect(reply).toHaveProperty('tabIndex', 0)
    expect(reply?.hasAttribute('data-active')).toBe(true)
    expect(reply?.matches(':focus')).toBe(false)
  })

  it('does not focus or outline a reply that arrives while a run is still active', () => {
    const user = bubble('u1', 'user', 'Hello')
    const delivered = bubble('a1', 'assistant', 'Here is the answer.')
    const grouped: ThreadItem = {
      kind: 'bubble',
      key: 'g1',
      message: message('g1', 'assistant', 'Posted in the group.'),
      delivery: { state: 'delivered' },
      speakerAgentId: 'chief',
    }
    const { box, rerenderItems } = renderThread([user, streaming('Hi')])
    const before = document.activeElement

    act(() => {
      rerenderItems([user, delivered, grouped, streaming('Still writing')])
    })

    const reply = document.querySelector<HTMLElement>('[data-message-id="a1"]')
    const groupReply = document.querySelector<HTMLElement>('[data-message-id="g1"]')
    const live = document.querySelector<HTMLElement>('[data-streaming="true"]')
    expect(reply).toBeTruthy()
    expect(groupReply).toBeTruthy()
    expect(live).toBeTruthy()
    expect(document.activeElement).toBe(before)
    expect(document.activeElement).not.toBe(reply)
    expect(document.activeElement).not.toBe(live)
    expect(document.querySelector('.message:focus')).toBeNull()
    expect(reply?.className).not.toMatch(/outline/)
    expect(live?.className).not.toMatch(/outline/)
    expect(reply?.querySelector('.bubble')?.classList.contains('bubble')).toBe(true)
    expect(groupReply?.querySelector('.bubble')?.classList.contains('bubble')).toBe(true)
    expect(
      document.querySelector('[data-message-id="u1"] .bubble')?.classList.contains('bubble'),
    ).toBe(true)

    fireEvent.wheel(box, { deltaY: -40 })
    box._scrollTop = 40
    act(() => {
      rerenderItems([user, delivered, grouped, streaming('Still writing, and more')])
    })
    fireEvent.click(screen.getByRole('button', { name: /Scroll to bottom/ }))
    expect(document.activeElement).not.toBe(reply)
    expect(document.activeElement).not.toBe(live)
    expect(document.querySelector('.message:focus')).toBeNull()
  })
})

describe('Thread team replies', () => {
  it('quotes the member who wrote a team reply, not the leader', () => {
    const reply = vi.fn()
    const actions: MessageActions = {
      senderName: () => 'Lead',
      reply,
      edit: vi.fn(),
      regenerate: vi.fn(),
      react: vi.fn(),
      targets: { editable: null, regenerable: null },
      reactions: {},
    }
    const answer: ThreadItem = {
      kind: 'bubble',
      key: 'a1',
      message: message('a1', 'assistant', 'Next is the review.'),
      delivery: { state: 'delivered' },
      speakerAgentId: 'architect',
    }
    renderThread(
      [answer],
      [
        { id: 'lead', name: 'Lead' },
        { id: 'architect', name: 'Architect' },
      ],
      { actions },
    )
    fireEvent.click(screen.getByRole('button', { name: /Reply/ }))
    expect(reply).toHaveBeenCalledWith(expect.objectContaining({ id: 'a1' }), 'Architect')
  })

  it('shows one line for a team turn in a main chat that opens the team', () => {
    const openMention = vi.fn()
    const team = { conversation: 'desk', post: 'p1', turn: 'turn-1' }
    renderThread(
      [
        {
          kind: 'system-line',
          key: 'team-answer:p1',
          message: { ...message('team-answer:p1', 'system', ''), teamAnswer: team },
        },
      ],
      { onOpenMention: openMention },
    )
    fireEvent.click(screen.getByRole('button', { name: 'Answered in team' }))
    expect(openMention).toHaveBeenCalledWith({ kind: 'team', id: 'desk' })
  })

  it('shows one line for a bot answer for a team in a main chat', () => {
    const team = { conversation: 'desk', post: 'p1', turn: 'turn-bot' }
    renderThread([
      {
        kind: 'system-line',
        key: 'team-answer:p1',
        message: {
          ...message('team-answer:p1', 'system', ''),
          teamAnswer: team,
          teamAnswerFor: true,
        },
      },
    ])
    expect(screen.getByRole('button', { name: 'Answered for team' })).toBeTruthy()
  })
})

describe('Thread team activity row', () => {
  it('shows the live step text with avatar without typing dots during a running tool, and reveals hidden steps when activated', () => {
    renderThread(
      [
        bubble('u1', 'user', 'Please review the layout.'),
        {
          kind: 'typing',
          key: 'typing-research',
          agentId: 'research',
          work: {
            state: 'running',
            startedAt: 1_000,
            endedAt: null,
            steps: [
              {
                id: 's1',
                tool: 'web_search',
                title: 'Search GPU pricing',
                status: 'running',
                startedAt: 1_000,
                endedAt: null,
                input: '{"q":"gpu pricing"}',
                output: null,
              },
            ],
            subagents: [],
          },
          progress: 'Search GPU pricing',
        },
      ],
      [{ id: 'research', name: 'Research' }],
    )
    const button = screen.getByRole('button', { name: 'Research: Searching "gpu pricing"' })
    expect(button.closest('.typing-row')).toBeTruthy()
    expect(button.textContent).toContain('Searching "gpu pricing"')
    expect(button.textContent).not.toContain('is typing')
    expect(button.querySelector('.avatar svg')).toBeTruthy()
    expect(button.querySelector('.typing-row-dots')).toBeNull()
    expect(button.querySelector('[data-thinking]')).toBeNull()
    expect(screen.queryByText('Thinking…')).toBeNull()
    expect(screen.queryByText(/Working for/)).toBeNull()
    expect(screen.queryByRole('list', { name: 'Steps' })).toBeNull()
    expect(button.hasAttribute('data-message-id')).toBe(false)

    button.focus()
    expect(document.activeElement).toBe(button)
    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    const stepsList = screen.getByRole('list', { name: 'Steps' })
    expect(stepsList.textContent).toContain('Searching "gpu pricing"')
    expect(screen.queryByText(/Working for/)).toBeNull()

    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('list', { name: 'Steps' })).toBeNull()
    expect(document.activeElement).toBe(button)
  })

  it('shows Thinking, then the current step, with an animated avatar and no dots pill', () => {
    const agents = [{ id: 'research', name: 'Research' }]
    const userBubble = bubble('u1', 'user', 'Check the latest session history.')
    const runningToolItem: ThreadItem = {
      kind: 'typing',
      key: 'typing-research',
      agentId: 'research',
      work: {
        state: 'running',
        startedAt: 1_000,
        endedAt: null,
        steps: [
          {
            id: 'hist-1',
            tool: 'sessions_history',
            title: 'Session History session agent:research:main, limit 15',
            status: 'running',
            startedAt: 1_000,
            endedAt: null,
            input: '{"sessionKey":"agent:research:main","limit":15}',
            output: null,
          },
        ],
        subagents: [],
      },
      progress: 'Session History session agent:research:main, limit 15',
    }
    const { rerenderItems } = renderThread([userBubble, runningToolItem], agents)

    const toolButton = screen.getByRole('button', {
      name: 'Research: Session History session agent:research:main, limit 15',
    })
    expect(toolButton.querySelector('.typing-row-dots')).toBeNull()
    expect(toolButton.querySelector('.typing-row-label[data-running]')?.textContent).toBe(
      'Session History session agent:research:main, limit 15',
    )
    expect(toolButton.querySelector('.avatar[data-size="xs"]')).toBeTruthy()
    expect(toolButton.querySelector('.avatar-character[data-animated]')).toBeTruthy()

    act(() => {
      rerenderItems([
        userBubble,
        {
          kind: 'typing',
          key: 'typing-research',
          agentId: 'research',
          progress: 'Thinking…',
        },
      ])
    })
    const thinkingButton = screen.getByRole('button', { name: 'Research: Thinking' })
    expect(thinkingButton.querySelector('.typing-row-dots')).toBeNull()
    expect(thinkingButton.querySelectorAll('.typing-row-dot')).toHaveLength(0)
    expect(thinkingButton.querySelector('.typing-row-label[data-thinking]')?.textContent).toBe(
      'Thinking',
    )
    expect(thinkingButton.querySelector('.typing-row-label[data-running]')).toBeNull()
    expect(thinkingButton.querySelector('.avatar-character[data-animated]')).toBeTruthy()

    act(() => {
      rerenderItems([
        userBubble,
        {
          kind: 'typing',
          key: 'typing-research',
          agentId: 'research',
        },
      ])
    })
    const waitingButton = screen.getByRole('button', { name: 'Research: Thinking' })
    expect(waitingButton.querySelector('.typing-row-dots')).toBeNull()
    expect(waitingButton.querySelector('.typing-row-label[data-thinking]')?.textContent).toBe(
      'Thinking',
    )

    act(() => {
      rerenderItems([
        userBubble,
        {
          kind: 'typing',
          key: 'typing-research',
          agentId: 'research',
          work: {
            state: 'running',
            startedAt: 1_000,
            endedAt: null,
            steps: [
              {
                id: 'hist-1',
                tool: 'sessions_history',
                title: 'Session History session agent:research:main, limit 15',
                status: 'done',
                startedAt: 1_000,
                endedAt: 2_000,
                input: '{"sessionKey":"agent:research:main","limit":15}',
                output: '[]',
              },
            ],
            subagents: [],
          },
        },
      ])
    })
    const resumedButton = screen.getByRole('button', {
      name: 'Research: Session History session agent:research:main, limit 15',
    })
    expect(resumedButton.querySelector('.typing-row-dots')).toBeNull()
    expect(resumedButton.querySelector('.typing-row-label')?.textContent).toBe(
      'Session History session agent:research:main, limit 15',
    )
    fireEvent.click(resumedButton)
    expect(screen.getByRole('list', { name: 'Steps' }).textContent).toContain(
      'Session History session agent:research:main, limit 15',
    )
  })

  it('shows the step label next to the animated avatar instead of a dots pill while the bot writes its answer', () => {
    renderThread(
      [
        bubble('u1', 'user', 'Draft the launch note.'),
        {
          kind: 'typing',
          key: 'typing-writing',
          agentId: 'writing',
          work: {
            state: 'running',
            startedAt: 1_000,
            endedAt: null,
            steps: [
              {
                id: 'w1',
                tool: 'memory_search',
                title: 'Read launch brief',
                status: 'done',
                startedAt: 1_000,
                endedAt: 2_000,
                input: '{"query":"launch brief"}',
                output: 'brief.md',
              },
            ],
            subagents: [],
          },
          progress: 'I checked the brief and will draft the announcement.',
        },
      ],
      [{ id: 'writing', name: 'Writing' }],
    )
    const button = screen.getByRole('button', {
      name: 'Writing: Searching memory for "launch brief"',
    })
    expect(button.querySelector('.avatar[data-size="xs"] svg')).toBeTruthy()
    expect(button.querySelector('.avatar-character[data-animated]')).toBeTruthy()
    expect(button.querySelector('.typing-row-dots')).toBeNull()
    expect(button.querySelectorAll('.typing-row-dot')).toHaveLength(0)
    expect(button.querySelector('.typing-row-label')?.textContent).toBe(
      'Searching memory for "launch brief"',
    )
    fireEvent.click(button)
    expect(screen.getByRole('list', { name: 'Steps' }).textContent).toContain(
      'Searching memory for "launch brief"',
    )
    expect(screen.queryByText(/I checked the brief/)).toBeNull()
    expect(button.closest('.typing-row')?.querySelector('.run-progress')).toBeNull()
  })

  it('renders the step label and no typing dots during a tool call even when text was streaming', () => {
    renderThread(
      [
        bubble('u1', 'user', 'Draft the launch note.'),
        {
          kind: 'typing',
          key: 'typing-writing',
          agentId: 'writing',
          work: {
            state: 'running',
            startedAt: 1_000,
            endedAt: null,
            steps: [
              {
                id: 'w2',
                tool: 'web_search',
                title: 'Search launch dates',
                status: 'running',
                startedAt: 1_000,
                endedAt: null,
                input: '{"q":"launch dates"}',
                output: null,
              },
            ],
            subagents: [],
          },
          progress: 'Search launch dates',
        },
      ],
      [{ id: 'writing', name: 'Writing' }],
    )
    const button = screen.getByRole('button', { name: 'Writing: Searching "launch dates"' })
    expect(button.querySelector('.typing-row-dots')).toBeNull()
    expect(button.querySelector('.typing-row-label')?.textContent).toBe('Searching "launch dates"')
    expect(button.querySelector('.typing-row-label[data-running]')).toBeTruthy()
    expect(button.querySelector('.avatar-character[data-animated]')).toBeTruthy()
  })

  it('shows Classifying on the leader row while the team routes a post', () => {
    renderThread(
      [
        bubble('u1', 'user', 'Who should check the plan?'),
        { kind: 'typing', key: 'typing-lead', agentId: 'lead', classifying: true } as ThreadItem,
      ],
      [{ id: 'lead', name: 'Lead' }],
    )
    const button = screen.getByRole('button', { name: 'Lead: Classifying...' })
    expect(button.querySelector('.typing-row-label')?.textContent).toBe('Classifying...')
    expect(button.hasAttribute('disabled')).toBe(true)
  })

  it('keeps transient text out of team details and shows fallback status in the label', () => {
    const userBubble = bubble('u1', 'user', 'Please review the layout.')
    const pending = { kind: 'typing', key: 'typing-research', agentId: 'research' } as const
    const { rerenderItems } = renderThread(
      [userBubble, pending],
      [{ id: 'research', name: 'Research' }],
    )
    const button = screen.getByRole('button', { name: 'Research: Thinking' })
    expect(button.querySelector('.typing-row-label[data-thinking]')?.textContent).toBe('Thinking')
    expect(button.querySelector('.avatar-character[data-animated]')).toBeTruthy()
    expect(button.hasAttribute('disabled')).toBe(true)

    rerenderItems([userBubble, { ...pending, progress: 'I will check the layout.' }])
    expect(button.hasAttribute('disabled')).toBe(true)
    expect(button.textContent).toBe('Thinking')
    for (const progress of ['Retrying 2/3', 'Switching to model-b']) {
      rerenderItems([userBubble, { ...pending, progress }])
      expect(button.hasAttribute('disabled')).toBe(true)
      expect(button.textContent).toBe(progress)
      expect(button.getAttribute('aria-label')).toBe(`Research: ${progress}`)
    }
  })

  it('matches the activity avatar geometry to a message speaker and removes the dots pill', () => {
    const panel = readFileSync(fileURLToPath(new NodeURL('./panel.css', import.meta.url)), 'utf8')
    const block = (selector: string) => {
      const start = panel.indexOf(`\n${selector} {`)
      if (start < 0) throw new Error(`missing ${selector}`)
      return panel.slice(start, panel.indexOf('}', start))
    }
    expect(panel).not.toContain('.typing-row-dots')
    expect(panel).not.toContain('.typing-row-dot')
    expect(block('.message')).toContain('margin-top: var(--space-2)')
    const activity = block('.typing-row,\n.typing-group')
    expect(activity).toContain('margin-top: var(--space-2)')
    const speaker = block('.message-speaker')
    const toggle = block('.typing-row-toggle')
    expect(speaker).toContain('align-items: center')
    expect(toggle).toContain('align-items: center')
    expect(speaker).toContain('gap: var(--space-1-5)')
    expect(toggle).toContain('gap: var(--space-1-5)')
    expect(toggle).not.toMatch(/min-height|padding:\s*var\(--space-0\)/)
  })

  it('shows the short thinking label in Korean', () => {
    try {
      act(() => setCurrentLanguage('ko'))
      renderThread(
        [
          bubble('u1', 'user', 'Please review the layout.'),
          { kind: 'typing', key: 'typing-research', agentId: 'research' },
        ],
        [{ id: 'research', name: 'Research' }],
      )
      const button = screen.getByRole('button', { name: 'Research: 생각 중' })
      expect(button.querySelector('.typing-row-label')?.textContent).toBe('생각 중')
    } finally {
      act(() => setCurrentLanguage('en'))
    }
  })

  it('renders no activity row when no bot is working', () => {
    renderThread([bubble('u1', 'user', 'All done.')], [{ id: 'research', name: 'Research' }])
    expect(document.querySelector('.typing-row')).toBeNull()
    expect(screen.queryByText(/is typing/)).toBeNull()
  })

  it('follows the bottom when an activity row appears', () => {
    const { box, rerenderItems } = renderThread([bubble('u1', 'user', 'Hello')])
    expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight)
    box._scrollHeight = 2400
    act(() => {
      rerenderItems([
        bubble('u1', 'user', 'Hello'),
        { kind: 'typing', key: 'typing-writing', agentId: 'writing' },
      ])
    })
    expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight)

    box._scrollHeight = 2800
    act(() => {
      rerenderItems([
        bubble('u1', 'user', 'Hello'),
        { kind: 'typing', key: 'typing-research', agentId: 'research' },
        { kind: 'typing', key: 'typing-writing', agentId: 'writing' },
      ])
    })
    expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight)
  })
})

describe('Thread team activity group', () => {
  const crew = [
    { id: 'chief', name: 'Chief' },
    { id: 'research', name: 'Research' },
    { id: 'writing', name: 'Writing' },
  ]
  const searchWork = {
    state: 'running' as const,
    startedAt: 1_000,
    endedAt: null,
    steps: [
      {
        id: 's1',
        tool: 'web_search',
        title: 'Search GPU pricing',
        status: 'running' as const,
        startedAt: 1_000,
        endedAt: null,
        input: '{"q":"gpu pricing"}',
        output: null,
      },
    ],
    subagents: [],
  }
  const row = (agentId: string, extra: { work?: typeof searchWork } = {}) =>
    ({ kind: 'typing', key: `typing-${agentId}`, agentId, ...extra }) as const
  const group = (
    first: ReturnType<typeof row>,
    second: ReturnType<typeof row>,
    ...rest: ReturnType<typeof row>[]
  ): ThreadItem => ({ kind: 'typing-group', key: 'typing-group', rows: [first, second, ...rest] })
  const userBubble = bubble('u1', 'user', 'Please review the layout.')

  it('collapses working bots into one toggle and expands to one row per bot', () => {
    const { rerenderItems } = renderThread([userBubble, group(row('chief'), row('research'))], crew)
    const toggle = screen.getByRole('button', {
      name: 'Chief: Thinking, Research: Thinking',
    })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.textContent).toBe('Chief and Research are thinking…')
    expect(toggle.querySelectorAll('.avatar-stack .avatar')).toHaveLength(2)
    expect(screen.queryByRole('button', { name: 'Research: Thinking' })).toBeNull()

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('button', { name: 'Chief: Thinking' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Research: Thinking' })).toBeTruthy()

    rerenderItems([userBubble, group(row('chief'), row('research'), row('writing'))])
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(toggle.textContent).toBe('Chief and 2 others are thinking…')
    expect(screen.getByRole('button', { name: 'Writing: Thinking' })).toBeTruthy()

    rerenderItems([userBubble, group(row('chief'), row('writing'))])
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.queryByRole('button', { name: 'Research: Thinking' })).toBeNull()

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('button', { name: 'Chief: Thinking' })).toBeNull()

    fireEvent.click(toggle)
    rerenderItems([userBubble, row('chief')])
    expect(screen.getByRole('button', { name: 'Chief: Thinking' })).toBeTruthy()
    expect(document.querySelector('.typing-group')).toBeNull()

    rerenderItems([userBubble, group(row('chief'), row('research'))])
    expect(
      screen
        .getByRole('button', { name: 'Chief: Thinking, Research: Thinking' })
        .getAttribute('aria-expanded'),
    ).toBe('false')
  })

  it('shows the leader step, a bot count, and no dots pill for mixed activity', () => {
    const { rerenderItems } = renderThread(
      [userBubble, group(row('chief', { work: searchWork }), row('research'))],
      crew,
    )
    const toggle = screen.getByRole('button', {
      name: 'Chief: Searching "gpu pricing", Research: Thinking',
    })
    expect(toggle.textContent).toBe('Searching "gpu pricing"')
    expect(toggle.querySelector('[data-thinking]')).toBeNull()
    expect(toggle.querySelector('.typing-row-dots')).toBeNull()
    expect(toggle.querySelector('.avatar-character[data-animated]')).toBeTruthy()

    rerenderItems([
      userBubble,
      group(row('chief'), row('research'), row('writing', { work: searchWork })),
    ])
    expect(toggle.querySelector('.typing-row-dots')).toBeNull()
    expect(toggle.querySelectorAll('.typing-row-dot')).toHaveLength(0)
    expect(toggle.textContent).toBe('3 bots working')
  })
})

describe('Thread live work line', () => {
  it.each([true, false])(
    'dismisses thinking once reply text starts streaming (work trace: %s)',
    (hasTrace) => {
      const live = { ...run('Here is the beginning of the answer.'), progress: null }
      renderThread(
        buildTimeline({
          entries: [
            { message: message('u1', 'user', 'Explain this.'), delivery: { state: 'delivered' } },
          ],
          firstUnreadId: null,
          runs: hasTrace ? [live] : [],
          draft: live,
          subagents: [],
          now: NOW,
        }),
      )

      const thinking = screen.queryByTestId('work-live-thinking')
      if (hasTrace) {
        expect(thinking?.closest('[aria-hidden="true"]')).toBeTruthy()
      } else {
        expect(screen.queryByText('Thinking')).toBeNull()
      }
      expect(screen.getByText(live.draft)).toBeTruthy()
    },
  )

  it('keeps one live line while a turn moves from thinking to a tool step', () => {
    const started = NOW
    const doneStep = {
      id: 's1',
      tool: 'exec',
      title: 'Exec ls',
      status: 'done' as const,
      startedAt: started,
      endedAt: started + 1_000,
      input: 'ls',
      output: 'a',
    }
    const workItem = (steps: RunStep[]): ThreadItem => ({
      kind: 'work',
      key: 'work-1',
      work: { state: 'running', startedAt: started, endedAt: null, steps, subagents: [] },
    })
    const { rerenderItems } = renderThread([
      bubble('u1', 'user', 'Look around'),
      workItem([doneStep]),
    ])
    fireEvent.click(screen.getByRole('button', { name: 'Working' }))
    const line = screen.getByTestId('work-live-thinking')
    const title = line.querySelector('.step-title')
    expect(title?.textContent).toBe('Thinking')
    expect(line.querySelector('.status-mark')?.getAttribute('data-status')).toBe('running')

    const searching = {
      id: 's2',
      tool: 'web_search',
      title: 'Web search venue',
      status: 'running' as const,
      startedAt: started + 2_000,
      endedAt: null,
      input: '{"query":"venue notes"}',
      output: null,
    }
    act(() => {
      rerenderItems([bubble('u1', 'user', 'Look around'), workItem([doneStep, searching])])
    })
    const next = screen.getByTestId('work-live-step')
    expect(next).toBe(line)
    expect(next.querySelector('.step-title')).toBe(title)
    expect(next.querySelector('.step-title')?.textContent).toBe('Searching "venue notes"')
    expect(next.querySelector('.status-mark')?.getAttribute('data-status')).toBe('running')
    expect(screen.queryByTestId('work-live-thinking')).toBeNull()
  })
})

describe('Thread work reports', () => {
  it('shows reports between their tools inside the trace, with the reply below it', () => {
    const command = (id: string, seq: number, name: string): RunStep => ({
      id,
      seq,
      tool: 'shell',
      title: name,
      status: 'done',
      startedAt: NOW,
      endedAt: NOW,
      input: JSON.stringify({ command: name }),
      output: 'ok',
    })
    renderThread([
      bubble('question', 'user', 'Run the steps'),
      {
        kind: 'work',
        key: 'work-with-report',
        work: {
          state: 'done',
          startedAt: NOW,
          endedAt: NOW + 2_000,
          steps: [command('first', 4, 'printf first'), command('second', 6, 'printf second')],
          subagents: [],
          progressNotes: [{ id: 'report', seq: 5, at: NOW, text: 'First check finished.' }],
        },
      },
      bubble('answer', 'assistant', 'Both checks are done.'),
    ])
    expect(screen.queryByText('First check finished.')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Worked for 2s' }))
    const steps = screen.getByRole('list', { name: 'Steps' })
    expect(
      Array.from(
        steps.children,
        (row) => row.querySelector('.step-detail-text')?.textContent ?? row.textContent,
      ),
    ).toEqual(['printf first', 'First check finished.', 'printf second'])
    expect(steps.contains(screen.getByText('Both checks are done.'))).toBe(false)
  })
})

const SCROLL_BUTTON = /Scroll to bottom/

describe('Thread stick-to-bottom', () => {
  it('follows streaming growth while at the bottom, then pauses on wheel-away', () => {
    const { box, rerenderItems } = renderThread([bubble('u1', 'user', 'Hello'), streaming('Hi')])
    expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight)
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()

    act(() => {
      rerenderItems([bubble('u1', 'user', 'Hello'), streaming('Hi there')])
    })
    expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight)
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()

    box._scrollHeight = 2600
    fireEvent.wheel(box, { deltaY: -40 })
    expect(screen.getByRole('button', { name: 'Scroll to bottom' })).toBeTruthy()

    const pausedTop = 100
    box._scrollTop = pausedTop
    act(() => {
      rerenderItems([bubble('u1', 'user', 'Hello'), streaming('Hi there, friend')])
    })
    expect(box.scrollTop).toBe(pausedTop)
    const button = screen.getByRole('button', { name: 'Scroll to bottom, new messages' })
    expect(button.querySelector('.scroll-to-bottom-dot')).toBeTruthy()
    expect(button.querySelector('.scroll-to-bottom-count')).toBeNull()
    expect(button.textContent ?? '').not.toMatch(/new message/i)
  })

  it('keeps moving smoothly to the latest bottom as a draft grows', () => {
    const { box, rerenderItems } = renderThread([bubble('u1', 'user', 'Hello'), streaming('Draft')])
    fireEvent.wheel(box, { deltaY: -20 })
    box._scrollTop = 50
    box._scrollHeight = 3000
    fireEvent.scroll(box)
    const advance = controlScrollFrames()

    fireEvent.click(screen.getByRole('button', { name: /Scroll to bottom/ }))
    expect(box.scrollTop).toBe(50)
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()

    advance(4)
    expect(box.scrollTop).toBeGreaterThan(50)
    expect(box.scrollTop).toBeLessThan(2600)
    const beforeGrowth = box.scrollTop
    box._scrollHeight = 3480
    rerenderItems([bubble('u1', 'user', 'Hello'), streaming('Draft grew while scrolling')])
    expect(box.scrollTop).toBe(beforeGrowth)
    advance()
    expect(box.scrollTop).toBeGreaterThan(beforeGrowth)
    expect(box.scrollTop).toBeLessThan(3080)

    advance(60)
    expect(atTrueBottom(box)).toBe(true)
    expect(box.scrollTop).toBe(3080)
    expect(box.contains(document.querySelector('[data-streaming="true"]'))).toBe(true)
  })

  it('lets manual scrolling interrupt a smooth jump', () => {
    const { box, rerenderItems } = renderThread([bubble('u1', 'user', 'Hello'), streaming('Draft')])
    fireEvent.wheel(box, { deltaY: -20 })
    box._scrollTop = 50
    box._scrollHeight = 3000
    fireEvent.scroll(box)
    const advance = controlScrollFrames()

    fireEvent.click(screen.getByRole('button', { name: /Scroll to bottom/ }))
    advance(4)
    const interruptedTop = box.scrollTop
    fireEvent.wheel(box, { deltaY: -20 })
    box._scrollHeight = 3480
    rerenderItems([bubble('u1', 'user', 'Hello'), streaming('Draft grew after scrolling')])
    advance(60)

    expect(box.scrollTop).toBe(interruptedTop)
    expect(screen.getByRole('button', { name: /Scroll to bottom/ })).toBeTruthy()
  })

  it('jumps instantly when the user prefers reduced motion', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce') }))
    const { box } = renderThread([bubble('u1', 'user', 'Hello'), streaming('Draft')])
    fireEvent.wheel(box, { deltaY: -20 })
    box._scrollTop = 40
    fireEvent.scroll(box)
    const scrollTo = vi.mocked(Element.prototype.scrollTo)
    scrollTo.mockClear()

    fireEvent.click(screen.getByRole('button', { name: 'Scroll to bottom' }))
    expect(scrollTo).not.toHaveBeenCalled()
    expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight)
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()
  })

  it('scrolls to the bottom and resumes when the user sends another message', () => {
    const { box, rerenderItems } = renderThread([
      bubble('u1', 'user', 'Hello'),
      streaming('Still going'),
    ])
    fireEvent.wheel(box, { deltaY: -30 })
    box._scrollTop = 80
    fireEvent.scroll(box)
    expect(screen.getByRole('button', { name: 'Scroll to bottom' })).toBeTruthy()

    act(() => {
      rerenderItems([
        bubble('u1', 'user', 'Hello'),
        bubble('a1', 'assistant', 'First reply'),
        bubble('u2', 'user', 'And another thing', { state: 'sending' }),
        streaming(''),
      ])
    })
    expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight)
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()
  })

  it('floats a round Scroll to bottom button over the thread without a strip', async () => {
    const readCss = (name: string) =>
      readFileSync(fileURLToPath(new URL(name, import.meta.url)), 'utf8')
    const style = document.createElement('style')
    style.textContent = `${readCss('./tokens.css')}\n${readCss('./panel.css')}`
    document.head.append(style)
    try {
      await import('./Markdown')
      const items = [
        bubble('u1', 'user', 'Please save that and link it from the weekly page.'),
        bubble(
          'a1',
          'assistant',
          'Done. See [the example page](https://example.com/weekly) for the format.',
        ),
      ]
      const { box } = renderThread(items)
      const link = await screen.findByRole('link', { name: 'the example page' })

      box._clientHeight = 148
      box._scrollHeight = 1800
      fireEvent.wheel(box, { deltaY: -120 })
      box._scrollTop = 0
      fireEvent.scroll(box)

      const button = screen.getByRole('button', { name: 'Scroll to bottom' })
      const frame = box.parentElement
      const bar = button.closest('.scroll-to-bottom-bar')
      expect(frame?.classList.contains('thread-frame')).toBe(true)
      expect(bar).toBeInstanceOf(HTMLElement)
      expect(box.contains(link)).toBe(true)
      expect(box.contains(button)).toBe(false)
      expect(bar?.parentElement).toBe(frame)
      expect(
        box.compareDocumentPosition(bar as Node) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy()
      expect(button.textContent ?? '').not.toMatch(/new message/i)

      button.focus()
      expect(document.activeElement).toBe(button)

      const frameStyle = getComputedStyle(frame as HTMLElement)
      const scrollerStyle = getComputedStyle(box)
      const barStyle = getComputedStyle(bar as HTMLElement)
      const buttonStyle = getComputedStyle(button)

      expect(frameStyle.position).toBe('relative')
      expect(scrollerStyle.overflowY).toBe('auto')
      expect(barStyle.position).toBe('absolute')
      expect(['', 'transparent', 'rgba(0, 0, 0, 0)']).toContain(barStyle.backgroundColor)
      expect(barStyle.pointerEvents).toBe('none')
      expect(buttonStyle.width).toBe(buttonStyle.height)
      expect(buttonStyle.width).toBe('30px')
      expect(parseFloat(buttonStyle.borderRadius)).toBeGreaterThanOrEqual(15)
    } finally {
      style.remove()
    }
  })
})

describe('Thread scroll-to-bottom bar', () => {
  it('keeps the bar mounted so a button that appears behind an open modal stays hidden', () => {
    const items = [
      bubble('u1', 'user', 'Please save that and link it from the weekly page.'),
      bubble('a1', 'assistant', 'Done.'),
    ]
    const { box } = renderThread(items)
    const bar = box.parentElement?.querySelector('.scroll-to-bottom-bar')
    expect(bar).toBeInstanceOf(HTMLElement)
    expect(screen.queryByRole('button', { name: 'Scroll to bottom' })).toBeNull()

    bar?.setAttribute('aria-hidden', 'true')
    box._clientHeight = 148
    box._scrollHeight = 1800
    fireEvent.wheel(box, { deltaY: -120 })
    box._scrollTop = 0
    fireEvent.scroll(box)

    const button = document.querySelector('button.scroll-to-bottom')
    expect(button).toBeInstanceOf(HTMLElement)
    expect(button?.closest('[aria-hidden="true"]')).toBe(bar)
  })
})

describe('Thread scroll-to-bottom distance', () => {
  function scrollUp(box: ScrollBox, px: number) {
    const bottom = box.scrollHeight - box.clientHeight
    box._scrollTop = bottom - px
    fireEvent.scroll(box)
  }

  it.each<{ name: string; activity: ThreadItem }>([
    {
      name: 'before reply text arrives',
      activity: {
        kind: 'work',
        key: 'work-1',
        work: { state: 'running', startedAt: NOW, endedAt: null, steps: [], subagents: [] },
      },
    },
    { name: 'while a reply streams', activity: streaming('Hi') },
    {
      name: 'during team activity',
      activity: { kind: 'typing', key: 'typing-research', agentId: 'research' },
    },
  ])('shows three dots in the jump button $name', ({ activity }) => {
    const messages = [bubble('u1', 'user', 'Hello'), bubble('a0', 'assistant', 'Earlier reply')]
    const { box, rerenderItems } = renderThread([...messages, activity])
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()

    scrollUp(box, Math.max(320, box.clientHeight / 2) + 1)
    const button = screen.getByRole('button', { name: SCROLL_BUTTON })
    expect(button.querySelectorAll('.scroll-to-bottom-activity > span')).toHaveLength(3)
    expect(button.querySelector('svg')).toBeNull()

    act(() => rerenderItems(messages))
    expect(button.querySelector('.scroll-to-bottom-activity')).toBeNull()
    expect(button.querySelector('svg')).toBeTruthy()
    fireEvent.click(button)
    expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight)
  })

  it('mounts the jump-button dots only while the button is visible', () => {
    const { box } = renderThread([bubble('u1', 'user', 'Hello'), streaming('Hi')])
    const button = document.querySelector('button.scroll-to-bottom')
    expect(button).toBeInstanceOf(HTMLElement)
    expect(button?.hasAttribute('data-visible')).toBe(false)
    expect(button?.querySelector('.scroll-to-bottom-activity')).toBeNull()
    expect(button?.querySelectorAll('.scroll-to-bottom-activity > span')).toHaveLength(0)

    scrollUp(box, Math.max(320, box.clientHeight / 2) + 1)
    expect(button?.hasAttribute('data-visible')).toBe(true)
    expect(button?.querySelectorAll('.scroll-to-bottom-activity > span')).toHaveLength(3)

    scrollUp(box, 0)
    expect(button?.hasAttribute('data-visible')).toBe(false)
    expect(button?.querySelector('.scroll-to-bottom-activity')).toBeNull()
  })

  it('hides Scroll to bottom on a short scroll and shows it past the jump distance', () => {
    const { box } = renderThread([bubble('u1', 'user', 'Hello'), streaming('Hi')])
    const threshold = Math.max(320, box.clientHeight / 2)

    scrollUp(box, 100)
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()

    scrollUp(box, threshold)
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()

    scrollUp(box, threshold + 1)
    const button = screen.getByRole('button', { name: 'Scroll to bottom' })
    expect(button.hasAttribute('data-visible')).toBe(true)
    expect(button.hasAttribute('inert')).toBe(false)

    scrollUp(box, 100)
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()
    expect(button.isConnected).toBe(true)
    expect(button.hasAttribute('data-visible')).toBe(false)
    expect(button.hasAttribute('inert')).toBe(true)
    expect(button.getAttribute('aria-hidden')).toBe('true')
    const held = box.scrollTop
    fireEvent.click(button)
    expect(box.scrollTop).toBe(held)
  })

  it('shows the badge when a new message arrives a short way up', () => {
    const start = [bubble('u1', 'user', 'Hello'), bubble('a0', 'assistant', 'Earlier reply')]
    const { box, rerenderItems } = renderThread(start)
    scrollUp(box, 100)
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()
    const held = box.scrollTop

    act(() => {
      rerenderItems([...start, bubble('a1', 'assistant', 'A new reply')])
    })

    const button = screen.getByRole('button', { name: 'Scroll to bottom, New message' })
    expect(button.querySelector('.scroll-to-bottom-count')?.textContent).toBe('1')
    expect(box.scrollTop).toBe(held)
  })

  it('shows the dot when a stream grows a short way up', () => {
    const start = [bubble('u1', 'user', 'Hello'), streaming('Hi')]
    const { box, rerenderItems } = renderThread(start)
    scrollUp(box, 100)
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()

    act(() => {
      rerenderItems([bubble('u1', 'user', 'Hello'), streaming('Hi there')])
    })

    const button = screen.getByRole('button', { name: 'Scroll to bottom, new messages' })
    expect(button.querySelector('.scroll-to-bottom-dot')).toBeTruthy()
    expect(button.querySelector('.scroll-to-bottom-count')).toBeNull()
  })

  it('keeps the last row visible when the composer grows while following', () => {
    let notify: ResizeObserverCallback | null = null
    class FakeResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        notify = callback
      }
      observe() {}
      unobserve() {}
      disconnect() {
        notify = null
      }
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)

    const { box } = renderThread([bubble('u1', 'user', 'Hello'), streaming('Hi')])
    box._clientHeight = 400
    box._scrollHeight = 2000
    box._scrollTop = 1600
    fireEvent.scroll(box)
    const last = document.querySelector('.thread')?.lastElementChild
    if (!(last instanceof HTMLElement)) throw new Error('missing last row')
    box.getBoundingClientRect = () => new DOMRect(0, 0, 400, box.clientHeight)
    last.getBoundingClientRect = () => new DOMRect(0, 1940 - box.scrollTop, 100, 24)

    box._clientHeight = 300
    act(() => {
      notify?.([{ target: box } as unknown as ResizeObserverEntry], {} as ResizeObserver)
    })

    const top = last.getBoundingClientRect().top - box.getBoundingClientRect().top
    const paddingBottom = box.scrollHeight - 1940 - last.getBoundingClientRect().height
    expect(top).toBeGreaterThanOrEqual(0)
    expect(box.clientHeight - (top + last.getBoundingClientRect().height)).toBeCloseTo(
      paddingBottom,
      0,
    )
  })

  it('keeps a running work row header visible when the composer grows', () => {
    let notify: ResizeObserverCallback | null = null
    class FakeResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        notify = callback
      }
      observe() {}
      unobserve() {}
      disconnect() {
        notify = null
      }
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)

    const step: RunStep = {
      id: 'step-1',
      tool: 'search',
      title: 'Search shared notes',
      status: 'running',
      startedAt: NOW,
      endedAt: null,
      input: null,
      output: null,
    }
    const work: ThreadItem = {
      kind: 'work',
      key: 'work-1',
      work: { state: 'running', startedAt: NOW, endedAt: null, steps: [step], subagents: [] },
    }
    const { box } = renderThread([bubble('u1', 'user', 'Hello'), work])
    box._clientHeight = 400
    box._scrollHeight = 1000
    box._scrollTop = 600
    fireEvent.scroll(box)
    const last = document.querySelector('.thread')?.lastElementChild
    if (!(last instanceof HTMLElement)) throw new Error('missing work row')
    box.getBoundingClientRect = () => new DOMRect(0, 0, 400, box.clientHeight)
    last.getBoundingClientRect = () => new DOMRect(0, 664 - box.scrollTop, 100, 300)

    box._clientHeight = 300
    act(() => {
      notify?.([{ target: box } as unknown as ResizeObserverEntry], {} as ResizeObserver)
    })

    expect(box.scrollTop).toBe(664)
    expect(last.getBoundingClientRect().top - box.getBoundingClientRect().top).toBe(0)
  })

  it('stays following after a composer resize', () => {
    let notify: ResizeObserverCallback | null = null
    class FakeResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        notify = callback
      }
      observe() {}
      unobserve() {}
      disconnect() {
        notify = null
      }
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)

    const reports: boolean[] = []
    const step: RunStep = {
      id: 'step-1',
      tool: 'search',
      title: 'Search shared notes',
      status: 'running',
      startedAt: NOW,
      endedAt: null,
      input: null,
      output: null,
    }
    const work: ThreadItem = {
      kind: 'work',
      key: 'work-1',
      work: { state: 'running', startedAt: NOW, endedAt: null, steps: [step], subagents: [] },
    }
    const { box } = renderThread([bubble('u1', 'user', 'Hello'), work], {
      onFollowingChange: (following) => reports.push(following),
    })
    box._clientHeight = 400
    box._scrollHeight = 1000
    box._scrollTop = 600
    fireEvent.scroll(box)
    const last = document.querySelector('.thread')?.lastElementChild
    if (!(last instanceof HTMLElement)) throw new Error('missing work row')
    box.getBoundingClientRect = () => new DOMRect(0, 0, 400, box.clientHeight)
    last.getBoundingClientRect = () => new DOMRect(0, 664 - box.scrollTop, 100, 300)

    box._clientHeight = 300
    act(() => {
      notify?.([{ target: box } as unknown as ResizeObserverEntry], {} as ResizeObserver)
    })
    act(() => {
      fireEvent.scroll(box)
    })

    expect(reports.at(-1)).toBe(true)
  })

  it('keeps a scrolled-up position when the composer grows', () => {
    let notify: ResizeObserverCallback | null = null
    class FakeResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        notify = callback
      }
      observe() {}
      unobserve() {}
      disconnect() {
        notify = null
      }
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)

    const { box } = renderThread([bubble('u1', 'user', 'Hello'), streaming('Hi')])
    box._clientHeight = 400
    box._scrollHeight = 2000
    box._scrollTop = 1000
    fireEvent.scroll(box)
    const held = box.scrollTop

    box._clientHeight = 300
    act(() => {
      notify?.([{ target: box } as unknown as ResizeObserverEntry], {} as ResizeObserver)
    })

    expect(box.scrollTop).toBe(held)
  })

  it('shows Scroll to bottom when a resize pushes the gap past the jump distance', () => {
    let notify: ResizeObserverCallback | null = null
    class FakeResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        notify = callback
      }
      observe() {}
      unobserve() {}
      disconnect() {
        notify = null
      }
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)

    const { box } = renderThread([bubble('u1', 'user', 'Hello'), streaming('Hi')])
    box._clientHeight = 1000
    box._scrollHeight = 3000
    fireEvent.wheel(box, { deltaY: -40 })
    scrollUp(box, 400)
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()

    box._clientHeight = 400
    box._scrollTop = box.scrollHeight - box.clientHeight - 400
    act(() => {
      notify?.([], {} as ResizeObserver)
    })

    expect(screen.getByRole('button', { name: 'Scroll to bottom' })).toBeTruthy()
  })
})

describe('Thread stream scroll hold', () => {
  function deferFrames(): () => void {
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.push(callback)
      return frames.length
    })
    return () => {
      let guard = 0
      while (frames.length > 0 && guard < 30) {
        const pending = frames.splice(0, frames.length)
        for (const frame of pending) frame(0)
        guard += 1
      }
    }
  }

  function paintScrollbar(box: HTMLElement) {
    Object.defineProperty(box, 'clientWidth', { configurable: true, value: 400 })
    Object.defineProperty(box, 'offsetWidth', { configurable: true, value: 420 })
    Object.defineProperty(box, 'clientHeight', { configurable: true, value: 400 })
    Object.defineProperty(box, 'offsetHeight', { configurable: true, value: 400 })
    box.getBoundingClientRect = () =>
      ({
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: 420,
        bottom: 400,
        width: 420,
        height: 400,
        toJSON: () => ({}),
      }) as DOMRect
  }

  it.each(['following the bottom', 'reading higher up'])(
    'handles automatic work expansion and the completed reply while %s',
    (position) => {
      let notify: ResizeObserverCallback | null = null
      class FakeResizeObserver {
        constructor(callback: ResizeObserverCallback) {
          notify = callback
        }
        observe() {}
        disconnect() {
          notify = null
        }
      }
      vi.stubGlobal('ResizeObserver', FakeResizeObserver)
      const getBounds = HTMLElement.prototype.getBoundingClientRect
      const bounds = vi
        .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
        .mockImplementation(function (this: HTMLElement) {
          return this.classList.contains('work-toggle')
            ? new DOMRect(0, 120, 100, 24)
            : getBounds.call(this)
        })

      try {
        const question = bubble('u1', 'user', 'Check the plan')
        const work: Extract<ThreadItem, { kind: 'work' }> = {
          kind: 'work',
          key: 'live-work',
          work: { state: 'running', startedAt: NOW, endedAt: null, steps: [], subagents: [] },
        }
        const { box, rerenderItems } = renderThread([question, work], { compactWorkTrace: true })
        paintScrollbar(box)
        expect(atTrueBottom(box)).toBe(true)

        const following = position === 'following the bottom'
        if (!following) {
          fireEvent.wheel(box, { deltaY: -100 })
          box._scrollTop -= 400
          fireEvent.scroll(box)
        }
        const heldTop = box.scrollTop
        const checkPosition = () => {
          expect(box.scrollTop).toBe(following ? box.scrollHeight - box.clientHeight : heldTop)
        }
        const update = (items: ThreadItem[]) => {
          box._scrollHeight = box.scrollHeight + 120
          act(() => rerenderItems(items))
          checkPosition()
        }

        const firstReport = { id: 'first', at: NOW, text: 'I will check the plan.' }
        const firstUpdate = { ...work, work: { ...work.work, progressNotes: [firstReport] } }
        update([question, firstUpdate])
        expect(screen.getByText('I will check the plan.')).toBeTruthy()

        box._scrollHeight += 80
        act(() => notify?.([], {} as ResizeObserver))
        checkPosition()

        const secondUpdate = {
          ...work,
          work: {
            ...work.work,
            progressNotes: [
              firstReport,
              { id: 'second', at: NOW + 1_000, text: 'The checks passed.' },
            ],
          },
        }
        update([question, secondUpdate])
        expect(screen.getByText('The checks passed.')).toBeTruthy()

        const writing: typeof work = { ...work, work: { ...secondUpdate.work, replyStarted: true } }
        update([question, writing, streaming('Writing the result')])
        expect(screen.getByText('Writing the result')).toBeTruthy()

        const completed: typeof work = {
          ...work,
          work: { ...writing.work, state: 'done', endedAt: NOW + 2_000 },
        }
        update([question, completed, bubble('a1', 'assistant', 'The plan is ready.')])
        expect(screen.getByText('The plan is ready.')).toBeTruthy()
      } finally {
        bounds.mockRestore()
      }
    },
  )

  it.each(['work trace', 'tool detail'])(
    'holds the viewport when a visible %s opens',
    (opening) => {
      let notify: ResizeObserverCallback | null = null
      class FakeResizeObserver {
        constructor(callback: ResizeObserverCallback) {
          notify = callback
        }
        observe() {}
        disconnect() {
          notify = null
        }
      }
      vi.stubGlobal('ResizeObserver', FakeResizeObserver)

      const step: RunStep = {
        id: 'check',
        tool: 'shell',
        title: 'Check the result',
        status: 'done',
        startedAt: NOW,
        endedAt: NOW + 1_000,
        input: null,
        output: 'Ready',
        kind: 'shell',
        purpose: 'Check the result',
      }
      const work: ThreadItem = {
        kind: 'work',
        key: 'work-1',
        work: {
          state: 'done',
          startedAt: NOW,
          endedAt: NOW + 1_000,
          steps: [step],
          subagents: [],
        },
      }
      const question = bubble('u1', 'user', 'Check the result')
      const { box } = renderThread([question, work])
      const traceToggle = screen.getByRole('button', { name: /^Worked/ })
      if (opening === 'tool detail') fireEvent.click(traceToggle)
      const toggle =
        opening === 'tool detail'
          ? screen.getByRole('button', { name: 'Check the result' })
          : traceToggle
      paintScrollbar(box)
      toggle.getBoundingClientRect = () => new DOMRect(0, 120, 100, 24)
      expect(atTrueBottom(box)).toBe(true)
      const heldTop = box.scrollTop

      fireEvent.click(toggle)
      box._scrollHeight = box.scrollHeight + 160
      act(() => notify?.([], {} as ResizeObserver))

      expect(toggle.getAttribute('aria-expanded')).toBe('true')
      expect(box.scrollTop).toBe(heldTop)

      box.scrollTop = box.scrollHeight - box.clientHeight
      fireEvent.scroll(box)
      box._scrollHeight += 120
      act(() => notify?.([], {} as ResizeObserver))
      expect(atTrueBottom(box)).toBe(true)
    },
  )

  it.each(['reading inside the reply', 'at the bottom'])(
    'keeps the view in place when a streamed turn ends while %s',
    (position) => {
      let notify: ResizeObserverCallback | null = null
      class FakeResizeObserver {
        constructor(callback: ResizeObserverCallback) {
          notify = callback
        }
        observe() {}
        disconnect() {
          notify = null
        }
      }
      vi.stubGlobal('ResizeObserver', FakeResizeObserver)
      const rows = () => Array.from(document.querySelectorAll<HTMLElement>('.thread > *'))
      const heightOf = (row: HTMLElement) =>
        20 * (1 + Math.ceil((row.textContent ?? '').length / 40))
      const topOf = (row: HTMLElement) => {
        let top = 0
        for (const other of rows()) {
          if (other === row) break
          top += heightOf(other)
        }
        return top
      }
      const contentHeight = () => rows().reduce((sum, row) => sum + heightOf(row), 0)
      const bottom = () => Math.max(0, contentHeight() - 400)
      const rowAt = (y: number) =>
        rows().find((row) => y >= topOf(row) && y < topOf(row) + heightOf(row))
      const offsetTop = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetTop')
      Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
        configurable: true,
        get(this: HTMLElement) {
          const row = this.closest<HTMLElement>('.thread > *')
          return row ? topOf(row) : 0
        },
      })
      Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
        configurable: true,
        get: () => Math.max(400, contentHeight()),
      })
      Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
        configurable: true,
        get(this: ScrollBox) {
          this._scrollTop = Math.min(bottom(), Math.max(0, this._scrollTop ?? 0))
          return this._scrollTop
        },
        set(this: ScrollBox, value: number) {
          this._scrollTop = Math.min(bottom(), Math.max(0, value))
        },
      })
      const bounds = vi
        .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
        .mockImplementation(function (this: HTMLElement) {
          const row = this.closest<HTMLElement>('.thread > *')
          if (!row) return new DOMRect(0, 0, 420, 400)
          return new DOMRect(0, topOf(row) - scrollerBox().scrollTop, 420, heightOf(row))
        })
      Object.defineProperty(document, 'elementsFromPoint', {
        configurable: true,
        value: (_x: number, y: number) => {
          const row = rowAt(scrollerBox().scrollTop + y)
          return row ? [row] : []
        },
      })

      try {
        const reply = Array.from({ length: 80 }, (_, line) => `Line ${String(line)} of the reply.`)
        const answer: Message = {
          ...message('a1', 'assistant', reply.join(' ')),
          timestamp: NOW + 4_000,
          serverTurnId: 'run-1',
        }
        const turn = (draft: string, state: Run['state'] = 'running'): Run => ({
          ...run(draft),
          state,
          progress: null,
          statusLine: true,
          endedAt: state === 'running' ? null : NOW + 5_000,
        })
        const asked = [1, 2, 3].flatMap((n) => [
          message(`q${String(n)}`, 'user', `Earlier question ${String(n)}. `.repeat(6)),
          message(`r${String(n)}`, 'assistant', `Earlier answer ${String(n)}. `.repeat(12)),
        ])
        asked.push(message('u1', 'user', 'Write the long reply'))
        const timeline = (entries: Message[], current: Run, draft: Run | null) =>
          buildTimeline({
            entries: entries.map((entry) => ({ message: entry, delivery: { state: 'delivered' } })),
            firstUnreadId: null,
            runs: [current],
            draft,
            subagents: [],
            now: NOW + 6_000,
          })
        const live = turn(answer.text)
        const { box, rerenderItems } = renderThread(timeline(asked, live, live), {
          compactWorkTrace: true,
        })
        act(() => notify?.([], {} as ResizeObserver))
        expect(atTrueBottom(box)).toBe(true)

        const reading = position === 'reading inside the reply'
        if (reading) {
          fireEvent.wheel(box, { deltaY: -100, clientY: 200 })
          box.scrollTop -= 200
          fireEvent.scroll(box)
          expect(rowAt(box.scrollTop + 200)).toBe(rows().at(-1))
        }
        const heldTop = box.scrollTop
        const ended: Message = {
          ...answer,
          workTurn: { id: 'run-1', state: 'done', startedAt: NOW, endedAt: NOW + 5_000 },
        }
        for (const items of [
          timeline([...asked, answer], live, null),
          timeline([...asked, answer], turn(''), turn('')),
          timeline([...asked, ended], turn('', 'done'), null),
        ]) {
          act(() => rerenderItems(items, { compactWorkTrace: true }))
          act(() => notify?.([], {} as ResizeObserver))
          if (reading) {
            expect(box.scrollTop).toBe(heldTop)
            expect(rowAt(box.scrollTop + 200)?.dataset.messageId).toBe('a1')
          } else {
            expect(atTrueBottom(box)).toBe(true)
          }
        }
      } finally {
        if (offsetTop) Object.defineProperty(HTMLElement.prototype, 'offsetTop', offsetTop)
        bounds.mockRestore()
        Reflect.deleteProperty(document, 'elementsFromPoint')
      }
    },
  )

  function grow(rerenderItems: (next: ThreadItem[]) => void, draft: string, box: ScrollBox) {
    box._scrollHeight = (box._scrollHeight ?? box.scrollHeight) + 80
    act(() => {
      rerenderItems([bubble('u1', 'user', 'Hello'), streaming(draft)])
    })
  }

  it('does not resume inside the near-bottom band after a short scroll up', () => {
    const { box, rerenderItems } = renderThread([bubble('u1', 'user', 'Hello'), streaming('Hi')])
    const bottom = box.scrollHeight - box.clientHeight
    fireEvent.wheel(box, { deltaY: -24 })
    box._scrollTop = bottom - 40
    fireEvent.scroll(box)

    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()
    const held = box.scrollTop
    grow(rerenderItems, 'Hi there, still writing', box)
    expect(box.scrollTop).toBe(held)
    expect(screen.getByRole('button', { name: /Scroll to bottom/ })).toBeTruthy()
  })

  it('resumes following only at the true bottom', () => {
    const { box, rerenderItems } = renderThread([bubble('u1', 'user', 'Hello'), streaming('Hi')])
    const bottom = box.scrollHeight - box.clientHeight
    fireEvent.wheel(box, { deltaY: -24 })
    box._scrollTop = bottom - 5
    fireEvent.scroll(box)
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()
    const held = box.scrollTop
    grow(rerenderItems, 'Hi there, still paused', box)
    expect(box.scrollTop).toBe(held)

    const nextBottom = box.scrollHeight - box.clientHeight
    box._scrollTop = nextBottom - 2
    fireEvent.scroll(box)
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()
    grow(rerenderItems, 'Hi there', box)
    expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight)
  })

  it('treats a momentum scroll inside the near-bottom band as leaving follow', () => {
    const { box, rerenderItems } = renderThread([bubble('u1', 'user', 'Hello'), streaming('Hi')])
    const bottom = box.scrollHeight - box.clientHeight
    box._scrollTop = bottom - 36
    fireEvent.scroll(box)
    const held = box.scrollTop
    grow(rerenderItems, 'Hi there, momentum', box)
    expect(box.scrollTop).toBe(held)
    expect(screen.getByRole('button', { name: /Scroll to bottom/ })).toBeTruthy()
  })

  it('a wheel during a pending follow is not snapped back to the bottom', () => {
    const { box, rerenderItems } = renderThread([bubble('u1', 'user', 'Hello'), streaming('Hi')])
    const flush = deferFrames()
    grow(rerenderItems, 'Hi there', box)
    fireEvent.wheel(box, { deltaY: -48 })
    box._scrollTop = 220
    act(() => flush())
    fireEvent.scroll(box)
    expect(box.scrollTop).toBe(220)
    expect(screen.getByRole('button', { name: /Scroll to bottom/ })).toBeTruthy()
  })

  it('a touch drag during a pending follow is not snapped back to the bottom', () => {
    const { box, rerenderItems } = renderThread([bubble('u1', 'user', 'Hello'), streaming('Hi')])
    const flush = deferFrames()
    grow(rerenderItems, 'Hi there', box)
    fireEvent.touchStart(box, { touches: [{ clientY: 80 }] })
    fireEvent.touchMove(box, { touches: [{ clientY: 140 }] })
    box._scrollTop = 240
    act(() => flush())
    fireEvent.scroll(box)
    expect(box.scrollTop).toBe(240)
    expect(screen.getByRole('button', { name: /Scroll to bottom/ })).toBeTruthy()
  })

  it.each(['ArrowUp', 'PageUp', 'Home'])(
    'a %s during a pending follow is not snapped back',
    (key) => {
      const { box, rerenderItems } = renderThread([bubble('u1', 'user', 'Hello'), streaming('Hi')])
      const flush = deferFrames()
      grow(rerenderItems, 'Hi there', box)
      fireEvent.keyDown(box, { key })
      box._scrollTop = 180
      act(() => flush())
      fireEvent.scroll(box)
      expect(box.scrollTop).toBe(180)
      expect(screen.getByRole('button', { name: /Scroll to bottom/ })).toBeTruthy()
    },
  )

  it('keeps a PageUp pause when the key lands inside the near-bottom band', () => {
    const { box, rerenderItems } = renderThread([bubble('u1', 'user', 'Hello'), streaming('Hi')])
    const bottom = box.scrollHeight - box.clientHeight
    fireEvent.keyDown(box, { key: 'PageUp' })
    box._scrollTop = bottom - 40
    fireEvent.scroll(box)
    const held = box.scrollTop
    grow(rerenderItems, 'Hi there', box)
    expect(box.scrollTop).toBe(held)
    expect(screen.getByRole('button', { name: /Scroll to bottom/ })).toBeTruthy()
  })

  it('stops following on ArrowUp before the next chunk', () => {
    const { box, rerenderItems } = renderThread([bubble('u1', 'user', 'Hello'), streaming('Hi')])
    fireEvent.keyDown(box, { key: 'ArrowUp' })
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()
    const bottom = box.scrollHeight - box.clientHeight
    box._scrollTop = bottom - 20
    fireEvent.scroll(box)
    const held = box.scrollTop
    grow(rerenderItems, 'Hi there', box)
    expect(box.scrollTop).toBe(held)
  })

  it('a scrollbar drag cancels a pending follow and holds inside the near-bottom band', () => {
    const { box, rerenderItems } = renderThread([bubble('u1', 'user', 'Hello'), streaming('Hi')])
    paintScrollbar(box)
    const flush = deferFrames()
    grow(rerenderItems, 'Hi there', box)
    fireEvent.pointerDown(box, { clientX: 410, clientY: 160, button: 0 })
    box._scrollTop = 200
    act(() => flush())
    expect(box.scrollTop).toBe(200)

    const bottom = box.scrollHeight - box.clientHeight
    box._scrollTop = bottom - 48
    fireEvent.scroll(box)
    const held = box.scrollTop
    grow(rerenderItems, 'Hi there, more', box)
    expect(box.scrollTop).toBe(held)
    expect(screen.getByRole('button', { name: /Scroll to bottom/ })).toBeTruthy()
  })

  it('does not pause follow on ArrowDown or a zoom wheel', () => {
    const { box } = renderThread([bubble('u1', 'user', 'Hello'), streaming('Hi')])
    fireEvent.keyDown(box, { key: 'ArrowDown' })
    fireEvent.wheel(box, { deltaY: -40, ctrlKey: true })
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()
    expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight)
  })

  it('holds incoming rows out of the thread while a pointer drag selects text', () => {
    const { rerenderItems } = renderThread([
      bubble('u1', 'user', 'Hello'),
      bubble('a1', 'assistant', 'Original reply text'),
    ])
    const target = screen.getByText('Original reply text')
    fireEvent.pointerDown(target, { button: 0, clientX: 20, clientY: 20 })
    act(() => {
      rerenderItems([
        bubble('u1', 'user', 'Hello'),
        bubble('a1', 'assistant', 'Original reply text'),
        {
          kind: 'bubble',
          key: 'p1',
          message: { ...message('p1', 'assistant', 'Progress note'), progressNote: true },
          delivery: { state: 'delivered' },
        },
      ])
    })
    expect(screen.queryByText('Progress note')).toBeNull()

    fireEvent.pointerUp(window, { button: 0, clientX: 40, clientY: 20 })
    expect(screen.getByText('Progress note')).toBeTruthy()
  })

  it('keeps a click from holding updates when the pointer does not drag', () => {
    const { rerenderItems } = renderThread([bubble('u1', 'user', 'Hello')])
    const target = screen.getByText('Hello')
    fireEvent.pointerDown(target, { button: 0, clientX: 20, clientY: 20 })
    fireEvent.pointerUp(window, { button: 0, clientX: 20, clientY: 20 })
    rerenderItems([bubble('u1', 'user', 'Hello'), bubble('a1', 'assistant', 'Later reply')])
    expect(screen.getByText('Later reply')).toBeTruthy()
  })

  it('does not leave the button up after a scrollbar press that stays at the bottom', () => {
    const { box } = renderThread([bubble('u1', 'user', 'Hello'), streaming('Hi')])
    paintScrollbar(box)
    expect(atTrueBottom(box)).toBe(true)
    fireEvent.pointerDown(box, { clientX: 410, clientY: 160, button: 0 })
    fireEvent.pointerUp(box, { clientX: 410, clientY: 160, button: 0 })
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()
  })

  it('skips the reading-anchor hit test while following a stream and takes one when a wheel pauses', () => {
    const hits = vi.fn((): Element[] => [])
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: hits })
    const rows = (draft: string) => [
      bubble('u1', 'user', 'Hello'),
      bubble('a0', 'assistant', 'Earlier reply'),
      streaming(draft),
    ]
    const { box, rerenderItems } = renderThread(rows('Hi'))
    box.getBoundingClientRect = () => new DOMRect(0, 0, 420, 400)
    hits.mockClear()
    let draft = 'Hi'
    for (let chunk = 0; chunk < 20; chunk += 1) {
      draft += ' x'
      box._scrollHeight = (box._scrollHeight ?? box.scrollHeight) + 12
      act(() => {
        rerenderItems(rows(draft))
      })
      fireEvent.scroll(box)
    }
    expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight)
    expect(hits).not.toHaveBeenCalled()

    fireEvent.wheel(box, { deltaY: -16 })
    expect(hits).toHaveBeenCalledTimes(1)
    Reflect.deleteProperty(document, 'elementsFromPoint')
  })

  it('keeps scrollTop and the anchor row across 200 streaming chunks while scrolled up', () => {
    const start = [
      bubble('u1', 'user', 'Hello'),
      bubble('a0', 'assistant', 'Earlier reply'),
      streaming('Hi'),
    ]
    const { box, rerenderItems } = renderThread(start)
    const anchor = document.querySelector<HTMLElement>('[data-message-id="a0"]')
    if (!anchor) throw new Error('missing anchor row')
    Object.defineProperty(anchor, 'offsetTop', { configurable: true, value: 480 })
    const bottom = box.scrollHeight - box.clientHeight
    fireEvent.wheel(box, { deltaY: -16 })
    box._scrollTop = bottom - 32
    fireEvent.scroll(box)
    const heldTop = box.scrollTop
    const heldGap = anchor.offsetTop - box.scrollTop
    let draft = 'Hi'
    for (let chunk = 0; chunk < 200; chunk += 1) {
      draft += ' x'
      box._scrollHeight = (box._scrollHeight ?? box.scrollHeight) + 12
      act(() => {
        rerenderItems([
          bubble('u1', 'user', 'Hello'),
          bubble('a0', 'assistant', 'Earlier reply'),
          streaming(draft),
        ])
      })
    }
    expect(box.scrollTop).toBe(heldTop)
    expect(anchor.offsetTop - box.scrollTop).toBe(heldGap)
    expect(screen.getByRole('button', { name: /Scroll to bottom/ })).toBeTruthy()

    const beforeRow = box.scrollTop
    act(() => {
      rerenderItems([
        bubble('u1', 'user', 'Hello'),
        bubble('a0', 'assistant', 'Earlier reply'),
        bubble('a1', 'assistant', 'A finished paragraph'),
        streaming(draft),
      ])
    })
    expect(box.scrollTop).toBe(beforeRow)
    expect(anchor.offsetTop - box.scrollTop).toBe(heldGap)
  })

  it('keeps a scrolled-up position when a delivered user message arrives', () => {
    const start = [bubble('u1', 'user', 'Hello'), bubble('a0', 'assistant', 'Earlier reply')]
    const { box, rerenderItems } = renderThread(start)
    fireEvent.wheel(box, { deltaY: -40 })
    box._scrollTop = 100
    fireEvent.scroll(box)

    act(() => {
      rerenderItems([...start, bubble('u2', 'user', 'Queued follow-up')])
    })

    expect(box.scrollTop).toBe(100)
  })

  it('keeps the anchor when rows change height above it while paused', () => {
    let notify: ResizeObserverCallback | null = null
    class FakeResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        notify = callback
      }
      observe() {}
      unobserve() {}
      disconnect() {
        notify = null
      }
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    const start = [
      bubble('u1', 'user', 'Hello'),
      bubble('a0', 'assistant', 'Earlier reply'),
      streaming('Hi'),
    ]
    const { box, rerenderItems } = renderThread(start)
    const anchor = document.querySelector<HTMLElement>('[data-message-id="a0"]')
    if (!anchor) throw new Error('missing anchor row')
    let offsetTop = 480
    Object.defineProperty(anchor, 'offsetTop', { configurable: true, get: () => offsetTop })
    fireEvent.wheel(box, { deltaY: -40 })
    box._scrollTop = 100
    fireEvent.scroll(box)
    const heldGap = anchor.offsetTop - box.scrollTop

    offsetTop = 520
    box._scrollHeight = 2600
    act(() => {
      rerenderItems([...start, bubble('a1', 'assistant', 'A new reply')])
    })
    act(() => {
      notify?.([], {} as ResizeObserver)
    })

    expect(box.scrollTop).toBe(140)
    expect(anchor.offsetTop - box.scrollTop).toBe(heldGap)
    expect(box.scrollTop).not.toBe(box.scrollHeight - box.clientHeight)
  })

  it('anchors the streaming row while reading it above the bottom', () => {
    const start = [
      bubble('u1', 'user', 'Hello'),
      bubble('a0', 'assistant', 'Earlier reply'),
      streaming('Hi'),
    ]
    const { box, rerenderItems } = renderThread(start)
    const stream = Array.from(document.querySelectorAll<HTMLElement>('.thread > *')).find(
      (row) => row.textContent === 'Hi',
    )
    if (!stream) throw new Error('missing streaming row')
    let offsetTop = 480
    Object.defineProperty(stream, 'offsetTop', { configurable: true, get: () => offsetTop })
    fireEvent.wheel(box, { deltaY: -40, clientY: 300 })
    box._scrollTop = 100
    fireEvent.scroll(box)
    const heldGap = stream.offsetTop - box.scrollTop

    offsetTop = 520
    box._scrollHeight = 2600
    act(() => {
      rerenderItems([...start, bubble('a1', 'assistant', 'A new reply')])
    })

    expect(box.scrollTop).toBe(140)
    expect(stream.offsetTop - box.scrollTop).toBe(heldGap)
  })

  it('does not scroll toward the bottom when a paused thread resizes below the anchor', () => {
    let notify: ResizeObserverCallback | null = null
    class FakeResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        notify = callback
      }
      observe() {}
      unobserve() {}
      disconnect() {
        notify = null
      }
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    const { box, rerenderItems } = renderThread([
      bubble('u1', 'user', 'Hello'),
      bubble('a0', 'assistant', 'Earlier reply'),
      streaming('Hi'),
    ])
    const anchor = document.querySelector<HTMLElement>('[data-message-id="a0"]')
    if (!anchor) throw new Error('missing anchor row')
    Object.defineProperty(anchor, 'offsetTop', { configurable: true, value: 480 })
    fireEvent.wheel(box, { deltaY: -40 })
    box._scrollTop = 100
    fireEvent.scroll(box)
    const heldTop = box.scrollTop
    const heldGap = anchor.offsetTop - box.scrollTop
    box._scrollHeight = 4200
    act(() => {
      rerenderItems([
        bubble('u1', 'user', 'Hello'),
        bubble('a0', 'assistant', 'Earlier reply'),
        streaming('Hi there, the row below grew'),
      ])
      notify?.([], {} as ResizeObserver)
    })
    expect(box.scrollTop).toBe(heldTop)
    expect(anchor.offsetTop - box.scrollTop).toBe(heldGap)
    expect(box.scrollTop).not.toBe(box.scrollHeight - box.clientHeight)
  })
})

describe('Thread turn end', () => {
  const step: RunStep = {
    id: 'read',
    tool: 'read',
    title: 'Read the notes',
    status: 'done',
    startedAt: NOW,
    endedAt: NOW + 1_000,
    input: null,
    output: 'Notes',
  }
  const question = bubble('u1', 'user', 'Summarize the notes')
  const trace = (state: 'running' | 'done', progress: boolean): ThreadItem => ({
    kind: 'work',
    key: 'work-run-1',
    work: {
      state,
      startedAt: NOW,
      endedAt: state === 'done' ? NOW + 2_000 : null,
      replyStarted: true,
      steps: [step],
      subagents: [],
      ...(progress ? { progressNotes: [{ id: 'note', at: NOW, text: 'Halfway there.' }] } : {}),
    },
  })
  const reply = bubble('a1', 'assistant', 'The notes cover the launch plan.')
  const file: ThreadItem = {
    kind: 'bubble',
    key: 'f1',
    message: {
      ...message('f1', 'assistant', ''),
      attachments: [{ name: 'plan.pdf', mimeType: 'application/pdf', size: 2_048 }],
    },
    delivery: { state: 'delivered' },
  }

  function withStyles() {
    const readCss = (name: string) =>
      readFileSync(fileURLToPath(new URL(name, import.meta.url)), 'utf8')
    const style = document.createElement('style')
    style.textContent = `${readCss('./tokens.css')}\n${readCss('./panel.css')}`
    document.head.append(style)
    return () => style.remove()
  }

  function observeResizes() {
    const callbacks: ResizeObserverCallback[] = []
    class FakeResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        callbacks.push(callback)
      }
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    return () => act(() => callbacks.forEach((notify) => notify([], {} as ResizeObserver)))
  }

  function layOut(box: ScrollBox, change: { aboveAnchor: number; belowAnchor: number }) {
    const anchoring = getComputedStyle(box).getPropertyValue('overflow-anchor') !== 'none'
    box._scrollHeight = box.scrollHeight + change.aboveAnchor + change.belowAnchor
    const top = anchoring ? box.scrollTop + change.aboveAnchor : box.scrollTop
    box._scrollTop = Math.min(Math.max(0, top), box.scrollHeight - box.clientHeight)
    fireEvent.scroll(box)
  }

  it.each([
    ['a reply', false, [reply]],
    ['a reply and a file', false, [reply, file]],
    ['a progress note and a reply', true, [reply]],
  ] as const)(
    'stays at the bottom when the turn ends with %s and the trace collapses',
    (_name, progress, ending) => {
      const restoreStyles = withStyles()
      const resized = observeResizes()
      try {
        const live = [question, trace('running', progress), streaming('The notes cover')]
        const { box, rerenderItems } = renderThread(live, { compactWorkTrace: true })
        expect(atTrueBottom(box)).toBe(true)

        box._scrollHeight = box.scrollHeight + 600
        act(() => rerenderItems([...live.slice(0, 2), streaming('The notes cover the launch')]))
        expect(atTrueBottom(box)).toBe(true)

        act(() => rerenderItems([question, trace('done', progress), ...ending]))
        layOut(box, { aboveAnchor: -240, belowAnchor: ending.length * 60 })
        resized()

        expect(atTrueBottom(box)).toBe(true)
        expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()
      } finally {
        restoreStyles()
      }
    },
  )

  it('keeps a scrolled-up reading position when the turn ends', () => {
    const restoreStyles = withStyles()
    const resized = observeResizes()
    try {
      const live = [question, trace('running', true), streaming('The notes cover')]
      const { box, rerenderItems } = renderThread(live, { compactWorkTrace: true })
      fireEvent.wheel(box, { deltaY: -120 })
      box._scrollTop = 900
      fireEvent.scroll(box)

      act(() => rerenderItems([question, trace('done', true), reply, file]))
      layOut(box, { aboveAnchor: 0, belowAnchor: -120 })
      resized()

      expect(box.scrollTop).toBe(900)
      expect(screen.getByRole('button', { name: SCROLL_BUTTON })).toBeTruthy()
    } finally {
      restoreStyles()
    }
  })
})

describe('Thread new-messages count', () => {
  const NEW_COUNT = /^(New message|\d+ new messages)$/
  const COUNTED = /Scroll to bottom, (New message|\d+ new messages)/

  function badge(name: string): HTMLElement {
    const button = screen.getByRole('button', { name })
    const node = button.querySelector('.scroll-to-bottom-count')
    expect(node).toBeTruthy()
    expect(button.textContent ?? '').not.toMatch(/new message/i)
    return node as HTMLElement
  }

  function pausedReading() {
    const start = [bubble('u1', 'user', 'Hello'), bubble('a0', 'assistant', 'Earlier reply')]
    const view = renderThread(start)
    fireEvent.wheel(view.box, { deltaY: -40 })
    view.box._scrollTop = 100
    return { ...view, start }
  }

  it('counts messages that arrive while the user reads above, without moving the view', () => {
    const { box, rerenderItems, start } = pausedReading()
    act(() => {
      rerenderItems([...start, bubble('a1', 'assistant', 'One')])
    })
    expect(badge('Scroll to bottom, New message').textContent).toBe('1')
    expect(screen.queryByText(NEW_COUNT)).toBeNull()

    act(() => {
      rerenderItems([...start, bubble('a1', 'assistant', 'One'), bubble('a2', 'assistant', 'Two')])
    })
    expect(screen.getAllByRole('button', { name: SCROLL_BUTTON })).toHaveLength(1)
    expect(badge('Scroll to bottom, 2 new messages').textContent).toBe('2')
    expect(screen.queryByText(NEW_COUNT)).toBeNull()
    expect(box.scrollTop).toBe(100)
  })

  it('does not count a streaming draft growing or a message re-rendering', () => {
    const { rerenderItems, start } = pausedReading()
    act(() => {
      rerenderItems([...start, streaming('Hi')])
    })
    act(() => {
      rerenderItems([...start, streaming('Hi there, still writing')])
    })
    act(() => {
      rerenderItems([
        bubble('u1', 'user', 'Hello'),
        bubble('a0', 'assistant', 'Earlier reply, edited'),
        streaming('Hi there, still writing more'),
      ])
    })
    expect(screen.queryByRole('button', { name: COUNTED })).toBeNull()
    expect(screen.queryByText(NEW_COUNT)).toBeNull()
    expect(screen.getByRole('button', { name: 'Scroll to bottom, new messages' })).toBeTruthy()
  })

  it('scrolls to the bottom and hides the button on click', () => {
    const { box, rerenderItems, start } = pausedReading()
    act(() => {
      rerenderItems([...start, bubble('a1', 'assistant', 'One'), bubble('a2', 'assistant', 'Two')])
    })
    const advance = controlScrollFrames()

    fireEvent.click(screen.getByRole('button', { name: 'Scroll to bottom, 2 new messages' }))

    advance(60)
    expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight)
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()
    expect(screen.queryByText(NEW_COUNT)).toBeNull()
  })

  it('jumps without smooth scrolling when the user prefers reduced motion', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce') }))
    const { box, rerenderItems, start } = pausedReading()
    act(() => {
      rerenderItems([...start, bubble('a1', 'assistant', 'One')])
    })
    const scrollTo = vi.mocked(Element.prototype.scrollTo)
    scrollTo.mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Scroll to bottom, New message' }))
    expect(scrollTo).not.toHaveBeenCalled()
    expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight)
  })

  it('clears the count when the user scrolls back to the bottom', () => {
    const { box, rerenderItems, start } = pausedReading()
    act(() => {
      rerenderItems([...start, bubble('a1', 'assistant', 'One')])
    })
    expect(screen.getByRole('button', { name: 'Scroll to bottom, New message' })).toBeTruthy()

    box._scrollTop = box.scrollHeight - box.clientHeight
    fireEvent.scroll(box)
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()
    expect(screen.queryByText(NEW_COUNT)).toBeNull()
  })

  it('clears the count and follows again when the user sends', () => {
    const { box, rerenderItems, start } = pausedReading()
    act(() => {
      rerenderItems([...start, bubble('a1', 'assistant', 'One')])
    })
    act(() => {
      rerenderItems([
        ...start,
        bubble('a1', 'assistant', 'One'),
        bubble('u2', 'user', 'Thanks', { state: 'sending' }),
        streaming(''),
      ])
    })
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()
    expect(screen.queryByText(NEW_COUNT)).toBeNull()
    expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight)
  })

  it('never shows a count while following the bottom', () => {
    const { box, rerenderItems } = renderThread([bubble('u1', 'user', 'Hello')])
    act(() => {
      rerenderItems([bubble('u1', 'user', 'Hello'), bubble('a1', 'assistant', 'Hi')])
    })
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()
    expect(screen.queryByText(NEW_COUNT)).toBeNull()
    expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight)
  })

  it('hides a remembered count while a typing row is visible and shows it again after', () => {
    const { box, rerenderItems, start } = pausedReading()
    act(() => {
      rerenderItems([...start, bubble('a1', 'assistant', 'One'), bubble('a2', 'assistant', 'Two')])
    })
    expect(badge('Scroll to bottom, 2 new messages').textContent).toBe('2')

    act(() => {
      rerenderItems([
        ...start,
        bubble('a1', 'assistant', 'One'),
        bubble('a2', 'assistant', 'Two'),
        { kind: 'typing', key: 'typing-research', agentId: 'research' },
      ])
    })
    const button = screen.getByRole('button', { name: 'Scroll to bottom' })
    expect(box.scrollTop).toBe(100)
    expect(screen.queryByText(NEW_COUNT)).toBeNull()
    expect(screen.queryByText('New messages')).toBeNull()
    expect(button.querySelector('.scroll-to-bottom-count')).toBeNull()
    expect(button.getAttribute('aria-label')).toBe('Scroll to bottom')

    act(() => {
      rerenderItems([...start, bubble('a1', 'assistant', 'One'), bubble('a2', 'assistant', 'Two')])
    })
    expect(badge('Scroll to bottom, 2 new messages').textContent).toBe('2')
    expect(screen.queryByText(NEW_COUNT)).toBeNull()
    expect(box.scrollTop).toBe(100)
  })

  it('does not call a visible typing row new messages', () => {
    const { rerenderItems, start } = pausedReading()
    act(() => {
      rerenderItems([...start, { kind: 'typing', key: 'typing-research', agentId: 'research' }])
    })
    const button = screen.getByRole('button', { name: 'Scroll to bottom' })
    expect(screen.queryByText(NEW_COUNT)).toBeNull()
    expect(screen.queryByText('New messages')).toBeNull()
    expect(button.getAttribute('aria-label')).toBe('Scroll to bottom')
    expect(button.querySelector('.scroll-to-bottom-count')).toBeNull()
  })

  it('does not show the button when a typing row appears while following the bottom', () => {
    const { box, rerenderItems } = renderThread([bubble('u1', 'user', 'Hello')])
    box._scrollHeight = 2400
    act(() => {
      rerenderItems([
        bubble('u1', 'user', 'Hello'),
        { kind: 'typing', key: 'typing-writing', agentId: 'writing' },
      ])
    })
    fireEvent.scroll(box)
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()
    expect(screen.queryByText(NEW_COUNT)).toBeNull()
    expect(screen.queryByText('New messages')).toBeNull()
  })
})

describe('Thread following report', () => {
  function renderReporting(items: ThreadItem[]) {
    const reports: boolean[] = []
    render(
      <AssistantContext.Provider value={stubEnvironment()}>
        <UiProvider container={null}>
          <Thread
            items={items}
            label="Conversation"
            onFollowingChange={(following) => reports.push(following)}
          />
        </UiProvider>
      </AssistantContext.Provider>,
    )
    return { reports, box: scrollerBox() }
  }

  it('reports following at the bottom, paused on scroll away, and following again back at the bottom', () => {
    const { reports, box } = renderReporting([
      bubble('u1', 'user', 'Hello'),
      bubble('a1', 'assistant', 'Hi'),
    ])
    expect(reports.at(-1)).toBe(true)

    fireEvent.wheel(box, { deltaY: -40 })
    expect(reports.at(-1)).toBe(false)

    box._scrollTop = box.scrollHeight - box.clientHeight
    fireEvent.scroll(box)
    expect(reports.at(-1)).toBe(true)
  })

  it('reports following when the chat opens with a NEW divider', () => {
    const { reports, box } = renderReporting([
      bubble('u1', 'user', 'Hello'),
      { kind: 'new-divider', key: 'new' },
      bubble('a1', 'assistant', 'Hi'),
    ])
    expect(reports.at(-1)).toBe(true)
    expect(atTrueBottom(box)).toBe(true)
    expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight)
  })

  it('follows the bottom when unread rows under a NEW divider overflow, and rows arriving after opening scroll into view', () => {
    const previous = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetTop')
    Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
      configurable: true,
      get(this: HTMLElement) {
        return this.dataset.divider === 'new' ? 1000 : 0
      },
    })
    try {
      const reports: boolean[] = []
      const tree = (items: ThreadItem[]) => (
        <AssistantContext.Provider value={stubEnvironment()}>
          <UiProvider container={null}>
            <Thread
              items={items}
              label="Conversation"
              onFollowingChange={(following) => reports.push(following)}
            />
          </UiProvider>
        </AssistantContext.Provider>
      )
      const opened: ThreadItem[] = [
        bubble('u1', 'user', 'Hello'),
        { kind: 'new-divider', key: 'new' },
        bubble('a1', 'assistant', 'Unread reply'),
      ]
      const view = render(tree(opened))
      const box = scrollerBox()

      expect(atTrueBottom(box)).toBe(true)
      expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight)
      expect(reports.at(-1)).toBe(true)

      act(() => {
        box._scrollHeight = 2400
        view.rerender(tree([...opened, bubble('a2', 'assistant', 'Arrived after opening')]))
      })

      expect(atTrueBottom(box)).toBe(true)
      expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight)
      expect(reports.at(-1)).toBe(true)
      expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()
    } finally {
      if (previous) Object.defineProperty(HTMLElement.prototype, 'offsetTop', previous)
    }
  })
})

function installRowLayout(box: ScrollBox, rowHeight: number) {
  const rowSelector = '.message, .history-older, .history-start, .new-divider'
  const previous = {
    offsetTop: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetTop'),
    offsetHeight: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight'),
    scrollHeight: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight'),
  }
  let armed = false
  let seen = -1
  let drifts = 0
  const rowsOf = () => box.querySelectorAll(rowSelector)
  const indexOf = (element: Element) => Array.prototype.indexOf.call(rowsOf(), element)
  Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
    configurable: true,
    get() {
      const index = indexOf(this)
      return index < 0 ? 0 : index * rowHeight
    },
  })
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get() {
      return indexOf(this) < 0 ? 0 : rowHeight
    },
  })
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
    configurable: true,
    get() {
      if (this !== box) return (this as ScrollBox)._scrollHeight ?? 2000
      const count = rowsOf().length
      if (armed && seen >= 0 && count > seen) {
        this._scrollTop += 37
        drifts += 1
      }
      seen = count
      return count * rowHeight + this.clientHeight
    },
  })
  return {
    arm() {
      armed = true
      seen = rowsOf().length
    },
    get drifts() {
      return drifts
    },
    restore() {
      for (const [name, descriptor] of Object.entries(previous)) {
        if (!descriptor) continue
        Object.defineProperty(HTMLElement.prototype, name, descriptor)
      }
    },
  }
}

describe('Thread long history', () => {
  const rowCount = () => document.querySelectorAll('[data-message-id]').length
  const allRows = (count: number) =>
    waitFor(() => expect(rowCount()).toBe(count), { timeout: 20_000 })
  const long = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      bubble(`m${index}`, index % 2 ? 'assistant' : 'user', `Message ${index}`),
    )

  it('reveals a search hit after mounting its distant row', () => {
    const items = long(500)
    const onRevealed = vi.fn()
    const { rerenderItems } = renderThread(items)
    expect(document.querySelector('[data-message-id="m17"]')).toBeNull()
    rerenderItems(items, { reveal: 'm17', onRevealed })
    const hit = document.querySelector('[data-message-id="m17"]')
    expect(hit?.getAttribute('data-flash')).toBe('true')
    expect(hit?.scrollIntoView).toHaveBeenCalledWith({ block: 'center', behavior: 'instant' })
    expect(onRevealed).toHaveBeenCalledWith('m17')
  })

  it(
    'mounts the newest rows first and extends upward only after scrolling near the top',
    { timeout: 30_000 },
    async () => {
      const { box } = renderThread(long(150))
      expect(rowCount()).toBe(60)
      expect(document.querySelector('[data-message-id="m149"]')).not.toBeNull()
      expect(document.querySelector('[data-message-id="m0"]')).toBeNull()
      expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight)

      fireEvent.wheel(box, { deltaY: -40 })
      box._scrollTop = 120
      fireEvent.scroll(box)
      await allRows(150)
      const ids = Array.from(document.querySelectorAll('[data-message-id]')).map(
        (element) => (element as HTMLElement).dataset.messageId,
      )
      expect(ids[0]).toBe('m0')
      expect(ids.at(-1)).toBe('m149')
      expect(box.scrollTop).toBe(120)
    },
  )

  it(
    'never mounts more than the cap on a huge thread while scrolling to the top',
    { timeout: 30_000 },
    async () => {
      const { box } = renderThread(long(500))
      expect(rowCount()).toBe(60)
      fireEvent.wheel(box, { deltaY: -40 })
      box._scrollTop = 0
      fireEvent.scroll(box)

      await waitFor(
        () => {
          expect(document.querySelector('[data-message-id="m0"]')).not.toBeNull()
        },
        { timeout: 20_000 },
      )
      expect(rowCount()).toBeLessThanOrEqual(MAX_MOUNTED_ROWS)
      expect(document.querySelector('[data-message-id="m499"]')).toBeNull()
      expect(document.querySelector('[data-message-id="m159"]')).not.toBeNull()
      expect(document.querySelector('[data-message-id="m160"]')).toBeNull()
    },
  )

  it(
    'mounts newer rows while scrolling toward the bottom and trims the oldest',
    { timeout: 30_000 },
    async () => {
      const { box } = renderThread(long(500))
      fireEvent.wheel(box, { deltaY: -40 })
      box._scrollTop = 0
      fireEvent.scroll(box)
      await waitFor(
        () => {
          expect(document.querySelector('[data-message-id="m0"]')).not.toBeNull()
        },
        { timeout: 20_000 },
      )
      expect(rowCount()).toBeLessThanOrEqual(MAX_MOUNTED_ROWS)

      fireEvent.wheel(box, { deltaY: 40 })
      box._scrollTop = box.scrollHeight - box.clientHeight
      fireEvent.scroll(box)
      await waitFor(
        () => {
          expect(document.querySelector('[data-message-id="m499"]')).not.toBeNull()
        },
        { timeout: 20_000 },
      )
      expect(rowCount()).toBeLessThanOrEqual(MAX_MOUNTED_ROWS)
      expect(document.querySelector('[data-message-id="m0"]')).toBeNull()
      expect(document.querySelector('[data-message-id="m499"]')).not.toBeNull()
    },
  )

  it('bounds a transcript that arrives after mount in an empty thread', () => {
    const { rerenderItems, container } = renderThread([])
    act(() => {
      rerenderItems(long(500))
    })
    const mounted = container.querySelectorAll('[data-message-id]').length
    expect(mounted).toBeLessThanOrEqual(MAX_MOUNTED_ROWS)
    expect(container.querySelector('[data-message-id="m499"]')).not.toBeNull()
    expect(container.querySelector('[data-message-id="m0"]')).toBeNull()
  })

  it('bounds stale mount keys when the rows are replaced', () => {
    const { rerenderItems, container } = renderThread(long(500))
    expect(container.querySelectorAll('[data-message-id]').length).toBe(60)
    const replaced = Array.from({ length: 500 }, (_, index) =>
      bubble(`n${index}`, index % 2 ? 'assistant' : 'user', `Replaced ${index}`),
    )
    act(() => {
      rerenderItems(replaced)
    })
    const mounted = container.querySelectorAll('[data-message-id]').length
    expect(mounted).toBeLessThanOrEqual(MAX_MOUNTED_ROWS)
    expect(container.querySelector('[data-message-id="n499"]')).not.toBeNull()
  })

  it(
    'keeps the reading position while older rows mount above it',
    { timeout: 30_000 },
    async () => {
      const { box } = renderThread(long(150))
      fireEvent.wheel(box, { deltaY: -40 })
      box._scrollTop = 300
      box._scrollHeight = 2000
      await allRows(150)
      expect(box.scrollTop).toBe(300)
    },
  )

  it('mounts the oldest capped window when Home is pressed on a huge thread', () => {
    renderThread(long(500))
    const last = document.querySelector<HTMLElement>('[data-message-id="m499"]')
    if (!last) throw new Error('missing last message')
    last.focus()
    fireEvent.keyDown(last, { key: 'Home' })
    expect(rowCount()).toBe(MAX_MOUNTED_ROWS)
    expect(document.querySelector('[data-message-id="m0"]')).not.toBeNull()
    expect(document.querySelector('[data-message-id="m499"]')).toBeNull()
    expect(document.activeElement).toBe(document.querySelector('[data-message-id="m0"]'))
  })

  it('mounts the oldest bounded window when Home is pressed on a shorter thread', () => {
    renderThread(long(150))
    const last = document.querySelector<HTMLElement>('[data-message-id="m149"]')
    if (!last) throw new Error('missing last message')
    last.focus()
    fireEvent.keyDown(last, { key: 'Home' })
    expect(rowCount()).toBe(150)
    expect(document.activeElement).toBe(document.querySelector('[data-message-id="m0"]'))
  })

  it('jumps back to the newest bounded window when End is pressed', () => {
    renderThread(long(500))
    const last = document.querySelector<HTMLElement>('[data-message-id="m499"]')
    if (!last) throw new Error('missing last message')
    last.focus()
    fireEvent.keyDown(last, { key: 'Home' })
    const oldest = document.querySelector<HTMLElement>('[data-message-id="m159"]')
    if (!oldest) throw new Error('missing oldest mounted row')
    oldest.focus()
    fireEvent.keyDown(oldest, { key: 'End' })
    expect(rowCount()).toBe(60)
    expect(document.querySelector('[data-message-id="m499"]')).not.toBeNull()
    expect(document.activeElement).toBe(document.querySelector('[data-message-id="m499"]'))
  })

  it(
    'mounts the newest rows first when a NEW divider sits above them and reveals it after scrolling up',
    { timeout: 30_000 },
    async () => {
      const items = long(150)
      items.splice(20, 0, { kind: 'new-divider', key: 'new' })
      const { box } = renderThread(items)
      expect(document.querySelector('[data-message-id="m149"]')).not.toBeNull()
      expect(document.querySelector('[data-message-id="m90"]')).not.toBeNull()
      expect(document.querySelector('[data-message-id="m89"]')).toBeNull()
      expect(document.querySelector('[data-divider="new"]')).toBeNull()
      expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight)

      fireEvent.wheel(box, { deltaY: -40 })
      box._scrollTop = 120
      fireEvent.scroll(box)
      await waitFor(() => expect(document.querySelector('[data-divider="new"]')).not.toBeNull(), {
        timeout: 20_000,
      })
    },
  )

  it('mounts a short thread in one go', () => {
    renderThread(long(60))
    expect(rowCount()).toBe(60)
  })

  it(
    'keeps the visible row in place when older rows mount while scrollTop moves',
    { timeout: 30_000 },
    async () => {
      const { box } = renderThread(long(150))
      const layout = installRowLayout(box, 50)
      try {
        const row = document.querySelector<HTMLElement>('[data-message-id="m95"]')
        if (!row) throw new Error('missing anchored row')
        fireEvent.wheel(box, { deltaY: -40 })
        box._scrollTop = row.offsetTop - 40
        fireEvent.scroll(box)
        const held = row.offsetTop - box.scrollTop
        const offsetBefore = row.offsetTop
        const scrollBefore = box.scrollTop
        layout.arm()
        await waitFor(() => {
          expect(document.querySelector('[data-message-id="m74"]')).not.toBeNull()
        })
        const anchored = document.querySelector<HTMLElement>('[data-message-id="m95"]')
        if (!anchored) throw new Error('anchored row unmounted')
        expect(layout.drifts).toBeGreaterThan(0)
        expect(anchored.offsetTop).toBeGreaterThan(offsetBefore)
        expect(anchored.offsetTop - box.scrollTop).toBe(held)
        expect(box.scrollTop - scrollBefore).toBe(anchored.offsetTop - offsetBefore)
      } finally {
        layout.restore()
      }
    },
  )
})

describe('Thread older history', () => {
  const long = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      bubble(`m${index}`, index % 2 ? 'assistant' : 'user', `Message ${index}`),
    )

  function scrollNearTop(box: ScrollBox) {
    fireEvent.wheel(box, { deltaY: -40 })
    box._scrollTop = 10
    fireEvent.scroll(box)
  }

  it('asks for the older page when the user scrolls near the top', () => {
    const onLoadOlder = vi.fn()
    const { box } = renderThread(long(20), { older: 'more', onLoadOlder })
    expect(onLoadOlder).not.toHaveBeenCalled()

    scrollNearTop(box)
    expect(onLoadOlder).toHaveBeenCalledTimes(1)

    fireEvent.scroll(box)
    expect(onLoadOlder).toHaveBeenCalledTimes(1)
  })

  it('keeps the scroll position when an older page is prepended', () => {
    const onLoadOlder = vi.fn()
    const start = long(20)
    const { box, rerenderItems } = renderThread(start, { older: 'more', onLoadOlder })
    scrollNearTop(box)
    expect(onLoadOlder).toHaveBeenCalledTimes(1)

    box._scrollHeight = 2480
    act(() => {
      rerenderItems(
        [bubble('old-a', 'user', 'Older A'), bubble('old-b', 'assistant', 'Older B'), ...start],
        { older: 'loading', onLoadOlder },
      )
    })
    expect(box.scrollTop).toBe(490)
  })

  it('keeps the visible row in place when an older page is prepended while scrollTop moves', () => {
    const start = long(20)
    const { box, rerenderItems } = renderThread(start, { older: 'more', onLoadOlder: vi.fn() })
    const layout = installRowLayout(box, 80)
    try {
      const row = document.querySelector<HTMLElement>('[data-message-id="m4"]')
      if (!row) throw new Error('missing anchored row')
      fireEvent.wheel(box, { deltaY: -40 })
      box._scrollTop = row.offsetTop - 30
      fireEvent.scroll(box)
      const held = row.offsetTop - box.scrollTop
      const offsetBefore = row.offsetTop
      box._scrollTop += 37
      act(() => {
        rerenderItems(
          [bubble('old-a', 'user', 'Older A'), bubble('old-b', 'assistant', 'Older B'), ...start],
          { older: 'loading' },
        )
      })
      const anchored = document.querySelector<HTMLElement>('[data-message-id="m4"]')
      if (!anchored) throw new Error('anchored row unmounted')
      expect(anchored.offsetTop).toBeGreaterThan(offsetBefore)
      expect(anchored.offsetTop - box.scrollTop).toBe(held)
    } finally {
      layout.restore()
    }
  })

  it('shows a loading row only while loading older messages', () => {
    const { rerenderItems } = renderThread(long(20), { older: 'loading' })
    expect(screen.getByText('Loading older messages')).toBeTruthy()
    expect(document.querySelector('.history-older .spinner')).not.toBeNull()

    act(() => {
      rerenderItems(long(20), { older: 'start' })
    })
    expect(screen.queryByText('Loading older messages')).toBeNull()
  })

  it('does not ask while a page is loading, at the start, or before rows finish mounting', async () => {
    const onLoadOlder = vi.fn()
    const { box, rerenderItems } = renderThread(long(20), { older: 'loading', onLoadOlder })
    box._scrollTop = 0
    fireEvent.scroll(box)
    expect(onLoadOlder).not.toHaveBeenCalled()

    act(() => {
      rerenderItems(long(20), { older: 'start', onLoadOlder })
    })
    fireEvent.scroll(box)
    expect(onLoadOlder).not.toHaveBeenCalled()

    cleanup()
    const pending = renderThread(long(80), { older: 'more', onLoadOlder })
    fireEvent.wheel(pending.box, { deltaY: -40 })
    pending.box._scrollTop = 0
    fireEvent.scroll(pending.box)
    expect(onLoadOlder).not.toHaveBeenCalled()
    await waitFor(() => expect(document.querySelector('[data-message-id="m0"]')).not.toBeNull())
    expect(onLoadOlder).toHaveBeenCalledTimes(1)
  })

  describe('in a column the loaded rows do not fill', () => {
    beforeEach(() => {
      Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
        configurable: true,
        get(this: ScrollBox) {
          return this._scrollHeight ?? 400
        },
      })
    })

    const page = (index: number) => [bubble(`old-${index}`, 'assistant', `Older ${index}`)]

    function loadPages(
      rerenderItems: (next: ThreadItem[], extra?: ThreadTestOptions) => void,
      onLoadOlder: () => void,
      latest: ThreadItem[],
      pages: number,
    ) {
      let rows = latest
      for (let index = 0; index < pages; index += 1) {
        act(() => rerenderItems(rows, { older: 'loading', onLoadOlder }))
        rows = [...page(index), ...rows]
        const last = index === pages - 1
        act(() => rerenderItems(rows, { older: last ? 'start' : 'more', onLoadOlder }))
      }
    }

    it('keeps loading older pages without a scroll until the history starts', () => {
      const onLoadOlder = vi.fn()
      const latest = [bubble('only', 'assistant', 'Routine report.')]
      const { rerenderItems } = renderThread(latest, { older: 'more', onLoadOlder })
      expect(onLoadOlder).toHaveBeenCalledTimes(1)

      loadPages(rerenderItems, onLoadOlder, latest, 12)
      expect(onLoadOlder).toHaveBeenCalledTimes(12)
    })

    it('loads older pages once a thread mounted hidden becomes visible', () => {
      const onLoadOlder = vi.fn()
      const latest = [bubble('only', 'assistant', 'Routine report.')]
      const { rerenderItems } = renderThread(latest, {
        older: 'more',
        onLoadOlder,
        visible: false,
      })
      expect(onLoadOlder).not.toHaveBeenCalled()

      act(() => rerenderItems(latest, { older: 'more', onLoadOlder, visible: true }))
      expect(onLoadOlder).toHaveBeenCalledTimes(1)
    })

    it('loads older pages when checkVisibility reports the scroller visible', () => {
      const originalCheck = Object.getOwnPropertyDescriptor(Element.prototype, 'checkVisibility')
      const originalWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
      let visible = false
      Object.defineProperty(Element.prototype, 'checkVisibility', {
        configurable: true,
        value: vi.fn(() => visible),
      })
      Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
        configurable: true,
        get: () => 400,
      })
      try {
        const onLoadOlder = vi.fn()
        const latest = [bubble('only', 'assistant', 'Routine report.')]
        const { rerenderItems } = renderThread(latest, { older: 'more', onLoadOlder })
        expect(onLoadOlder).not.toHaveBeenCalled()

        visible = true
        act(() => rerenderItems(latest, { older: 'more', onLoadOlder, visible: false }))
        act(() => rerenderItems(latest, { older: 'more', onLoadOlder, visible: true }))
        expect(onLoadOlder).toHaveBeenCalledTimes(1)
      } finally {
        if (originalCheck)
          Object.defineProperty(Element.prototype, 'checkVisibility', originalCheck)
        else Reflect.deleteProperty(Element.prototype, 'checkVisibility')
        if (originalWidth)
          Object.defineProperty(HTMLElement.prototype, 'clientWidth', originalWidth)
        else Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth')
      }
    })

    it('loads older pages once the scroller is placed by a shown pane', () => {
      const onLoadOlder = vi.fn()
      const latest = [bubble('only', 'assistant', 'Routine report.')]
      const host = document.createElement('div')
      host.className = 'workspace-slot-host'
      host.style.display = 'none'
      document.body.append(host)
      try {
        render(
          <AssistantContext.Provider value={stubEnvironment()}>
            <UiProvider container={null}>
              <Thread items={latest} label="Conversation" older="more" onLoadOlder={onLoadOlder} />
            </UiProvider>
          </AssistantContext.Provider>,
          { container: host },
        )
        expect(onLoadOlder).not.toHaveBeenCalled()

        host.style.display = ''
        act(() => {
          host.dispatchEvent(new CustomEvent(PANE_SHOWN_EVENT))
        })
        expect(onLoadOlder).toHaveBeenCalledTimes(1)
      } finally {
        host.remove()
      }
    })

    it('resumes loading when the chat is switched back to after a page landed hidden', () => {
      const onLoadOlder = vi.fn()
      const latest = [bubble('only', 'assistant', 'Routine report.')]
      const { rerenderItems } = renderThread(latest, { older: 'more', onLoadOlder })
      expect(onLoadOlder).toHaveBeenCalledTimes(1)

      act(() => rerenderItems(latest, { older: 'loading', onLoadOlder }))
      act(() => rerenderItems(latest, { older: 'loading', onLoadOlder, visible: false }))
      const rows = [...page(0), ...latest]
      act(() => rerenderItems(rows, { older: 'more', onLoadOlder, visible: false }))
      expect(onLoadOlder).toHaveBeenCalledTimes(1)

      act(() => rerenderItems(rows, { older: 'more', onLoadOlder, visible: true }))
      expect(onLoadOlder).toHaveBeenCalledTimes(2)
    })

    it('stops asking after repeated pages that add nothing', () => {
      const onLoadOlder = vi.fn()
      const latest = [bubble('only', 'assistant', 'Routine report.')]
      const { rerenderItems } = renderThread(latest, { older: 'more', onLoadOlder })
      for (let round = 0; round < 12; round += 1) {
        act(() => rerenderItems(latest, { older: 'loading', onLoadOlder }))
        act(() => rerenderItems(latest, { older: 'more', onLoadOlder }))
      }
      expect(onLoadOlder).toHaveBeenCalledTimes(8)
    })
  })
})

describe('Thread failed turn row', () => {
  function renderFailure(retry: boolean) {
    const retryFailed = vi.fn()
    const actions = {
      retryFailed,
      senderName: () => 'Test',
      targets: { editable: null, regenerable: null },
      reactions: {},
    } as unknown as MessageActions
    render(
      <AssistantContext.Provider value={stubEnvironment()}>
        <UiProvider container={null}>
          <Thread
            items={[
              bubble('u1', 'user', 'Hello'),
              {
                kind: 'run-error',
                key: 'run-error-r1',
                at: NOW,
                failure: { error: 'connection reset by peer', model: 'anthropic/claude-test' },
                retry,
              },
            ]}
            label="Conversation"
            actions={actions}
          />
        </UiProvider>
      </AssistantContext.Provider>,
    )
    return retryFailed
  }

  it('names the model that failed and its error, and retries the turn', () => {
    const retryFailed = renderFailure(true)
    const title = 'anthropic/claude-test failed to answer'
    const row = screen.getByRole('group', { name: title })
    expect(row.textContent).toContain('anthropic/claude-test failed to answer')
    expect(row.textContent).not.toContain('connection reset by peer')
    fireEvent.click(screen.getByRole('button', { name: title }))
    expect(row.textContent).toContain('connection reset by peer')

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(retryFailed).toHaveBeenCalledOnce()
  })

  it('leaves out Retry on an older turn', () => {
    renderFailure(false)
    expect(
      screen.getByRole('group', { name: 'anthropic/claude-test failed to answer' }),
    ).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  })
})

describe('Thread show position', () => {
  function setOffsetTop(element: HTMLElement, value: number) {
    Object.defineProperty(element, 'offsetTop', {
      configurable: true,
      get: () => value,
    })
  }

  it('ends at the bottom when hidden with display none and shown again without remounting', async () => {
    const environment = stubEnvironment()
    const items = [bubble('u1', 'user', 'Hello'), bubble('a1', 'assistant', 'Latest reply')]
    const tree = (hidden: boolean) => (
      <AssistantContext.Provider value={environment}>
        <UiProvider container={null}>
          <div style={{ display: hidden ? 'none' : 'block' }}>
            <Thread items={items} label="Conversation" />
          </div>
        </UiProvider>
      </AssistantContext.Provider>
    )
    const view = render(tree(false))
    const box = scrollerBox()
    expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight)

    await act(async () => {
      box._clientHeight = 0
      box._scrollTop = 0
      view.rerender(tree(true))
    })

    await act(async () => {
      box._clientHeight = 400
      box._scrollTop = 0
      view.rerender(tree(false))
    })

    expect(scrollerBox()).toBe(box)
    expect(atTrueBottom(box)).toBe(true)
    expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight)
    expect(box.scrollTop).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()
  })

  it('ends at the bottom when visible prop toggles off and back on without remounting', () => {
    const environment = stubEnvironment()
    const items = [bubble('u1', 'user', 'Hello'), bubble('a1', 'assistant', 'Latest reply')]
    const tree = (visible: boolean) => (
      <AssistantContext.Provider value={environment}>
        <UiProvider container={null}>
          <Thread items={items} label="Conversation" visible={visible} />
        </UiProvider>
      </AssistantContext.Provider>
    )
    const view = render(tree(true))
    const box = scrollerBox()
    expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight)

    act(() => {
      box._scrollTop = 0
      view.rerender(tree(false))
    })
    act(() => {
      box._scrollTop = 0
      view.rerender(tree(true))
    })

    expect(scrollerBox()).toBe(box)
    expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight)
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()
  })

  it('keeps the new-messages divider as a marker and ends at the bottom when hidden and shown again without remounting', async () => {
    const environment = stubEnvironment()
    const items: ThreadItem[] = [
      bubble('u1', 'user', 'Old question'),
      { kind: 'new-divider', key: 'new' },
      bubble('a1', 'assistant', 'Unread reply'),
    ]
    const tree = (hidden: boolean) => (
      <AssistantContext.Provider value={environment}>
        <UiProvider container={null}>
          <div style={{ display: hidden ? 'none' : 'block' }}>
            <Thread items={items} label="Conversation" />
          </div>
        </UiProvider>
      </AssistantContext.Provider>
    )
    const view = render(tree(false))
    const box = scrollerBox()
    const divider = document.querySelector<HTMLElement>('[data-divider="new"]')
    if (!divider) throw new Error('missing new divider')
    setOffsetTop(divider, 1000)

    await act(async () => {
      box._clientHeight = 0
      box._scrollTop = 0
      view.rerender(tree(true))
    })

    await act(async () => {
      box._clientHeight = 400
      box._scrollTop = 0
      view.rerender(tree(false))
    })

    expect(scrollerBox()).toBe(box)
    expect(atTrueBottom(box)).toBe(true)
    expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight)
    expect(divider.isConnected).toBe(true)
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()
  })

  it('keeps a paused reader in place when a sibling pane opens', () => {
    render(
      <AssistantContext.Provider value={stubEnvironment()}>
        <UiProvider container={null}>
          <div className="workspace-slot-host">
            <Thread
              items={[bubble('u1', 'user', 'Hello'), bubble('a1', 'assistant', 'Latest')]}
              label="Conversation"
            />
          </div>
        </UiProvider>
      </AssistantContext.Provider>,
    )
    const box = scrollerBox()
    fireEvent.wheel(box, { deltaY: -420 })
    box._scrollTop = 500
    fireEvent.scroll(box)
    box._scrollTop = 0
    act(() => {
      box.closest('.workspace-slot-host')?.dispatchEvent(new CustomEvent(PANE_SHOWN_EVENT))
    })
    expect(box.scrollTop).toBe(500)
  })

  it('restores the bottom when a workspace pane host is reattached, with or without a NEW divider', () => {
    const environment = stubEnvironment()
    const noDivider = [bubble('u1', 'user', 'Hello'), bubble('a1', 'assistant', 'Latest')]
    const first = render(
      <AssistantContext.Provider value={environment}>
        <UiProvider container={null}>
          <div className="workspace-slot-host">
            <Thread items={noDivider} label="Conversation" />
          </div>
        </UiProvider>
      </AssistantContext.Provider>,
    )
    const box = scrollerBox()
    const host = document.querySelector('.workspace-slot-host')
    if (!host) throw new Error('missing host')
    box._scrollTop = 0
    act(() => {
      host.dispatchEvent(new CustomEvent(PANE_SHOWN_EVENT))
    })
    expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight)
    first.unmount()

    const withDivider: ThreadItem[] = [
      bubble('u1', 'user', 'Old'),
      { kind: 'new-divider', key: 'new' },
      bubble('a1', 'assistant', 'New'),
    ]
    render(
      <AssistantContext.Provider value={environment}>
        <UiProvider container={null}>
          <div className="workspace-slot-host">
            <Thread items={withDivider} label="Conversation" />
          </div>
        </UiProvider>
      </AssistantContext.Provider>,
    )
    const boxWithDivider = scrollerBox()
    const divider = document.querySelector<HTMLElement>('[data-divider="new"]')
    const hostWithDivider = document.querySelector('.workspace-slot-host')
    if (!divider || !hostWithDivider) throw new Error('missing divider or host')
    setOffsetTop(divider, 900)
    boxWithDivider._scrollTop = 0
    act(() => {
      hostWithDivider.dispatchEvent(new CustomEvent(PANE_SHOWN_EVENT))
    })
    expect(atTrueBottom(boxWithDivider)).toBe(true)
    expect(boxWithDivider.scrollTop).toBe(boxWithDivider.scrollHeight - boxWithDivider.clientHeight)
    expect(divider.isConnected).toBe(true)
  })

  it('scrolls to the bottom when messages arrive after the first paint', () => {
    const { box, rerenderItems } = renderThread([])
    box._scrollTop = 0

    act(() => {
      box._scrollHeight = 2000
      rerenderItems([bubble('u1', 'user', 'Hello'), bubble('a1', 'assistant', 'Arrived later')])
    })

    expect(atTrueBottom(box)).toBe(true)
    expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight)
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()
  })

  it('scrolls to the bottom once a thread mounted under display none becomes visible', async () => {
    const environment = stubEnvironment()
    const items = [bubble('u1', 'user', 'Hello'), bubble('a1', 'assistant', 'Latest reply')]
    const tree = (hidden: boolean) => (
      <AssistantContext.Provider value={environment}>
        <UiProvider container={null}>
          <div style={{ display: hidden ? 'none' : 'block' }}>
            <Thread items={items} label="Conversation" />
          </div>
        </UiProvider>
      </AssistantContext.Provider>
    )
    const view = render(tree(true))
    const box = scrollerBox()
    expect(box.scrollTop).toBe(0)

    await act(async () => {
      box._clientHeight = 400
      view.rerender(tree(false))
    })

    expect(atTrueBottom(box)).toBe(true)
    expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight)
  })

  it('stays at the bottom when content grows right after opening', () => {
    const advance = controlScrollFrames()
    let notify: ResizeObserverCallback | null = null
    class FakeResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        notify = callback
      }
      observe() {}
      unobserve() {}
      disconnect() {
        notify = null
      }
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    const reports: boolean[] = []
    const { box } = renderThread(
      [bubble('u1', 'user', 'Hello'), bubble('a1', 'assistant', 'Latest reply')],
      { onFollowingChange: (following) => reports.push(following) },
    )
    const last = document.querySelector('.thread')?.lastElementChild
    const content = box.querySelector('.thread')
    if (!(last instanceof HTMLElement) || !content) throw new Error('missing thread rows')
    box.getBoundingClientRect = () => new DOMRect(0, 0, 400, box.clientHeight)
    last.getBoundingClientRect = () => new DOMRect(0, 356, 100, 24)
    expect(box.scrollTop).toBe(1600)

    advance(1)
    act(() => {
      notify?.(
        [
          { target: box } as unknown as ResizeObserverEntry,
          { target: content } as unknown as ResizeObserverEntry,
        ],
        {} as ResizeObserver,
      )
    })

    box._scrollHeight = 3200
    act(() => {
      notify?.([{ target: content } as unknown as ResizeObserverEntry], {} as ResizeObserver)
    })
    advance(6)

    expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight)
    expect(atTrueBottom(box)).toBe(true)
    expect(reports.at(-1)).toBe(true)
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()
  })

  it('stays at the bottom when a switched cached conversation grows right after opening', () => {
    const advance = controlScrollFrames()
    let notify: ResizeObserverCallback | null = null
    class FakeResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        notify = callback
      }
      observe() {}
      unobserve() {}
      disconnect() {
        notify = null
      }
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    const environment = stubEnvironment()
    const many = (prefix: string) =>
      Array.from({ length: 80 }, (_, index) =>
        bubble(
          `${prefix}-${String(index)}`,
          index % 2 === 0 ? 'user' : 'assistant',
          `Message ${String(index)}`,
        ),
      )
    const tree = (key: string, items: ThreadItem[]) => (
      <AssistantContext.Provider value={environment}>
        <UiProvider container={null}>
          <Thread key={key} items={items} label="Conversation" />
        </UiProvider>
      </AssistantContext.Provider>
    )
    const view = render(tree('a', many('a')))
    advance(10)
    view.rerender(tree('b', many('b')))
    const box = scrollerBox()
    const last = document.querySelector('.thread')?.lastElementChild
    const content = box.querySelector('.thread')
    if (!(last instanceof HTMLElement) || !content) throw new Error('missing thread rows')
    expect(last.getAttribute('data-thread-key')).toBe('b-79')
    box.getBoundingClientRect = () => new DOMRect(0, 0, 400, box.clientHeight)
    last.getBoundingClientRect = () => new DOMRect(0, 356, 100, 24)
    expect(box.scrollTop).toBe(1600)

    advance(1)
    act(() => {
      notify?.(
        [
          { target: box } as unknown as ResizeObserverEntry,
          { target: content } as unknown as ResizeObserverEntry,
        ],
        {} as ResizeObserver,
      )
    })

    box._scrollHeight = 3400
    act(() => {
      notify?.([{ target: content } as unknown as ResizeObserverEntry], {} as ResizeObserver)
    })
    advance(6)

    expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight)
    expect(atTrueBottom(box)).toBe(true)
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()
  })

  it('keeps following when rows arrive above the tail right after opening', () => {
    const advance = controlScrollFrames()
    let notify: ResizeObserverCallback | null = null
    class FakeResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        notify = callback
      }
      observe() {}
      unobserve() {}
      disconnect() {
        notify = null
      }
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    const { box, rerenderItems } = renderThread([
      bubble('u1', 'user', 'Hello'),
      bubble('a1', 'assistant', 'Latest reply'),
    ])
    const last = document.querySelector('.thread')?.lastElementChild
    const content = box.querySelector('.thread')
    if (!(last instanceof HTMLElement) || !content) throw new Error('missing thread rows')
    box.getBoundingClientRect = () => new DOMRect(0, 0, 400, box.clientHeight)
    last.getBoundingClientRect = () => new DOMRect(0, 356, 100, 24)

    advance(1)
    act(() => {
      notify?.(
        [
          { target: box } as unknown as ResizeObserverEntry,
          { target: content } as unknown as ResizeObserverEntry,
        ],
        {} as ResizeObserver,
      )
    })

    box._scrollHeight = 2300
    act(() => {
      rerenderItems([
        bubble('u1', 'user', 'Hello'),
        bubble('member', 'assistant', 'Member reply'),
        bubble('a1', 'assistant', 'Latest reply'),
      ])
    })
    act(() => {
      notify?.([{ target: content } as unknown as ResizeObserverEntry], {} as ResizeObserver)
    })
    advance(6)

    expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight)
    expect(atTrueBottom(box)).toBe(true)
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()
  })

  it('returns to the bottom when a hidden tab pane is shown again', async () => {
    const environment = stubEnvironment()
    const items = [bubble('u1', 'user', 'Hello'), bubble('a1', 'assistant', 'Latest reply')]
    const view = render(
      <AssistantContext.Provider value={environment}>
        <UiProvider container={null}>
          <div data-testid="slot">
            <Thread items={items} label="Conversation" />
          </div>
        </UiProvider>
      </AssistantContext.Provider>,
    )
    const box = scrollerBox()
    const slot = screen.getByTestId('slot')
    expect(atTrueBottom(box)).toBe(true)

    await act(async () => {
      slot.setAttribute('data-tab-hidden', '')
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    box._scrollTop = 0
    await act(async () => {
      slot.removeAttribute('data-tab-hidden')
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    expect(scrollerBox()).toBe(box)
    expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight)
    expect(atTrueBottom(box)).toBe(true)
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()
    view.unmount()
  })

  it('lands at the bottom and follows when messages arrive after the first paint with a NEW divider', () => {
    const reports: boolean[] = []
    const environment = stubEnvironment()
    const tree = (items: ThreadItem[]) => (
      <AssistantContext.Provider value={environment}>
        <UiProvider container={null}>
          <Thread
            items={items}
            label="Conversation"
            onFollowingChange={(following) => reports.push(following)}
          />
        </UiProvider>
      </AssistantContext.Provider>
    )
    const view = render(tree([]))
    const box = scrollerBox()
    box._scrollTop = 0

    act(() => {
      view.rerender(
        tree([
          bubble('u1', 'user', 'Old'),
          { kind: 'new-divider', key: 'new' },
          bubble('a1', 'assistant', 'Unread'),
        ]),
      )
    })

    expect(reports.at(-1)).toBe(true)
    expect(atTrueBottom(box)).toBe(true)
    expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight)
  })
})

describe('Thread scroll pinning', () => {
  function installResizeObserver() {
    let notify: ResizeObserverCallback | null = null
    class FakeResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        notify = callback
      }
      observe() {}
      unobserve() {}
      disconnect() {
        notify = null
      }
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    return {
      observe: (entries: ResizeObserverEntry[]) => notify?.(entries, {} as ResizeObserver),
    }
  }

  it('pins to the true bottom when a dock resize shrinks the scroller around a tall newest message', () => {
    const observer = installResizeObserver()
    const reports: boolean[] = []
    const { box } = renderThread(
      [bubble('u1', 'user', 'Hello'), bubble('a1', 'assistant', 'Tall reply')],
      { onFollowingChange: (following) => reports.push(following) },
    )
    box._clientHeight = 400
    box._scrollHeight = 2000
    box._scrollTop = 1600
    fireEvent.scroll(box)
    const last = document.querySelector('.thread')?.lastElementChild
    if (!(last instanceof HTMLElement)) throw new Error('missing last row')
    box.getBoundingClientRect = () => new DOMRect(0, 0, 400, box.clientHeight)
    last.getBoundingClientRect = () => new DOMRect(0, 1268 - box.scrollTop, 100, 700)

    act(() => {
      observer.observe([{ target: box } as unknown as ResizeObserverEntry])
    })
    expect(box.scrollTop).toBe(1600)

    box._clientHeight = 260
    act(() => {
      observer.observe([{ target: box } as unknown as ResizeObserverEntry])
    })

    expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight)
    expect(atTrueBottom(box)).toBe(true)
    expect(reports.at(-1)).toBe(true)
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()
  })

  it('re-pins when a resize arrives while the scroll settle is still pending', () => {
    const advance = controlScrollFrames()
    const observer = installResizeObserver()
    const { box } = renderThread([
      bubble('u1', 'user', 'Hello'),
      bubble('a1', 'assistant', 'Latest'),
    ])
    const content = box.querySelector('.thread')
    if (!content) throw new Error('missing thread')
    expect(box.scrollTop).toBe(1600)

    box._scrollHeight = 2400
    act(() => {
      observer.observe([{ target: content } as unknown as ResizeObserverEntry])
    })
    expect(box.scrollTop).toBe(2000)

    advance(6)
    expect(box.scrollTop).toBe(2000)
    expect(atTrueBottom(box)).toBe(true)
  })

  it('keeps following when a scroll event arrives above new content', () => {
    const reports: boolean[] = []
    const { box } = renderThread([bubble('u1', 'user', 'Hello'), streaming('Hi')], {
      onFollowingChange: (following) => reports.push(following),
    })
    expect(box.scrollTop).toBe(1600)

    box._scrollHeight = 2400
    fireEvent.scroll(box)

    expect(box.scrollTop).toBe(2000)
    expect(atTrueBottom(box)).toBe(true)
    expect(reports.at(-1)).toBe(true)
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()
  })

  it('keeps following when a viewport shrink fires a scroll event above the bottom', () => {
    const reports: boolean[] = []
    const { box } = renderThread([bubble('u1', 'user', 'Hello'), streaming('Hi')], {
      onFollowingChange: (following) => reports.push(following),
    })
    expect(box.scrollTop).toBe(1600)

    box._clientHeight = 300
    fireEvent.scroll(box)

    expect(box.scrollTop).toBe(1700)
    expect(atTrueBottom(box)).toBe(true)
    expect(reports.at(-1)).toBe(true)
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()
  })

  it('keeps following when a mid-thread shrink clamps scrollTop and content grows again', () => {
    const reports: boolean[] = []
    const start: ThreadItem[] = [
      bubble('u1', 'user', 'Hello'),
      { kind: 'new-divider', key: 'new' },
      bubble('a1', 'assistant', 'Latest'),
    ]
    const { box, rerenderItems } = renderThread(start, {
      onFollowingChange: (following) => reports.push(following),
    })
    box._scrollHeight = 1800
    box._scrollTop = 1400
    act(() => {
      rerenderItems([bubble('u1', 'user', 'Hello'), bubble('a1', 'assistant', 'Latest')])
    })
    fireEvent.scroll(box)

    expect(atTrueBottom(box)).toBe(true)
    expect(reports.at(-1)).toBe(true)
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()

    box._scrollHeight = 2200
    fireEvent.scroll(box)

    expect(box.scrollTop).toBe(1800)
    expect(atTrueBottom(box)).toBe(true)
    expect(reports.at(-1)).toBe(true)
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()
  })

  it('pauses following on an upward scroll without a wheel event', () => {
    const reports: boolean[] = []
    const { box } = renderThread([bubble('u1', 'user', 'Hello'), streaming('Hi')], {
      onFollowingChange: (following) => reports.push(following),
    })
    const bottom = box.scrollHeight - box.clientHeight

    box._scrollTop = bottom - 400
    fireEvent.scroll(box)

    expect(box.scrollTop).toBe(bottom - 400)
    expect(atTrueBottom(box)).toBe(false)
    expect(reports.at(-1)).toBe(false)
    expect(screen.getByRole('button', { name: SCROLL_BUTTON })).toBeTruthy()
  })

  it('re-pins when a mid-thread row is inserted while following', () => {
    const reports: boolean[] = []
    const { box, rerenderItems } = renderThread(
      [bubble('u1', 'user', 'Hello'), bubble('a1', 'assistant', 'Latest reply')],
      { onFollowingChange: (following) => reports.push(following) },
    )
    expect(box.scrollTop).toBe(1600)

    act(() => {
      box._scrollHeight = 2300
      rerenderItems([
        bubble('u1', 'user', 'Hello'),
        bubble('member', 'assistant', 'Member reply'),
        bubble('a1', 'assistant', 'Latest reply'),
      ])
    })

    expect(box.scrollTop).toBe(1900)
    expect(atTrueBottom(box)).toBe(true)
    expect(reports.at(-1)).toBe(true)
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()
  })

  it(
    'returns to the newest rows when a hidden pane shows again after scrolling far up',
    { timeout: 30_000 },
    async () => {
      const items = Array.from({ length: 200 }, (_, index) =>
        bubble(`m${String(index)}`, index % 2 ? 'assistant' : 'user', `Message ${String(index)}`),
      )
      const { box, rerenderItems } = renderThread(items)
      expect(document.querySelector('[data-message-id="m199"]')).not.toBeNull()

      fireEvent.wheel(box, { deltaY: -40 })
      box._scrollTop = 0
      fireEvent.scroll(box)
      await waitFor(() => expect(document.querySelector('[data-message-id="m199"]')).toBeNull(), {
        timeout: 20_000,
      })

      act(() => rerenderItems(items, { visible: false }))
      act(() => rerenderItems(items, { visible: true }))

      expect(document.querySelector('[data-message-id="m199"]')).not.toBeNull()
      expect(document.querySelector('[data-message-id="m0"]')).toBeNull()
      expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight)
      expect(atTrueBottom(box)).toBe(true)
      expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()
    },
  )

  it(
    'keeps the tail mounted when mountAtEdge extends older rows while following',
    { timeout: 30_000 },
    async () => {
      const items = Array.from({ length: 300 }, (_, index) =>
        bubble(`m${String(index)}`, index % 2 ? 'assistant' : 'user', `Message ${String(index)}`),
      )
      const { box, container } = renderThread(items)
      box._scrollHeight = 300
      box._scrollTop = 0

      await waitFor(
        () => expect(container.querySelectorAll('[data-message-id]').length).toBe(MAX_MOUNTED_ROWS),
        { timeout: 20_000 },
      )
      expect(container.querySelector('[data-message-id="m299"]')).not.toBeNull()
      expect(container.querySelector('[data-message-id="m140"]')).not.toBeNull()
      expect(container.querySelector('[data-message-id="m139"]')).toBeNull()
    },
  )
})

describe('Thread scroll settling bounds', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  function installResizeObserver() {
    let notify: ResizeObserverCallback | null = null
    class FakeResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        notify = callback
      }
      observe() {}
      unobserve() {}
      disconnect() {
        notify = null
      }
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    return {
      observe: (entries: ResizeObserverEntry[]) => notify?.(entries, {} as ResizeObserver),
    }
  }

  function clampedScroller(box: ScrollBox) {
    let top = 0
    let limit = 0
    let clamping = true
    const writes: number[] = []
    Object.defineProperty(box, 'scrollTop', {
      configurable: true,
      get() {
        return top
      },
      set(value: number) {
        writes.push(value)
        top = clamping ? Math.min(value, limit) : value
      },
    })
    return {
      writes,
      release(nextLimit: number) {
        limit = nextLimit
        clamping = false
      },
    }
  }

  function mountClampedThread(observer = installResizeObserver()) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
    const view = renderThread([])
    const scroller = clampedScroller(view.box)
    const items = [bubble('u1', 'user', 'Hello'), bubble('a1', 'assistant', 'Latest reply')]
    act(() => {
      view.rerenderItems(items)
    })
    act(() => {
      vi.advanceTimersByTime(1)
    })
    return { ...view, items, scroller, observer }
  }

  it('bounds automatic retries when the scroller cannot reach the bottom and re-pins after layout changes again', () => {
    const { box, scroller, observer } = mountClampedThread()
    const firstChainWrites = scroller.writes.length
    expect(firstChainWrites).toBeGreaterThan(0)

    act(() => {
      vi.advanceTimersByTime(2000)
    })
    const afterBudget = scroller.writes.length
    expect(afterBudget - firstChainWrites).toBe(6)
    expect(vi.getTimerCount()).toBe(0)
    act(() => {
      vi.advanceTimersByTime(2000)
    })
    expect(scroller.writes.length).toBe(afterBudget)

    scroller.release(2000)
    box._scrollHeight = 2400
    const content = box.querySelector('.thread')
    if (!content) throw new Error('missing thread')
    act(() => {
      observer.observe([{ target: content } as unknown as ResizeObserverEntry])
    })
    expect(box.scrollTop).toBe(2000)
    expect(atTrueBottom(box)).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()
  })

  it('cancels a pending settle when the thread hides and re-pins when it is shown again', () => {
    const { box, items, scroller, rerenderItems } = mountClampedThread()
    const beforeHide = scroller.writes.length

    act(() => {
      rerenderItems(items, { visible: false })
    })
    expect(vi.getTimerCount()).toBe(0)
    act(() => {
      vi.advanceTimersByTime(2000)
    })
    expect(scroller.writes.length).toBe(beforeHide)

    scroller.release(2000)
    box._scrollHeight = 2400
    act(() => {
      rerenderItems(items, { visible: true })
    })
    expect(box.scrollTop).toBe(2000)
    expect(atTrueBottom(box)).toBe(true)
    expect(screen.queryByRole('button', { name: SCROLL_BUTTON })).toBeNull()
  })

  it('cancels a pending settle when the conversation changes', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
    const view = renderThread([], { conversationKey: 'chat-a' })
    const scroller = clampedScroller(view.box)
    const items = [bubble('u1', 'user', 'Hello'), bubble('a1', 'assistant', 'Latest reply')]
    act(() => {
      view.rerenderItems(items, { conversationKey: 'chat-a' })
    })
    act(() => {
      vi.advanceTimersByTime(1)
    })
    const beforeSwitch = scroller.writes.length
    act(() => {
      view.rerenderItems(items, { conversationKey: 'chat-b' })
    })
    expect(vi.getTimerCount()).toBe(0)
    act(() => {
      vi.advanceTimersByTime(2000)
    })
    expect(scroller.writes.length).toBe(beforeSwitch)
  })

  it('cancels a pending settle when the thread unmounts', () => {
    const { scroller, unmount } = mountClampedThread()
    act(() => {
      unmount()
    })
    expect(vi.getTimerCount()).toBe(0)
    const writesAtUnmount = scroller.writes.length
    act(() => {
      vi.advanceTimersByTime(2000)
    })
    expect(scroller.writes.length).toBe(writesAtUnmount)
  })

  it('cancels a pending settle when the user scrolls away', () => {
    const { box, scroller } = mountClampedThread()
    fireEvent.wheel(box, { deltaY: -120 })
    expect(vi.getTimerCount()).toBe(0)
    const writesAtWheel = scroller.writes.length
    act(() => {
      vi.advanceTimersByTime(2000)
    })
    expect(scroller.writes.length).toBe(writesAtWheel)
    expect(box.scrollTop).toBe(0)
    expect(screen.getByRole('button', { name: SCROLL_BUTTON })).toBeTruthy()
  })
})

describe('Thread: files a bot sends', () => {
  const file = (id: string, at: number): Message => ({
    ...message(id, 'assistant', ''),
    timestamp: at,
    attachments: [{ name: `${id}.pdf`, mimeType: 'application/pdf', size: 2_048 }],
  })

  it('shows only the file chips, grouped, and no empty trace rows after them', () => {
    const quiet = (id: string, at: number): Message => ({
      ...message(id, 'tool', ''),
      timestamp: at,
      tool: { tool: 'exec', title: 'maru send --quiet', input: null, output: null },
      workTurn: {
        id: `turn-${id}`,
        state: 'done',
        startedAt: at,
        endedAt: at + 8_000,
        background: true,
      },
    })
    const { container } = renderThread(
      buildTimeline({
        entries: [
          message('u1', 'user', 'Send me the worksheets.'),
          file('sheet-1', NOW + 1_000),
          file('sheet-2', NOW + 2_000),
          file('sheet-3', NOW + 3_000),
          quiet('q1', NOW + 10_000),
          quiet('q2', NOW + 30_000),
        ].map((entry) => ({ message: entry, delivery: { state: 'delivered' } })),
        firstUnreadId: null,
        runs: [],
        draft: null,
        subagents: [],
        now: NOW,
      }),
    )

    const files = [...container.querySelectorAll<HTMLElement>('.message[data-file-only]')]
    expect(files.map((node) => node.dataset['messageId'])).toEqual([
      'sheet-1',
      'sheet-2',
      'sheet-3',
    ])
    expect(files.map((node) => node.hasAttribute('data-continued'))).toEqual([false, true, true])
    for (const node of files) {
      expect(node.querySelector('.bubble .plain-text, .bubble .markdown')).toBeNull()
      expect(node.querySelectorAll('.attachment-name')).toHaveLength(1)
    }
    expect(container.querySelector('.work')).toBeNull()
  })

  it('draws a file-only message without a bubble wrapper', () => {
    const { container } = renderThread([
      {
        kind: 'bubble',
        key: 'solo-1',
        message: file('solo-1', NOW + 1_000),
        delivery: { state: 'delivered' },
      },
    ])

    const row = container.querySelector<HTMLElement>('.message[data-file-only]')
    expect(row).not.toBeNull()
    expect(row?.querySelector('.bubble')).toBeNull()
    expect(row?.querySelectorAll('.attachment-name')).toHaveLength(1)
  })

  it('keeps the bubble around text and file chips', () => {
    const attached = { ...file('both-1', NOW + 1_000), text: 'The worksheet is attached.' }
    const { container } = renderThread([
      {
        kind: 'bubble',
        key: 'both-1',
        message: attached,
        delivery: { state: 'delivered' },
      },
    ])

    const row = container.querySelector<HTMLElement>('.message[data-message-id="both-1"]')
    expect(row?.querySelector('.bubble')).not.toBeNull()
    expect(row?.querySelector('.bubble .markdown, .bubble .plain-text')).not.toBeNull()
    expect(row?.querySelector('.bubble .attachment-name')).not.toBeNull()
  })
})

describe('Thread: team bot messages', () => {
  it('shows the sender and content, with the time in the hover actions', () => {
    const firstAt = Date.UTC(2026, 10, 17, 9, 5, 0)
    const secondAt = Date.UTC(2026, 10, 17, 9, 7, 0)
    const botMessage = (id: string, text: string, timestamp: number): Message => ({
      id,
      role: 'user',
      text,
      timestamp,
      attachments: [],
      error: false,
      tool: null,
      senderName: 'Research',
      provenance: {
        kind: 'inter_session',
        sourceTool: 'bot.message',
        sourceSessionKey: 'agent:research:main',
      },
    })
    const items = buildTimeline({
      entries: [
        botMessage('m1', 'First bot message.', firstAt),
        botMessage('m2', 'Second bot message.', secondAt),
      ].map((entry) => ({
        message: entry,
        delivery: { state: 'delivered' as const },
        source: 'group' as const,
        speakerAgentId: null,
        sessionKey: 'agent:chief:group-desk',
      })),
      firstUnreadId: null,
      runs: [],
      draft: null,
      subagents: [],
      now: secondAt + 60_000,
      group: { coordinatorId: 'chief' },
    })
    const { container } = renderThread(items, [{ id: 'research', name: 'Research' }], {
      teamThread: true,
    })
    const articles = [...container.querySelectorAll<HTMLElement>('.message[data-role="assistant"]')]
    expect(articles).toHaveLength(2)
    expect(articles[0]?.querySelector('.message-speaker-name')?.textContent).toBe('Research')
    expect(articles[0]?.querySelector('.message-speaker-time')).toBeNull()
    expect(articles[0]?.querySelector('.message-actions .message-time')?.textContent).toBe(
      formatTime(firstAt),
    )
    expect(articles[1]?.querySelector('.message-actions .message-time')?.textContent).toBe(
      formatTime(secondAt),
    )
    expect(screen.getByText('First bot message.')).toBeTruthy()
    expect(screen.getByText('Second bot message.')).toBeTruthy()
  })
})
