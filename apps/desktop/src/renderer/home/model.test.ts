import { describe, expect, it } from 'vitest'
import type { Agent } from '../../shared/assistant'
import type { ServerDeviceCapacity } from '../../shared/server-devices'
import type { Todo } from '../../shared/todos'
import type { TokenUsage, TokenUsageRow } from '@chaeyn/classify-protocol'
import type { BotTeam } from '../../shared/teamModel'
import {
  aggregateTeamStatus,
  approvalActions,
  botWorkerSplit,
  chartSeries,
  defaultHomeTarget,
  deviceMetrics,
  deviceRows,
  gpuUsage,
  isCapacityFresh,
  onlineHostCount,
  clientNames,
  sortTodos,
  summarizeStatuses,
  topUsageSources,
  usageBuckets,
  usageMetricValue,
  usageTotals,
} from './model'

const agent = (id: string, extra: Partial<Agent> = {}): Agent => ({
  id,
  name: id,
  emoji: null,
  title: null,
  isDefault: id === 'chief',
  status: 'idle',
  unread: 0,
  activity: null,
  ...extra,
})

const team = (id: string, coordinatorId: string, memberIds: string[]): BotTeam => ({
  id,
  name: `${id} Team`,
  coordinatorId,
  memberIds,
  sessionKey: `agent:${coordinatorId}:group-${id}`,
  createdAt: 1,
  updatedAt: 1,
})

const row = (extra: Partial<TokenUsageRow> = {}): TokenUsageRow => ({
  bot: 'chief',
  botName: 'Classify PM',
  model: 'model-a',
  kind: 'chat',
  calls: 1,
  input: 100,
  output: 20,
  cacheRead: 60,
  cacheWrite: 10,
  cacheInput: 100,
  costUsd: 1,
  ...extra,
})

describe('home targets and status', () => {
  it('defaults to the main team leader, then the default bot', () => {
    const agents = [agent('chief'), agent('pm'), agent('member')]
    const teams = [team('alpha', 'pm', ['pm', 'member'])]
    const picked = defaultHomeTarget(agents, [], teams)
    expect(picked.target?.kind).toBe('agent')
    expect(picked.target?.kind === 'agent' && picked.target.agent.id).toBe('pm')
    expect(picked.pmAgent?.id).toBe('pm')

    const noTeam = defaultHomeTarget(agents, [], [])
    expect(noTeam.target?.kind === 'agent' && noTeam.target.agent.id).toBe('chief')
    expect(noTeam.pmAgent).toBeNull()
  })

  it('excludes hidden bots from visible targets', () => {
    const agents = [agent('chief'), agent('pm')]
    const picked = defaultHomeTarget(agents, ['pm'], [team('alpha', 'pm', ['pm', 'chief'])])
    expect(picked.target?.kind === 'agent' && picked.target.agent.id).toBe('chief')
  })

  it('summarizes statuses and aggregates teams with waiting first', () => {
    const statuses = { a: 'working' as const, b: 'waiting' as const, c: 'idle' as const }
    expect(summarizeStatuses(statuses, ['a', 'b', 'c', 'missing'])).toEqual({
      working: 1,
      waiting: 1,
      idle: 2,
    })
    expect(aggregateTeamStatus(statuses, ['a', 'c'])).toBe('working')
    expect(aggregateTeamStatus(statuses, ['a', 'b'])).toBe('waiting')
    expect(aggregateTeamStatus(statuses, ['c'])).toBe('idle')
  })

  it('orders todos incomplete first and completed last', () => {
    const base: Todo = {
      id: 'a',
      date: '2026-12-25',
      text: 'a',
      done: false,
      source: 'home',
      createdAt: '2026-12-25T01:00:00.000Z',
      doneAt: null,
    }
    const todos: Todo[] = [
      { ...base, id: 'done', done: true, doneAt: '2026-12-25T02:00:00.000Z' },
      { ...base, id: 'late', createdAt: '2026-12-25T03:00:00.000Z' },
      { ...base, id: 'early', createdAt: '2026-12-25T00:00:00.000Z' },
    ]
    expect(sortTodos(todos).map((todo) => todo.id)).toEqual(['early', 'late', 'done'])
  })
})

