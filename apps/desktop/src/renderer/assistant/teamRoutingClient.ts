import { featureMissingText, type TeamRoutingRule } from '@chaeyn/classify-protocol'
import type {
  TeamRoutingApi,
  TeamRoutingChangeResult,
  TeamRoutingResult,
  TeamRoutingView,
} from '../../shared/teamRoutingAdmin'
import { isFake } from './demoMode'

type FakeVariant = 'empty' | 'eight' | 'full' | 'outdated'

const CAP = 600
const MAX = 20

const EIGHT_RULES: readonly TeamRoutingRule[] = [
  {
    text: 'Posts like "upload a beta" are answered by Classify Release',
    about: 'upload a beta',
    bot: 'classify-release',
    learned: true,
    active: true,
    date: '2030-01-02',
  },
  {
    text: 'Posts like "invoice questions" are answered by Ada',
    about: 'invoice questions',
    bot: 'ada',
    learned: false,
    active: true,
    date: '2030-01-03',
  },
  {
    text: 'Posts like "design critique" are answered by Scout',
    about: 'design critique',
    bot: 'scout',
    learned: true,
    active: true,
    date: '2030-01-04',
  },
  {
    text: 'Posts like "release notes" are answered by Classify Release',
    about: 'release notes',
    bot: 'classify-release',
    learned: true,
    active: true,
    date: '2030-01-05',
  },
  {
    text: 'Posts like "old bot reports" are answered by Retired bot',
    about: 'old bot reports',
    bot: 'retired-bot',
    learned: false,
    active: false,
    date: '2030-01-06',
  },
  {
    text: 'Posts like "weekly status" are answered by Chief',
    about: 'weekly status',
    bot: 'chief',
    learned: true,
    active: true,
    date: '2030-01-07',
  },
  {
    text: 'Posts like "battery tests" are answered by Research',
    about: 'battery tests',
    bot: 'research',
    learned: false,
    active: true,
    date: '2030-01-08',
  },
  {
    text: 'Posts like "security review" are answered by Scout',
    about: 'security review',
    bot: 'scout',
    learned: true,
    active: true,
    date: '2030-01-09',
  },
]

const FULL_RULES: readonly TeamRoutingRule[] = Array.from({ length: 20 }, (_, index) => {
  const about = `weekly status update about blocked tasks and release notes topic ${String(index + 1)}`
  return {
    text: `Posts like "${about}" are answered by Ada`,
    about,
    bot: 'ada',
    learned: index % 2 === 0,
    active: true,
    date: `2030-01-${String((index % 28) + 1).padStart(2, '0')}`,
  }
})

function variantOf(value: string | null): FakeVariant {
  return value === 'empty' || value === 'full' || value === 'outdated' ? value : 'eight'
}

function tokensOf(rules: readonly TeamRoutingRule[]): number {
  return rules.reduce((total, rule) => {
    const core = `Posts like "${rule.about ?? ''}" are answered by ${rule.bot ?? ''}`
    return total + Math.ceil(core.length / 4)
  }, 0)
}

function viewOf(rules: readonly TeamRoutingRule[]): TeamRoutingView {
  return {
    rules: rules.map((rule) => ({ ...rule })),
    tokens: tokensOf(rules),
    cap: CAP,
    max: MAX,
  }
}

function outdatedResult<T>(): TeamRoutingResult<T> {
  const missing = { side: 'server' as const, feature: 'team.routing.read' }
  return {
    ok: false,
    code: 'outdated',
    error: featureMissingText(missing),
    missing,
  }
}

function createFakeTeamRouting(variant: FakeVariant): TeamRoutingApi {
  if (variant === 'outdated') {
    return {
      read: async () => outdatedResult(),
      change: async () => outdatedResult(),
    }
  }
  const initial = variant === 'empty' ? [] : variant === 'full' ? FULL_RULES : EIGHT_RULES
  const teams = new Map<string, TeamRoutingRule[]>()
  let messages = 0
  const rulesFor = (team: string): TeamRoutingRule[] => {
    const existing = teams.get(team)
    if (existing) return existing
    const created = initial.map((rule) => ({ ...rule }))
    teams.set(team, created)
    return created
  }
  const result = (
    rules: readonly TeamRoutingRule[],
    message = `msg-team-routing-${String(++messages)}`,
  ): TeamRoutingResult<TeamRoutingChangeResult> => ({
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

let fake: TeamRoutingApi | null = null
let override: TeamRoutingApi | null = null

export function setTeamRoutingApi(api: TeamRoutingApi | null): void {
  override = api
}

export function getTeamRoutingApi(): TeamRoutingApi | null {
  if (override) return override
  if (typeof window !== 'undefined') {
    const query = new URLSearchParams(window.location.search)
    if (isFake(query.get('fake'))) {
      return (fake ??= createFakeTeamRouting(variantOf(query.get('fakeTeamRouting'))))
    }
  }
  return window.classify?.teamRouting ?? null
}
