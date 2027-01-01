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
  | 'serverIngressToContextReady'
  | 'serverContextReadyToStreamCall'
  | 'serverAckToFirstAnswer'
  | 'serverStreamCallToFirstAnswer'
  | 'serverFirstAnswerToStreamEnd'
  | 'serverFirstAnswerToOutbound'

export type PairedMetricName = 'u' | 'l' | 'lMinusU' | 'commitToVisible'

export const PAIRED_METRIC_NAMES: readonly PairedMetricName[] = [
  'u',
  'l',
  'lMinusU',
  'commitToVisible',
]

export const HISTOGRAM_UPPER_BOUNDS_MS = [
  5, 10, 15, 20, 25, 30, 40, 50, 60, 75, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500, 750,
  1000, 1500, 2000, 3000, 5000, 10000,
] as const

export const HISTOGRAM_MAX_MS = 60000
export const HISTOGRAM_BIN_COUNT = HISTOGRAM_UPPER_BOUNDS_MS.length + 1

export type Histogram = readonly number[]

export type ExclusionReason =
  | 'paste'
  | 'suggestion'
  | 'otherSource'
  | 'missingCommit'
  | 'missingAnswer'
  | 'missingServer'
  | 'missingServerTiming'
  | 'invalidInterval'
  | 'failedSend'
  | 'runFailed'
  | 'leftSession'
  | 'evicted'

export const EXCLUSION_REASONS: readonly ExclusionReason[] = [
  'paste',
  'suggestion',
  'otherSource',
  'missingCommit',
  'missingAnswer',
  'missingServer',
  'missingServerTiming',
  'invalidInterval',
  'failedSend',
  'runFailed',
  'leftSession',
  'evicted',
]

const UNEXPECTED_EXCLUSIONS: readonly ExclusionReason[] = [
  'missingCommit',
  'missingAnswer',
  'missingServer',
  'missingServerTiming',
  'invalidInterval',
  'failedSend',
  'runFailed',
  'leftSession',
  'evicted',
]

export const SEND_LATENCY_MIN_VALID = 100
export const SEND_LATENCY_GO_THRESHOLD_MS = 100
export const SEND_LATENCY_MAX_UNEXPECTED_EXCLUSION_SHARE = 0.2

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
  readonly paired: Partial<Record<PairedMetricName, Histogram>>
}

export type HistogramQuantile = {
  readonly ms: number
  readonly lowerBoundMs: number
  readonly upperBoundMs: number
  readonly binWidthMs: number
  readonly binIndex: number
}

export type MetricQuantiles = {
  readonly count: number
  readonly p50: HistogramQuantile
  readonly p95: HistogramQuantile
}

export type SendLatencyReport = {
  readonly validCount: number
  readonly excludedCount: number
  readonly exclusions: Readonly<Record<ExclusionReason, number>>
  readonly metrics: Readonly<Record<PairedMetricName, MetricQuantiles | null>>
  readonly optimisticImprovementMs: number | null
  readonly uncertaintyMs: number | null
  readonly conservativeImprovementMs: number | null
  readonly decision: 'hold' | 'go'
  readonly holdReasons: readonly string[]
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
  paired: Partial<Record<PairedMetricName, number[]>>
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
  excluded: boolean
}

type JoinRecord = {
  readonly id: string
  readonly sessionKey: string
  readonly dims: Dims
  readonly source: InputSource
  readonly inputAt: number | null
  readonly acceptedAt: number
  readonly renderedAt: number
  excluded: boolean
}

type ClientTimings = {
  readonly source: InputSource
  readonly inputAt: number | null
  readonly acceptedAt: number
  readonly renderedAt: number | null
}

const STORAGE_KEY = 'classify.sendLatency.aggregates.v2'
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
let exclusions: Record<ExclusionReason, number> | null = null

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

function emptyExclusions(): Record<ExclusionReason, number> {
  return {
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
  }
}

