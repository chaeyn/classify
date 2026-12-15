import { access, lstat, open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import {
  parseGatewaySessionKey,
  parseRunId,
  runName,
  type RunEngine,
  type RunId,
  type RunSummary,
} from './model.js'
import { computeRunState } from './state.js'
import type { Tmux } from './tmux.js'
import { liveWindows, parseTmuxTarget, socketOfSession, targetTmuxArgs, windowArg, windowKey, type TmuxTarget } from './tmux-target.js'
import { readLastLine, screenLastLine } from './tty-log.js'

export interface RunsConfig {
  readonly root: string
  readonly defaultSession: string
}

export interface RunRecord {
  readonly summary: RunSummary
  readonly dir: string
  readonly target: TmuxTarget | null

  readonly ownsWindow: boolean
}

const SMALL_FILE_BYTES = 4096
const RESULT_LINE_MAX_CHARS = 200

async function readHead(path: string): Promise<string | null> {
  let handle
  try {
    handle = await open(path, 'r')
  } catch {
    return null
  }
  try {
    const buffer = Buffer.alloc(SMALL_FILE_BYTES)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    return buffer.subarray(0, bytesRead).toString('utf8')
  } finally {
    await handle.close()
  }
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  )
}

async function mtime(path: string): Promise<number | null> {
  return lstat(path).then(
    (stats) => stats.mtimeMs,
    () => null,
  )
}

function parseTime(raw: string | null): number | null {
  if (raw === null) return null
  const time = Date.parse(raw.trim())
  return Number.isNaN(time) ? null : time
}

function idTime(id: RunId): number | null {
  if (!/^\d{8}-\d{4}-/.test(id)) return null
  const n = (from: number, to: number) => Number(id.slice(from, to))
  return new Date(n(0, 4), n(4, 6) - 1, n(6, 8), n(9, 11), n(11, 13)).getTime()
}

function firstLine(text: string | null): string | null {
  const line = text
    ?.split('\n')
    .map((l) => l.trim())
    .find((l) => l !== '')
  return line ? line.slice(0, RESULT_LINE_MAX_CHARS) : null
}

function metaFields(meta: string | null): Map<string, string> {
  return new Map(
    (meta ?? '').split(/\s+/).flatMap((field) => {
      const at = field.indexOf('=')
      return at > 0 ? [[field.slice(0, at), field.slice(at + 1)] as const] : []
    }),
  )
}

export function parseEngine(meta: string | null): RunEngine | null {
  const fields = metaFields(meta)
  const engine = fields.get('engine')?.toLowerCase()
  if (engine === 'cursor') return 'cursor'
  if (engine?.startsWith('claude') || fields.has('auth_mode') || fields.has('claude_cmd')) {
    return 'claude-code'
  }
  return null
}

export function parseNotifyMeta(meta: string | null): {
  readonly ownerSession: string | null
  readonly notifyComplete: boolean
} {
  const fields = metaFields(meta)
  const ownerSession = parseGatewaySessionKey(fields.get('owner_session') ?? null)
  const notify = fields.get('notify')
  return {
    ownerSession,
    notifyComplete: notify !== '0',
  }
}

export interface RunFiles {
  readonly startedAt: string | null
  readonly endedAt: string | null
  readonly exitCode: string | null
  readonly tmuxTarget: string | null
  readonly meta: string | null
  readonly result: string | null
  readonly resultModifiedAt: number | null
  readonly done: boolean
  readonly stopped: boolean
  readonly reported: boolean
  readonly hasRunScript: boolean
  readonly ttyModifiedAt: number | null
  readonly lastLine: string | null
}

export type RunAlive = (target: TmuxTarget | null) => boolean

export function toRunRecord(
  id: RunId,
  dir: string,
  files: RunFiles,
  defaultSession: string,
  alive: RunAlive,
): RunRecord | null {
  if (files.startedAt === null) return null
  const target = parseTmuxTarget(files.tmuxTarget, id, defaultSession)
  const live = alive(target)
  const exit = files.exitCode?.trim()
  const state = computeRunState({
    stopped: files.stopped,
    ended: files.endedAt !== null || files.done,
    hasResult: files.result !== null,
    exitCode: exit === undefined ? 'absent' : exit === '0' ? 'zero' : 'nonzero',
    windowAlive: live,
  })
  const terminal = state !== 'running' && state !== 'interrupted'
  return {
    dir,
    target,
    ownsWindow: files.hasRunScript,
    summary: {
      id,
      name: runName(id),
      state,
      startedAt: parseTime(files.startedAt) ?? idTime(id) ?? files.ttyModifiedAt ?? 0,
      endedAt: parseTime(files.endedAt) ?? (terminal ? files.resultModifiedAt : null),
      lastActivityAt: files.ttyModifiedAt,
      lastLine: files.lastLine,
      resultFirstLine: firstLine(files.result),
      reported: files.reported,
      live,
      engine: parseEngine(files.meta),
      ...parseNotifyMeta(files.meta),
    },
  }
}

