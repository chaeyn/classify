import type { HandoffRoute, RoutePart } from '@chaeyn/classify-protocol'
import type { HandoffApi, HandoffResult } from '../../shared/handoff'
import { isFake } from './demoMode'

function part(bot: string, name: string, topic: string, reason: string): RoutePart {
  return { bot, name, topic, reason, state: 'offered' }
}

export type FakeHandoffKind = 'one' | 'two' | 'auto' | 'counting' | 'keep'

export const FAKE_HANDOFF_ROUTES: Record<FakeHandoffKind, HandoffRoute> = {
  one: {
    message: 'fake-handoff-one',
    mode: 'ask',
    parts: [part('study', 'Study', 'essay outline', 'school work belongs to Study')],
  },
  two: {
    message: 'fake-handoff-two',
    mode: 'ask',
    parts: [
      part('research', 'Research', 'sleep papers', 'finding papers is Research’s job'),
      part('writing', 'Writing', 'blog draft', 'blog posts belong to Writing'),
    ],
  },
  counting: {
    message: 'fake-handoff-counting',
    mode: 'ask',
    parts: [part('study', 'Study', 'essay outline', 'school work belongs to Study')],
    recommendation: 'hand',
    seconds: 30,
    expiresAt: '2099-01-01T00:00:00.000Z',
  },
  keep: {
    message: 'fake-handoff-keep',
    mode: 'ask',
    parts: [part('study', 'Study', 'quick question', 'could be school work')],
    recommendation: 'keep',
    seconds: 30,
    expiresAt: '2099-01-01T00:00:00.000Z',
  },
  auto: {
    message: 'fake-handoff-auto',
    mode: 'auto',
    parts: [
      {
        ...part('study', 'Study', 'physics feedback', 'school work belongs to Study'),
        state: 'handed',
        conversation: 'fake-study-main',
      },
    ],
  },
}

function createFakeHandoffApi(
  seed: readonly HandoffRoute[] = Object.values(FAKE_HANDOFF_ROUTES),
): HandoffApi {
  const routes = new Map(seed.map((route) => [route.message, route]))
  const change = (
    message: string,
    next: (part: RoutePart) => RoutePart,
  ): Promise<HandoffResult<HandoffRoute>> => {
    const route = routes.get(message)
    if (!route) return Promise.resolve({ ok: false, code: 'failed', error: 'no such hand-off' })
    const updated = { ...route, parts: route.parts.map(next) }
    routes.set(message, updated)
    return Promise.resolve({ ok: true, value: updated })
  }
  return {
    answer: (message, choice) =>
      change(message, (part) =>
        part.state !== 'offered'
          ? part
          : choice === 'hand'
            ? { ...part, state: 'handed', conversation: `fake-${part.bot}-main` }
            : { ...part, state: 'kept' },
      ),
    undo: (message, bot) =>
      change(message, (part) =>
        part.bot === bot && part.state === 'handed' ? { ...part, state: 'undone' } : part,
      ),
    hold: (message, hold) => {
      const route = routes.get(message)
      if (!route) return Promise.resolve({ ok: false, code: 'failed', error: 'no such hand-off' })
      if (route.seconds === undefined) return Promise.resolve({ ok: true, value: route })
      const { expiresAt: _expiresAt, ...rest } = route
      const updated = hold
        ? rest
        : { ...rest, expiresAt: new Date(Date.now() + route.seconds * 1000).toISOString() }
      routes.set(message, updated)
      return Promise.resolve({ ok: true, value: updated })
    },
    setCountdown: (_bot, on) => Promise.resolve({ ok: true, value: on }),
    setMode: (_bot, mode) => Promise.resolve({ ok: true, value: mode }),
  }
}

let fake: HandoffApi | null = null
let override: HandoffApi | null = null

function fakeMode(): boolean {
  return (
    typeof window !== 'undefined' && isFake(new URLSearchParams(window.location.search).get('fake'))
  )
}

export function setHandoffApi(api: HandoffApi | null): void {
  override = api
}

export function getHandoffApi(): HandoffApi | null {
  if (override) return override
  if (fakeMode()) return (fake ??= createFakeHandoffApi())
  return window.classify?.handoff ?? null
}
