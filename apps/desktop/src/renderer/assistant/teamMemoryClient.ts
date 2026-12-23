import { featureMissingText, type TeamMemoryRule } from '@chaeyn/classify-protocol'
import type {
  TeamMemoryApi,
  TeamMemoryChangeResult,
  TeamMemoryResult,
  TeamMemoryView,
} from '../../shared/teamMemory'
import { isFake } from './demoMode'

type FakeVariant = 'empty' | 'eight' | 'full' | 'outdated'

const CAP = 600

const EIGHT_RULES: readonly TeamMemoryRule[] = [
  { text: 'Workers commit once per finished step.', date: '2030-01-02' },
  { text: 'Keep pull request notes to three short paragraphs.', date: '2030-01-03' },
  { text: 'Post a progress note before a task runs longer than ten minutes.', date: '2030-01-04' },
  { text: 'Ask before changing the shared test fixtures.', date: '2030-01-05' },
  { text: 'Draft release notes in plain words.', date: '2030-01-06' },
  { text: 'Leave one review comment per unresolved risk.', date: '2030-01-07' },
  { text: 'Name an owner in every follow-up task.', date: '2030-01-08' },
  { text: 'Report blocked work in the morning summary.', date: '2030-01-09' },
]

const FULL_RULES: readonly TeamMemoryRule[] = Array.from({ length: 26 }, (_, index) => ({
  text: `Team rule ${String(index + 1)}: keep weekly status notes short and name the owner of every blocked task.`,
  date: `2030-01-${String((index % 28) + 1).padStart(2, '0')}`,
}))

function variantOf(value: string | null): FakeVariant {
  return value === 'empty' || value === 'full' || value === 'outdated' ? value : 'eight'
}

function tokensOf(rules: readonly TeamMemoryRule[]): number {
  return rules.reduce((total, rule) => {
    const suffix = rule.date === null ? 0 : ` (as of ${rule.date})`.length
    return total + Math.ceil((rule.text.length + suffix) / 4)
  }, 0)
}

function viewOf(rules: readonly TeamMemoryRule[]): TeamMemoryView {
  return { rules: rules.map((rule) => ({ ...rule })), tokens: tokensOf(rules), cap: CAP }
}

function outdatedResult<T>(): TeamMemoryResult<T> {
  const missing = { side: 'server' as const, feature: 'team.memory.read' }
  return {
    ok: false,
    code: 'outdated',
    error: featureMissingText(missing),
    missing,
  }
}

function createFakeTeamMemory(variant: FakeVariant): TeamMemoryApi {
  if (variant === 'outdated') {
    return {
      read: async () => outdatedResult(),
      change: async () => outdatedResult(),
    }
  }
  const initial = variant === 'empty' ? [] : variant === 'full' ? FULL_RULES : EIGHT_RULES
  const teams = new Map<string, TeamMemoryRule[]>()
  let messages = 0
  const rulesFor = (team: string): TeamMemoryRule[] => {
    const existing = teams.get(team)
    if (existing) return existing
    const created = initial.map((rule) => ({ ...rule }))
    teams.set(team, created)
    return created
  }
  const result = (
    rules: readonly TeamMemoryRule[],
    message = `msg-team-memory-${String(++messages)}`,
  ): TeamMemoryResult<TeamMemoryChangeResult> => ({
    ok: true,
    value: { ...viewOf(rules), message },
  })
  return {
    async read(team) {
      return { ok: true, value: viewOf(rulesFor(team)) }
    },
    async change(team, input) {
      const rules = rulesFor(team)
      switch (input.op) {
        case 'add': {
          if (rules.some((rule) => rule.text === input.text)) {
            return { ok: false, code: 'conflict', error: 'That rule is already in team memory.' }
          }
          const next = [...rules, { text: input.text, date: '2030-01-10' }]
          if (tokensOf(next) > CAP) {
            return {
              ok: false,
              code: 'conflict',
              error: 'Team memory is full. Merge or remove a rule first.',
            }
          }
          teams.set(team, next)
          return result(next)
        }
        case 'edit': {
          const index = rules.findIndex((rule) => rule.text === input.old)
          if (index < 0) return { ok: false, code: 'conflict', error: 'This rule changed since.' }
          const next = rules.map((rule, at) =>
            at === index ? { text: input.text, date: '2030-01-10' as const } : { ...rule },
          )
          if (tokensOf(next) > CAP) {
            return {
              ok: false,
              code: 'conflict',
              error: 'Team memory is full. Merge or remove a rule first.',
            }
          }
          teams.set(team, next)
          return result(next)
        }
        case 'remove': {
          if (!rules.some((rule) => rule.text === input.old)) {
            return { ok: false, code: 'conflict', error: 'This rule changed since.' }
          }
          const next = rules.filter((rule) => rule.text !== input.old)
          teams.set(team, next)
          return result(next)
        }
        case 'clear':
          teams.set(team, [])
          return result([])
        case 'undo':
          return result(rules, input.message)
      }
    },
  }
}

let fake: TeamMemoryApi | null = null
let override: TeamMemoryApi | null = null

export function setTeamMemoryApi(api: TeamMemoryApi | null): void {
  override = api
}

export function getTeamMemoryApi(): TeamMemoryApi | null {
  if (override) return override
  if (typeof window !== 'undefined') {
    const query = new URLSearchParams(window.location.search)
    if (isFake(query.get('fake'))) {
      return (fake ??= createFakeTeamMemory(variantOf(query.get('fakeTeamMemory'))))
    }
  }
  return window.classify?.teamMemory ?? null
}
