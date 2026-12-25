import type { Agent } from '../../shared/assistant'
import type {
  ServerDevice,
  ServerDeviceCapacity,
  ServerDeviceGpu,
  ServerDevicesSnapshot,
  ServerMachine,
} from '../../shared/server-devices'
import type { Todo } from '../../shared/todos'
import type { TokenUsageBucket } from '../../shared/usage'
import type { TokenUsage, TokenUsageRow } from '@chaeyn/classify-protocol'
import type { BotTeam } from '../../shared/teamModel'
import { normalizeTeamMembers } from '../../shared/teamModel'
import { orderBots } from '../assistant/botOrder'

export const HOME_DRAFT_KEY = 'home:composer'

export type BotStatus = 'idle' | 'working' | 'waiting'

export type HomeTarget =
  | { readonly kind: 'team'; readonly group: BotTeam }
  | { readonly kind: 'agent'; readonly agent: Agent }

export function visibleAgents(
  agents: readonly Agent[],
  hiddenIds: readonly string[],
): readonly Agent[] {
  const hidden = new Set(hiddenIds)
  return agents.filter((agent) => !hidden.has(agent.id))
}

export function teamMemberIds(group: BotTeam): readonly string[] {
  return normalizeTeamMembers(group.coordinatorId, group.memberIds) ?? group.memberIds
}

export type DefaultTarget = {
  readonly target: HomeTarget | null
  readonly mainTeam: BotTeam | null
  readonly pmAgent: Agent | null
}

export function defaultHomeTarget(
  agents: readonly Agent[],
  hiddenIds: readonly string[],
  orderedTeams: readonly BotTeam[],
): DefaultTarget {
  const visible = visibleAgents(agents, hiddenIds)
  const byId = new Map(visible.map((agent) => [agent.id, agent]))
  const mainTeam = orderedTeams.find((team) => byId.has(team.coordinatorId)) ?? null
  if (mainTeam) {
    const pmAgent = byId.get(mainTeam.coordinatorId) ?? null
    if (pmAgent) return { target: { kind: 'agent', agent: pmAgent }, mainTeam, pmAgent }
  }
  for (const team of orderedTeams) {
    const leader = byId.get(team.coordinatorId)
    if (leader) return { target: { kind: 'agent', agent: leader }, mainTeam: team, pmAgent: leader }
  }
  const fallback = visible.find((agent) => agent.isDefault) ?? visible[0] ?? null
  return {
    target: fallback ? { kind: 'agent', agent: fallback } : null,
    mainTeam: null,
    pmAgent: null,
  }
}

export function targetName(target: HomeTarget | null): string {
  if (!target) return ''
  return target.kind === 'team' ? target.group.name : target.agent.name
}

export function targetSessionKey(target: HomeTarget): string {
  return target.kind === 'team' ? target.group.sessionKey : `agent:${target.agent.id}:main`
}

export function pickerAgents(
  agents: readonly Agent[],
  hiddenIds: readonly string[],
  pinnedIds: readonly string[],
  botOrder: readonly string[],
): readonly Agent[] {
  const visible = visibleAgents(agents, hiddenIds)
  const byId = new Map(visible.map((agent) => [agent.id, agent]))
  const pinned = pinnedIds.flatMap((id) => {
    const agent = byId.get(id)
    return agent ? [agent] : []
  })
  const pinnedSet = new Set(pinned.map((agent) => agent.id))
  const rest = orderBots(
    visible.filter((agent) => !pinnedSet.has(agent.id)),
    botOrder,
  )
  return [...pinned, ...rest]
}

export type StatusSummary = {
  readonly working: number
  readonly waiting: number
  readonly idle: number
}

export function summarizeStatuses(
  statuses: Readonly<Record<string, BotStatus>>,
  agentIds: readonly string[],
): StatusSummary {
  let working = 0
  let waiting = 0
  let idle = 0
  for (const id of agentIds) {
    const status = statuses[id] ?? 'idle'
    if (status === 'waiting') waiting += 1
    else if (status === 'working') working += 1
    else idle += 1
  }
  return { working, waiting, idle }
}

