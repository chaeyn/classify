import { describe, expect, it } from 'vitest'
import { createAwayClock } from './away'

const MINUTE = 60_000

function clock(stored: number | null = null) {
  let now = Date.parse('2026-03-10T09:00:00.000Z')
  let saved = stored
  const away = createAwayClock({
    now: () => now,
    load: () => saved,
    save: (at) => {
      saved = at
    },
  })
  return {
    away,
    advance(ms: number) {
      now += ms
    },
    saved: () => saved,
    now: () => now,
  }
}

describe('away clock', () => {
  it('reports no time away before the person has been gone an hour', () => {
    const { away, advance } = clock()
    away.active()
    advance(59 * MINUTE)
    away.active()
    expect(away.awayMinutes()).toBe(0)
  })

  it('reports the length of the gap when the person comes back after an hour', () => {
    const { away, advance } = clock()
    away.active()
    advance(95 * MINUTE)
    away.active()
    expect(away.awayMinutes()).toBe(95)
    advance(10 * MINUTE)
    away.active()
    expect(away.awayMinutes()).toBe(95)
  })

  it('forgets the return an hour after the person came back', () => {
    const { away, advance } = clock()
    away.active()
    advance(95 * MINUTE)
    away.active()
    for (let step = 0; step < 6; step += 1) {
      advance(10 * MINUTE)
      away.active()
    }
    expect(away.awayMinutes()).toBe(0)
  })

  it('counts the time the app was closed from the last saved activity', () => {
    const start = Date.parse('2026-03-10T09:00:00.000Z')
    const { away } = clock(start - 3 * 60 * MINUTE)
    away.active()
    expect(away.awayMinutes()).toBe(180)
  })

  it('signals a return with the away minutes when the person comes back after an hour', () => {
    const { away, advance } = clock()
    const returns: number[] = []
    let inside = 0
    away.onReturn((minutes) => {
      returns.push(minutes)
      inside = away.awayMinutes()
    })
    away.active()
    advance(95 * MINUTE)
    away.active()
    advance(5 * MINUTE)
    away.active()
    expect(returns).toEqual([95])
    expect(inside).toBe(95)
  })

  it('saves the activity at most every 30 seconds', () => {
    const { away, advance, saved, now } = clock()
    away.active()
    const first = saved()
    expect(first).toBe(now())
    advance(10_000)
    away.active()
    expect(saved()).toBe(first)
    advance(25_000)
    away.active()
    expect(saved()).toBe(now())
  })
})