function parseExclusions(value: unknown): Record<ExclusionReason, number> | null {
  if (!isRecord(value)) return null
  const counts = emptyExclusions()
  let total = 0
  for (const reason of EXCLUSION_REASONS) {
    const raw = value[reason]
    if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0) return null
    counts[reason] = raw
    total += raw
    if (!Number.isSafeInteger(total)) return null
  }
  return counts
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

function histogramOf(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length !== HISTOGRAM_BIN_COUNT) return null
  const counts: number[] = []
  for (const entry of value) {
    if (typeof entry !== 'number' || !Number.isSafeInteger(entry) || entry < 0) return null
    counts.push(entry)
  }
  return counts
}

function histogramSum(counts: readonly number[]): number | null {
  if (counts.length !== HISTOGRAM_BIN_COUNT) return null
  let sum = 0
  for (const count of counts) {
    if (!Number.isSafeInteger(count) || count < 0) return null
    sum += count
    if (!Number.isSafeInteger(sum)) return null
  }
  return sum
}

function pairedBucketTotal(
  source: InputSource,
  paired: Partial<Record<PairedMetricName, Histogram>>,
): number | null {
  let present = 0
  let total: number | null = null
  for (const metric of PAIRED_METRIC_NAMES) {
    const histogram = paired[metric]
    if (histogram === undefined) continue
    present += 1
    const sum = histogramSum(histogram)
    if (sum === null) return null
    if (total !== null && sum !== total) return null
    total = sum
  }
  if (present === 0) return 0
  if (source !== 'typed' || present !== PAIRED_METRIC_NAMES.length) return null
  return total
}

const INTERVAL_NAMES: readonly IntervalName[] = [
  'inputToAccepted',
  'acceptedToDispatch',
  'dispatchToReceived',
  'receivedToRendered',
  'serverIngressToAck',
  'serverIngressToContextReady',
  'serverContextReadyToStreamCall',
  'serverAckToFirstAnswer',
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
    paired: rawPaired,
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
    (rawPaired !== undefined && !isRecord(rawPaired))
  ) {
    return null
  }
  if (key !== bucketKeyOf({ textKind, source, conversationKind, model, network, runtime })) {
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
  const paired: MutableBucket['paired'] = {}
  if (isRecord(rawPaired)) {
    for (const metric of PAIRED_METRIC_NAMES) {
      const raw = rawPaired[metric]
      if (raw === undefined) continue
      const parsed = histogramOf(raw)
      if (parsed === null) return null
      paired[metric] = parsed
    }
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
    paired,
  }
}

function loadAggregates(): Map<string, MutableBucket> {
  if (aggregates !== null) return aggregates
  const loaded = new Map<string, MutableBucket>()
  let loadedExclusions = emptyExclusions()
  try {
    const raw = window.localStorage?.getItem(STORAGE_KEY)
    if (raw !== null && raw !== undefined) {
      const parsed: unknown = JSON.parse(raw)
      if (isRecord(parsed) && parsed['version'] === 2 && Array.isArray(parsed['buckets'])) {
        const parsedExclusions = parseExclusions(parsed['exclusions'])
        if (parsedExclusions !== null) {
          let total = 0
          let safe = true
          for (const entry of parsed['buckets'].slice(0, SEND_LATENCY_MAX_BUCKETS)) {
            const bucket = parseBucket(entry)
            if (bucket === null || loaded.has(bucket.key)) continue
            const bucketTotal = pairedBucketTotal(bucket.source, bucket.paired)
            if (bucketTotal === null) continue
            if (!Number.isSafeInteger(total + bucketTotal)) {
              safe = false
              break
            }
            total += bucketTotal
            loaded.set(bucket.key, bucket)
          }
          if (safe) loadedExclusions = parsedExclusions
          else loaded.clear()
        }
      }
    }
  } catch {
    loaded.clear()
    loadedExclusions = emptyExclusions()
  }
  aggregates = loaded
  exclusions = loadedExclusions
  return aggregates
}