export function aggregateTeamStatus(
  statuses: Readonly<Record<string, BotStatus>>,
  memberIds: readonly string[],
): BotStatus {
  let working = false
  for (const id of memberIds) {
    const status = statuses[id] ?? 'idle'
    if (status === 'waiting') return 'waiting'
    if (status === 'working') working = true
  }
  return working ? 'working' : 'idle'
}

export function sortTodos(todos: readonly Todo[]): Todo[] {
  return [...todos].sort((left, right) => {
    if (left.done !== right.done) return left.done ? 1 : -1
    if (left.done) {
      const leftDone = left.doneAt ? Date.parse(left.doneAt) : Date.parse(left.createdAt)
      const rightDone = right.doneAt ? Date.parse(right.doneAt) : Date.parse(right.createdAt)
      if (leftDone !== rightDone) return leftDone - rightDone
    }
    const leftCreated = Date.parse(left.createdAt)
    const rightCreated = Date.parse(right.createdAt)
    if (leftCreated !== rightCreated) return leftCreated - rightCreated
    return left.id.localeCompare(right.id)
  })
}

export function approvalActions(kind: string): {
  readonly draft: boolean
  readonly primary: 'allow-once' | 'send'
  readonly secondary: 'deny' | 'discard'
} {
  if (kind === 'draft') return { draft: true, primary: 'send', secondary: 'discard' }
  return { draft: false, primary: 'allow-once', secondary: 'deny' }
}

// Usage ---------------------------------------------------------------------

export type UsageMetric = 'total' | 'input' | 'output'

export type HomeUsageTotals = {
  readonly input: number
  readonly output: number
  readonly cache: number
  readonly tokens: number
  readonly costUsd: number | null
}

function addNullable(left: number | null, right: number | null): number | null {
  if (left === null) return right
  if (right === null) return left
  return left + right
}

export function usageMetricValue(
  totals: { readonly input: number; readonly output: number },
  metric: UsageMetric,
): number {
  if (metric === 'input') return totals.input
  if (metric === 'output') return totals.output
  return totals.input + totals.output
}

export function usageTotals(usage: TokenUsage): HomeUsageTotals {
  let input = 0
  let output = 0
  let cache = 0
  let costUsd: number | null = null
  for (const row of usage.rows) {
    input += row.input
    output += row.output
    cache += (row.cacheRead ?? 0) + (row.cacheWrite ?? 0)
    costUsd = addNullable(costUsd, row.costUsd)
  }
  return { input, output, cache, tokens: input + output, costUsd }
}

export function usageBuckets(usage: TokenUsage): readonly TokenUsageBucket[] | null {
  const buckets = (usage as TokenUsage & { buckets?: readonly TokenUsageBucket[] }).buckets
  if (!Array.isArray(buckets) || buckets.length === 0) return null
  return buckets
}

export type ChartBucket = {
  readonly from: string
  readonly to: string
  readonly value: number
  readonly tokens: number
  readonly costUsd: number | null
}

const MAX_CHART_BUCKETS = 12

export function chartSeries(
  buckets: readonly TokenUsageBucket[],
  metric: UsageMetric,
  maxBuckets = MAX_CHART_BUCKETS,
): ChartBucket[] {
  if (buckets.length === 0) return []
  const groupSize = Math.max(1, Math.ceil(buckets.length / maxBuckets))
  const result: ChartBucket[] = []
  for (let index = 0; index < buckets.length; index += groupSize) {
    const group = buckets.slice(index, index + groupSize)
    let input = 0
    let output = 0
    let costUsd: number | null = null
    for (const bucket of group) {
      input += bucket.input
      output += bucket.output
      costUsd = addNullable(costUsd, bucket.costUsd)
    }
    result.push({
      from: group[0]?.from ?? '',
      to: group.at(-1)?.to ?? '',
      value: usageMetricValue({ input, output }, metric),
      tokens: input + output,
      costUsd,
    })
  }
  return result
}

