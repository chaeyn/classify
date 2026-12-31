// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  Agent,
  AssistantApi,
  AssistantIndex,
  AssistantPush,
  Run,
  SendInput,
  SendResult,
  Session,
} from '../../shared/assistant'
import { setCurrentLanguage } from '../../shared/i18n'
import { Conversation } from './Conversation'
import { AssistantContext } from './context'
import {
  resetSendLatencyForTests,
  sendLatencyBuckets,
  sendLatencyPendingCount,
  sendLatencyReport,
} from './sendLatency'
import { createAssistantStore } from './store'
import { UiProvider } from './ui'

const MAIN_KEY = 'agent:chief:main'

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

function mainSession(): Session {
  return {
    key: MAIN_KEY,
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

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function createHarness() {
  const index: AssistantIndex = {
    agents: [bot('chief', 'Chief')],
    sessions: [mainSession()],
    routines: [],
    serverPaired: true,
    server: { kind: 'connected' },
  }
  const listeners = new Set<(event: AssistantPush) => void>()
  const pendingSends: { input: SendInput; reply: ReturnType<typeof deferred<SendResult>> }[] = []
  const send = vi.fn((input: SendInput) => {
    const reply = deferred<SendResult>()
    pendingSends.push({ input, reply })
    return reply.promise
  })
  const api: AssistantApi = {
    snapshot: vi.fn(async () => ({ index, runs: [], subagents: [] })),
    openSession: vi.fn(async () => []),
    readSession: vi.fn(async () => ({ messages: [], hasMore: false })),
    send,
    abort: vi.fn(async () => undefined),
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
  return { store, pendingSends, push, stop }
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

function runningTurn(runId: string, draft: string, progress: string | null): Run {
  return {
    runId,
    sessionKey: MAIN_KEY,
    agentId: 'chief',
    state: 'running',
    startedAt: 1_000,
    endedAt: null,
    draft,
    progress,
    steps: [],
    error: null,
  }
}

function enableLatency(): void {
  ;(window as { classify?: unknown }).classify = {
    sendLatency: true,
    runs: { onChanged: () => () => undefined },
  }
}

afterEach(() => {
  cleanup()
  resetSendLatencyForTests()
  delete (window as { classify?: unknown }).classify
  setCurrentLanguage('en')
  vi.restoreAllMocks()
  window.localStorage.clear()
})

describe('Conversation send latency flow', () => {
  it('traces accepted send through rendered answer and joins the server timing by request', async () => {
    enableLatency()
    let clock = 100
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    const h = createHarness()
    try {
      await waitFor(() => expect(h.store.getState().transcripts[MAIN_KEY]?.status).toBe('ready'))
      renderConversation(h.store)
      const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Chief' })
      fireEvent.change(input, { target: { value: '안녕하세요' } })
      clock = 105
      fireEvent.keyDown(input, { key: 'Enter' })
      await waitFor(() => expect(h.pendingSends).toHaveLength(1))
      const pending = h.pendingSends[0]
      if (pending === undefined) throw new Error('no pending send')
      const clientKey = pending.input.clientKey
      expect(clientKey).toBeTruthy()
      if (clientKey === undefined) return
      clock = 110
      act(() => {
        pending.reply.resolve({ ok: true, runId: 'turn-1' })
      })
      await act(async () => {
        await pending.reply.promise
      })
      clock = 120
      act(() => {
        h.push({ type: 'run', run: runningTurn('turn-1', '', 'Thinking') })
      })
      expect(sendLatencyBuckets()).toEqual([])
      clock = 130
      act(() => {
        h.push({ type: 'run', run: runningTurn('turn-1', 'UNIQUE_RENDERED_ANSWER', null) })
      })
      await screen.findByText('UNIQUE_RENDERED_ANSWER')
      await waitFor(() => expect(sendLatencyBuckets()).toHaveLength(1))
      const local = sendLatencyBuckets()[0]
      expect(local).toMatchObject({
        textKind: 'short',
        source: 'typed',
        conversationKind: 'new',
        model: 'unknown',
        network: 'unknown',
        runtime: 'linux',
      })
      expect(local?.intervals['inputToAccepted']).toEqual({ n: 1, sum: 5, min: 5, max: 5 })
      expect(local?.intervals['acceptedToDispatch']?.n).toBe(1)
      expect(local?.intervals['dispatchToReceived']).toEqual({ n: 1, sum: 25, min: 25, max: 25 })
      expect(local?.intervals['receivedToRendered']?.n).toBe(1)
      expect(sendLatencyPendingCount()).toBe(1)
      act(() => {
        h.push({
          type: 'send-latency',
          data: {
            request: clientKey,
            ingressToAckMs: 2,
            ingressToContextReadyMs: 5,
            contextReadyToStreamCallMs: 2,
            ackToFirstAnswerMs: 40,
            streamCallToFirstAnswerMs: 25,
            firstAnswerToStreamEndMs: 11,
            firstAnswerToOutboundMs: 1,
          },
        })
      })
      expect(sendLatencyPendingCount()).toBe(0)
      const joined = sendLatencyBuckets()[0]
      expect(joined?.intervals['serverIngressToContextReady']).toEqual({
        n: 1,
        sum: 5,
        min: 5,
        max: 5,
      })
      expect(joined?.intervals['serverContextReadyToStreamCall']).toEqual({
        n: 1,
        sum: 2,
        min: 2,
        max: 2,
      })
      expect(joined?.intervals['serverAckToFirstAnswer']).toEqual({
        n: 1,
        sum: 40,
        min: 40,
        max: 40,
      })
      for (const metric of ['u', 'l', 'lMinusU', 'commitToVisible'] as const) {
        const histogram = joined?.paired[metric]
        expect(histogram).toBeDefined()
        expect((histogram ?? []).reduce((sum, count) => sum + count, 0)).toBe(1)
      }
      const report = sendLatencyReport()
      expect(report.validCount).toBe(1)
      expect(report.metrics.l?.count).toBe(1)
      expect(report.metrics.lMinusU?.count).toBe(1)
      expect(report.optimisticImprovementMs).toBe(5)
      expect(report.decision).toBe('hold')
      const raw = window.localStorage.getItem('classify.sendLatency.aggregates.v2') ?? ''
      expect(raw).not.toContain(clientKey)
      expect(raw).not.toContain('turn-1')
      expect(raw).not.toContain('UNIQUE_RENDERED_ANSWER')
      expect(raw).not.toContain('안녕하세요')
    } finally {
      h.stop()
    }
  })

  it('drops a send trace on navigation so a late answer is not counted', async () => {
    enableLatency()
    const h = createHarness()
    try {
      await waitFor(() => expect(h.store.getState().transcripts[MAIN_KEY]?.status).toBe('ready'))
      renderConversation(h.store)
      const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Chief' })
      fireEvent.change(input, { target: { value: '안녕하세요' } })
      fireEvent.keyDown(input, { key: 'Enter' })
      await waitFor(() => expect(h.pendingSends).toHaveLength(1))
      const pending = h.pendingSends[0]
      if (pending === undefined) throw new Error('no pending send')
      const clientKey = pending.input.clientKey
      if (clientKey === undefined) return
      act(() => {
        pending.reply.resolve({ ok: true, runId: 'turn-late' })
      })
      await act(async () => {
        await pending.reply.promise
      })
      act(() => {
        h.store.dispatch({ type: 'select-home' })
      })
      act(() => {
        h.push({ type: 'run', run: runningTurn('turn-late', 'UNIQUE_LATE_ANSWER', null) })
        h.push({
          type: 'send-latency',
          data: {
            request: clientKey,
            ingressToContextReadyMs: 9,
            contextReadyToStreamCallMs: 1,
            ackToFirstAnswerMs: 99,
          },
        })
      })
      expect(sendLatencyBuckets()).toEqual([])
      expect(sendLatencyPendingCount()).toBe(0)
    } finally {
      h.stop()
    }
  })
})
