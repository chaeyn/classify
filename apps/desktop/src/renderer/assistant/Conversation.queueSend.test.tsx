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
  Session,
} from '../../shared/assistant'
import { setCurrentLanguage } from '../../shared/i18n'
import { Conversation } from './Conversation'
import { AssistantContext } from './context'
import { createAssistantStore, selectTimeline } from './store'
import { UiProvider } from './ui'

const workerDockRenders = vi.hoisted(() => ({ count: 0 }))

vi.mock('./WorkerRows', () => ({
  WorkerDock: () => {
    workerDockRenders.count += 1
    return null
  },
}))

const MAIN_KEY = 'agent:chief:main'

function bot(id: string, name: string): Agent {
  return {
    id,
    name,
    emoji: null,
    title: null,
    isDefault: id === 'chief',
    status: 'working',
    unread: 0,
    activity: null,
  }
}

function mainSession(agentId: string): Session {
  return {
    key: `agent:${agentId}:main`,
    agentId,
    title: 'Main',
    preview: '',
    updatedAt: 1,
    unread: false,
    unreadCount: 0,
    readThrough: null,
    running: true,
    briefing: false,
  }
}

function runningTurn(runId = 'run-1', sessionKey = MAIN_KEY): Run {
  return {
    runId,
    sessionKey,
    agentId: 'chief',
    state: 'running',
    startedAt: 1_000,
    endedAt: null,
    draft: 'Working on it…',
    progress: null,
    steps: [],
    error: null,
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

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function createHarness(options?: { messages?: Message[] }) {
  const index: AssistantIndex = {
    agents: [bot('chief', 'Chief')],
    sessions: [mainSession('chief')],
    routines: [],
    serverPaired: true,
    server: { kind: 'connected' },
  }
  const initialMessages = options?.messages ?? [userMessage('m1', 'Check the build')]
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
    snapshot: vi.fn(async () => ({
      index,
      runs: [runningTurn()],
      subagents: [],
    })),
    openSession: vi.fn(async () => initialMessages),
    readSession: vi.fn(async () => ({ messages: initialMessages, hasMore: false })),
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
  const store = createAssistantStore(api)
  const stop = store.start()
  const push = (event: AssistantPush) => {
    for (const listener of listeners) listener(event)
  }
  return { api, store, send, queue, pendingSends, push, stop }
}

function renderConversation(store: ReturnType<typeof createAssistantStore>) {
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
  const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Chief' })
  fireEvent.change(input, { target: { value: text } })
  fireEvent.keyDown(input, { key: 'Enter' })
}

function stubMatchMedia() {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn().mockReturnValue({
      matches: false,
      media: '',
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }),
  })
}

afterEach(() => {
  cleanup()
  setCurrentLanguage('en')
  vi.restoreAllMocks()
  window.localStorage.clear()
})