export type UsageSplit = {
  readonly bots: { readonly costUsd: number | null; readonly tokens: number }
  readonly workers: { readonly costUsd: number | null; readonly tokens: number }
}

export function botWorkerSplit(rows: readonly TokenUsageRow[]): UsageSplit {
  let botsCost: number | null = null
  let workersCost: number | null = null
  let botsTokens = 0
  let workersTokens = 0
  for (const row of rows) {
    const tokens = row.input + row.output
    if (row.kind === 'worker') {
      workersCost = addNullable(workersCost, row.costUsd)
      workersTokens += tokens
    } else {
      botsCost = addNullable(botsCost, row.costUsd)
      botsTokens += tokens
    }
  }
  return {
    bots: { costUsd: botsCost, tokens: botsTokens },
    workers: { costUsd: workersCost, tokens: workersTokens },
  }
}

export type UsageSource = {
  readonly key: string
  readonly label: string
  readonly tokens: number
  readonly costUsd: number | null
}

export function topUsageSources(
  rows: readonly TokenUsageRow[],
  metric: UsageMetric,
  labels: { readonly worker: string; readonly unknownBot: string },
  limit = 3,
): UsageSource[] {
  const grouped = new Map<
    string,
    { readonly label: string; input: number; output: number; costUsd: number | null }
  >()
  for (const row of rows) {
    const isWorker = row.kind === 'worker'
    const key = isWorker ? '__worker__' : (row.bot ?? '__unknown__')
    const label = isWorker ? labels.worker : (row.botName ?? row.bot ?? labels.unknownBot)
    const current = grouped.get(key)
    grouped.set(key, {
      label: current?.label ?? label,
      input: (current?.input ?? 0) + row.input,
      output: (current?.output ?? 0) + row.output,
      costUsd: addNullable(current?.costUsd ?? null, row.costUsd),
    })
  }
  return [...grouped.entries()]
    .map(([key, value]) => ({
      key,
      label: value.label,
      tokens: usageMetricValue(value, metric),
      costUsd: value.costUsd,
    }))
    .sort((left, right) => right.tokens - left.tokens || left.label.localeCompare(right.label))
    .slice(0, limit)
}

// Devices -------------------------------------------------------------------

export const DEVICE_STALE_MS = 90_000

export type HomeDeviceRow = {
  readonly id: string
  readonly name: string
  readonly kind: ServerDevice['kind']
  readonly self: boolean
  readonly appOnly: boolean
  readonly online: boolean
  readonly state: 'online' | 'offline' | null
  readonly lastSeenAt: string | null
  readonly capacity: ServerDeviceCapacity | null
}

function capacityOfPart(
  part: { readonly capacity?: ServerDeviceCapacity | null } | null,
): ServerDeviceCapacity | null {
  return part?.capacity ?? null
}

function machineRow(machine: ServerMachine): HomeDeviceRow {
  const daemon = machine.daemon
  const app = machine.app
  const part = daemon ?? app
  const kind = daemon?.kind ?? app?.kind ?? 'client'
  const appOnly = kind === 'client' || (app !== null && daemon === null)
  const online = machine.state === 'online' || daemon?.state === 'online' || app?.state === 'online'
  const state = machine.state ?? (online ? 'online' : 'offline')
  return {
    id: machine.id,
    name: machine.name,
    kind,
    self: machine.self,
    appOnly,
    online,
    state,
    lastSeenAt: part?.lastSeenAt ?? null,
    capacity: capacityOfPart(daemon) ?? capacityOfPart(app),
  }
}

function deviceRow(device: ServerDevice): HomeDeviceRow {
  return {
    id: device.id,
    name: device.name,
    kind: device.kind,
    self: device.self,
    appOnly: device.kind === 'client',
    online: device.online,
    state: device.online ? 'online' : 'offline',
    lastSeenAt: device.lastSeenAt,
    capacity: device.capacity ?? null,
  }
}

