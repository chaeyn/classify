import { access, lstat, readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { CleanupItem, CleanupPlan, CleanupSettings } from '../../shared/cleanup'
import { parseRunId } from '../../shared/runs'
import { computeRunState } from '@chaeyn/classify-runner'
import { ageDays, directoryBytes } from './size'
import { refuseAge, refuseRun, refuseWorktree, type GitRunner } from './safety'

const CACHE_NAMES = new Set(['node_modules', '.vite', 'out', 'dist', 'build', '.turbo', 'coverage'])

interface ScanDeps {
  readonly runsRoot: string
  readonly worktreeRoots: readonly string[]
  readonly settings: CleanupSettings
  readonly now?: () => number
  readonly git?: GitRunner
  readonly listTmuxWindows?: (session: string) => Promise<readonly string[]>
  readonly tmuxSession?: string
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  )
}

async function mtimeMs(path: string): Promise<number | null> {
  try {
    return (await lstat(path)).mtimeMs
  } catch {
    return null
  }
}

async function readTrimmed(path: string): Promise<string | null> {
  try {
    return (await readFile(path, 'utf8')).trim()
  } catch {
    return null
  }
}

function itemId(kind: CleanupItem['kind'], path: string): string {
  return `${kind}:${path}`
}

async function scanWorktreeDir(
  path: string,
  detail: string,
  settings: CleanupSettings,
  now: number,
  git: GitRunner | undefined,
  items: CleanupItem[],
): Promise<void> {
  const mtime = await mtimeMs(path)
  if (mtime === null) return
  const age = ageDays(mtime, now)
  const bytes = await directoryBytes(path)
  const ageRefuse = refuseAge(age, settings.maxAgeDays)
  const worktreeRefuse = ageRefuse ?? (await refuseWorktree(path, git))
  items.push({
    id: itemId('worktree', path),
    kind: 'worktree',
    path,
    bytes,
    ageDays: Math.floor(age),
    detail,
    refuse: worktreeRefuse,
  })
  await scanCaches(path, settings, now, items)
}

async function scanCaches(
  root: string,
  settings: CleanupSettings,
  now: number,
  items: CleanupItem[],
): Promise<void> {
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !CACHE_NAMES.has(entry.name)) continue
    const path = join(root, entry.name)
    const mtime = await mtimeMs(path)
    if (mtime === null) continue
    const age = ageDays(mtime, now)
    const bytes = await directoryBytes(path)
    items.push({
      id: itemId('cache', path),
      kind: 'cache',
      path,
      bytes,
      ageDays: Math.floor(age),
      detail: `${entry.name} under ${root}`,
      refuse: refuseAge(age, settings.maxAgeDays),
    })
  }
}

async function scanClaudeWorktrees(
  repoRoot: string,
  settings: CleanupSettings,
  now: number,
  git: GitRunner | undefined,
  items: CleanupItem[],
): Promise<void> {
  const base = join(repoRoot, '.claude', 'worktrees')
  if (!(await exists(base))) return
  let entries
  try {
    entries = await readdir(base, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    await scanWorktreeDir(
      join(base, entry.name),
      `.claude/worktrees/${entry.name}`,
      settings,
      now,
      git,
      items,
    )
  }
}

async function scanRunDirs(
  runsRoot: string,
  settings: CleanupSettings,
  now: number,
  liveWindows: ReadonlySet<string>,
  items: CleanupItem[],
): Promise<void> {
  if (!(await exists(runsRoot))) return
  let entries
  try {
    entries = await readdir(runsRoot, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const id = parseRunId(entry.name)
    if (!id) continue
    const dir = join(runsRoot, entry.name)
    const endedAt = await readTrimmed(join(dir, 'ended_at'))
    const exitCode = await readTrimmed(join(dir, 'exit_code'))
    const result = await readTrimmed(join(dir, 'result.md'))
    const done = await exists(join(dir, '.done'))
    const stopped = await exists(join(dir, '.stopped'))
    const live = liveWindows.has(entry.name)
    const exit = exitCode?.trim()
    const state = computeRunState({
      stopped,
      ended: endedAt !== null || done,
      hasResult: result !== null,
      exitCode: exit === undefined || exit === '' ? 'absent' : exit === '0' ? 'zero' : 'nonzero',
      windowAlive: live,
    })
    const mtime = (await mtimeMs(dir)) ?? now
    const age = ageDays(mtime, now)
    const bytes = await directoryBytes(dir)
    const refuse = refuseRun(state) ?? refuseAge(age, settings.maxAgeDays)
    items.push({
      id: itemId('run-dir', dir),
      kind: 'run-dir',
      path: dir,
      bytes,
      ageDays: Math.floor(age),
      detail: `run ${entry.name} (${state})`,
      refuse,
    })
    if (state !== 'running' && live) {
      items.push({
        id: itemId('tmux-window', entry.name),
        kind: 'tmux-window',
        path: entry.name,
        bytes: 0,
        ageDays: Math.floor(age),
        detail: `finished run window ${entry.name}`,
        refuse: refuseAge(age, settings.maxAgeDays),
      })
    }
    await scanCaches(dir, settings, now, items)
  }
}

export async function scanCleanup(deps: ScanDeps): Promise<CleanupPlan> {
  const now = (deps.now ?? Date.now)()
  const items: CleanupItem[] = []
  const session = deps.tmuxSession ?? 'maru-runs'
  const windows = deps.listTmuxWindows ? await deps.listTmuxWindows(session) : []
  const liveWindows = new Set(windows)

  for (const root of deps.worktreeRoots) {
    await scanClaudeWorktrees(root, deps.settings, now, deps.git, items)
  }

  await scanRunDirs(deps.runsRoot, deps.settings, now, liveWindows, items)

  let reclaimableBytes = 0
  let refusedBytes = 0
  for (const item of items) {
    if (item.refuse) refusedBytes += item.bytes
    else reclaimableBytes += item.bytes
  }
  return { items, reclaimableBytes, refusedBytes, scannedAt: now }
}

export function expandHome(path: string, home = homedir()): string {
  return path.startsWith('~/') ? join(home, path.slice(2)) : path
}