async function readRunFiles(dir: string): Promise<RunFiles> {
  const file = (name: string) => join(dir, name)
  const [startedAt, endedAt, exitCode, tmuxTarget, meta, result, resultModifiedAt] =
    await Promise.all([
      readHead(file('started_at')),
      readHead(file('ended_at')),
      readHead(file('exit_code')),
      readHead(file('tmux_target')),
      readHead(file('meta.txt')),
      readHead(file('result.md')),
      mtime(file('result.md')),
    ])
  const [done, stopped, reported, hasRunScript, ttyModifiedAt, lastLine] = await Promise.all([
    exists(file('.done')),
    exists(file('.stopped')),
    exists(file('.reported')),
    exists(file('run.sh')),
    mtime(file('tty.log')),
    readLastLine(file('tty.log')),
  ])
  return {
    startedAt,
    endedAt,
    exitCode,
    tmuxTarget,
    meta,
    result,
    resultModifiedAt,
    done,
    stopped,
    reported,
    hasRunScript,
    ttyModifiedAt,
    lastLine,
  }
}

async function screenLine(tmux: Tmux, target: TmuxTarget): Promise<string | null> {
  const screen = await tmux(targetTmuxArgs(target, ['capture-pane', '-p', '-J', '-t', windowArg(target)]))
  return screen.ok ? screenLastLine(screen.stdout) : null
}

interface PendingRun {
  readonly id: RunId
  readonly dir: string
  readonly files: RunFiles
  readonly target: TmuxTarget | null
}

async function readPending(config: RunsConfig, id: RunId): Promise<PendingRun> {
  const dir = join(config.root, id)
  const files = await readRunFiles(dir)
  return { id, dir, files, target: parseTmuxTarget(files.tmuxTarget, id, config.defaultSession) }
}

async function windowsForTargets(tmux: Tmux, targets: readonly (TmuxTarget | null)[]): Promise<Map<string | null, Set<string>>> {
  const sockets = new Set<string | null>()
  for (const target of targets) sockets.add(socketOfSession(target?.session ?? ''))
  const entries = await Promise.all(
    [...sockets].map(async (socket) => [socket, await liveWindows(tmux, socket)] as const),
  )
  return new Map(entries)
}

export function byStart(a: RunSummary, b: RunSummary): number {
  return b.startedAt - a.startedAt || b.id.localeCompare(a.id)
}

export async function listRecords(config: RunsConfig, tmux: Tmux): Promise<RunRecord[]> {
  const entries = await readdir(config.root, { withFileTypes: true }).catch(() => [])
  const ids = entries.flatMap((entry) => {
    const id = entry.isDirectory() ? parseRunId(entry.name) : null
    return id ? [id] : []
  })
  const pending = await Promise.all(ids.map((id) => readPending(config, id)))
  const windows = await windowsForTargets(
    tmux,
    pending.map((item) => item.target ?? parseTmuxTarget(null, item.id, config.defaultSession)),
  )
  const alive: RunAlive = (target) =>
    target !== null &&
    windows.get(socketOfSession(target.session))?.has(windowKey(target.session, target.window)) === true
  const records = await Promise.all(
    pending.map(async ({ id, dir, files, target }) => {
      const live = alive(target)
      const screen = live && target !== null && files.result === null ? await screenLine(tmux, target) : null
      return toRunRecord(id, dir, { ...files, lastLine: screen ?? files.lastLine }, config.defaultSession, alive)
    }),
  )
  return records
    .flatMap((record) => (record ? [record] : []))
    .sort((a, b) => byStart(a.summary, b.summary))
}

export async function listRuns(config: RunsConfig, tmux: Tmux): Promise<RunSummary[]> {
  return (await listRecords(config, tmux)).map((record) => record.summary)
}

export async function findRun(
  config: RunsConfig,
  tmux: Tmux,
  id: RunId,
): Promise<RunRecord | null> {
  const isDir = await lstat(join(config.root, id)).then(
    (stats) => stats.isDirectory(),
    () => false,
  )
  if (!isDir) return null
  const pending = await readPending(config, id)
  const target = pending.target
  const windows =
    target === null
      ? new Set<string>()
      : await liveWindows(tmux, socketOfSession(target.session))
  const alive: RunAlive = (target) =>
    target !== null && windows.has(windowKey(target.session, target.window))
  const live = alive(pending.target)
  const screen = live && pending.target !== null && pending.files.result === null ? await screenLine(tmux, pending.target) : null
  return toRunRecord(
    id,
    pending.dir,
    { ...pending.files, lastLine: screen ?? pending.files.lastLine },
    config.defaultSession,
    alive,
  )
}
