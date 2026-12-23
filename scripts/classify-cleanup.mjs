#!/usr/bin/env node
import { execFile } from 'node:child_process'
import { access, lstat, readdir, readFile, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const DEFAULTS = { maxAgeDays: 14 }
const CACHE_NAMES = new Set([
  'node_modules',
  '.vite',
  'out',
  'dist',
  'build',
  '.turbo',
  'coverage',
])
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

function argValue(argv, name) {
  const at = argv.indexOf(name)
  return at >= 0 ? argv[at + 1] : undefined
}

function expandHome(path) {
  return path.startsWith('~/') ? join(homedir(), path.slice(2)) : path
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`
}

async function exists(path) {
  return access(path).then(
    () => true,
    () => false,
  )
}

async function directoryBytes(root) {
  let total = 0
  const stack = [root]
  while (stack.length > 0) {
    const current = stack.pop()
    let entries
    try {
      entries = await readdir(current, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const path = join(current, entry.name)
      try {
        if (entry.isDirectory() && !entry.isSymbolicLink()) stack.push(path)
        else {
          const stats = await lstat(path)
          total += stats.size
        }
      } catch {}
    }
  }
  return total
}

async function git(args, cwd) {
  try {
    const { stdout } = await execFileAsync('git', args, {
      cwd,
      encoding: 'utf8',
      maxBuffer: 2 * 1024 * 1024,
    })
    return { ok: true, stdout }
  } catch (error) {
    return { ok: false, stdout: error.stdout ?? error.stderr ?? '' }
  }
}

async function refuseWorktree(path) {
  const status = await git(['status', '--porcelain'], path)
  if (!status.ok) return 'protected'
  if (status.stdout.trim() !== '') return 'dirty-worktree'
  const upstream = await git(['rev-parse', '--abbrev-ref', '@{u}'], path)
  if (!upstream.ok || upstream.stdout.trim() === '') return 'no-upstream'
  const unpushed = await git(['rev-list', '--count', '@{u}..HEAD'], path)
  if (!unpushed.ok) return 'protected'
  const count = Number(unpushed.stdout.trim())
  if (!Number.isFinite(count) || count > 0) return 'unpushed-commits'
  return null
}

function refuseRun(state) {
  return state === 'running' ? 'running-run' : null
}

function computeRunState({ stopped, ended, hasResult, exitCode, windowAlive }) {
  if (stopped) return 'stopped'
  if (ended || hasResult) return hasResult && exitCode !== 'nonzero' ? 'succeeded' : 'failed'
  return windowAlive ? 'running' : 'interrupted'
}

async function readTrimmed(path) {
  try {
    return (await readFile(path, 'utf8')).trim()
  } catch {
    return null
  }
}

async function mtimeMs(path) {
  try {
    return (await lstat(path)).mtimeMs
  } catch {
    return null
  }
}

function ageDays(mtime, now) {
  return Math.max(0, (now - mtime) / (24 * 60 * 60 * 1000))
}

async function main(argv) {
  const apply = argv.includes('--apply')
  const maxAgeDays = Number(argValue(argv, '--max-age-days') ?? DEFAULTS.maxAgeDays)
  const runsRoot = expandHome(argValue(argv, '--runs-root') ?? join(homedir(), '.maru', 'runs'))
  const repos = []
  for (let i = 0; i < argv.length; i++) {
    const next = argv[i + 1]
    if (argv[i] === '--repo' && next) {
      repos.push(expandHome(next))
      i += 1
    }
  }
  const now = Date.now()
  const items = []

  for (const repo of repos) {
    const base = join(repo, '.claude', 'worktrees')
    if (!(await exists(base))) continue
    for (const entry of await readdir(base, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const path = join(base, entry.name)
      const mtime = await mtimeMs(path)
      if (mtime === null) continue
      const age = ageDays(mtime, now)
      const bytes = await directoryBytes(path)
      const refuse =
        age < maxAgeDays ? 'too-new' : await refuseWorktree(path)
      items.push({
        id: `worktree:${path}`,
        kind: 'worktree',
        path,
        bytes,
        refuse,
        detail: `.claude/worktrees/${entry.name}`,
      })
    }
  }

  if (await exists(runsRoot)) {
    let windows = []
    try {
      const listed = await execFileAsync(
        'tmux',
        ['list-windows', '-t', '=maru-runs', '-F', '#{window_name}'],
        { encoding: 'utf8' },
      )
      windows = listed.stdout.split('\n').filter(Boolean)
    } catch {
      windows = []
    }
    const live = new Set(windows)
    for (const entry of await readdir(runsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || !RUN_ID.test(entry.name)) continue
      const dir = join(runsRoot, entry.name)
      const endedAt = await readTrimmed(join(dir, 'ended_at'))
      const exitCode = await readTrimmed(join(dir, 'exit_code'))
      const result = await readTrimmed(join(dir, 'result.md'))
      const done = await exists(join(dir, '.done'))
      const stopped = await exists(join(dir, '.stopped'))
      const windowAlive = live.has(entry.name)
      const exit = exitCode?.trim()
      const state = computeRunState({
        stopped,
        ended: endedAt !== null || done,
        hasResult: result !== null,
        exitCode: !exit ? 'absent' : exit === '0' ? 'zero' : 'nonzero',
        windowAlive,
      })
      const mtime = (await mtimeMs(dir)) ?? now
      const age = ageDays(mtime, now)
      const bytes = await directoryBytes(dir)
      const refuse = refuseRun(state) ?? (age < maxAgeDays ? 'too-new' : null)
      items.push({
        id: `run-dir:${dir}`,
        kind: 'run-dir',
        path: dir,
        bytes,
        refuse,
        detail: `run ${entry.name} (${state})`,
      })
      for (const name of CACHE_NAMES) {
        const cache = join(dir, name)
        if (!(await exists(cache))) continue
        const cacheMtime = await mtimeMs(cache)
        if (cacheMtime === null) continue
        const cacheAge = ageDays(cacheMtime, now)
        items.push({
          id: `cache:${cache}`,
          kind: 'cache',
          path: cache,
          bytes: await directoryBytes(cache),
          refuse: cacheAge < maxAgeDays ? 'too-new' : null,
          detail: `${name} under ${dir}`,
        })
      }
    }
  }

  let reclaimable = 0
  let refused = 0
  for (const item of items) {
    if (item.refuse) refused += item.bytes
    else reclaimable += item.bytes
  }

  process.stdout.write(
    `Scanned ${items.length} item(s). Reclaimable ${formatBytes(reclaimable)}; refused ${formatBytes(refused)}.\n`,
  )
  for (const item of items) {
    const flag = item.refuse ? `REFUSE(${item.refuse})` : 'ok'
    process.stdout.write(
      `  [${flag}] ${item.kind} ${item.path}  ${formatBytes(item.bytes)}  ${item.detail}\n`,
    )
  }

  if (!apply) {
    process.stdout.write('Dry-run only. Pass --apply to delete items marked ok.\n')
    return 0
  }

  const targets = items.filter((item) => item.refuse === null)
  if (targets.some((item) => item.refuse !== null)) {
    process.stderr.write('Refused items cannot be deleted.\n')
    return 1
  }
  let removed = 0
  let bytes = 0
  for (const item of targets) {
    try {
      await rm(item.path, { recursive: true, force: true })
      removed += 1
      bytes += item.bytes
    } catch {}
  }
  process.stdout.write(`Removed ${removed} item(s), ${formatBytes(bytes)}.\n`)
  return 0
}

process.exit(await main(process.argv.slice(2)))
