// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  Agent,
  AssistantApi,
  AssistantIndex,
  AssistantPush,
  Message,
  Session,
} from '../../shared/assistant'
import { Conversation } from './Conversation'
import { AssistantContext } from './context'
import { createAssistantStore } from './store'
import { UiProvider } from './ui'

const MAIN = 'agent:chief:main'

function requireElement<T extends Element>(element: T | null | undefined): T {
  if (!element) throw new Error('missing element')
  return element
}

function messageEl(root: ParentNode, id: string): HTMLElement {
  return requireElement(root.querySelector<HTMLElement>(`.message[data-message-id="${id}"]`))
}

function bot(id: string, name: string): Agent {
  return {
    id,
    name,
    emoji: null,
    title: null,
    isDefault: id === 'chief',
    status: 'idle',
    unread: 0,
    activity: null,
  }
}

function session(): Session {
  return {
    key: MAIN,
    agentId: 'chief',
    title: 'Main',
    preview: '',
    updatedAt: 1,
    unread: false,
    unreadCount: 0,
    readThrough: null,
    running: false,
    briefing: false,
  }
}

function message(
  id: string,
  role: Message['role'],
  text: string,
  extra: Partial<Message> = {},
): Message {
  return {
    id,
    role,
    text,
    timestamp: 900,
    attachments: [],
    error: false,
    tool: null,
    ...extra,
  }
}

function createHarness(history: Message[]) {
  const index: AssistantIndex = {
    agents: [bot('chief', 'Chief')],
    sessions: [session()],
    routines: [],
    serverPaired: true,
    server: { kind: 'connected' },
  }
  const messages: Record<string, Message[]> = { [MAIN]: history }
  const listeners = new Set<(event: AssistantPush) => void>()
  const api: AssistantApi = {
    snapshot: vi.fn(async () => ({ index, runs: [], subagents: [] })),
    openSession: vi.fn(async (key: string | null) => messages[key ?? ''] ?? []),
    readSession: vi.fn(async (key: string | null) => ({
      messages: messages[key ?? ''] ?? [],
      hasMore: false,
    })),
    send: vi.fn(async () => ({ ok: true as const, runId: 'run-2' })),
    abort: vi.fn(async () => undefined),
    controls: vi.fn(() => new Promise<never>(() => undefined)),
    patchSession: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
    react: vi.fn(async () => ({ ok: true as const, reactions: [] })),
    listReactions: vi.fn(async () => ({})),
    setRoutineEnabled: vi.fn(async () => ({ ok: true as const })),
    updateRoutineSchedule: vi.fn(async () => ({ ok: true as const })),
    runRoutine: vi.fn(async () => ({ ok: true as const })),
    openRoutineSession: vi.fn(async () => ({ ok: false as const, error: 'none' })),
    deleteAgent: vi.fn(async () => ({ ok: false as const, error: 'unavailable' })),
    subscribe: vi.fn((listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }),
  }
  const store = createAssistantStore(api)
  store.start()
  return { api, store, messages }
}

function setFeatures(features: readonly string[]) {
  const view = {
    reach: { kind: 'address', url: 'wss://classify.example.com' },
    status: { kind: 'connected', features },
  }
  Object.defineProperty(window, 'classify', {
    value: {
      runs: { onChanged: () => () => undefined, list: () => new Promise(() => undefined) },
      connection: {
        classifyServer: {
          get: async () => view,
          onChange: () => () => undefined,
        },
      },
    },
    configurable: true,
    writable: true,
  })
}

async function flushFeatures() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