describe('approval actions', () => {
  it('uses send and discard for drafts and allow and deny otherwise', () => {
    expect(approvalActions('draft')).toEqual({
      draft: true,
      primary: 'send',
      secondary: 'discard',
    })
    expect(approvalActions('plugin')).toEqual({
      draft: false,
      primary: 'allow-once',
      secondary: 'deny',
    })
    expect(approvalActions('run').draft).toBe(false)
  })
})

describe('usage summary', () => {
  const usage = (rows: TokenUsageRow[], buckets?: TokenUsage['buckets']): TokenUsage => ({
    since: '2026-12-25T00:00:00.000Z',
    until: '2026-12-26T00:00:00.000Z',
    rows,
    ...(buckets ? { buckets } : {}),
  })

  it('totals input, output, cache, and cost', () => {
    const totals = usageTotals(usage([row(), row({ bot: 'ui', costUsd: 2.5 })]))
    expect(totals).toEqual({
      input: 200,
      output: 40,
      cache: 140,
      tokens: 240,
      costUsd: 3.5,
    })
    expect(usageMetricValue(totals, 'total')).toBe(240)
    expect(usageMetricValue(totals, 'input')).toBe(200)
    expect(usageMetricValue(totals, 'output')).toBe(40)
  })

  it('aggregates buckets into at most twelve bars', () => {
    const buckets = Array.from({ length: 30 }, (_, index) => ({
      from: `2026-12-${String(index + 1).padStart(2, '0')}T00:00:00.000Z`,
      to: `2026-12-${String(index + 1).padStart(2, '0')}T12:00:00.000Z`,
      input: 10,
      output: 5,
      cacheInput: 4,
      cacheRead: 2,
      cacheWrite: 1,
      costUsd: 1,
    }))
    const series = chartSeries(buckets, 'total')
    expect(series).toHaveLength(10)
    expect(series[0]).toMatchObject({ value: 45, tokens: 45, costUsd: 3 })
    expect(series.at(-1)?.to).toBe(buckets.at(-1)?.to)
  })

  it('splits bots and workers by cost and top sources by selected metric', () => {
    const rows = [
      row({ bot: 'pm', botName: 'Classify PM', input: 100, output: 10, costUsd: 3.1 }),
      row({ bot: 'pm', botName: 'Classify PM', kind: 'routine', input: 50, output: 5, costUsd: 1 }),
      row({ bot: 'ui', botName: 'Classify UI', input: 20, output: 2, costUsd: 1.94 }),
      row({ bot: null, botName: 'Worker A', kind: 'worker', input: 10, output: 1, costUsd: 1.2 }),
      row({ bot: null, botName: 'Worker B', kind: 'worker', input: 5, output: 1, costUsd: 0.8 }),
    ] satisfies TokenUsageRow[]
    const split = botWorkerSplit(rows)
    expect(split.bots.tokens).toBe(187)
    expect(split.bots.costUsd).toBeCloseTo(6.04)
    expect(split.workers.tokens).toBe(17)
    expect(split.workers.costUsd).toBeCloseTo(2)

    const top = topUsageSources(rows, 'input', { worker: 'Worker', unknownBot: 'Unknown' })
    expect(top.map((item) => [item.key, item.label, item.tokens])).toEqual([
      ['pm', 'Classify PM', 150],
      ['ui', 'Classify UI', 20],
      ['__worker__', 'Worker', 15],
    ])
    expect(top[0]?.costUsd).toBeCloseTo(4.1)
    expect(top[2]?.costUsd).toBeCloseTo(2)
  })

  it('treats missing buckets as a missing chart', () => {
    expect(usageBuckets(usage([row()]))).toBeNull()
  })
})

