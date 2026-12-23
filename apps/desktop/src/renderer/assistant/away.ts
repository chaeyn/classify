import { CATCH_UP_AWAY_MINUTES } from '@chaeyn/classify-protocol'

const MINUTE = 60_000
const AWAY_MS = CATCH_UP_AWAY_MINUTES * MINUTE
const SAVE_EVERY_MS = 30_000
const STORE_KEY = 'maru.lastActiveAt'
const ACTIVITY = ['keydown', 'pointerdown', 'pointermove', 'wheel', 'focus'] as const

type AwayClock = {
  active(): void
  awayMinutes(): number
  onReturn(listener: (minutes: number) => void): () => void
}

export function createAwayClock({
  now,
  load,
  save,
}: {
  now(): number
  load(): number | null
  save(at: number): void
}): AwayClock {
  let last = load()
  let savedAt = Number.NEGATIVE_INFINITY
  let away: { minutes: number; at: number } | null = null
  const listeners = new Set<(minutes: number) => void>()
  return {
    active() {
      const at = now()
      let returned: number | null = null
      if (last !== null && at - last >= AWAY_MS) {
        const minutes = Math.floor((at - last) / MINUTE)
        away = { minutes, at }
        returned = minutes
      }
      last = at
      if (at - savedAt >= SAVE_EVERY_MS) {
        savedAt = at
        save(at)
      }
      if (returned !== null) for (const listener of [...listeners]) listener(returned)
    },
    awayMinutes() {
      return away !== null && now() - away.at < AWAY_MS ? away.minutes : 0
    },
    onReturn(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

let shared: AwayClock | null = null

export function awayClock(): AwayClock {
  if (shared) return shared
  const clock = createAwayClock({
    now: () => Date.now(),
    load: () => {
      try {
        const value = Number(window.localStorage.getItem(STORE_KEY))
        return Number.isFinite(value) && value > 0 ? value : null
      } catch {
        return null
      }
    },
    save: (at) => {
      try {
        window.localStorage.setItem(STORE_KEY, String(at))
      } catch {
        return
      }
    },
  })
  clock.active()
  for (const type of ACTIVITY)
    window.addEventListener(
      type,
      () => {
        if (type === 'focus' || document.hasFocus()) clock.active()
      },
      { passive: true },
    )
  shared = clock
  return clock
}
