// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EventData } from '@chaeyn/classify-protocol'
import type { AssistantPush } from '../../shared/assistant'
import type { ClassifyServerView } from '../../shared/connection'
import {
  beginSendLatencyTrace,
  classifyKoreanText,
  coarseModel,
  coarseNetwork,
  coarseRuntime,
  EXCLUSION_REASONS,
  HISTOGRAM_BIN_COUNT,
  histogramBinIndexMs,
  histogramQuantileMs,
  leaveSendLatencySession,
  markSendLatencyRendered,
  noteSendLatencyDispatch,
  noteSendLatencyPush,
  noteSendLatencyResult,
  noteSendLatencyServer,
  offerComposerSend,
  resetSendLatencyForTests,
  SEND_LATENCY_GO_THRESHOLD_MS,
  sendLatencyBuckets,
  sendLatencyEnabled,
  sendLatencyPendingCount,
  sendLatencyReport,
  takeComposerSend,
  type AcceptedSendMeta,
  type ComposerLatencyScope,
  type ExclusionReason,
  type InputSource,
} from './sendLatency'

const SCOPE: ComposerLatencyScope = {
  conversationKind: 'new',
  model: 'small',
  network: 'local',
  runtime: 'macos',
}

const STORAGE_KEY = 'classify.sendLatency.aggregates.v2'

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

function stored(): { version?: number; buckets?: unknown[]; exclusions?: unknown } {
  const raw = window.localStorage.getItem(STORAGE_KEY)
  return raw === null
    ? {}
    : (JSON.parse(raw) as { version?: number; buckets?: unknown[]; exclusions?: unknown })
}

function mockClock(start = 0) {
  let clock = start
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  return {
    at<T>(value: number, fn: () => T): T {
      clock = value
      return fn()
    },
    set(value: number): void {
      clock = value
    },
  }
}

type Clock = ReturnType<typeof mockClock>

type ServerPayload = EventData<'send.latency'>

type TraceSpec = {
  id: string
  runId: string
  source?: InputSource
  inputAt: number | null
  acceptedAt: number
  dispatchAt?: number
  receivedAt?: number
  renderedAt: number
  server?: ServerPayload | null
  serverOrder?: 'before' | 'after'
  sessionKey?: string
  scope?: ComposerLatencyScope
}

function runTrace(clock: Clock, spec: TraceSpec): void {
  clock.at(spec.acceptedAt, () =>
    beginSendLatencyTrace(
      spec.id,
      spec.sessionKey ?? 'agent:bot:main',
      meta({
        source: spec.source ?? 'typed',
        inputAt: spec.inputAt,
        acceptedAt: spec.acceptedAt,
        scope: spec.scope ?? SCOPE,
      }),
    ),
  )
  if (spec.dispatchAt !== undefined) {
    clock.at(spec.dispatchAt, () => noteSendLatencyDispatch(spec.id))
  }
  noteSendLatencyResult(spec.id, true, spec.runId)
  if (spec.receivedAt !== undefined) {
    clock.at(spec.receivedAt, () => noteSendLatencyPush(runPush(spec.runId, 'UNIQUE_ANSWER')))
  }
  if (spec.server != null && spec.serverOrder === 'before') noteSendLatencyServer(spec.server)
  clock.at(spec.renderedAt, () => markSendLatencyRendered(spec.runId))
  if (spec.server != null && spec.serverOrder !== 'before') noteSendLatencyServer(spec.server)
}

type ValidOptions = {
  commitToSend?: number
  sendToVisible?: number
  prep?: { ingress: number; readyToCall: number }
  serverOrder?: 'before' | 'after'
  includeServer?: boolean
  sessionKey?: string
  scope?: ComposerLatencyScope
}

function traceValid(clock: Clock, index: number, options: ValidOptions = {}): void {
  const acceptedAt = 1000 + index * 10000
  const commitToSend = options.commitToSend ?? 200
  const sendToVisible = options.sendToVisible ?? 200
  const ingress = options.prep?.ingress ?? 100
  const readyToCall = options.prep?.readyToCall ?? 40
  const id = `req-${String(index)}`
  const server =
    options.includeServer === false
      ? null
      : {
          request: id,
          ingressToContextReadyMs: ingress,
          contextReadyToStreamCallMs: readyToCall,
        }
  runTrace(clock, {
    id,
    runId: `turn-${String(index)}`,
    inputAt: acceptedAt - commitToSend,
    acceptedAt,
    dispatchAt: acceptedAt + 1,
    receivedAt: acceptedAt + 50,
    renderedAt: acceptedAt + sendToVisible,
    server,
    serverOrder: options.serverOrder ?? 'after',
    sessionKey: options.sessionKey,
    scope: options.scope,
  })
}

function expectedCounts(values: readonly number[]): number[] {
  const counts = Array.from({ length: HISTOGRAM_BIN_COUNT }, () => 0)
  for (const value of values) {
    const index = histogramBinIndexMs(value)
    counts[index] = (counts[index] ?? 0) + 1
  }
  return counts
}

function histWith(entries: ReadonlyArray<readonly [number, number]>): number[] {
  const counts = Array.from({ length: HISTOGRAM_BIN_COUNT }, () => 0)
  for (const [index, count] of entries) counts[index] = (counts[index] ?? 0) + count
  return counts
}

function histAt(index: number, count: number): number[] {
  return histWith([[index, count]])
}