function persistAggregates(): void {
  try {
    if (aggregates === null) return
    const counts = exclusions ?? emptyExclusions()
    window.localStorage?.setItem(
      STORAGE_KEY,
      JSON.stringify({ version: 2, buckets: [...aggregates.values()], exclusions: counts }),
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
    paired: {},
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

export function histogramBinIndexMs(valueMs: number): number {
  if (!Number.isFinite(valueMs) || valueMs < 0) return -1
  const rounded = Math.min(HISTOGRAM_MAX_MS, Math.round(valueMs))
  for (let index = 0; index < HISTOGRAM_UPPER_BOUNDS_MS.length; index += 1) {
    if (rounded <= (HISTOGRAM_UPPER_BOUNDS_MS[index] ?? 0)) return index
  }
  return HISTOGRAM_UPPER_BOUNDS_MS.length
}

function histogramCounts(bucket: MutableBucket, metric: PairedMetricName): number[] {
  const existing = bucket.paired[metric]
  if (existing !== undefined) return existing
  const counts = Array.from({ length: HISTOGRAM_BIN_COUNT }, () => 0)
  bucket.paired[metric] = counts
  return counts
}

function addPairedMetrics(
  bucket: MutableBucket,
  values: Readonly<Record<PairedMetricName, number>>,
): boolean {
  const indexes: Partial<Record<PairedMetricName, number>> = {}
  for (const metric of PAIRED_METRIC_NAMES) {
    const index = histogramBinIndexMs(values[metric])
    if (index < 0) return false
    indexes[metric] = index
  }
  for (const metric of PAIRED_METRIC_NAMES) {
    const index = indexes[metric]
    if (index === undefined) continue
    const counts = histogramCounts(bucket, metric)
    counts[index] = (counts[index] ?? 0) + 1
  }
  return true
}

function addPairedFrom(
  bucket: MutableBucket,
  client: ClientTimings,
  server: ServerData,
): 'added' | 'missingServerTiming' | 'invalidInterval' {
  if (client.inputAt === null || client.renderedAt === null) return 'invalidInterval'
  if (
    server.ingressToContextReadyMs === undefined ||
    server.contextReadyToStreamCallMs === undefined
  ) {
    return 'missingServerTiming'
  }
  const commitToSend = client.acceptedAt - client.inputAt
  const sendToVisible = client.renderedAt - client.acceptedAt
  const commitToVisible = client.renderedAt - client.inputAt
  const movableSerialPrep = server.ingressToContextReadyMs + server.contextReadyToStreamCallMs
  const u = Math.min(commitToSend, movableSerialPrep)
  const lMinusU = sendToVisible - u
  const values = {
    u,
    l: sendToVisible,
    lMinusU,
    commitToVisible,
  }
  if (
    ![commitToSend, sendToVisible, commitToVisible, movableSerialPrep, u, lMinusU].every(
      (value) => Number.isFinite(value) && value >= 0,
    )
  ) {
    return 'invalidInterval'
  }
  return addPairedMetrics(bucket, values) ? 'added' : 'invalidInterval'
}

function addServer(bucket: MutableBucket, data: ServerData): void {
  if (data.ingressToAckMs !== undefined)
    addInterval(bucket, 'serverIngressToAck', data.ingressToAckMs)
  if (data.ingressToContextReadyMs !== undefined)
    addInterval(bucket, 'serverIngressToContextReady', data.ingressToContextReadyMs)
  if (data.contextReadyToStreamCallMs !== undefined)
    addInterval(bucket, 'serverContextReadyToStreamCall', data.contextReadyToStreamCallMs)
  if (data.ackToFirstAnswerMs !== undefined)
    addInterval(bucket, 'serverAckToFirstAnswer', data.ackToFirstAnswerMs)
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

function incrementExclusion(reason: ExclusionReason): void {
  loadAggregates()
  const counts = exclusions
  if (counts === null) return
  counts[reason] = counts[reason] + 1
  persistAggregates()
}

function excludeTrace(trace: ActiveTrace, reason: ExclusionReason): void {
  if (trace.excluded) return
  trace.excluded = true
  incrementExclusion(reason)
}

function dropTrace(trace: ActiveTrace): void {
  traces.delete(trace.id)
  if (trace.runId !== null && runRequests.get(trace.runId) === trace.id) {
    runRequests.delete(trace.runId)
  }
}

function dropTraceWithReason(trace: ActiveTrace, reason: ExclusionReason): void {
  dropTrace(trace)
  excludeTrace(trace, reason)
}

function dropJoin(id: string, reason: ExclusionReason | null): void {
  const join = joins.get(id)
  if (join === undefined) return
  joins.delete(id)
  if (reason === null || join.excluded) return
  join.excluded = true
  incrementExclusion(reason)
}

function createJoin(trace: ActiveTrace): void {
  if (trace.renderedAt === null) return
  if (joins.size >= MAX_JOINS) {
    const oldest = joins.keys().next().value
    if (oldest !== undefined) dropJoin(oldest, 'missingServer')
  }
  joins.set(trace.id, {
    id: trace.id,
    sessionKey: trace.sessionKey,
    dims: trace.dims,
    source: trace.source,
    inputAt: trace.inputAt,
    acceptedAt: trace.acceptedAt,
    renderedAt: trace.renderedAt,
    excluded: trace.excluded,
  })
}

function applyJoin(join: JoinRecord, data: ServerData): void {
  const bucket = ensureBucket(join.dims)
  addServer(bucket, data)
  if (join.source === 'typed' && join.inputAt !== null && !join.excluded) {
    const outcome = addPairedFrom(bucket, join, data)
    if (outcome === 'missingServerTiming') {
      join.excluded = true
      joins.delete(join.id)
      incrementExclusion('missingServerTiming')
      persistAggregates()
      return
    }
    if (outcome === 'invalidInterval') {
      join.excluded = true
      joins.delete(join.id)
      incrementExclusion('invalidInterval')
      persistAggregates()
      return
    }
  }
  joins.delete(join.id)
  persistAggregates()
}

function bindRun(trace: ActiveTrace, runId: string): void {
  if (trace.runId !== null) return
  const existing = runRequests.get(runId)
  if (existing !== undefined && existing !== trace.id) {
    const other = traces.get(existing)
    if (other !== undefined) dropTraceWithReason(other, 'evicted')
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
  if (trace.source !== 'typed') {
    excludeTrace(
      trace,
      trace.source === 'paste'
        ? 'paste'
        : trace.source === 'suggestion'
          ? 'suggestion'
          : 'otherSource',
    )
  } else if (trace.inputAt === null) {
    excludeTrace(trace, 'missingCommit')
  } else if (server !== null) {
    const outcome = addPairedFrom(bucket, trace, server)
    if (outcome === 'missingServerTiming') excludeTrace(trace, 'missingServerTiming')
    else if (outcome === 'invalidInterval') excludeTrace(trace, 'invalidInterval')
  }
  persistAggregates()
  dropTrace(trace)
  if (server === null) createJoin(trace)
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
    if (oldest !== undefined) dropTraceWithReason(oldest, 'evicted')
  }
  const previous = traces.get(clientKey)
  if (previous !== undefined) dropTraceWithReason(previous, 'evicted')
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
    excluded: false,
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
    dropTraceWithReason(trace, 'failedSend')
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
      else if (run.state === 'error' || run.state === 'aborted') {
        dropTraceWithReason(trace, 'runFailed')
      } else if (run.state === 'done' && trace.receivedAt === null) {
        dropTraceWithReason(trace, 'missingAnswer')
      }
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
    applyJoin(join, data)
    return
  }
  const trace = traces.get(data.request)
  if (trace !== undefined && trace.server === null) trace.server = data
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
    if (activeSession === null || trace.sessionKey !== activeSession) {
      dropTraceWithReason(trace, 'leftSession')
    }
  }
  for (const [id, join] of [...joins.entries()]) {
    if (activeSession === null || join.sessionKey !== activeSession) {
      dropJoin(id, 'missingServer')
    }
  }
  for (const [runId, session] of [...runSessions.entries()]) {
    if (activeSession === null || session !== activeSession) runSessions.delete(runId)
  }
}

function clonePaired(
  paired: Partial<Record<PairedMetricName, number[]>>,
): Partial<Record<PairedMetricName, Histogram>> {
  const copy: Partial<Record<PairedMetricName, Histogram>> = {}
  for (const metric of PAIRED_METRIC_NAMES) {
    const counts = paired[metric]
    if (counts !== undefined) copy[metric] = [...counts]
  }
  return copy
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
    paired: clonePaired(bucket.paired),
  }))
}

