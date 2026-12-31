// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssistantPush } from '../../shared/assistant'
import type { ClassifyServerView } from '../../shared/connection'
import {
  beginSendLatencyTrace,
  classifyKoreanText,
  coarseModel,
  coarseNetwork,
  coarseRuntime,
  leaveSendLatencySession,
  markSendLatencyRendered,
  noteSendLatencyDispatch,
  noteSendLatencyPush,
  noteSendLatencyResult,
  noteSendLatencyServer,
  offerComposerSend,
  resetSendLatencyForTests,
  sendLatencyBuckets,
  sendLatencyEnabled,
  sendLatencyPendingCount,
  takeComposerSend,
  type AcceptedSendMeta,
  type ComposerLatencyScope,
} from './sendLatency'

const SCOPE: ComposerLatencyScope = {
  conversationKind: 'new',
  model: 'small',
  network: 'local',
  runtime: 'macos',
}

const STORAGE_KEY = 'classify.sendLatency.aggregates.v1'

function enable(): void {
  ;(window as { classify?: unknown }).classify = { sendLatency: true }
}

function meta(overrides: Partial<AcceptedSendMeta> = {}): AcceptedSendMeta {
  return {
    textKind: 'short',
    source: 'typed',
    inputAt: 10,
    acceptedAt: 20,
    scope: SCOPE,
    ...overrides,
  }
}

function runPush(
  runId: string,
  draft: string,
  state: 'running' | 'done' | 'error' | 'aborted' = 'running',
  progress: string | null = null,
): AssistantPush {
  return {
    type: 'run',
    run: {
      runId,
      sessionKey: 'agent:bot:main',
      agentId: 'bot',
      state,
      startedAt: 1,
      endedAt: state === 'running' ? null : 2,
      progress,
      draft,
      error: null,
      steps: [],
    },
  }
}

function stored(): { buckets?: unknown[] } {
  const raw = window.localStorage.getItem(STORAGE_KEY)
  return raw === null ? {} : (JSON.parse(raw) as { buckets?: unknown[] })
}