function idealHistograms(): Record<string, number[]> {
  return {
    u: histAt(histogramBinIndexMs(140), 100),
    l: histAt(histogramBinIndexMs(200), 100),
    lMinusU: histAt(histogramBinIndexMs(60), 100),
    commitToVisible: histAt(histogramBinIndexMs(400), 100),
  }
}

type BucketDims = {
  textKind: string
  source: string
  conversationKind: string
  model: string
  network: string
  runtime: string
}

function bucketRecord(
  dims: Partial<BucketDims> = {},
  paired: unknown = {},
  intervals: Record<string, unknown> = {},
): Record<string, unknown> {
  const full: BucketDims = {
    textKind: 'short',
    source: 'typed',
    conversationKind: 'new',
    model: 'small',
    network: 'local',
    runtime: 'macos',
    ...dims,
  }
  return {
    key: [
      full.textKind,
      full.source,
      full.conversationKind,
      full.model,
      full.network,
      full.runtime,
    ].join('|'),
    ...full,
    intervals,
    paired,
  }
}

function loadBuckets(buckets: unknown[]): ReturnType<typeof sendLatencyReport> {
  resetSendLatencyForTests()
  enable()
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshotWith(buckets)))
  return sendLatencyReport()
}

function snapshotWith(buckets: unknown[]): Record<string, unknown> {
  return {
    version: 2,
    buckets,
    exclusions: Object.fromEntries(EXCLUSION_REASONS.map((reason) => [reason, 0])),
  }
}

afterEach(() => {
  resetSendLatencyForTests()
  delete (window as { classify?: unknown }).classify
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.localStorage.clear()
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
  it('does no clock read, storage read or write, listener, or tracker work while off', () => {
    const clock = vi.spyOn(performance, 'now')
    const read = vi.spyOn(Storage.prototype, 'getItem')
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
    noteSendLatencyServer({
      request: 'req-1',
      ingressToContextReadyMs: 3,
      contextReadyToStreamCallMs: 1,
    })
    markSendLatencyRendered('turn-1')
    leaveSendLatencySession(null)
    expect(sendLatencyBuckets()).toEqual([])
    expect(sendLatencyReport()).toMatchObject({ validCount: 0, decision: 'hold' })
    expect(clock).not.toHaveBeenCalled()
    expect(read).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
    expect(add).not.toHaveBeenCalled()
    expect(sendLatencyPendingCount()).toBe(0)
  })
})

describe('send latency histograms', () => {
  it('bounds bins, clamps the tail, and estimates quantiles by linear interpolation', () => {
    expect(histogramBinIndexMs(-1)).toBe(-1)
    expect(histogramBinIndexMs(Number.NaN)).toBe(-1)
    expect(histogramBinIndexMs(0)).toBe(0)
    expect(histogramBinIndexMs(5)).toBe(0)
    expect(histogramBinIndexMs(6)).toBe(1)
    expect(histogramBinIndexMs(100)).toBe(11)
    expect(histogramBinIndexMs(101)).toBe(12)
    expect(histogramBinIndexMs(10000)).toBe(27)
    expect(histogramBinIndexMs(60000)).toBe(HISTOGRAM_BIN_COUNT - 1)
    expect(histogramBinIndexMs(120000)).toBe(HISTOGRAM_BIN_COUNT - 1)

    const counts = Array.from({ length: HISTOGRAM_BIN_COUNT }, () => 0)
    counts[0] = 50
    counts[1] = 50
    expect(histogramQuantileMs(counts, 0.5)).toEqual({
      ms: 5,
      lowerBoundMs: 0,
      upperBoundMs: 5,
      binWidthMs: 5,
      binIndex: 0,
    })
    expect(histogramQuantileMs(counts, 0.95)?.ms).toBeCloseTo(9.5)
    expect(histogramQuantileMs(counts, 0)).toBeNull()
    expect(histogramQuantileMs(counts, 1.1)).toBeNull()
    expect(histogramQuantileMs([1, 2], 0.5)).toBeNull()
    expect(
      histogramQuantileMs(
        Array.from({ length: HISTOGRAM_BIN_COUNT }, () => 0),
        0.5,
      ),
    ).toBeNull()
  })
})

