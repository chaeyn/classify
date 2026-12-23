import { execFile } from 'node:child_process'
import { rm } from 'node:fs/promises'
import { promisify } from 'node:util'
import type { CleanupApplyResult, CleanupItem, CleanupPlan } from '../../shared/cleanup'
import { withTmuxSocket } from '@chaeyn/classify-runner'

const execFileAsync = promisify(execFile)

interface ApplyDeps {
  readonly killTmuxWindow?: (session: string, window: string) => Promise<boolean>
  readonly tmuxSession?: string
}

export async function applyCleanup(
  plan: CleanupPlan,
  confirmToken: number,
  ids: readonly string[],
  deps: ApplyDeps = {},
): Promise<CleanupApplyResult> {
  if (confirmToken !== plan.scannedAt) {
    return { ok: false, reason: 'Scan is stale. Run a fresh dry-run, then confirm again.' }
  }
  const selected = new Set(ids)
  const targets = plan.items.filter((item) => selected.has(item.id))
  if (targets.length === 0) return { ok: false, reason: 'Nothing selected to remove.' }
  if (targets.some((item) => item.refuse !== null)) {
    return { ok: false, reason: 'Refused items cannot be deleted. Deselect them and try again.' }
  }

  const removed: string[] = []
  let bytes = 0
  const session = deps.tmuxSession ?? 'maru-runs'
  for (const item of targets) {
    const ok = await removeItem(item, session, deps.killTmuxWindow)
    if (ok) {
      removed.push(item.path)
      bytes += item.bytes
    }
  }
  return { ok: true, removed, bytes }
}

async function removeItem(
  item: CleanupItem,
  session: string,
  killTmuxWindow: ApplyDeps['killTmuxWindow'],
): Promise<boolean> {
  if (item.kind === 'tmux-window') {
    if (!killTmuxWindow) {
      try {
        await execFileAsync('tmux', [
          ...withTmuxSocket(session, ['kill-window', '-t', `=${session}:=${item.path}`], true),
        ])
        return true
      } catch {
        return false
      }
    }
    return killTmuxWindow(session, item.path)
  }
  try {
    await rm(item.path, { recursive: true, force: true })
    return true
  } catch {
    return false
  }
}