describe('device rows and meters', () => {
  const now = Date.parse('2026-12-25T12:00:30.000Z')
  const capacity: ServerDeviceCapacity = {
    cores: 8,
    load: 4,
    totalMemory: 16 * 1024 ** 3,
    freeMemory: 8 * 1024 ** 3,
    workers: 1,
    reportedAt: '2026-12-25T12:00:00.000Z',
    gpus: [
      {
        name: 'GPU A',
        utilizationPct: 20,
        memoryTotalBytes: 8 * 1024 ** 3,
        memoryUsedBytes: 2 * 1024 ** 3,
      },
      {
        name: 'GPU B',
        utilizationPct: 40,
        memoryTotalBytes: 8 * 1024 ** 3,
        memoryUsedBytes: 4 * 1024 ** 3,
      },
    ],
    storage: { totalBytes: 1000, freeBytes: 250 },
  }

  it('computes CPU, RAM, GPU, and storage percentages', () => {
    const metrics = deviceMetrics(capacity)
    expect(metrics?.cpu.pct).toBe(50)
    expect(metrics?.ram.pct).toBe(50)
    expect(metrics?.gpu).toMatchObject({
      pct: 30,
      usedBytes: 6 * 1024 ** 3,
      totalBytes: 16 * 1024 ** 3,
    })
    expect(metrics?.storage?.pct).toBe(75)
  })

  it('hides the GPU meter when a machine reports no GPU', () => {
    const withoutGpu = { ...capacity, gpus: [] }
    expect(gpuUsage([])).toBeNull()
    expect(deviceMetrics(withoutGpu)?.gpu).toBeNull()
    expect(deviceMetrics({ ...capacity, gpus: undefined })?.gpu).toBeNull()
  })

  it('clamps CPU and treats old reports as stale', () => {
    expect(deviceMetrics({ ...capacity, load: 800 })?.cpu.pct).toBe(100)
    expect(isCapacityFresh(capacity, true, now)).toBe(true)
    expect(isCapacityFresh(capacity, true, now + 90_000)).toBe(false)
    expect(isCapacityFresh(capacity, false, now)).toBe(false)
    expect(isCapacityFresh(null, true, now)).toBe(false)
  })

  it('orders self and online hosts first, then clients', () => {
    const report = { reportedAt: '2026-12-25T12:00:00.000Z' }
    const rows = deviceRows({
      state: 'ready',
      devices: [],
      machines: [
        {
          id: 'client',
          name: 'iPhone',
          merged: false,
          state: 'online',
          version: null,
          self: false,
          app: {
            id: 'app-client',
            kind: 'client',
            lastSeenAt: null,
            state: 'online',
            version: null,
            sshAlias: null,
            capacity: null,
          },
          daemon: null,
        },
        {
          id: 'remote',
          name: 'GPU server',
          merged: false,
          state: 'online',
          version: null,
          self: false,
          app: null,
          daemon: {
            id: 'daemon-remote',
            kind: 'ssh',
            lastSeenAt: null,
            state: 'online',
            version: null,
            sshAlias: null,
            capacity: { ...capacity, ...report },
          },
        },
        {
          id: 'self',
          name: 'Home server',
          merged: true,
          state: 'online',
          version: null,
          self: true,
          app: null,
          daemon: {
            id: 'daemon-self',
            kind: 'primary',
            lastSeenAt: null,
            state: 'online',
            version: null,
            sshAlias: null,
            capacity,
          },
        },
      ],
      main: { reach: null, previous: null, handover: null, move: null },
    })
    expect(rows.map((row) => row.id)).toEqual(['self', 'remote', 'client'])
    expect(rows[2]?.appOnly).toBe(true)
    expect(onlineHostCount(rows)).toBe(2)
    expect(clientNames(rows)).toEqual(['iPhone'])
  })
})