describe('send latency traces and aggregates', () => {
  it('measures monotonic desktop intervals and pairs server bounds by request without clocks', () => {
    enable()
    const clock = mockClock(100)
    clock.at(90, () => offerComposerSend(meta({ inputAt: 90, acceptedAt: 100 })))
    const accepted = takeComposerSend()
    expect(accepted).not.toBeNull()
    if (accepted === null) return
    expect(takeComposerSend()).toBeNull()
    clock.at(100, () => beginSendLatencyTrace('req-1', 'agent:bot:main', accepted))
    clock.at(105, () => noteSendLatencyDispatch('req-1'))
    noteSendLatencyResult('req-1', true, 'turn-1')
    clock.at(110, () => noteSendLatencyPush(runPush('turn-1', '', 'running', 'Thinking')))
    noteSendLatencyPush(runPush('turn-1', '', 'running', 'Reasoning step'))
    noteSendLatencyPush({
      type: 'draft',
      runId: 'turn-1',
      text: '   ',
    })
    expect(sendLatencyBuckets()).toEqual([])
    clock.at(120, () =>
      noteSendLatencyPush(runPush('turn-1', 'UNIQUE_ANSWER_TEXT', 'running', 'Writing')),
    )
    clock.at(130, () => markSendLatencyRendered('turn-1'))
    expect(sendLatencyPendingCount()).toBe(1)
    expect(sendLatencyBuckets()).toHaveLength(1)
    expect(sendLatencyBuckets()[0]?.paired).toEqual({})
    clock.set(999)
    noteSendLatencyServer({
      request: 'req-1',
      ingressToAckMs: 2,
      ingressToContextReadyMs: 7,
      contextReadyToStreamCallMs: 2,
      ackToFirstAnswerMs: 50,
      streamCallToFirstAnswerMs: 20,
      firstAnswerToStreamEndMs: 30,
      firstAnswerToOutboundMs: 1,
    })
    expect(sendLatencyPendingCount()).toBe(0)
    const local = sendLatencyBuckets()
    expect(local).toHaveLength(1)
    expect(local[0]).toMatchObject({
      textKind: 'short',
      source: 'typed',
      conversationKind: 'new',
      model: 'small',
      network: 'local',
      runtime: 'macos',
    })
    expect(local[0]?.intervals).toEqual({
      inputToAccepted: { n: 1, sum: 10, min: 10, max: 10 },
      acceptedToDispatch: { n: 1, sum: 5, min: 5, max: 5 },
      dispatchToReceived: { n: 1, sum: 15, min: 15, max: 15 },
      receivedToRendered: { n: 1, sum: 10, min: 10, max: 10 },
      serverIngressToAck: { n: 1, sum: 2, min: 2, max: 2 },
      serverIngressToContextReady: { n: 1, sum: 7, min: 7, max: 7 },
      serverContextReadyToStreamCall: { n: 1, sum: 2, min: 2, max: 2 },
      serverAckToFirstAnswer: { n: 1, sum: 50, min: 50, max: 50 },
      serverStreamCallToFirstAnswer: { n: 1, sum: 20, min: 20, max: 20 },
      serverFirstAnswerToStreamEnd: { n: 1, sum: 30, min: 30, max: 30 },
      serverFirstAnswerToOutbound: { n: 1, sum: 1, min: 1, max: 1 },
    })
    const expected = {
      u: expectedCounts([9]),
      l: expectedCounts([30]),
      lMinusU: expectedCounts([21]),
      commitToVisible: expectedCounts([40]),
    }
    expect(local[0]?.paired).toEqual(expected)
    const report = sendLatencyReport()
    expect(report.validCount).toBe(1)
    expect(report.metrics.u).toEqual({
      count: 1,
      p50: histogramQuantileMs(expected.u, 0.5),
      p95: histogramQuantileMs(expected.u, 0.95),
    })
    expect(report.metrics.commitToVisible?.count).toBe(1)
    const raw = window.localStorage.getItem(STORAGE_KEY) ?? ''
    expect(raw).not.toContain('req-1')
    expect(raw).not.toContain('turn-1')
    expect(raw).not.toContain('UNIQUE_ANSWER_TEXT')
    expect(raw).not.toContain('Thinking')
    expect(stored().version).toBe(2)
    expect(stored().buckets).toHaveLength(1)
  })

  it('pairs the same cohort whether server bounds arrive before or after paint', () => {
    enable()
    const clock = mockClock()
    traceValid(clock, 0, { serverOrder: 'before' })
    traceValid(clock, 1, { serverOrder: 'after' })
    const report = sendLatencyReport()
    expect(report.validCount).toBe(2)
    expect(report.metrics.u?.count).toBe(2)
    expect(report.metrics.l?.count).toBe(2)
    expect(report.metrics.lMinusU?.count).toBe(2)
    expect(report.metrics.commitToVisible?.count).toBe(2)
    expect(report.excludedCount).toBe(0)
  })

  it('computes p50 and p95 of paired U, L, L-U, commit-to-visible and p50(L)-p50(L-U) on one cohort', () => {
    enable()
    const clock = mockClock()
    for (let index = 0; index < 100; index += 1) traceValid(clock, index)
    const report = sendLatencyReport()
    expect(report.validCount).toBe(100)
    expect(report.excludedCount).toBe(0)
    const expected = {
      u: expectedCounts([140]),
      l: expectedCounts([200]),
      lMinusU: expectedCounts([60]),
      commitToVisible: expectedCounts([400]),
    }
    for (const metric of ['u', 'l', 'lMinusU', 'commitToVisible'] as const) {
      expect(report.metrics[metric]).toEqual({
        count: 100,
        p50: histogramQuantileMs(expected[metric], 0.5),
        p95: histogramQuantileMs(expected[metric], 0.95),
      })
    }
    const lP50 = histogramQuantileMs(expected.l, 0.5)
    const lMinusUP50 = histogramQuantileMs(expected.lMinusU, 0.5)
    expect(lP50?.ms).toBe(187.5)
    expect(lMinusUP50?.ms).toBe(55)
    expect(report.optimisticImprovementMs).toBeCloseTo(132.5)
    expect(report.uncertaintyMs).toBeCloseTo(17.5)
    expect(report.decision).toBe('go')
    expect(report.holdReasons).toEqual([])
    for (const bucket of sendLatencyBuckets()) {
      expect(bucket.paired.u?.reduce((sum, count) => sum + count, 0)).toBe(100)
      expect(bucket.paired.l?.reduce((sum, count) => sum + count, 0)).toBe(100)
      expect(bucket.paired.lMinusU?.reduce((sum, count) => sum + count, 0)).toBe(100)
      expect(bucket.paired.commitToVisible?.reduce((sum, count) => sum + count, 0)).toBe(100)
    }
  })

  it('holds below 100 valid sends and withholds on threshold uncertainty', () => {
    enable()
    const clock = mockClock()
    for (let index = 0; index < 99; index += 1) traceValid(clock, index)
    let report = sendLatencyReport()
    expect(report.validCount).toBe(99)
    expect(report.decision).toBe('hold')
    expect(report.holdReasons).toContain('insufficient-valid-sends')
    traceValid(clock, 99)
    report = sendLatencyReport()
    expect(report.validCount).toBe(100)
    expect(report.decision).toBe('go')

    resetSendLatencyForTests()
    enable()
    const clock2 = mockClock()
    for (let index = 0; index < 100; index += 1) {
      traceValid(clock2, index, {
        commitToSend: 120,
        sendToVisible: 200,
        prep: { ingress: 100, readyToCall: 40 },
      })
    }
    report = sendLatencyReport()
    expect(report.optimisticImprovementMs).toBeCloseTo(105)
    expect(report.uncertaintyMs).toBeCloseTo(20)
    expect(report.decision).toBe('hold')
    expect(report.holdReasons).toContain('uncertain')
    expect(report.holdReasons).not.toContain('below-threshold')

    resetSendLatencyForTests()
    enable()
    const clock3 = mockClock()
    for (let index = 0; index < 100; index += 1) {
      traceValid(clock3, index, {
        commitToSend: 150,
        sendToVisible: 200,
        prep: { ingress: 80, readyToCall: 20 },
      })
    }
    report = sendLatencyReport()
    expect(report.optimisticImprovementMs).toBeCloseTo(92.5)
    expect(report.decision).toBe('hold')
    expect(report.holdReasons).toContain('below-threshold')
  })

  it('holds an edge-interpolated median improvement that the half-width gate falsely passes', () => {
    enable()
    const clock = mockClock()
    for (let index = 0; index < 49; index += 1) {
      traceValid(clock, index, {
        commitToSend: 104,
        sendToVisible: 105,
        prep: { ingress: 100, readyToCall: 4 },
      })
    }
    traceValid(clock, 49, {
      commitToSend: 119,
      sendToVisible: 150,
      prep: { ingress: 100, readyToCall: 19 },
    })
    for (let index = 50; index < 100; index += 1) {
      traceValid(clock, index, {
        commitToSend: 169,
        sendToVisible: 200,
        prep: { ingress: 100, readyToCall: 69 },
      })
    }
    const report = sendLatencyReport()
    expect(report.validCount).toBe(100)
    expect(report.metrics.l?.p50).toMatchObject({
      ms: 150,
      lowerBoundMs: 125,
      upperBoundMs: 150,
      binWidthMs: 25,
      binIndex: 14,
    })
    expect(report.metrics.lMinusU?.p50).toMatchObject({
      lowerBoundMs: 30,
      upperBoundMs: 40,
      binWidthMs: 10,
      binIndex: 6,
    })
    expect(report.metrics.lMinusU?.p50.ms).toBeCloseTo(30 + 10 / 51)
    expect(report.optimisticImprovementMs).toBeCloseTo(150 - (30 + 10 / 51))
    expect(report.uncertaintyMs).toBeCloseTo(17.5)
    const optimistic = report.optimisticImprovementMs ?? Number.NaN
    const uncertainty = report.uncertaintyMs ?? Number.NaN
    expect(optimistic - uncertainty).toBeGreaterThanOrEqual(SEND_LATENCY_GO_THRESHOLD_MS)
    expect(report.conservativeImprovementMs).toBe(85)
    expect(report.decision).toBe('hold')
    expect(report.holdReasons).toEqual(['conservative-bound'])
  })

  it('passes when the conservative edge bound clears the threshold', () => {
    enable()
    const clock = mockClock()
    for (let index = 0; index < 100; index += 1) {
      traceValid(clock, index, {
        commitToSend: 130,
        sendToVisible: 200,
        prep: { ingress: 100, readyToCall: 30 },
      })
    }
    const report = sendLatencyReport()
    expect(report.validCount).toBe(100)
    expect(report.metrics.l?.p50.lowerBoundMs).toBe(175)
    expect(report.metrics.lMinusU?.p50.upperBoundMs).toBe(75)
    expect(report.optimisticImprovementMs).toBeCloseTo(120)
    expect(report.uncertaintyMs).toBeCloseTo(20)
    expect(report.conservativeImprovementMs).toBe(100)
    expect(report.decision).toBe('go')
    expect(report.holdReasons).toEqual([])
  })

  it('holds when a clamped overflow median leaves the conservative bound unknown', () => {
    enable()
    const clock = mockClock()
    for (let index = 0; index < 100; index += 1) {
      traceValid(clock, index, {
        commitToSend: 11940,
        sendToVisible: 12000,
        prep: { ingress: 11940, readyToCall: 0 },
      })
    }
    let report = sendLatencyReport()
    expect(report.validCount).toBe(100)
    expect(report.metrics.l?.p50.binIndex).toBe(HISTOGRAM_BIN_COUNT - 1)
    expect(report.optimisticImprovementMs).toBeCloseTo(34945)
    expect(report.uncertaintyMs).toBeCloseTo(25005)
    expect(report.conservativeImprovementMs).toBeNull()
    expect(report.decision).toBe('hold')
    expect(report.holdReasons).toEqual(['overflow'])

    resetSendLatencyForTests()
    enable()
    const clock2 = mockClock()
    for (let index = 0; index < 100; index += 1) {
      traceValid(clock2, index, {
        commitToSend: 11000,
        sendToVisible: 12000,
        prep: { ingress: 900, readyToCall: 100 },
      })
    }
    report = sendLatencyReport()
    expect(report.metrics.lMinusU?.p50.binIndex).toBe(HISTOGRAM_BIN_COUNT - 1)
    expect(report.conservativeImprovementMs).toBeNull()
    expect(report.decision).toBe('hold')
    expect(report.holdReasons).toContain('overflow')
  })

  it('holds when unexpected exclusions are a large share of the cohort', () => {
    enable()
    const clock = mockClock()
    for (let index = 0; index < 100; index += 1) traceValid(clock, index)
    for (let index = 0; index < 26; index += 1) {
      const acceptedAt = 1000 + 100 * 10000 + index * 100
      clock.at(acceptedAt, () =>
        beginSendLatencyTrace(
          `req-fail-${String(index)}`,
          'agent:bot:main',
          meta({
            inputAt: acceptedAt - 10,
            acceptedAt,
          }),
        ),
      )
      noteSendLatencyResult(`req-fail-${String(index)}`, false, null)
    }
    const report = sendLatencyReport()
    expect(report.validCount).toBe(100)
    expect(report.exclusions.failedSend).toBe(26)
    expect(report.excludedCount).toBe(26)
    expect(report.decision).toBe('hold')
    expect(report.holdReasons).toContain('unexpected-exclusion-share')
  })

  it('keeps paste and suggestion sends out of the paired cohort and counts each exclusion once', () => {
    enable()
    const clock = mockClock()
    traceValid(clock, 0)
    runTrace(clock, {
      id: 'req-paste',
      runId: 'turn-paste',
      source: 'paste',
      inputAt: null,
      acceptedAt: 11000,
      dispatchAt: 11001,
      receivedAt: 11050,
      renderedAt: 11200,
      server: {
        request: 'req-paste',
        ingressToContextReadyMs: 20,
        contextReadyToStreamCallMs: 2,
      },
      serverOrder: 'after',
    })
    runTrace(clock, {
      id: 'req-suggestion',
      runId: 'turn-suggestion',
      source: 'suggestion',
      inputAt: null,
      acceptedAt: 21000,
      dispatchAt: 21001,
      receivedAt: 21050,
      renderedAt: 21200,
      server: {
        request: 'req-suggestion',
        ingressToContextReadyMs: 25,
        contextReadyToStreamCallMs: 2,
      },
      serverOrder: 'before',
    })
    const buckets = sendLatencyBuckets()
    const paste = buckets.find((bucket) => bucket.source === 'paste')
    const suggestion = buckets.find((bucket) => bucket.source === 'suggestion')
    expect(paste?.intervals['acceptedToDispatch']?.sum).toBe(1)
    expect(paste?.paired).toEqual({})
    expect(suggestion?.paired).toEqual({})
    const report = sendLatencyReport()
    expect(report.validCount).toBe(1)
    expect(report.exclusions.paste).toBe(1)
    expect(report.exclusions.suggestion).toBe(1)
    expect(report.excludedCount).toBe(2)
    expect(report.metrics.u?.count).toBe(1)

    resetSendLatencyForTests()
    enable()
    const clock2 = mockClock()
    runTrace(clock2, {
      id: 'req-paste-2',
      runId: 'turn-paste-2',
      source: 'paste',
      inputAt: null,
      acceptedAt: 1000,
      dispatchAt: 1001,
      receivedAt: 1050,
      renderedAt: 1200,
    })
    expect(sendLatencyPendingCount()).toBe(1)
    leaveSendLatencySession('agent:other:main')
    const afterLeave = sendLatencyReport()
    expect(afterLeave.exclusions.paste).toBe(1)
    expect(afterLeave.exclusions.missingServer).toBe(0)
  })

  it('counts missing data, failures, navigation, and invalid intervals by reason', () => {
    enable()
    const clock = mockClock()
    runTrace(clock, {
      id: 'req-missing-commit',
      runId: 'turn-missing-commit',
      inputAt: null,
      acceptedAt: 1000,
      receivedAt: 1050,
      renderedAt: 1200,
    })
    runTrace(clock, {
      id: 'req-missing-server',
      runId: 'turn-missing-server',
      inputAt: 900,
      acceptedAt: 1000,
      receivedAt: 1050,
      renderedAt: 1200,
    })
    runTrace(clock, {
      id: 'req-missing-timing',
      runId: 'turn-missing-timing',
      inputAt: 8900,
      acceptedAt: 9000,
      receivedAt: 9050,
      renderedAt: 9200,
      server: { request: 'req-missing-timing', ingressToAckMs: 2 },
    })
    runTrace(clock, {
      id: 'req-invalid',
      runId: 'turn-invalid',
      inputAt: 16900,
      acceptedAt: 17000,
      receivedAt: 17050,
      renderedAt: 17010,
      server: {
        request: 'req-invalid',
        ingressToContextReadyMs: 50,
        contextReadyToStreamCallMs: 0,
      },
      serverOrder: 'before',
    })
    clock.at(20000, () =>
      beginSendLatencyTrace(
        'req-failed',
        'agent:bot:main',
        meta({
          inputAt: 19900,
          acceptedAt: 20000,
        }),
      ),
    )
    noteSendLatencyResult('req-failed', false, null)
    clock.at(30000, () =>
      beginSendLatencyTrace(
        'req-error',
        'agent:bot:main',
        meta({
          inputAt: 29900,
          acceptedAt: 30000,
        }),
      ),
    )
    noteSendLatencyResult('req-error', true, 'turn-error')
    noteSendLatencyPush(runPush('turn-error', '', 'error'))
    clock.at(40000, () =>
      beginSendLatencyTrace(
        'req-no-answer',
        'agent:bot:main',
        meta({
          inputAt: 39900,
          acceptedAt: 40000,
        }),
      ),
    )
    noteSendLatencyResult('req-no-answer', true, 'turn-no-answer')
    noteSendLatencyPush(runPush('turn-no-answer', '', 'done'))
    clock.at(50000, () =>
      beginSendLatencyTrace(
        'req-left',
        'agent:bot:main',
        meta({
          inputAt: 49900,
          acceptedAt: 50000,
        }),
      ),
    )
    noteSendLatencyResult('req-left', true, 'turn-left')
    leaveSendLatencySession('agent:other:main')

    const report = sendLatencyReport()
    expect(report.validCount).toBe(0)
    const expected: Partial<Record<ExclusionReason, number>> = {
      missingCommit: 1,
      missingServer: 1,
      missingServerTiming: 1,
      invalidInterval: 1,
      failedSend: 1,
      runFailed: 1,
      missingAnswer: 1,
      leftSession: 1,
    }
    for (const reason of EXCLUSION_REASONS) {
      expect(report.exclusions[reason], reason).toBe(expected[reason] ?? 0)
    }
    expect(report.excludedCount).toBe(Object.keys(expected).length)
  })

  it('counts late missing-server joins and capacity eviction once', () => {
    enable()
    const clock = mockClock()
    runTrace(clock, {
      id: 'req-late',
      runId: 'turn-late',
      inputAt: 900,
      acceptedAt: 1000,
      receivedAt: 1050,
      renderedAt: 1200,
      serverOrder: 'after',
    })
    expect(sendLatencyPendingCount()).toBe(1)
    leaveSendLatencySession('agent:other:main')
    expect(sendLatencyReport().exclusions.missingServer).toBe(1)

    resetSendLatencyForTests()
    enable()
    const clock2 = mockClock()
    for (let index = 0; index < 65; index += 1) {
      clock2.at(1000 + index, () =>
        beginSendLatencyTrace(
          `req-${String(index)}`,
          'agent:bot:main',
          meta({
            inputAt: 900 + index,
            acceptedAt: 1000 + index,
          }),
        ),
      )
    }
    expect(sendLatencyPendingCount()).toBe(64)
    expect(sendLatencyReport().exclusions.evicted).toBe(1)
  })

  it('counts missing server bounds when the server event arrives after paint', () => {
    enable()
    const clock = mockClock()
    runTrace(clock, {
      id: 'req-late-timing',
      runId: 'turn-late-timing',
      inputAt: 900,
      acceptedAt: 1000,
      receivedAt: 1050,
      renderedAt: 1200,
      server: { request: 'req-late-timing', firstAnswerToOutboundMs: 1 },
      serverOrder: 'after',
    })
    const report = sendLatencyReport()
    expect(report.exclusions.missingServerTiming).toBe(1)
    expect(sendLatencyPendingCount()).toBe(0)
  })

  it('discards a go-worthy snapshot whose exclusion counters are invalid, missing, or unsafe', () => {
    enable()
    const clock = mockClock()
    for (let index = 0; index < 100; index += 1) {
      traceValid(clock, index, {
        commitToSend: 130,
        sendToVisible: 200,
        prep: { ingress: 100, readyToCall: 30 },
      })
    }
    const snapshot = stored()
    expect(sendLatencyReport().decision).toBe('go')
    const validExclusions = snapshot.exclusions as Record<ExclusionReason, number>
    const zeroExclusions = Object.fromEntries(EXCLUSION_REASONS.map((reason) => [reason, 0]))
    const missingReason = { ...validExclusions }
    delete (missingReason as Partial<Record<ExclusionReason, number>>).failedSend
    const load = (value: unknown): ReturnType<typeof sendLatencyReport> => {
      resetSendLatencyForTests()
      enable()
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(value))
      return sendLatencyReport()
    }

    const control = load(snapshot)
    expect(control.validCount).toBe(100)
    expect(control.exclusions).toEqual(validExclusions)
    expect(control.decision).toBe('go')

    const rejected: unknown[] = [
      { ...snapshot, exclusions: { ...validExclusions, failedSend: -1 } },
      { ...snapshot, exclusions: { ...validExclusions, failedSend: 1.5 } },
      { ...snapshot, exclusions: { ...validExclusions, paste: 'many' } },
      { ...snapshot, exclusions: missingReason },
      { version: 2, buckets: snapshot.buckets },
      {
        ...snapshot,
        exclusions: { ...validExclusions, failedSend: Number.MAX_SAFE_INTEGER + 1 },
      },
      {
        ...snapshot,
        exclusions: {
          ...validExclusions,
          failedSend: Number.MAX_SAFE_INTEGER,
          evicted: Number.MAX_SAFE_INTEGER,
        },
      },
    ]
    for (const value of rejected) {
      const report = load(value)
      expect(report.validCount).toBe(0)
      expect(report.exclusions).toEqual(zeroExclusions)
      expect(report.decision).toBe('hold')
      expect(sendLatencyBuckets()).toEqual([])
      const freshClock = mockClock()
      traceValid(freshClock, 0)
      const after = sendLatencyReport()
      expect(after.validCount).toBe(1)
      expect(after.exclusions).toEqual(zeroExclusions)
      expect(stored().buckets).toHaveLength(1)
    }
  })

  it('rejects malformed persisted aggregates and writes only bounded anonymous data', () => {
    enable()
    const clock = mockClock()
    window.localStorage.setItem(STORAGE_KEY, '{not-json')
    traceValid(clock, 0)
    expect(sendLatencyReport().validCount).toBe(1)

    resetSendLatencyForTests()
    enable()
    const clock2 = mockClock()
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        version: 2,
        buckets: [
          {
            key: 'short|typed|new|small|local|macos',
            textKind: 'short',
            source: 'typed',
            conversationKind: 'new',
            model: 'small',
            network: 'local',
            runtime: 'macos',
            intervals: {},
            paired: { u: [1, 2] },
          },
        ],
        exclusions: { failedSend: -4, paste: 'many' },
      }),
    )
    traceValid(clock2, 0)
    const report = sendLatencyReport()
    expect(report.validCount).toBe(1)
    expect(report.exclusions).toEqual({
      paste: 0,
      suggestion: 0,
      otherSource: 0,
      missingCommit: 0,
      missingAnswer: 0,
      missingServer: 0,
      missingServerTiming: 0,
      invalidInterval: 0,
      failedSend: 0,
      runFailed: 0,
      leftSession: 0,
      evicted: 0,
    })
    const raw = window.localStorage.getItem(STORAGE_KEY) ?? ''
    expect(raw).not.toContain('req-0')
    expect(raw).not.toContain('turn-0')
    expect(raw).not.toContain('UNIQUE_ANSWER')
  })

  it('drops keys that disagree with their dimensions and preserves a valid sibling', () => {
    enable()
    const clock = mockClock()
    traceValid(clock, 0)
    const snapshot = stored()
    const sibling = snapshot.buckets?.[0] as Record<string, unknown>
    const sentinel = 'FORGED_SENTINEL_KEY'
    resetSendLatencyForTests()
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        ...snapshot,
        buckets: [{ ...sibling, textKind: 'long' }, { ...sibling, key: sentinel }, sibling],
      }),
    )

    expect(sendLatencyBuckets()).toMatchObject([{ key: sibling.key, textKind: 'short' }])
    expect(sendLatencyReport().validCount).toBe(1)
    traceValid(clock, 1)
    expect(sendLatencyReport().validCount).toBe(2)
    expect(stored().buckets).toHaveLength(1)
    expect(window.localStorage.getItem(STORAGE_KEY)).not.toContain(sentinel)
  })

  it('drops corrupt stored paired buckets that would combine into a plausible cohort', () => {
    enable()
    const good = idealHistograms()

    const complementaryMissing = [
      bucketRecord({}, { u: good.u, l: good.l }),
      bucketRecord(
        { textKind: 'long' },
        { lMinusU: good.lMinusU, commitToVisible: good.commitToVisible },
      ),
    ]
    const complementaryMismatched = [
      bucketRecord(
        {},
        {
          u: good.u,
          l: histAt(histogramBinIndexMs(200), 40),
          lMinusU: histAt(histogramBinIndexMs(60), 40),
          commitToVisible: good.commitToVisible,
        },
      ),
      bucketRecord(
        { textKind: 'long' },
        {
          u: histAt(histogramBinIndexMs(140), 0),
          l: histAt(histogramBinIndexMs(200), 60),
          lMinusU: histAt(histogramBinIndexMs(60), 60),
          commitToVisible: histAt(histogramBinIndexMs(400), 0),
        },
      ),
    ]
    for (const buckets of [complementaryMissing, complementaryMismatched]) {
      const report = loadBuckets(buckets)
      expect(report.validCount).toBe(0)
      expect(report.decision).toBe('hold')
      expect(report.metrics.u).toBeNull()
      expect(sendLatencyBuckets()).toEqual([])
    }

    const partial = bucketRecord(
      { model: 'standard' },
      { u: good.u, l: good.l, lMinusU: good.lMinusU },
    )
    const nonTyped = bucketRecord({ source: 'paste', textKind: 'long' }, good)
    const valid = bucketRecord({ textKind: 'code' }, good)
    const mixed = loadBuckets([partial, nonTyped, valid])
    expect(mixed.validCount).toBe(100)
    expect(mixed.decision).toBe('go')
    expect(mixed.holdReasons).toEqual([])
    expect(sendLatencyBuckets().map((bucket) => bucket.key)).toEqual([valid.key])
  })

  it('drops stored paired buckets with unsafe counts or pooled totals', () => {
    enable()
    const huge = Number.MAX_SAFE_INTEGER + 1
    const unsafeCount = bucketRecord(
      {},
      {
        u: histAt(histogramBinIndexMs(140), huge),
        l: histAt(histogramBinIndexMs(200), huge),
        lMinusU: histAt(histogramBinIndexMs(60), huge),
        commitToVisible: histAt(histogramBinIndexMs(400), huge),
      },
    )
    const overflow = (index: number): number[] =>
      histWith([
        [index, Number.MAX_SAFE_INTEGER],
        [HISTOGRAM_BIN_COUNT - 1, 1],
      ])
    const unsafeBucketTotal = bucketRecord(
      {},
      {
        u: overflow(histogramBinIndexMs(140)),
        l: overflow(histogramBinIndexMs(200)),
        lMinusU: overflow(histogramBinIndexMs(60)),
        commitToVisible: overflow(histogramBinIndexMs(400)),
      },
    )
    const maxBucket = (dims: Partial<BucketDims>): Record<string, unknown> =>
      bucketRecord(dims, {
        u: histAt(histogramBinIndexMs(140), Number.MAX_SAFE_INTEGER),
        l: histAt(histogramBinIndexMs(200), Number.MAX_SAFE_INTEGER),
        lMinusU: histAt(histogramBinIndexMs(60), Number.MAX_SAFE_INTEGER),
        commitToVisible: histAt(histogramBinIndexMs(400), Number.MAX_SAFE_INTEGER),
      })
    for (const buckets of [
      [unsafeCount],
      [unsafeBucketTotal],
      [maxBucket({}), maxBucket({ textKind: 'long' })],
      [
        bucketRecord(
          {},
          {
            u: histAt(0, -1),
            l: histAt(0, 1),
            lMinusU: histAt(0, 1),
            commitToVisible: histAt(0, 1),
          },
        ),
      ],
      [
        bucketRecord(
          {},
          {
            u: histAt(0, 1.5),
            l: histAt(0, 1),
            lMinusU: histAt(0, 1),
            commitToVisible: histAt(0, 1),
          },
        ),
      ],
    ]) {
      const report = loadBuckets(buckets)
      expect(report.validCount).toBe(0)
      expect(report.decision).toBe('hold')
      expect(report.metrics.u).toBeNull()
      expect(sendLatencyBuckets()).toEqual([])
    }
  })

  it('reloads valid paired and interval-only buckets across multiple buckets', () => {
    enable()
    const clock = mockClock()
    const secondScope: ComposerLatencyScope = { ...SCOPE, model: 'standard' }
    for (let index = 0; index < 60; index += 1) {
      traceValid(clock, index, {
        commitToSend: 130,
        sendToVisible: 200,
        prep: { ingress: 100, readyToCall: 30 },
        scope: SCOPE,
      })
    }
    for (let index = 60; index < 100; index += 1) {
      traceValid(clock, index, {
        commitToSend: 130,
        sendToVisible: 200,
        prep: { ingress: 100, readyToCall: 30 },
        scope: secondScope,
      })
    }
    const intervalOnly = bucketRecord(
      { model: 'reasoning' },
      {},
      {
        inputToAccepted: { n: 1, sum: 10, min: 10, max: 10 },
      },
    )
    const snapshot = stored()
    const buckets = [...(snapshot.buckets ?? []), intervalOnly]
    expect(sendLatencyReport()).toMatchObject({
      validCount: 100,
      decision: 'go',
      holdReasons: [],
    })
    resetSendLatencyForTests()
    enable()
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...snapshot, buckets }))
    const report = sendLatencyReport()
    expect(report.validCount).toBe(100)
    expect(report.decision).toBe('go')
    expect(report.holdReasons).toEqual([])
    expect(report.metrics.l?.count).toBe(100)
    const reloaded = sendLatencyBuckets()
    expect(reloaded).toHaveLength(3)
    expect(reloaded.find((bucket) => bucket.model === 'reasoning')?.paired).toEqual({})
  })

  it('ignores corrupt stored paired buckets and recovers on the next fresh sample', () => {
    enable()
    const good = idealHistograms()
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(
        snapshotWith([
          bucketRecord({}, { u: good.u, l: good.l }),
          bucketRecord(
            { textKind: 'long' },
            { lMinusU: good.lMinusU, commitToVisible: good.commitToVisible },
          ),
        ]),
      ),
    )
    const before = sendLatencyReport()
    expect(before.validCount).toBe(0)
    expect(before.decision).toBe('hold')
    expect(sendLatencyBuckets()).toEqual([])
    const clock = mockClock()
    traceValid(clock, 0, {
      commitToSend: 130,
      sendToVisible: 200,
      prep: { ingress: 100, readyToCall: 30 },
    })
    const after = sendLatencyReport()
    expect(after.validCount).toBe(1)
    expect(after.decision).toBe('hold')
    expect(after.holdReasons).toContain('insufficient-valid-sends')
    expect(sendLatencyBuckets()).toHaveLength(1)
    expect(stored().buckets).toHaveLength(1)
  })

  it('keeps the persisted aggregate table and histograms bounded', () => {
    enable()
    const clock = mockClock()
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
                const acceptedAt = 1000 + index * 1000
                const id = `req-${String(index)}`
                const runId = `turn-${String(index)}`
                clock.at(acceptedAt, () =>
                  beginSendLatencyTrace(id, 'agent:bot:main', {
                    textKind,
                    source,
                    inputAt: source === 'typed' ? acceptedAt - 10 : null,
                    acceptedAt,
                    scope: { conversationKind, model, network, runtime },
                  }),
                )
                clock.at(acceptedAt + 1, () => noteSendLatencyDispatch(id))
                noteSendLatencyResult(id, true, runId)
                clock.at(acceptedAt + 5, () => noteSendLatencyPush(runPush(runId, 'UNIQUE_ANSWER')))
                noteSendLatencyServer({
                  request: id,
                  ingressToContextReadyMs: 4,
                  contextReadyToStreamCallMs: 1,
                })
                clock.at(acceptedAt + 10, () => markSendLatencyRendered(runId))
              }
            }
          }
        }
      }
    }
    const buckets = sendLatencyBuckets()
    expect(buckets.length).toBe(96)
    expect(stored().buckets?.length).toBe(96)
    expect(sendLatencyPendingCount()).toBe(0)
    for (const bucket of buckets) {
      for (const histogram of Object.values(bucket.paired)) {
        expect(histogram.length).toBe(HISTOGRAM_BIN_COUNT)
        expect(histogram.every((count) => Number.isInteger(count) && count >= 0)).toBe(true)
      }
    }
    const raw = window.localStorage.getItem(STORAGE_KEY) ?? ''
    expect(raw).not.toContain('req-')
    expect(raw).not.toContain('turn-')
    expect(raw).not.toContain('UNIQUE_ANSWER')
  })
})