function rowRank(row: HomeDeviceRow): number {
  if (row.appOnly) return 3
  if (row.self) return 0
  if (row.online) return 1
  return 2
}

export function deviceRows(snapshot: ServerDevicesSnapshot | null | undefined): HomeDeviceRow[] {
  if (!snapshot || (snapshot.state !== 'ready' && snapshot.state !== 'offline')) return []
  const machines = snapshot.machines ?? null
  const rows =
    machines !== null ? machines.map(machineRow) : (snapshot.devices ?? []).map(deviceRow)
  return rows.sort(
    (left, right) => rowRank(left) - rowRank(right) || left.name.localeCompare(right.name),
  )
}

export function onlineHostCount(rows: readonly HomeDeviceRow[]): number {
  return rows.filter((row) => !row.appOnly && row.online).length
}

export function clientNames(rows: readonly HomeDeviceRow[]): string[] {
  return rows.filter((row) => row.appOnly).map((row) => row.name)
}

export function isCapacityFresh(
  capacity: ServerDeviceCapacity | null,
  online: boolean,
  now: number,
): boolean {
  if (!online || !capacity) return false
  const reported = Date.parse(capacity.reportedAt)
  if (!Number.isFinite(reported)) return false
  return now - reported <= DEVICE_STALE_MS
}

export type DeviceMetrics = {
  readonly cpu: { readonly pct: number; readonly load: number; readonly cores: number }
  readonly ram: {
    readonly pct: number
    readonly usedBytes: number
    readonly totalBytes: number
  }
  readonly gpu: {
    readonly pct: number
    readonly usedBytes: number
    readonly totalBytes: number
  } | null
  readonly storage: {
    readonly pct: number
    readonly totalBytes: number
    readonly freeBytes: number
  } | null
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(100, Math.max(0, Math.round(value)))
}

export function gpuUsage(
  gpus: readonly ServerDeviceGpu[] | null | undefined,
): { readonly pct: number; readonly usedBytes: number; readonly totalBytes: number } | null {
  if (!gpus || gpus.length === 0) return null
  let util = 0
  let used = 0
  let total = 0
  for (const gpu of gpus) {
    util += gpu.utilizationPct
    used += gpu.memoryUsedBytes
    total += gpu.memoryTotalBytes
  }
  return {
    pct: clampPercent(util / gpus.length),
    usedBytes: used,
    totalBytes: total,
  }
}

export function deviceMetrics(capacity: ServerDeviceCapacity | null): DeviceMetrics | null {
  if (!capacity) return null
  const cores = Math.max(1, capacity.cores)
  const cpuPct = clampPercent((capacity.load / cores) * 100)
  const ramTotal = Math.max(0, capacity.totalMemory)
  const ramUsed = Math.max(0, ramTotal - capacity.freeMemory)
  const ramPct = ramTotal > 0 ? clampPercent((ramUsed / ramTotal) * 100) : 0
  const gpu = gpuUsage(capacity.gpus)
  const storage =
    capacity.storage && capacity.storage.totalBytes > 0
      ? {
          pct: clampPercent(
            ((capacity.storage.totalBytes - capacity.storage.freeBytes) /
              capacity.storage.totalBytes) *
              100,
          ),
          totalBytes: capacity.storage.totalBytes,
          freeBytes: Math.max(0, capacity.storage.freeBytes),
        }
      : null
  return {
    cpu: { pct: cpuPct, load: capacity.load, cores: capacity.cores },
    ram: { pct: ramPct, usedBytes: ramUsed, totalBytes: ramTotal },
    gpu,
    storage,
  }
}

export function gigabytes(bytes: number): string {
  if (!Number.isFinite(bytes)) return '0.0'
  return (bytes / 1024 ** 3).toFixed(1)
}
