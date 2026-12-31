import type { EventData } from '@chaeyn/classify-protocol'
import type { AssistantPush } from '../../shared/assistant'
import type { ClassifyServerView } from '../../shared/connection'

export type KoreanTextKind = 'short' | 'long' | 'code'
export type InputSource = 'typed' | 'paste' | 'suggestion' | 'other'
export type ConversationKind = 'new' | 'continuing'
export type CoarseModel = 'small' | 'standard' | 'reasoning' | 'unknown'
export type CoarseNetwork = 'local' | 'direct' | 'relay' | 'ssh' | 'address' | 'unknown'
export type CoarseRuntime = 'macos' | 'linux' | 'windows' | 'other'

export type ComposerLatencyScope = {
  conversationKind: ConversationKind
  model: CoarseModel
  network: CoarseNetwork
  runtime: CoarseRuntime
}

export type AcceptedSendMeta = {
  textKind: KoreanTextKind
  source: InputSource
  inputAt: number | null
  acceptedAt: number
  scope: ComposerLatencyScope
}

export type IntervalName =
  | 'inputToAccepted'
  | 'acceptedToDispatch'
  | 'dispatchToReceived'
  | 'receivedToRendered'
  | 'serverIngressToAck'
  | 'serverAckToFirstAnswer'
  | 'serverComposeSystem'
  | 'serverStreamCallToFirstAnswer'
  | 'serverFirstAnswerToStreamEnd'
  | 'serverFirstAnswerToOutbound'

export type IntervalStats = {
  readonly n: number
  readonly sum: number
  readonly min: number
  readonly max: number
}

export type SendLatencyBucket = {
  readonly key: string
  readonly textKind: KoreanTextKind
  readonly source: InputSource
  readonly conversationKind: ConversationKind
  readonly model: CoarseModel
  readonly network: CoarseNetwork
  readonly runtime: CoarseRuntime
  readonly intervals: Partial<Record<IntervalName, IntervalStats>>
  readonly prepSavingsUpperBoundMs: number
}

type Dims = {
  readonly textKind: KoreanTextKind
  readonly source: InputSource
  readonly conversationKind: ConversationKind
  readonly model: CoarseModel
  readonly network: CoarseNetwork
  readonly runtime: CoarseRuntime
}

type MutableBucket = {
  key: string
  textKind: KoreanTextKind
  source: InputSource
  conversationKind: ConversationKind
  model: CoarseModel
  network: CoarseNetwork
  runtime: CoarseRuntime
  intervals: Partial<Record<IntervalName, IntervalStats>>
  prepSavingsUpperBoundMs: number
}

type ServerData = EventData<'send.latency'>

type ActiveTrace = {
  readonly id: string
  readonly sessionKey: string
  readonly dims: Dims
  readonly source: InputSource
  readonly inputAt: number | null
  readonly acceptedAt: number
  dispatchedAt: number | null
  receivedAt: number | null
  renderedAt: number | null
  runId: string | null
  server: ServerData | null
}

type JoinRecord = {
  readonly id: string
  readonly sessionKey: string
  readonly dims: Dims
}

const STORAGE_KEY = 'classify.sendLatency.aggregates.v1'
export const SEND_LATENCY_MAX_BUCKETS = 96
const MAX_TRACES = 64
const MAX_JOINS = 64
const MAX_RUNS = 128