describe('Conversation queued send without thread flash', () => {
  it('never renders a queued message as a thread bubble before it appears in the queue, reconciles in place, and keeps Send now working', async () => {
    const h = createHarness()
    try {
      await waitFor(() => expect(h.store.getState().transcripts[MAIN_KEY]?.status).toBe('ready'))
      renderConversation(h.store)

      const log = await screen.findByRole('log', { name: 'Conversation' })
      expect(within(log).getByText('Check the build')).toBeTruthy()

      const followUp = 'Check the second paper too'
      let sawBubbleInThread = false
      const observer = new MutationObserver(() => {
        if (log.textContent?.includes(followUp)) sawBubbleInThread = true
      })
      observer.observe(log, { childList: true, subtree: true, characterData: true })
      const unsub = h.store.subscribe(() => {
        const items = selectTimeline(h.store.getState(), Date.now())
        if (items.some((item) => item.kind === 'bubble' && item.message.text === followUp)) {
          sawBubbleInThread = true
        }
      })

      submitComposer(followUp)

      const strip = screen.getByTestId('message-queue')
      expect(within(strip).getByDisplayValue(followUp)).toBeTruthy()
      const pendingRow = strip.querySelector('.message-queue-item')
      expect(pendingRow).not.toBeNull()
      expect(within(log).queryByText(followUp)).toBeNull()

      await waitFor(() => expect(h.pendingSends).toHaveLength(1))
      const firstSend = h.pendingSends[0]
      if (!firstSend) throw new Error('expected pending send')
      const clientKey = firstSend.input.clientKey
      expect(clientKey).toBeTruthy()

      act(() => {
        h.push({
          type: 'message',
          sessionKey: MAIN_KEY,
          message: userMessage(clientKey ?? '', followUp, 2_000),
        })
      })
      expect(within(log).queryByText(followUp)).toBeNull()
      expect(within(screen.getByTestId('message-queue')).getByDisplayValue(followUp)).toBeTruthy()

      act(() => {
        h.push({
          type: 'queue',
          sessionKey: MAIN_KEY,
          items: [{ turnId: 'turn-queued-1', messageId: clientKey ?? '', text: followUp }],
        })
        firstSend.reply.resolve({ ok: true, runId: 'turn-queued-1' })
      })
      await act(async () => {
        await firstSend.reply.promise
      })

      expect(within(log).queryByText(followUp)).toBeNull()
      expect(screen.getByTestId('message-queue').querySelector('.message-queue-item')).toBe(
        pendingRow,
      )
      expect(sawBubbleInThread).toBe(false)

      observer.disconnect()
      unsub()

      fireEvent.click(
        within(screen.getByTestId('message-queue')).getByRole('button', { name: 'Send now' }),
      )
      await waitFor(() =>
        expect(h.queue).toHaveBeenCalledWith(MAIN_KEY, {
          kind: 'send-now',
          turnId: 'turn-queued-1',
        }),
      )

      act(() => {
        h.push({ type: 'run', run: { ...runningTurn('run-1'), state: 'aborted', endedAt: 2_500 } })
        h.push({ type: 'queue', sessionKey: MAIN_KEY, items: [] })
        h.push({ type: 'run', run: runningTurn('turn-queued-1') })
      })

      expect(screen.queryByTestId('message-queue')).toBeNull()
      expect(within(log).getByText(followUp)).toBeTruthy()
    } finally {
      h.stop()
    }
  })

  it('moves a pending queued item to the thread when the previous turn finishes before the server queues it', async () => {
    const h = createHarness()
    try {
      await waitFor(() => expect(h.store.getState().transcripts[MAIN_KEY]?.status).toBe('ready'))
      renderConversation(h.store)

      const log = await screen.findByRole('log', { name: 'Conversation' })
      const text = 'Follow up right at the boundary'
      submitComposer(text)

      expect(within(screen.getByTestId('message-queue')).getByDisplayValue(text)).toBeTruthy()
      expect(within(log).queryByText(text)).toBeNull()
      await waitFor(() => expect(h.pendingSends).toHaveLength(1))
      const pending = h.pendingSends[0]
      if (!pending) throw new Error('expected pending send')
      const clientKey = pending.input.clientKey ?? ''

      act(() => {
        h.push({ type: 'run', run: { ...runningTurn('run-1'), state: 'done', endedAt: 1_500 } })
        h.push({
          type: 'message',
          sessionKey: MAIN_KEY,
          message: userMessage(clientKey, text, 1_600),
        })
        h.push({ type: 'run', run: runningTurn('turn-immediate') })
        pending.reply.resolve({ ok: true, runId: 'turn-immediate' })
      })
      await act(async () => {
        await pending.reply.promise
      })

      expect(screen.queryByTestId('message-queue')).toBeNull()
      expect(within(log).getByText(text)).toBeTruthy()
    } finally {
      h.stop()
    }
  })

  it('moves a failed pending queued send into the thread with Not sent, Retry, and Delete', async () => {
    const h = createHarness()
    try {
      await waitFor(() => expect(h.store.getState().transcripts[MAIN_KEY]?.status).toBe('ready'))
      renderConversation(h.store)

      const log = await screen.findByRole('log', { name: 'Conversation' })
      const text = 'Will fail to send'
      submitComposer(text)

      expect(within(screen.getByTestId('message-queue')).getByDisplayValue(text)).toBeTruthy()
      expect(within(log).queryByText(text)).toBeNull()
      await waitFor(() => expect(h.pendingSends).toHaveLength(1))
      const pending = h.pendingSends[0]
      if (!pending) throw new Error('expected pending send')

      await act(async () => {
        pending.reply.resolve({ ok: false, error: 'offline' })
        await pending.reply.promise
      })

      expect(screen.queryByTestId('message-queue')).toBeNull()
      expect(within(log).getByText(text)).toBeTruthy()
      expect(within(log).getByText('Not sent: offline')).toBeTruthy()
      expect(within(log).getByRole('button', { name: 'Retry sending' })).toBeTruthy()
      expect(within(log).getByRole('button', { name: 'Delete unsent message' })).toBeTruthy()
    } finally {
      h.stop()
    }
  })

  it('forwards Send now clicked on a pending item once the server assigns its turn id', async () => {
    const h = createHarness()
    try {
      await waitFor(() => expect(h.store.getState().transcripts[MAIN_KEY]?.status).toBe('ready'))
      renderConversation(h.store)

      await screen.findByRole('log', { name: 'Conversation' })
      const text = 'Actually urgent'
      submitComposer(text)

      fireEvent.click(
        within(screen.getByTestId('message-queue')).getByRole('button', { name: 'Send now' }),
      )
      expect(h.queue).not.toHaveBeenCalled()
      await waitFor(() => expect(h.pendingSends).toHaveLength(1))
      const pending = h.pendingSends[0]
      if (!pending) throw new Error('expected pending send')
      const clientKey = pending.input.clientKey ?? ''

      act(() => {
        h.push({
          type: 'message',
          sessionKey: MAIN_KEY,
          message: userMessage(clientKey, text, 2_000),
        })
        h.push({
          type: 'queue',
          sessionKey: MAIN_KEY,
          items: [{ turnId: 'turn-urgent', messageId: clientKey, text }],
        })
        pending.reply.resolve({ ok: true, runId: 'turn-urgent' })
      })
      await act(async () => {
        await pending.reply.promise
      })

      await waitFor(() =>
        expect(h.queue).toHaveBeenCalledWith(MAIN_KEY, {
          kind: 'send-now',
          turnId: 'turn-urgent',
        }),
      )
    } finally {
      h.stop()
    }
  })

  it('renders directly in the thread when the running turn is waiting on an interactive terminal', async () => {
    stubMatchMedia()
    const waitingRun: Message = {
      id: 'run-card-1',
      role: 'system',
      text: '',
      timestamp: 950,
      attachments: [],
      error: false,
      tool: null,
      run: {
        command: 'npm publish',
        reason: 'Waiting for OTP',
        binding: 'b1',
        approval: 'a1',
        outcome: null,
        device: 'mac',
        exec: 'exec-1',
      },
    }
    const h = createHarness({ messages: [userMessage('m1', 'Check the build'), waitingRun] })
    try {
      await waitFor(() => expect(h.store.getState().transcripts[MAIN_KEY]?.status).toBe('ready'))
      renderConversation(h.store)

      const log = await screen.findByRole('log', { name: 'Conversation' })
      submitComposer('123456')

      expect(screen.queryByTestId('message-queue')).toBeNull()
      expect(within(log).getByText('123456')).toBeTruthy()
    } finally {
      h.stop()
    }
  })

  it('queues two rapid sends in order without flashing either in the thread', async () => {
    const h = createHarness()
    try {
      await waitFor(() => expect(h.store.getState().transcripts[MAIN_KEY]?.status).toBe('ready'))
      renderConversation(h.store)

      const log = await screen.findByRole('log', { name: 'Conversation' })
      submitComposer('First queued')
      submitComposer('Second queued')

      const strip = screen.getByTestId('message-queue')
      const rows = Array.from(strip.querySelectorAll('.message-queue-item'))
      expect(rows).toHaveLength(2)
      expect(within(strip).getByDisplayValue('First queued')).toBeTruthy()
      expect(within(strip).getByDisplayValue('Second queued')).toBeTruthy()
      expect(within(log).queryByText('First queued')).toBeNull()
      expect(within(log).queryByText('Second queued')).toBeNull()

      await waitFor(() => expect(h.pendingSends).toHaveLength(2))
      const [first, second] = h.pendingSends
      if (!first || !second) throw new Error('expected two pending sends')
      const key1 = first.input.clientKey ?? ''
      const key2 = second.input.clientKey ?? ''

      act(() => {
        h.push({
          type: 'message',
          sessionKey: MAIN_KEY,
          message: userMessage(key1, 'First queued', 2_000),
        })
        h.push({
          type: 'queue',
          sessionKey: MAIN_KEY,
          items: [{ turnId: 'turn-1', messageId: key1, text: 'First queued' }],
        })
        first.reply.resolve({ ok: true, runId: 'turn-1' })
      })
      await act(async () => {
        await first.reply.promise
      })

      expect(
        Array.from(screen.getByTestId('message-queue').querySelectorAll('.message-queue-item')),
      ).toEqual(rows)
      expect(within(log).queryByText('First queued')).toBeNull()
      expect(within(log).queryByText('Second queued')).toBeNull()

      act(() => {
        h.push({
          type: 'message',
          sessionKey: MAIN_KEY,
          message: userMessage(key2, 'Second queued', 2_100),
        })
        h.push({
          type: 'queue',
          sessionKey: MAIN_KEY,
          items: [
            { turnId: 'turn-1', messageId: key1, text: 'First queued' },
            { turnId: 'turn-2', messageId: key2, text: 'Second queued' },
          ],
        })
        second.reply.resolve({ ok: true, runId: 'turn-2' })
      })
      await act(async () => {
        await second.reply.promise
      })

      expect(
        Array.from(screen.getByTestId('message-queue').querySelectorAll('.message-queue-item')),
      ).toEqual(rows)
      expect(within(log).queryByText('First queued')).toBeNull()
      expect(within(log).queryByText('Second queued')).toBeNull()
    } finally {
      h.stop()
    }
  })

  it('keeps the chat chrome still while only the streamed draft changes', async () => {
    const h = createHarness()
    try {
      await waitFor(() => expect(h.store.getState().transcripts[MAIN_KEY]?.status).toBe('ready'))
      renderConversation(h.store)
      await screen.findByRole('log', { name: 'Conversation' })
      expect(workerDockRenders.count).toBeGreaterThan(0)
      workerDockRenders.count = 0

      for (const draft of ['One', 'One two', 'One two three']) {
        act(() => {
          h.push({ type: 'run', run: { ...runningTurn('run-1'), draft } })
        })
      }

      expect(workerDockRenders.count).toBe(0)
      await waitFor(() =>
        expect(document.querySelector('[data-streaming="true"]')?.textContent).toContain(
          'One two three',
        ),
      )
      expect(workerDockRenders.count).toBe(0)
    } finally {
      h.stop()
    }
  })
})