async function renderConversation(history: Message[], features?: readonly string[]) {
  if (features) setFeatures(features)
  const harness = createHarness(history)
  await waitFor(() => expect(harness.store.getState().view?.session?.key).toBe(MAIN))
  render(
    <AssistantContext.Provider
      value={{
        store: harness.store,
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
        <Conversation onOpenConnection={() => undefined} />
      </UiProvider>
    </AssistantContext.Provider>,
  )
  await flushFeatures()
  return harness
}

function selectTextIn(element: Element, start: number, end: number) {
  const p = element.querySelector('p')
  const target = p?.firstChild ?? element.firstChild
  if (!target || target.nodeType !== Node.TEXT_NODE) throw new Error('no text')
  const range = document.createRange()
  range.setStart(target, start)
  range.setEnd(target, end)
  Object.defineProperty(range, 'getBoundingClientRect', {
    value: () => ({
      top: 100,
      bottom: 120,
      left: 100,
      right: 200,
      width: 100,
      height: 20,
      x: 100,
      y: 100,
      toJSON: () => ({}),
    }),
  })
  const selection = window.getSelection()
  if (!selection) throw new Error('no selection')
  selection.removeAllRanges()
  selection.addRange(range)
}

afterEach(() => {
  cleanup()
  window.getSelection()?.removeAllRanges()
  delete (window as { classify?: unknown }).classify
  Element.prototype.scrollIntoView = vi.fn()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Conversation comments', () => {
  function stubHighlights() {
    const registry = new Map<string, unknown>()
    class FakeHighlight {
      readonly ranges: Range[]
      constructor(...ranges: Range[]) {
        this.ranges = ranges
      }
    }
    vi.stubGlobal('CSS', { highlights: registry, escape: (value: string) => value })
    vi.stubGlobal('Highlight', FakeHighlight)
    return registry
  }

  it('selects text, adds a comment chip, sends it with an empty body, and reveals the quote', async () => {
    Element.prototype.scrollIntoView = vi.fn()
    const registry = stubHighlights()
    const history = [
      message('m1', 'user', 'Look at this weekly plan.'),
      message('m2', 'assistant', 'Sure.'),
    ]
    const { api } = await renderConversation(history, ['hello', 'message-comments'])
    const source = requireElement(document.querySelector('.message[data-message-id="m1"]'))
    const bubble = requireElement(source.querySelector('.bubble'))
    selectTextIn(bubble, 13, 24)
    fireEvent.mouseUp(bubble)
    fireEvent.click(await screen.findByRole('button', { name: 'Comment on selected text' }))
    const input = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Comment' })
    fireEvent.change(input, { target: { value: 'Clarify this' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(screen.getByRole('group', { name: 'Comments to send' })).toBeTruthy()
    expect(screen.getByText('weekly plan')).toBeTruthy()
    expect(screen.getByText('Clarify this')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Show source message' }))
    await waitFor(() => {
      const key = [...registry.keys()].find((name) => name.startsWith('chat-comment-quote-'))
      expect(key).toBeDefined()
      if (!key) throw new Error('no comment highlight')
      const highlight = registry.get(key) as { ranges: Range[] }
      expect(highlight.ranges[0]?.toString()).toBe('weekly plan')
    })
    expect(source.getAttribute('data-flash')).toBe('true')

    const send = screen.getByRole<HTMLButtonElement>('button', { name: 'Send' })
    expect(send.disabled).toBe(false)
    fireEvent.click(send)
    await waitFor(() =>
      expect(api.send).toHaveBeenCalledWith({
        sessionKey: MAIN,
        clientKey: expect.any(String),
        text: '',
        attachments: [],
        comments: [{ source: 'm1', quote: 'weekly plan', comment: 'Clarify this', occurrence: 0 }],
      }),
    )
    expect(screen.queryByRole('group', { name: 'Comments to send' })).toBeNull()
  })

  it('initializes edit mode from message comments, preserves untouched ones, and updates the edited one', async () => {
    const history = [
      message('m1', 'user', 'Alpha beta.'),
      message('m2', 'assistant', 'Beta gamma.'),
      message('m3', 'user', 'Follow up', {
        comments: [
          {
            source: 'm2',
            quote: 'Beta gamma.',
            comment: 'Check this',
            occurrence: 0,
            sender: 'Chief',
          },
          {
            source: 'm1',
            quote: 'Alpha beta.',
            comment: 'Look here',
            occurrence: 0,
            sender: 'You',
          },
        ],
      }),
    ]
    const { api } = await renderConversation(history, ['hello', 'message-comments'])
    const log = await screen.findByRole('log', { name: 'Conversation' })
    fireEvent.keyDown(messageEl(log, 'm3'), { key: 'e' })
    const chips = screen.getByRole('group', { name: 'Comments to send' })
    expect(within(chips).getByText('Beta gamma.')).toBeTruthy()
    expect(within(chips).getByText('Alpha beta.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Edit comment on Beta gamma.' }))
    const editor = screen.getByRole<HTMLInputElement>('textbox', {
      name: 'Edit comment on Beta gamma.',
    })
    fireEvent.change(editor, { target: { value: 'Checked' } })
    fireEvent.keyDown(editor, { key: 'Enter' })
    fireEvent.click(screen.getByRole('button', { name: 'Send edited message' }))
    await waitFor(() =>
      expect(api.send).toHaveBeenCalledWith({
        sessionKey: MAIN,
        text: 'Follow up',
        attachments: [],
        replaceId: 'm3',
        comments: [
          { source: 'm2', quote: 'Beta gamma.', comment: 'Checked', occurrence: 0 },
          { source: 'm1', quote: 'Alpha beta.', comment: 'Look here', occurrence: 0 },
        ],
      }),
    )
  })

  it('clears message comments with an empty array in edit mode', async () => {
    const history = [
      message('m1', 'user', 'Alpha beta.'),
      message('m2', 'assistant', 'Beta gamma.'),
      message('m3', 'user', 'Follow up', {
        comments: [
          {
            source: 'm2',
            quote: 'Beta gamma.',
            comment: 'Check this',
            occurrence: 0,
            sender: 'Chief',
          },
        ],
      }),
    ]
    const { api } = await renderConversation(history, ['hello', 'message-comments'])
    const log = await screen.findByRole('log', { name: 'Conversation' })
    fireEvent.keyDown(messageEl(log, 'm3'), { key: 'e' })
    fireEvent.click(screen.getByRole('button', { name: 'Remove comment' }))
    fireEvent.click(screen.getByRole('button', { name: 'Send edited message' }))
    await waitFor(() =>
      expect(api.send).toHaveBeenCalledWith({
        sessionKey: MAIN,
        text: 'Follow up',
        attachments: [],
        replaceId: 'm3',
        comments: [],
      }),
    )
  })

  it('hides comment UI and never sends comments when the server does not advertise the feature', async () => {
    const history = [
      message('m1', 'user', 'Alpha beta.'),
      message('m2', 'assistant', 'Gamma.'),
      message('m3', 'user', 'Already commented', {
        comments: [
          {
            source: 'm1',
            quote: 'Alpha beta.',
            comment: 'Old note',
            occurrence: 0,
            sender: 'You',
          },
        ],
      }),
    ]
    const { api } = await renderConversation(history, ['hello', 'app.version'])
    const log = await screen.findByRole('log', { name: 'Conversation' })
    expect(screen.queryByRole('group', { name: 'Quoted comments' })).toBeNull()
    const source = messageEl(log, 'm1')
    const bubble = requireElement(source.querySelector('.bubble'))
    selectTextIn(bubble, 6, 10)
    fireEvent.mouseUp(bubble)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(screen.queryByRole('dialog', { name: 'Comment on selected text' })).toBeNull()

    fireEvent.keyDown(messageEl(log, 'm3'), { key: 'e' })
    expect(screen.queryByRole('group', { name: 'Comments to send' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Send edited message' }))
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1))
    const input = (api.send as ReturnType<typeof vi.fn>).mock.calls.at(0)?.[0] as Record<
      string,
      unknown
    >
    expect(input.replaceId).toBe('m3')
    expect(input).not.toHaveProperty('comments')

    const composer = screen.getByRole<HTMLTextAreaElement>('textbox', {
      name: 'Message Chief',
    })
    fireEvent.change(composer, { target: { value: 'Plain message' } })
    fireEvent.keyDown(composer, { key: 'Enter' })
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2))
    const second = (api.send as ReturnType<typeof vi.fn>).mock.calls.at(1)?.[0] as Record<
      string,
      unknown
    >
    expect(second.text).toBe('Plain message')
    expect(second).not.toHaveProperty('comments')
  })
})