const HANGUL = /[\uAC00-\uD7A3]/
const CODE_MIXED = /[A-Za-z0-9`~@#$%^&*_+=[\]{}|\\<>/]/

let pendingAccepted: AcceptedSendMeta | null = null
const traces = new Map<string, ActiveTrace>()
const joins = new Map<string, JoinRecord>()
const runRequests = new Map<string, string>()
const runSessions = new Map<string, string>()
let aggregates: Map<string, MutableBucket> | null = null

export function sendLatencyEnabled(): boolean {
  try {
    return window.classify?.sendLatency === true
  } catch {
    return false
  }
}

export function classifyKoreanText(text: string): KoreanTextKind | null {
  if (!HANGUL.test(text)) return null
  if (CODE_MIXED.test(text)) return 'code'
  const compact = text.replace(/\s+/gu, '')
  return compact.length <= 20 ? 'short' : 'long'
}

export function coarseModel(ref: string | null | undefined): CoarseModel {
  if (ref === null || ref === undefined || ref === '') return 'unknown'
  const value = ref.toLowerCase()
  if (/(?:mini|nano|haiku|flash|small|lite|fast)/u.test(value)) return 'small'
  if (/(?:opus|pro|max|reason|thinking|deep|(?:^|[^a-z])o[134](?:[^0-9]|$)|r1)/u.test(value)) {
    return 'reasoning'
  }
  return 'standard'
}

export function coarseRuntime(platform: string): CoarseRuntime {
  if (platform === 'darwin') return 'macos'
  if (platform === 'linux') return 'linux'
  if (platform === 'win32') return 'windows'
  return 'other'
}

function isLoopbackUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase()
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]'
  } catch {
    return false
  }
}

export function coarseNetwork(
  view: Pick<ClassifyServerView, 'path' | 'reach'> | null,
): CoarseNetwork {
  if (view === null) return 'unknown'
  const pathKind = view.path?.kind
  if (pathKind === 'direct') return 'direct'
  if (pathKind === 'relay') return 'relay'
  if (pathKind === 'ssh') return 'ssh'
  if (pathKind === 'address') return isLoopbackUrl(view.path?.url ?? '') ? 'local' : 'address'
  const reach = view.reach
  if (reach?.kind === 'ssh') return 'ssh'
  if (reach?.kind === 'address') return isLoopbackUrl(reach.url) ? 'local' : 'address'
  if (reach?.kind === 'key') return 'relay'
  return 'unknown'
}

function bucketKeyOf(dims: Dims): string {
  return [
    dims.textKind,
    dims.source,
    dims.conversationKind,
    dims.model,
    dims.network,
    dims.runtime,
  ].join('|')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function statsOf(value: unknown): IntervalStats | null {
  if (!isRecord(value)) return null
  const { n, sum, min, max } = value
  if (
    typeof n !== 'number' ||
    typeof sum !== 'number' ||
    typeof min !== 'number' ||
    typeof max !== 'number' ||
    !Number.isFinite(n) ||
    !Number.isFinite(sum) ||
    !Number.isFinite(min) ||
    !Number.isFinite(max) ||
    n < 0 ||
    min < 0 ||
    max < 0
  ) {
    return null
  }
  return { n, sum, min, max }
}

const INTERVAL_NAMES: readonly IntervalName[] = [
  'inputToAccepted',
  'acceptedToDispatch',
  'dispatchToReceived',
  'receivedToRendered',
  'serverIngressToAck',
  'serverAckToFirstAnswer',
  'serverComposeSystem',
  'serverStreamCallToFirstAnswer',
  'serverFirstAnswerToStreamEnd',
  'serverFirstAnswerToOutbound',
]

function parseBucket(value: unknown): MutableBucket | null {
  if (!isRecord(value)) return null
  const {
    key,
    textKind,
    source,
    conversationKind,
    model,
    network,
    runtime,
    intervals: rawIntervals,
    prepSavingsUpperBoundMs,
  } = value
  if (
    typeof key !== 'string' ||
    !(textKind === 'short' || textKind === 'long' || textKind === 'code') ||
    !(source === 'typed' || source === 'paste' || source === 'suggestion' || source === 'other') ||
    !(conversationKind === 'new' || conversationKind === 'continuing') ||
    !(model === 'small' || model === 'standard' || model === 'reasoning' || model === 'unknown') ||
    !(
      network === 'local' ||
      network === 'direct' ||
      network === 'relay' ||
      network === 'ssh' ||
      network === 'address' ||
      network === 'unknown'
    ) ||
    !(runtime === 'macos' || runtime === 'linux' || runtime === 'windows' || runtime === 'other') ||
    !isRecord(rawIntervals) ||
    typeof prepSavingsUpperBoundMs !== 'number' ||
    !Number.isFinite(prepSavingsUpperBoundMs) ||
    prepSavingsUpperBoundMs < 0
  ) {
    return null
  }
  const intervals: MutableBucket['intervals'] = {}
  for (const name of INTERVAL_NAMES) {
    const raw = rawIntervals[name]
    if (raw === undefined) continue
    const parsed = statsOf(raw)
    if (parsed === null) return null
    intervals[name] = parsed
  }
  return {
    key,
    textKind,
    source,
    conversationKind,
    model,
    network,
    runtime,
    intervals,
    prepSavingsUpperBoundMs,
  }
}

function loadAggregates(): Map<string, MutableBucket> {
  if (aggregates !== null) return aggregates
  aggregates = new Map()
  try {
    const raw = window.localStorage?.getItem(STORAGE_KEY)
    if (raw !== null && raw !== undefined) {
      const parsed: unknown = JSON.parse(raw)
      if (isRecord(parsed) && parsed['version'] === 1 && Array.isArray(parsed['buckets'])) {
        for (const entry of parsed['buckets'].slice(0, SEND_LATENCY_MAX_BUCKETS)) {
          const bucket = parseBucket(entry)
          if (bucket !== null && !aggregates.has(bucket.key)) aggregates.set(bucket.key, bucket)
        }
      }
    }
  } catch {
    aggregates = new Map()
  }
  return aggregates
}

function persistAggregates(): void {
  try {
    if (aggregates === null) return
    window.localStorage?.setItem(
      STORAGE_KEY,
      JSON.stringify({ version: 1, buckets: [...aggregates.values()] }),
    )
  } catch {} // oxlint-disable-line no-empty
}

function ensureBucket(dims: Dims): MutableBucket {
  const map = loadAggregates()
  const key = bucketKeyOf(dims)
  const existing = map.get(key)
  if (existing !== undefined) return existing
  if (map.size >= SEND_LATENCY_MAX_BUCKETS) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
  const bucket: MutableBucket = {
    key,
    textKind: dims.textKind,
    source: dims.source,
    conversationKind: dims.conversationKind,
    model: dims.model,
    network: dims.network,
    runtime: dims.runtime,
    intervals: {},
    prepSavingsUpperBoundMs: 0,
  }
  map.set(key, bucket)
  return bucket
}

function addInterval(bucket: MutableBucket, name: IntervalName, elapsed: number): void {
  if (!Number.isFinite(elapsed) || elapsed < 0) return
  const value = Math.round(elapsed)
  const previous = bucket.intervals[name]
  bucket.intervals[name] =
    previous === undefined
      ? { n: 1, sum: value, min: value, max: value }
      : {
          n: previous.n + 1,
          sum: previous.sum + value,
          min: Math.min(previous.min, value),
          max: Math.max(previous.max, value),
        }
}

function addServer(bucket: MutableBucket, data: ServerData): void {
  if (data.ingressToAckMs !== undefined)
    addInterval(bucket, 'serverIngressToAck', data.ingressToAckMs)
  if (data.ackToFirstAnswerMs !== undefined)
    addInterval(bucket, 'serverAckToFirstAnswer', data.ackToFirstAnswerMs)
  if (data.composeSystemMs !== undefined) {
    addInterval(bucket, 'serverComposeSystem', data.composeSystemMs)
    bucket.prepSavingsUpperBoundMs += Math.max(0, data.composeSystemMs)
  }
  if (data.streamCallToFirstAnswerMs !== undefined) {
    addInterval(bucket, 'serverStreamCallToFirstAnswer', data.streamCallToFirstAnswerMs)
  }
  if (data.firstAnswerToStreamEndMs !== undefined) {
    addInterval(bucket, 'serverFirstAnswerToStreamEnd', data.firstAnswerToStreamEndMs)
  }
  if (data.firstAnswerToOutboundMs !== undefined) {
    addInterval(bucket, 'serverFirstAnswerToOutbound', data.firstAnswerToOutboundMs)
  }
}

function dropTrace(trace: ActiveTrace): void {
  traces.delete(trace.id)
  if (trace.runId !== null && runRequests.get(trace.runId) === trace.id) {
    runRequests.delete(trace.runId)
  }
}

function bindRun(trace: ActiveTrace, runId: string): void {
  if (trace.runId !== null) return
  const existing = runRequests.get(runId)
  if (existing !== undefined && existing !== trace.id) {
    const other = traces.get(existing)
    if (other !== undefined) dropTrace(other)
  }
  trace.runId = runId
  runRequests.set(runId, trace.id)
}

function traceForRun(runId: string): ActiveTrace | undefined {
  const id = runRequests.get(runId)
  return id === undefined ? undefined : traces.get(id)
}

function awaitingTrace(sessionKey: string, runId?: string): ActiveTrace | undefined {
  for (const trace of traces.values()) {
    if (trace.sessionKey !== sessionKey || trace.receivedAt !== null) continue
    if (trace.runId === null) return trace
    if (runId !== undefined && trace.runId === runId) return trace
  }
  return undefined
}

function noteReceived(trace: ActiveTrace, runId?: string): void {
  if (runId !== undefined) {
    if (trace.runId === null) bindRun(trace, runId)
    else if (trace.runId !== runId) return
  }
  if (trace.receivedAt === null) trace.receivedAt = performance.now()
}

function finalizeTrace(trace: ActiveTrace): void {
  const bucket = ensureBucket(trace.dims)
  if (trace.source === 'typed' && trace.inputAt !== null) {
    addInterval(bucket, 'inputToAccepted', trace.acceptedAt - trace.inputAt)
  }
  if (trace.dispatchedAt !== null) {
    addInterval(bucket, 'acceptedToDispatch', trace.dispatchedAt - trace.acceptedAt)
  }
  if (trace.dispatchedAt !== null && trace.receivedAt !== null) {
    addInterval(bucket, 'dispatchToReceived', trace.receivedAt - trace.dispatchedAt)
  }
  if (trace.receivedAt !== null && trace.renderedAt !== null) {
    addInterval(bucket, 'receivedToRendered', trace.renderedAt - trace.receivedAt)
  }
  const server = trace.server
  if (server !== null) addServer(bucket, server)
  persistAggregates()
  dropTrace(trace)
  if (server === null) {
    if (joins.size >= MAX_JOINS) {
      const oldest = joins.keys().next().value
      if (oldest !== undefined) joins.delete(oldest)
    }
    joins.set(trace.id, { id: trace.id, sessionKey: trace.sessionKey, dims: trace.dims })
  }
}

export function offerComposerSend(meta: AcceptedSendMeta | null): void {
  if (!sendLatencyEnabled()) {
    pendingAccepted = null
    return
  }
  pendingAccepted = meta
}

export function takeComposerSend(): AcceptedSendMeta | null {
  if (!sendLatencyEnabled()) {
    pendingAccepted = null
    return null
  }
  const next = pendingAccepted
  pendingAccepted = null
  return next
}

export function beginSendLatencyTrace(
  clientKey: string,
  sessionKey: string,
  meta: AcceptedSendMeta,
): void {
  if (!sendLatencyEnabled()) return
  const dims: Dims = {
    textKind: meta.textKind,
    source: meta.source,
    conversationKind: meta.scope.conversationKind,
    model: meta.scope.model,
    network: meta.scope.network,
    runtime: meta.scope.runtime,
  }
  if (traces.size >= MAX_TRACES) {
    const oldest = traces.values().next().value
    if (oldest !== undefined) dropTrace(oldest)
  }
  const previous = traces.get(clientKey)
  if (previous !== undefined) dropTrace(previous)
  traces.set(clientKey, {
    id: clientKey,
    sessionKey,
    dims,
    source: meta.source,
    inputAt: meta.source === 'typed' ? meta.inputAt : null,
    acceptedAt: meta.acceptedAt,
    dispatchedAt: null,
    receivedAt: null,
    renderedAt: null,
    runId: null,
    server: null,
  })
}

export function noteSendLatencyDispatch(clientKey: string): void {
  if (!sendLatencyEnabled()) return
  const trace = traces.get(clientKey)
  if (trace === undefined || trace.dispatchedAt !== null) return
  trace.dispatchedAt = performance.now()
}

export function noteSendLatencyResult(clientKey: string, ok: boolean, runId: string | null): void {
  if (!sendLatencyEnabled()) return
  const trace = traces.get(clientKey)
  if (trace === undefined) return
  if (!ok) {
    dropTrace(trace)
    return
  }
  if (runId !== null && runId !== '') bindRun(trace, runId)
}

export function noteSendLatencyPush(event: AssistantPush): void {
  if (!sendLatencyEnabled()) return
  if (event.type === 'run') {
    const run = event.run
    if (run.state === 'running') {
      if (!runSessions.has(run.runId) && runSessions.size >= MAX_RUNS) {
        const oldest = runSessions.keys().next().value
        if (oldest !== undefined) runSessions.delete(oldest)
      }
      runSessions.set(run.runId, run.sessionKey)
    } else {
      runSessions.delete(run.runId)
    }
    const trace = traceForRun(run.runId)
    if (trace !== undefined) {
      if (run.state === 'running' && run.draft.trim().length > 0) noteReceived(trace)
      else if (run.state === 'error' || run.state === 'aborted') dropTrace(trace)
      else if (run.state === 'done' && trace.receivedAt === null) dropTrace(trace)
      return
    }
    if (run.state === 'running' && run.draft.trim().length > 0) {
      const pending = awaitingTrace(run.sessionKey, run.runId)
      if (pending !== undefined) noteReceived(pending, run.runId)
    }
    return
  }
  if (event.type === 'draft') {
    if (event.text.trim().length === 0) return
    let trace = traceForRun(event.runId)
    if (trace === undefined) {
      const session = runSessions.get(event.runId)
      if (session !== undefined) {
        trace = awaitingTrace(session, event.runId)
        if (trace === undefined) {
          for (const candidate of traces.values()) {
            if (
              candidate.sessionKey === session &&
              candidate.receivedAt === null &&
              candidate.runId === null
            ) {
              trace = candidate
              break
            }
          }
        }
      }
    }
    if (trace !== undefined) noteReceived(trace, event.runId)
    return
  }
  if (event.type === 'message') {
    const message = event.message
    if (
      message.role !== 'assistant' ||
      message.progressNote ||
      message.failure ||
      message.error ||
      message.routineLabel !== undefined ||
      message.routineQuiet !== undefined ||
      message.card !== undefined ||
      message.draft !== undefined ||
      message.choice !== undefined ||
      message.design !== undefined ||
      message.run !== undefined ||
      message.secret !== undefined ||
      message.text.trim().length === 0
    ) {
      return
    }
    const turn = message.serverTurnId
    let trace = turn === undefined ? undefined : traceForRun(turn)
    if (trace === undefined) {
      const pending = awaitingTrace(event.sessionKey, turn)
      if (pending !== undefined && (turn === undefined || pending.runId === null)) trace = pending
    }
    if (trace !== undefined) noteReceived(trace, turn)
  }
}

export function noteSendLatencyServer(data: ServerData): void {
  if (!sendLatencyEnabled()) return
  const join = joins.get(data.request)
  if (join !== undefined) {
    const bucket = ensureBucket(join.dims)
    addServer(bucket, data)
    persistAggregates()
    joins.delete(data.request)
    return
  }
  const trace = traces.get(data.request)
  if (trace !== undefined) trace.server = data
}

export function markSendLatencyRendered(runId: string): void {
  if (!sendLatencyEnabled()) return
  const trace = traceForRun(runId)
  if (trace === undefined || trace.receivedAt === null) return
  if (trace.renderedAt === null) trace.renderedAt = performance.now()
  finalizeTrace(trace)
}

export function leaveSendLatencySession(activeSession: string | null): void {
  if (!sendLatencyEnabled()) return
  for (const trace of [...traces.values()]) {
    if (activeSession === null || trace.sessionKey !== activeSession) dropTrace(trace)
  }
  for (const [id, join] of [...joins.entries()]) {
    if (activeSession === null || join.sessionKey !== activeSession) joins.delete(id)
  }
  for (const [runId, session] of [...runSessions.entries()]) {
    if (activeSession === null || session !== activeSession) runSessions.delete(runId)
  }
}

export function sendLatencyBuckets(): readonly SendLatencyBucket[] {
  if (!sendLatencyEnabled()) return []
  const map = loadAggregates()
  return [...map.values()].map((bucket) => ({
    key: bucket.key,
    textKind: bucket.textKind,
    source: bucket.source,
    conversationKind: bucket.conversationKind,
    model: bucket.model,
    network: bucket.network,
    runtime: bucket.runtime,
    intervals: { ...bucket.intervals },
    prepSavingsUpperBoundMs: bucket.prepSavingsUpperBoundMs,
  }))
}

export function sendLatencyPendingCount(): number {
  return traces.size + joins.size
}

export function resetSendLatencyForTests(): void {
  pendingAccepted = null
  traces.clear()
  joins.clear()
  runRequests.clear()
  runSessions.clear()
  aggregates = new Map()
  try {
    window.localStorage?.removeItem(STORAGE_KEY)
  } catch {} // oxlint-disable-line no-empty
}
