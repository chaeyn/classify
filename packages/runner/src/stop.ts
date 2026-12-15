import { sessionKey, type StopResult } from './model.js'
import type { RunsAudit } from './audit.js'
import type { RunRecord } from './discovery.js'
import type { RunsSource } from './source.js'
import { isWindowAlive, targetTmuxArgs, windowArg } from './tmux-target.js'

export const STOP_GRACE_MS = 5000

interface StopDeps {
  readonly audit: RunsAudit
  readonly graceMs?: number
}

export function createStopper({ audit, graceMs = STOP_GRACE_MS }: StopDeps) {
  const inFlight = new Map<string, Promise<StopResult>>()

  async function stop(source: RunsSource, run: RunRecord): Promise<StopResult> {
    const { target, summary } = run
    if (!target || !summary.live || (summary.state !== 'running' && summary.state !== 'stopped')) {
      return { ok: false, reason: 'This run is not running.' }
    }
    await source.markStopped(run)

    const close = source.closeWindowAfterStop || run.ownsWindow
    const key = sessionKey({ kind: 'run', location: source.location.id, id: summary.id })
    void audit({ action: 'stop', key, detail: { graceMs: close ? graceMs : 0 } })

    await source.tmux(targetTmuxArgs(target, ['send-keys', '-t', windowArg(target), 'C-c']))
    if (!close) return { ok: true }
    await new Promise((resolve) => setTimeout(resolve, graceMs))
    if (await isWindowAlive(source.tmux, target)) {
      await source.tmux(targetTmuxArgs(target, ['kill-window', '-t', windowArg(target)]))
    }
    return { ok: true }
  }

  return (source: RunsSource, run: RunRecord): Promise<StopResult> => {
    const id = sessionKey({ kind: 'run', location: source.location.id, id: run.summary.id })
    const pending = inFlight.get(id)
    if (pending) return pending
    const attempt = stop(source, run).finally(() => inFlight.delete(id))
    inFlight.set(id, attempt)
    return attempt
  }
}