export function histogramQuantileMs(
  counts: readonly number[],
  quantile: number,
): HistogramQuantile | null {
  if (!Number.isFinite(quantile) || quantile <= 0 || quantile > 1) return null
  const total = histogramSum(counts)
  if (total === null || total === 0) return null
  const rank = quantile * total
  let cumulative = 0
  for (let index = 0; index < counts.length; index += 1) {
    const count = counts[index] ?? 0
    const next = cumulative + count
    if (rank <= next) {
      const lowerBoundMs = index === 0 ? 0 : (HISTOGRAM_UPPER_BOUNDS_MS[index - 1] ?? 0)
      const upperBoundMs =
        index < HISTOGRAM_UPPER_BOUNDS_MS.length
          ? (HISTOGRAM_UPPER_BOUNDS_MS[index] ?? HISTOGRAM_MAX_MS)
          : HISTOGRAM_MAX_MS
      const binWidthMs = upperBoundMs - lowerBoundMs
      const fraction = count === 0 ? 0 : Math.min(1, Math.max(0, (rank - cumulative) / count))
      return {
        ms: lowerBoundMs + fraction * binWidthMs,
        lowerBoundMs,
        upperBoundMs,
        binWidthMs,
        binIndex: index,
      }
    }
    cumulative = next
  }
  return null
}

