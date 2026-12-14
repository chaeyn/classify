import { desktopActive } from './notices'

const DESKTOP_HEARTBEAT_MS = 30_000

type DesktopActivity = {
  poke(): void
  stop(): void
}

export function startDesktopActivity(deps: {
  idleSeconds(): number
  timeoutMinutes(): number
  connected(): boolean
  send(active: boolean): void
  intervalMs?: number
}): DesktopActivity {
  let last: boolean | null = null
  const tick = () => {
    if (!deps.connected()) {
      last = null
      return
    }
    const active = desktopActive(deps.idleSeconds(), deps.timeoutMinutes())
    if (active || last !== active) deps.send(active)
    last = active
  }
  const timer = setInterval(tick, deps.intervalMs ?? DESKTOP_HEARTBEAT_MS)
  timer.unref?.()
  tick()
  return {
    poke: tick,
    stop: () => {
      clearInterval(timer)
      if (!deps.connected()) return
      if (last !== false) deps.send(false)
      last = false
    },
  }
}
