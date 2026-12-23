import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron'
import {
  CLEANUP_CHANNEL,
  parseCleanupSettings,
  type CleanupApplyResult,
  type CleanupPlan,
  type CleanupSettings,
} from '../../shared/cleanup'
import {
  createTmux,
  expandHome,
  withTmuxSocket,
  type WorkspacesStore,
} from '@chaeyn/classify-runner'
import { applyCleanup } from './apply'
import { scanCleanup } from './scan'
import type { CleanupSettingsStore } from './settings'

interface CleanupIpcDeps {
  readonly ipcMain: Pick<IpcMain, 'handle' | 'removeHandler'>
  readonly cleanupSettings: CleanupSettingsStore
  readonly workspaces: WorkspacesStore
  readonly userData: string
}

let lastPlan: CleanupPlan | null = null

export function registerCleanupIpc({
  window,
  deps,
}: {
  window: Pick<BrowserWindow, 'webContents'>
  deps: CleanupIpcDeps
}): () => void {
  const { ipcMain } = deps
  const contents = window.webContents
  const trusted = (event: IpcMainInvokeEvent) =>
    event.sender === contents && event.senderFrame === contents.mainFrame

  const handled: string[] = []
  function handle(channel: string, fn: (...args: unknown[]) => unknown): void {
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      if (!trusted(event)) throw new Error('Untrusted sender')
      return fn(...args)
    })
    handled.push(channel)
  }

  handle(CLEANUP_CHANNEL.settings, () => deps.cleanupSettings.load())

  handle(CLEANUP_CHANNEL.saveSettings, async (raw): Promise<CleanupSettings> => {
    const parsed = parseCleanupSettings(raw)
    if (typeof parsed === 'string') throw new Error(parsed)
    return deps.cleanupSettings.save(parsed)
  })

  handle(CLEANUP_CHANNEL.scan, async (): Promise<CleanupPlan> => {
    const [cleanup, workspaces] = await Promise.all([
      deps.cleanupSettings.load(),
      deps.workspaces.load(),
    ])
    const local = workspaces.settings.local
    const runsRoot = expandHome(local.root)
    const tmux = createTmux()
    const plan = await scanCleanup({
      runsRoot,
      worktreeRoots: cleanup.worktreeRoots.map((root) => expandHome(root)),
      settings: cleanup,
      tmuxSession: local.session,
      listTmuxWindows: async (session) => {
        const listed = await tmux(
          withTmuxSocket(
            session,
            ['list-windows', '-t', `=${session}`, '-F', '#{window_name}'],
            true,
          ),
        )
        return listed.ok ? listed.stdout.split('\n').filter(Boolean) : []
      },
    })
    lastPlan = plan
    return plan
  })

  handle(CLEANUP_CHANNEL.apply, async (rawToken, rawIds): Promise<CleanupApplyResult> => {
    if (!lastPlan) return { ok: false, reason: 'Run a dry-run scan before confirming.' }
    if (typeof rawToken !== 'number') return { ok: false, reason: 'Invalid confirm token.' }
    if (!Array.isArray(rawIds) || !rawIds.every((id) => typeof id === 'string')) {
      return { ok: false, reason: 'Invalid selection.' }
    }
    const workspaces = await deps.workspaces.load()
    const tmux = createTmux()
    const result = await applyCleanup(lastPlan, rawToken, rawIds, {
      tmuxSession: workspaces.settings.local.session,
      killTmuxWindow: async (session, windowName) => {
        const killed = await tmux(
          withTmuxSocket(session, ['kill-window', '-t', `=${session}:=${windowName}`], true),
        )
        return killed.ok
      },
    })
    if (result.ok) lastPlan = null
    return result
  })

  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    lastPlan = null
    for (const channel of handled) ipcMain.removeHandler(channel)
  }
}

export function startCleanupScheduler(deps: {
  readonly cleanupSettings: CleanupSettingsStore
  readonly workspaces: WorkspacesStore
  readonly onRan?: (plan: CleanupPlan, result: CleanupApplyResult | null) => void
}): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = false

  const tick = async () => {
    if (stopped) return
    const settings = await deps.cleanupSettings.load()
    if (!settings.autoEnabled) {
      timer = setTimeout(() => void tick(), 60 * 60 * 1000)
      return
    }
    const workspaces = await deps.workspaces.load()
    const local = workspaces.settings.local
    const plan = await scanCleanup({
      runsRoot: expandHome(local.root),
      worktreeRoots: settings.worktreeRoots.map((root) => expandHome(root)),
      settings,
      tmuxSession: local.session,
    })
    let result: CleanupApplyResult | null = null
    if (plan.reclaimableBytes >= settings.autoMinBytes) {
      const ids = plan.items.filter((item) => item.refuse === null).map((item) => item.id)
      result = await applyCleanup(plan, plan.scannedAt, ids, {
        tmuxSession: local.session,
      })
    }
    deps.onRan?.(plan, result)
    timer = setTimeout(() => void tick(), settings.autoIntervalHours * 60 * 60 * 1000)
  }

  timer = setTimeout(() => void tick(), 5 * 60 * 1000)
  return () => {
    stopped = true
    if (timer) clearTimeout(timer)
  }
}