function emptyMetricQuantiles(): Record<PairedMetricName, MetricQuantiles | null> {
  return { u: null, l: null, lMinusU: null, commitToVisible: null }
}

function isOverflowQuantile(quantile: HistogramQuantile): boolean {
  return quantile.binIndex === HISTOGRAM_BIN_COUNT - 1
}

export function sendLatencyReport(): SendLatencyReport {
  if (!sendLatencyEnabled()) {
    return {
      validCount: 0,
      excludedCount: 0,
      exclusions: emptyExclusions(),
      metrics: emptyMetricQuantiles(),
      optimisticImprovementMs: null,
      uncertaintyMs: null,
      conservativeImprovementMs: null,
      decision: 'hold',
      holdReasons: ['disabled'],
    }
  }
  const buckets = sendLatencyBuckets()
  loadAggregates()
  const counts = { ...(exclusions ?? emptyExclusions()) }
  const excludedCount = EXCLUSION_REASONS.reduce((sum, reason) => sum + counts[reason], 0)
  const merged: Record<PairedMetricName, number[]> = {
    u: Array.from({ length: HISTOGRAM_BIN_COUNT }, () => 0),
    l: Array.from({ length: HISTOGRAM_BIN_COUNT }, () => 0),
    lMinusU: Array.from({ length: HISTOGRAM_BIN_COUNT }, () => 0),
    commitToVisible: Array.from({ length: HISTOGRAM_BIN_COUNT }, () => 0),
  }
  let cohortSafe = true
  let combinedTotal = 0
  for (const bucket of buckets) {
    const bucketTotal = pairedBucketTotal(bucket.source, bucket.paired)
    if (bucketTotal === null || !Number.isSafeInteger(combinedTotal + bucketTotal)) {
      cohortSafe = false
      break
    }
    combinedTotal += bucketTotal
    if (bucket.source !== 'typed') continue
    for (const metric of PAIRED_METRIC_NAMES) {
      const histogram = bucket.paired[metric]
      if (histogram === undefined) continue
      for (let index = 0; index < HISTOGRAM_BIN_COUNT; index += 1) {
        const next = (merged[metric][index] ?? 0) + (histogram[index] ?? 0)
        if (!Number.isSafeInteger(next)) cohortSafe = false
        merged[metric][index] = next
      }
    }
  }
  const totals: Record<PairedMetricName, number> = {
    u: 0,
    l: 0,
    lMinusU: 0,
    commitToVisible: 0,
  }
  for (const metric of PAIRED_METRIC_NAMES) {
    const sum = histogramSum(merged[metric])
    if (sum === null) cohortSafe = false
    else totals[metric] = sum
  }
  const validCount = totals.u
  const consistent =
    cohortSafe && PAIRED_METRIC_NAMES.every((metric) => totals[metric] === validCount)
  const metrics = emptyMetricQuantiles()
  if (consistent && validCount > 0) {
    for (const metric of PAIRED_METRIC_NAMES) {
      const p50 = histogramQuantileMs(merged[metric], 0.5)
      const p95 = histogramQuantileMs(merged[metric], 0.95)
      if (p50 !== null && p95 !== null) {
        metrics[metric] = { count: validCount, p50, p95 }
      }
    }
  }
  const l = metrics.l
  const lMinusU = metrics.lMinusU
  const optimisticImprovementMs = l !== null && lMinusU !== null ? l.p50.ms - lMinusU.p50.ms : null
  const uncertaintyMs =
    l !== null && lMinusU !== null ? (l.p50.binWidthMs + lMinusU.p50.binWidthMs) / 2 : null
  const overflowQuantiles =
    l !== null && lMinusU !== null && (isOverflowQuantile(l.p50) || isOverflowQuantile(lMinusU.p50))
  const conservativeImprovementMs =
    l !== null && lMinusU !== null && !overflowQuantiles
      ? l.p50.lowerBoundMs - lMinusU.p50.upperBoundMs
      : null
  const holdReasons: string[] = []
  if (!consistent) holdReasons.push('inconsistent-cohort')
  if (validCount < SEND_LATENCY_MIN_VALID) holdReasons.push('insufficient-valid-sends')
  const unexpected = UNEXPECTED_EXCLUSIONS.reduce((sum, reason) => sum + counts[reason], 0)
  const attempts = validCount + unexpected
  if (attempts > 0 && unexpected / attempts > SEND_LATENCY_MAX_UNEXPECTED_EXCLUSION_SHARE) {
    holdReasons.push('unexpected-exclusion-share')
  }
  if (optimisticImprovementMs === null || uncertaintyMs === null) {
    holdReasons.push('missing-metrics')
  } else {
    if (optimisticImprovementMs < SEND_LATENCY_GO_THRESHOLD_MS) {
      holdReasons.push('below-threshold')
    }
    if (optimisticImprovementMs - uncertaintyMs < SEND_LATENCY_GO_THRESHOLD_MS) {
      holdReasons.push('uncertain')
    }
  }
  if (overflowQuantiles) {
    holdReasons.push('overflow')
  } else if (
    conservativeImprovementMs !== null &&
    conservativeImprovementMs < SEND_LATENCY_GO_THRESHOLD_MS
  ) {
    holdReasons.push('conservative-bound')
  }
  return {
    validCount,
    excludedCount,
    exclusions: counts,
    metrics,
    optimisticImprovementMs,
    uncertaintyMs,
    conservativeImprovementMs,
    decision: holdReasons.length === 0 ? 'go' : 'hold',
    holdReasons,
  }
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
  aggregates = null
  exclusions = null
  try {
    window.localStorage?.removeItem(STORAGE_KEY)
  } catch {} // oxlint-disable-line no-empty
}