afterEach(() => {
  resetSendLatencyForTests()
  delete (window as { classify?: unknown }).classify
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('send latency classifiers', () => {
  it('classifies Korean text into short, long, code mixed, and not Korean', () => {
    expect(classifyKoreanText('안녕')).toBe('short')
    expect(classifyKoreanText('안녕하세요?')).toBe('short')
    expect(classifyKoreanText('오늘 회의는 몇 시에 시작하나요')).toBe('short')
    expect(classifyKoreanText('가나다라마바사아자차카타파하가나다라마바사아자차')).toBe('long')
    expect(classifyKoreanText('안녕 API')).toBe('code')
    expect(classifyKoreanText('안녕 123')).toBe('code')
    expect(classifyKoreanText('hello')).toBeNull()
    expect(classifyKoreanText('ㅇㅏㄴ')).toBeNull()
  })

  it('buckets model, network, and runtime coarsely without storing raw values', () => {
    expect(coarseModel(null)).toBe('unknown')
    expect(coarseModel('claude-haiku-4')).toBe('small')
    expect(coarseModel('claude-opus-4')).toBe('reasoning')
    expect(coarseModel('claude-sonnet-4')).toBe('standard')
    expect(coarseRuntime('darwin')).toBe('macos')
    expect(coarseRuntime('linux')).toBe('linux')
    expect(coarseRuntime('win32')).toBe('windows')
    expect(coarseRuntime('freebsd')).toBe('other')
    expect(coarseNetwork(null)).toBe('unknown')
    expect(
      coarseNetwork({
        path: { kind: 'direct', rtt: 1 },
        reach: { kind: 'key', server: 's', publicKey: 'p', relays: [] },
      }),
    ).toBe('direct')
    expect(
      coarseNetwork({
        path: { kind: 'address', url: 'ws://127.0.0.1:8787', rtt: 1 },
        reach: { kind: 'address', url: 'ws://127.0.0.1:8787' },
      }),
    ).toBe('local')
    expect(
      coarseNetwork({
        path: { kind: 'address', url: 'wss://example.com', rtt: 1 },
        reach: { kind: 'address', url: 'wss://example.com' },
      }),
    ).toBe('address')
    expect(
      coarseNetwork({
        path: null,
        reach: { kind: 'ssh', host: 'test-box', port: 22 },
      } satisfies Pick<ClassifyServerView, 'path' | 'reach'>),
    ).toBe('ssh')
  })
})

describe('send latency disabled behavior', () => {
  it('does no clock read, storage write, listener, or tracker work while off', () => {
    const clock = vi.spyOn(performance, 'now')
    const write = vi.spyOn(Storage.prototype, 'setItem')
    const add = vi.spyOn(window, 'addEventListener')
    const push = runPush('turn-1', 'Answer')
    expect(sendLatencyEnabled()).toBe(false)
    offerComposerSend(meta())
    expect(takeComposerSend()).toBeNull()
    beginSendLatencyTrace('req-1', 'agent:bot:main', meta())
    noteSendLatencyDispatch('req-1')
    noteSendLatencyResult('req-1', true, 'turn-1')
    noteSendLatencyPush(push)
    noteSendLatencyServer({ request: 'req-1', composeSystemMs: 3 })
    markSendLatencyRendered('turn-1')
    leaveSendLatencySession(null)
    expect(clock).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
    expect(add).not.toHaveBeenCalled()
    expect(sendLatencyPendingCount()).toBe(0)
    expect(sendLatencyBuckets()).toEqual([])
  })
})

describe('send latency traces and aggregates', () => {
  it('measures monotonic desktop intervals and joins server intervals by request without clocks', () => {
    enable()
    let clock = 100
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    offerComposerSend(meta({ inputAt: 90, acceptedAt: 100 }))
    const accepted = takeComposerSend()
    expect(accepted).not.toBeNull()
    if (accepted === null) return
    expect(takeComposerSend()).toBeNull()
    beginSendLatencyTrace('req-1', 'agent:bot:main', accepted)
    clock = 105
    noteSendLatencyDispatch('req-1')
    noteSendLatencyResult('req-1', true, 'turn-1')
    clock = 110
    noteSendLatencyPush(runPush('turn-1', '', 'running', 'Thinking'))
    noteSendLatencyPush(runPush('turn-1', '', 'running', 'Reasoning step'))
    noteSendLatencyPush({
      type: 'draft',
      runId: 'turn-1',
      text: '   ',
    })
    expect(sendLatencyBuckets()).toEqual([])
    clock = 120
    noteSendLatencyPush(runPush('turn-1', 'UNIQUE_ANSWER_TEXT', 'running', 'Writing'))
    clock = 130
    markSendLatencyRendered('turn-1')
    expect(sendLatencyPendingCount()).toBe(1)
    const local = sendLatencyBuckets()
    expect(local).toHaveLength(1)
    expect(local[0]).toMatchObject({
      textKind: 'short',
      source: 'typed',
      conversationKind: 'new',
      model: 'small',
      network: 'local',
      runtime: 'macos',
      prepSavingsUpperBoundMs: 0,
    })
    expect(local[0]?.intervals).toEqual({
      inputToAccepted: { n: 1, sum: 10, min: 10, max: 10 },
      acceptedToDispatch: { n: 1, sum: 5, min: 5, max: 5 },
      dispatchToReceived: { n: 1, sum: 15, min: 15, max: 15 },
      receivedToRendered: { n: 1, sum: 10, min: 10, max: 10 },
    })
    clock = 999
    noteSendLatencyServer({
      request: 'req-1',
      ingressToAckMs: 2,
      ackToFirstAnswerMs: 50,
      composeSystemMs: 7,
      streamCallToFirstAnswerMs: 20,
      firstAnswerToStreamEndMs: 30,
      firstAnswerToOutboundMs: 1,
    })
    expect(sendLatencyPendingCount()).toBe(0)
    const joined = sendLatencyBuckets()[0]
    expect(joined?.intervals['serverIngressToAck']).toEqual({ n: 1, sum: 2, min: 2, max: 2 })
    expect(joined?.intervals['serverAckToFirstAnswer']).toEqual({ n: 1, sum: 50, min: 50, max: 50 })
    expect(joined?.intervals['serverComposeSystem']).toEqual({ n: 1, sum: 7, min: 7, max: 7 })
    expect(joined?.intervals['serverStreamCallToFirstAnswer']).toEqual({
      n: 1,
      sum: 20,
      min: 20,
      max: 20,
    })
    expect(joined?.intervals['serverFirstAnswerToStreamEnd']).toEqual({
      n: 1,
      sum: 30,
      min: 30,
      max: 30,
    })
    expect(joined?.intervals['serverFirstAnswerToOutbound']).toEqual({
      n: 1,
      sum: 1,
      min: 1,
      max: 1,
    })
    expect(joined?.prepSavingsUpperBoundMs).toBe(7)
    expect(joined?.intervals['receivedToRendered']).toEqual({ n: 1, sum: 10, min: 10, max: 10 })
    expect(joined?.intervals['dispatchToReceived']?.sum).toBe(15)
    const raw = window.localStorage.getItem(STORAGE_KEY) ?? ''
    expect(raw).not.toContain('req-1')
    expect(raw).not.toContain('turn-1')
    expect(raw).not.toContain('UNIQUE_ANSWER_TEXT')
    expect(raw).not.toContain('Thinking')
    expect(stored().buckets).toHaveLength(1)
  })

  it('keeps server elapsed intervals that arrive before the first rendered answer', () => {
    enable()
    let clock = 0
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    beginSendLatencyTrace('req-1', 'agent:bot:main', meta({ inputAt: null, acceptedAt: 0 }))
    clock = 5
    noteSendLatencyDispatch('req-1')
    noteSendLatencyResult('req-1', true, 'turn-1')
    clock = 10
    noteSendLatencyPush(runPush('turn-1', 'Answer'))
    noteSendLatencyServer({ request: 'req-1', composeSystemMs: 4, ackToFirstAnswerMs: 80 })
    expect(sendLatencyPendingCount()).toBe(1)
    expect(sendLatencyBuckets()).toEqual([])
    clock = 20
    markSendLatencyRendered('turn-1')
    expect(sendLatencyPendingCount()).toBe(0)
    const bucket = sendLatencyBuckets()[0]
    expect(bucket?.prepSavingsUpperBoundMs).toBe(4)
    expect(bucket?.intervals['serverAckToFirstAnswer']?.sum).toBe(80)
    expect(bucket?.intervals['receivedToRendered']?.sum).toBe(10)
    expect(bucket?.intervals['inputToAccepted']).toBeUndefined()
  })

  it('separates paste and suggestion sources from typed input intervals', () => {
    enable()
    let clock = 0
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    offerComposerSend(meta({ source: 'paste', inputAt: 0, acceptedAt: 10 }))
    const paste = takeComposerSend()
    if (paste === null) return
    beginSendLatencyTrace('req-paste', 'agent:bot:main', paste)
    clock = 15
    noteSendLatencyDispatch('req-paste')
    noteSendLatencyResult('req-paste', true, 'turn-p')
    clock = 25
    noteSendLatencyPush(runPush('turn-p', 'Answer'))
    clock = 30
    markSendLatencyRendered('turn-p')
    const pasteBucket = sendLatencyBuckets().find((bucket) => bucket.source === 'paste')
    expect(pasteBucket).toBeDefined()
    expect(pasteBucket?.intervals['inputToAccepted']).toBeUndefined()
    expect(pasteBucket?.intervals['acceptedToDispatch']?.sum).toBe(5)

    offerComposerSend(meta({ source: 'suggestion', inputAt: null, acceptedAt: 40 }))
    const suggestion = takeComposerSend()
    if (suggestion === null) return
    beginSendLatencyTrace('req-suggestion', 'agent:bot:main', suggestion)
    clock = 45
    noteSendLatencyDispatch('req-suggestion')
    noteSendLatencyResult('req-suggestion', true, 'turn-s')
    clock = 55
    noteSendLatencyPush({
      type: 'draft',
      runId: 'turn-s',
      text: 'Answer',
    })
    clock = 60
    markSendLatencyRendered('turn-s')
    const suggestionBucket = sendLatencyBuckets().find((bucket) => bucket.source === 'suggestion')
    expect(suggestionBucket).toBeDefined()
    expect(suggestionBucket?.intervals['inputToAccepted']).toBeUndefined()
    expect(suggestionBucket?.intervals['dispatchToReceived']?.sum).toBe(10)
    expect(sendLatencyBuckets().some((bucket) => bucket.source === 'typed')).toBe(false)
  })

  it('drops failed sends, aborted runs, navigation, and late server events', () => {
    enable()
    let clock = 0
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    const start = (id: string, runId: string) => {
      beginSendLatencyTrace(id, 'agent:bot:main', meta({ acceptedAt: 0 }))
      clock += 1
      noteSendLatencyDispatch(id)
      noteSendLatencyResult(id, true, runId)
    }
    start('req-fail', 'turn-fail')
    noteSendLatencyResult('req-fail', false, null)
    clock += 5
    noteSendLatencyPush(runPush('turn-fail', 'late', 'running'))
    markSendLatencyRendered('turn-fail')
    noteSendLatencyServer({ request: 'req-fail', composeSystemMs: 9 })
    expect(sendLatencyPendingCount()).toBe(0)
    expect(sendLatencyBuckets()).toEqual([])

    start('req-error', 'turn-error')
    noteSendLatencyPush(runPush('turn-error', 'partial', 'error'))
    markSendLatencyRendered('turn-error')
    expect(sendLatencyPendingCount()).toBe(0)
    expect(sendLatencyBuckets()).toEqual([])

    start('req-nav', 'turn-nav')
    noteSendLatencyPush(runPush('turn-nav', 'partial', 'running'))
    leaveSendLatencySession('agent:other:main')
    markSendLatencyRendered('turn-nav')
    noteSendLatencyServer({ request: 'req-nav', composeSystemMs: 5 })
    expect(sendLatencyPendingCount()).toBe(0)
    expect(sendLatencyBuckets()).toEqual([])

    start('req-join', 'turn-join')
    clock += 5
    noteSendLatencyPush(runPush('turn-join', 'answer', 'running'))
    clock += 5
    markSendLatencyRendered('turn-join')
    leaveSendLatencySession('agent:other:main')
    noteSendLatencyServer({ request: 'req-join', composeSystemMs: 6 })
    const bucket = sendLatencyBuckets()[0]
    expect(bucket).toBeDefined()
    expect(bucket?.intervals['receivedToRendered']?.sum).toBe(5)
    expect(bucket?.intervals['serverComposeSystem']).toBeUndefined()
    expect(bucket?.prepSavingsUpperBoundMs).toBe(0)
    expect(sendLatencyPendingCount()).toBe(0)
  })

  it('keeps the persisted aggregate table bounded', () => {
    enable()
    let clock = 0
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    const textKinds = ['short', 'long', 'code'] as const
    const sources = ['typed', 'paste', 'suggestion', 'other'] as const
    const conversations = ['new', 'continuing'] as const
    const models = ['small', 'standard', 'reasoning', 'unknown'] as const
    const networks = ['local', 'direct', 'relay', 'ssh', 'address', 'unknown'] as const
    const runtimes = ['macos', 'linux', 'windows', 'other'] as const
    let index = 0
    outer: for (const runtime of runtimes) {
      for (const network of networks) {
        for (const model of models) {
          for (const conversationKind of conversations) {
            for (const source of sources) {
              for (const textKind of textKinds) {
                if (index >= 120) break outer
                index += 1
                const id = `req-${String(index)}`
                const runId = `turn-${String(index)}`
                beginSendLatencyTrace(id, 'agent:bot:main', {
                  textKind,
                  source,
                  inputAt: source === 'typed' ? clock - 1 : null,
                  acceptedAt: clock,
                  scope: { conversationKind, model, network, runtime },
                })
                clock += 1
                noteSendLatencyDispatch(id)
                noteSendLatencyResult(id, true, runId)
                clock += 1
                noteSendLatencyPush(runPush(runId, 'Answer'))
                clock += 1
                markSendLatencyRendered(runId)
                clock += 1
              }
            }
          }
        }
      }
    }
    const buckets = sendLatencyBuckets()
    expect(buckets.length).toBe(96)
    expect(stored().buckets?.length).toBe(96)
    expect(sendLatencyPendingCount()).toBeLessThanOrEqual(64)
    const raw = window.localStorage.getItem(STORAGE_KEY) ?? ''
    expect(raw).not.toContain('req-')
    expect(raw).not.toContain('UNIQUE_ANSWER_TEXT')
  })
})
