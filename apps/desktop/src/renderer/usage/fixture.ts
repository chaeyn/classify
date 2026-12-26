import type { UsageListView } from '../../shared/usage'
import { isFake } from '../assistant/demoMode'

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

function iso(now: number, offset: number): string {
  return new Date(now + offset).toISOString()
}

export type UsageLoad =
  | { readonly ok: true; readonly list: UsageListView }
  | { readonly ok: false; readonly reason: string }

export function previewUsage(now: number): UsageListView {
  const checkedAt = new Date(now).toISOString()
  const soon = iso(now, 3 * HOUR + 22 * 60 * 1000)
  const week = iso(now, 6 * DAY + 19 * HOUR)
  const agent = { device: 'This device', checkedAt }
  return {
    checkedAt,
    agents: [
      {
        ...agent,
        agent: 'claude',
        plan: 'Team',
        unknown: null,
        limits: [
          { name: 'All models', usedPercent: 42, resetsAt: soon, window: 300 },
          { name: 'All models', usedPercent: 18, resetsAt: week, window: 10_080 },
          { name: 'Fable', usedPercent: 96, resetsAt: week, window: 10_080 },
        ],
      },
      {
        ...agent,
        agent: 'codex',
        plan: null,
        unknown: 'Not installed',
        limits: [],
      },
      {
        ...agent,
        agent: 'grok',
        plan: null,
        unknown: null,
        limits: [{ name: 'Grok', usedPercent: 17, resetsAt: week, window: 10_080 }],
      },
      {
        ...agent,
        agent: 'antigravity',
        plan: null,
        unknown: null,
        limits: [
          { name: 'Gemini', usedPercent: 13, resetsAt: week, window: 10_080 },
          { name: 'Gemini', usedPercent: 40, resetsAt: soon, window: 300 },
          { name: 'Claude and GPT', usedPercent: 22, resetsAt: week, window: 10_080 },
          { name: 'Claude and GPT', usedPercent: 8, resetsAt: soon, window: 300 },
        ],
      },
    ],
  }
}

export function unknownPreview(now: number): UsageListView {
  const base = previewUsage(now)
  return {
    ...base,
    agents: base.agents.map((agent) =>
      agent.agent === 'grok'
        ? { ...agent, limits: [], unknown: 'Grok Build reports no usage' }
        : agent,
    ),
  }
}

export function seatsPreview(now: number): UsageListView {
  const base = previewUsage(now)
  const checkedAt = base.checkedAt
  const soon = iso(now, 1 * HOUR + 5 * 60 * 1000)
  const week = iso(now, 4 * DAY + 2 * HOUR)
  const claude: UsageListView['agents'] = [
    {
      agent: 'claude',
      device: 'Home server',
      devices: ['Home server', 'GPU box', 'Mac'],
      name: 'home@example.com',
      account: 'home@example.com',
      plan: 'Max',
      unknown: null,
      checkedAt,
      limits: [
        { name: 'All models', usedPercent: 42, resetsAt: soon, window: 300 },
        { name: 'All models', usedPercent: 18, resetsAt: week, window: 10_080 },
      ],
    },
    {
      agent: 'claude',
      device: 'Home server',
      name: 'Claude 2',
      account: 'lab@example.com',
      plan: 'Team',
      refreshing: true,
      unknown: null,
      checkedAt,
      limits: [
        { name: 'All models', usedPercent: 91, resetsAt: soon, window: 300 },
        { name: 'All models', usedPercent: 64, resetsAt: week, window: 10_080 },
      ],
    },
    {
      agent: 'claude',
      device: 'Home server',
      name: 'me@example.com',
      account: 'me@example.com',
      plan: 'Pro',
      unknown: null,
      checkedAt,
      limits: [
        { name: 'All models', usedPercent: 7, resetsAt: soon, window: 300 },
        { name: 'All models', usedPercent: 30, resetsAt: week, window: 10_080 },
      ],
    },
    {
      agent: 'claude',
      device: 'Mac',
      account: 'guest@example.com',
      unlisted: true,
      plan: 'Pro',
      offline: true,
      unknown: null,
      checkedAt: iso(now, -2 * HOUR),
      limits: [{ name: 'All models', usedPercent: 12, resetsAt: soon, window: 300 }],
    },
  ]
  const codex: UsageListView['agents'][number] = {
    agent: 'codex',
    device: 'Home server',
    devices: ['Home server', 'Mac'],
    account: 'home@example.com',
    plan: 'Pro',
    unknown: null,
    checkedAt,
    limits: [
      { name: 'Codex', usedPercent: 23, resetsAt: soon, window: 300 },
      { name: 'Codex', usedPercent: 51, resetsAt: week, window: 10_080 },
    ],
  }
  const rest = base.agents.filter(
    (agent) => agent.agent !== 'claude' && agent.agent !== 'codex' && agent.agent !== 'antigravity',
  )
  const antigravity: UsageListView['agents'] = [
    {
      agent: 'antigravity',
      device: 'This Mac',
      name: 'Antigravity',
      account: 'first@example.com',
      plan: null,
      unknown: null,
      checkedAt,
      limits: [
        { name: 'Gemini', usedPercent: 25, resetsAt: soon, window: 300 },
        { name: 'Gemini', usedPercent: 10, resetsAt: week, window: 10_080 },
      ],
    },
    {
      agent: 'antigravity',
      device: 'This Mac',
      name: 'Antigravity 2',
      account: 'second@example.com',
      plan: null,
      unknown: null,
      checkedAt,
      limits: [
        { name: 'Gemini', usedPercent: 62, resetsAt: soon, window: 300 },
        { name: 'Gemini', usedPercent: 41, resetsAt: week, window: 10_080 },
      ],
    },
  ]
  return { ...base, agents: [...claude, codex, ...antigravity, ...rest] }
}

export function readFakeUsage(search: string, now: number): UsageLoad | null {
  const params = new URLSearchParams(search)
  if (!isFake(params.get('fake'))) return null
  const kind = params.get('fakeUsage')
  if (kind === 'error') {
    return { ok: false, reason: "Couldn't read Grok usage: the CLI exited" }
  }
  if (kind === 'seats') return { ok: true, list: seatsPreview(now) }
  const list = kind === 'unknown' ? unknownPreview(now) : previewUsage(now)
  return { ok: true, list }
}
