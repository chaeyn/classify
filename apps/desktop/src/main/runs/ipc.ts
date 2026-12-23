import type {
  BrowserWindow,
  Clipboard,
  IpcMain,
  IpcMainEvent,
  IpcMainInvokeEvent,
  WebContents,
} from 'electron'
import { randomBytes } from 'node:crypto'
import { homedir, hostname } from 'node:os'
import { broadcastToWindows } from '../broadcast'
import {
  INPUT_MAX_BYTES,
  isSshHost,
  LOCAL_LOCATION,
  RUNS_CHANNEL,
  SCROLL_MAX_LINES,
  TERMINAL_SESSION,
  TERMINAL_SIZE,
  parseAbsolutePath,
  parseLocationId,
  parseSessionKey,
  parseWorkspacesSettings,
  sessionKey,
  sshLocation,
  type AttachResult,
  type LocatedRun,
  type LocationCapabilities,
  type LocationId,
  type LocationListing,
  type OpenTerminalInput,
  type OpenTerminalResult,
  type PlaceSettings,
  type RunControl,
  type RunSummary,
  type RunsListing,
  type SaveSettingsResult,
  type SessionKey,
  type SessionRef,
  type StopResult,
  type TerminalSummary,
  type WorkspacesSettings,
  type WorkspacesSettingsView,
} from '../../shared/runs'
import {
  byStart,
  createAttachments,
  createPlainTerminals,
  createStopper,
  expandHome,
  listTerminals,
  localLoginShell,
  newTerminalId,
  openTerminalScript,
  openTerminalTmux,
  parseOpenTerminal,
  probe,
  ptyEnv,
  RunsSourceError,
  shellJoin,
  terminalKey,
  watchRunsRoot,
  withTmuxSocket,
  type RunSink,
  type RunsAudit,
  type RunsSource,
  type SpawnPty,
  type StoredWorkspaces,
  type TerminalsRead,
  type TermSize,
  type WorkspacesStore,
} from '@chaeyn/classify-runner'
import type { MainLog } from '../log'
import type { RemoteShell } from '../../shared/remote-shell'
import { PASTE_MAX_BYTES } from '../../shared/media-upload'
import {
  overLimitReason,
  TERMINAL_DROP_MAX_FILES,
  type TerminalDropFile,
  type TerminalDropInput,
  type TerminalDropTarget,
} from '../../shared/terminal-drop'
import { placeTerminalDrop, type DropExecResult } from './terminalDrop'
import { createTmuxVersionCache } from './tmuxVersion'
import {
  createForegroundReader,
  createRemoteShellWatch,
  probeTmuxPane,
  type ReadForeground,
} from './remote-shell'

const COPY_MAX_CHARS = 1024 * 1024
const NEW_TERMINAL_SIZE: TermSize = { cols: 80, rows: 24 }

export interface RunsIpcDeps {
  readonly ipcMain: Pick<IpcMain, 'handle' | 'on' | 'removeHandler' | 'removeListener'>
  readonly clipboard: Pick<Clipboard, 'writeText' | 'readText'>
  readonly home?: string
  readonly toPng?: (bytes: Uint8Array) => Uint8Array | null
  readonly uploadExec?: (
    host: string,
  ) => (command: string, stdin?: string) => Promise<DropExecResult>
  readonly settings: WorkspacesStore
  readonly createSources: (settings: WorkspacesSettings) => RunsSource[]
  readonly spawnPty: SpawnPty
  readonly audit: RunsAudit
  readonly env: NodeJS.ProcessEnv
  readonly pid: number
  readonly ready?: Promise<unknown>
  readonly stopGraceMs?: number
  readonly log?: Pick<MainLog, 'warn' | 'info'>
  readonly readForeground?: ReadForeground
  readonly hostname?: string
  readonly remoteProbeDelayMs?: number
}

const SLOW_LIST_MS = 3000
const JUST_OPENED_MS = 60_000
const RAW_LOG_LINES = 3
const RAW_LOG_CHARS = 200

function localeOf(env: NodeJS.ProcessEnv): string {
  return ['LC_ALL', 'LC_CTYPE', 'LANG'].map((name) => `${name}=${env[name] ?? 'unset'}`).join(' ')
}

function rawLines(stdout: string): string {
  return stdout
    .split('\n')
    .filter((line) => line !== '')
    .slice(0, RAW_LOG_LINES)
    .map((line) => JSON.stringify(line.slice(0, RAW_LOG_CHARS)))
    .join(' ')
}

interface Registry {
  readonly settings: WorkspacesSettings
  readonly sources: ReadonlyMap<LocationId, RunsSource>
}

function placeOf(settings: WorkspacesSettings, location: LocationId): PlaceSettings | null {
  if (location === LOCAL_LOCATION) return settings.local
  return settings.remotes.find((remote) => sshLocation(remote.host) === location) ?? null
}

function parseCells(raw: unknown): number | null {
  return typeof raw === 'number' &&
    Number.isInteger(raw) &&
    raw >= TERMINAL_SIZE.min &&
    raw <= TERMINAL_SIZE.max
    ? raw
    : null
}

function parseSize(rawCols: unknown, rawRows: unknown): TermSize | null {
  const cols = parseCells(rawCols)
  const rows = parseCells(rawRows)
  return cols !== null && rows !== null ? { cols, rows } : null
}

function parseInput(raw: unknown): string | null {
  return typeof raw === 'string' && raw !== '' && Buffer.byteLength(raw) <= INPUT_MAX_BYTES
    ? raw
    : null
}

function parseControl(raw: unknown): RunControl | null {
  return raw === 'watching' || raw === 'control' ? raw : null
}

function problemOf(error: unknown, fallback: string): string {
  if (error instanceof RunsSourceError) return error.message
  console.error('runs:', error)
  return fallback
}

function parseScroll(raw: unknown): number | null {
  return typeof raw === 'number' &&
    Number.isInteger(raw) &&
    raw !== 0 &&
    Math.abs(raw) <= SCROLL_MAX_LINES
    ? raw
    : null
}

const DROP_PATH_MAX = 4096
const DROP_NAME_MAX = 200

function parseDropTarget(raw: unknown): TerminalDropTarget | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as { kind?: unknown; key?: unknown; host?: unknown }
  if (value.kind === 'here') return { kind: 'here' }
  if (value.kind === 'session' && typeof value.key === 'string' && parseSessionKey(value.key)) {
    return { kind: 'session', key: value.key }
  }
  if (value.kind === 'ssh' && typeof value.host === 'string' && isSshHost(value.host)) {
    return { kind: 'ssh', host: value.host }
  }
  return null
}

function copyBytes(raw: unknown): Uint8Array | null {
  if (raw instanceof Uint8Array) return new Uint8Array(raw)
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw)
  return null
}

function parseDropFile(raw: unknown): TerminalDropFile | 'over' | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as { name?: unknown; bytes?: unknown; png?: unknown }
  if (typeof value.name !== 'string' || value.name.length > DROP_NAME_MAX) return null
  if (value.name.includes('\0') || typeof value.png !== 'boolean') return null
  if (value.bytes instanceof Uint8Array && value.bytes.byteLength > PASTE_MAX_BYTES) {
    return 'over'
  }
  if (value.bytes instanceof ArrayBuffer && value.bytes.byteLength > PASTE_MAX_BYTES) {
    return 'over'
  }
  const bytes = copyBytes(value.bytes)
  if (!bytes) return null
  return { name: value.name, bytes, png: value.png }
}

function parseDropInput(raw: unknown): TerminalDropInput | { readonly reason: string } | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as { paths?: unknown; files?: unknown }
  if (!Array.isArray(value.paths) || !Array.isArray(value.files)) return null
  if (value.paths.length + value.files.length > TERMINAL_DROP_MAX_FILES) {
    return { reason: `Drop up to ${String(TERMINAL_DROP_MAX_FILES)} files at once.` }
  }
  if (value.paths.length + value.files.length === 0) return null
  const paths: string[] = []
  for (const path of value.paths) {
    if (typeof path !== 'string' || path.length < 1 || path.length > DROP_PATH_MAX) return null
    if (path.includes('\0')) return null
    paths.push(path)
  }
  const files: TerminalDropFile[] = []
  const tooBig: string[] = []
  for (const item of value.files) {
    const file = parseDropFile(item)
    if (file === null) return null
    if (file === 'over') {
      const name = (item as { name?: unknown }).name
      tooBig.push(typeof name === 'string' && name !== '' ? name : 'That file')
      continue
    }
    files.push(file)
  }
  if (tooBig.length > 0) return { reason: overLimitReason(tooBig, PASTE_MAX_BYTES) }
  return { paths, files }
}

function asDropExec(
  run: (
    command: string,
    stdin?: string,
  ) => Promise<{ ok: true; stdout: string } | { ok: false; problem: string }>,
): (script: string) => Promise<DropExecResult> {
  return async (script) => {
    const result = await run('sh -s', script)
    return result.ok ? { ok: true, stdout: result.stdout } : { ok: false, problem: result.problem }
  }
}

export interface RunsIpc {
  dispose(): void
  openTerminal(input: OpenTerminalInput, command?: readonly string[]): Promise<OpenTerminalResult>
}

export function registerRunsIpc({
  window,
  deps,
}: {
  window: Pick<BrowserWindow, 'webContents'>
  deps: RunsIpcDeps
}): RunsIpc {
  const { ipcMain } = deps
  const contents = window.webContents
  const attachments = createAttachments(deps)
  const plain = createPlainTerminals({ spawnPty: deps.spawnPty, env: () => ptyEnv(deps.env) })
  const stop = createStopper({ audit: deps.audit, graceMs: deps.stopGraceMs })
  let stopWatch: (() => void) | null = null
  const readForeground = deps.readForeground ?? createForegroundReader()
  const localHost = deps.hostname ?? hostname()
  const remote = createRemoteShellWatch({
    delayMs: deps.remoteProbeDelayMs,
    probe: async (key) => {
      const ref = parseSessionKey(key)
      if (!ref || ref.kind !== 'term') return null
      const source = (await registry).sources.get(ref.location)
      if (!source) return null
      const shellHost = source.location.kind === 'local' ? localHost : null
      const pid = plain.pid(key)
      if (pid === null) return probeTmuxPane(source, ref.id, readForeground, shellHost)
      if (source.location.kind !== 'local') return null
      const argv = await readForeground(source, pid)
      return argv ? { argv, path: '', title: '', shellHost } : null
    },
  })
  const loggedListing = new Map<LocationId, string>()
  const loggedEnded = new Map<SessionKey, string>()
  const justOpened = new Map<SessionKey, number>()

  function logTerminalsRead(source: RunsSource, read: TerminalsRead): void {
    const location = source.location.id
    for (const terminal of read.terminals) {
      const ended = terminal.ended
      if (!ended) continue
      const signature = `${ended.code === null ? 'none' : String(ended.code)}\n${ended.output}`
      if (loggedEnded.get(terminal.key) === signature) continue
      loggedEnded.set(terminal.key, signature)
      const code = ended.code === null ? '' : ` with exit code ${String(ended.code)}`
      const output = ended.output === '' ? '' : `; last output: ${ended.output.slice(-500)}`
      deps.log?.warn('runs', `terminal ${terminal.key} ended${code}${output}`)
    }
    const now = Date.now()
    for (const [key, at] of justOpened) if (now - at > JUST_OPENED_MS) justOpened.delete(key)
    const found = new Set(read.terminals.map((terminal) => terminal.key))
    const missing = [...justOpened.keys()].filter(
      (key) => parseSessionKey(key)?.location === location && !found.has(key),
    )
    const summary = read.result.ok
      ? `${read.terminals.length} of ${read.lines} maru-term windows matched`
      : `list-windows failed: ${read.result.error ?? 'no detail'}`
    const signature = `${summary} missing=${missing.join(',')}`
    if (loggedListing.get(location) === signature) return
    loggedListing.set(location, signature)
    const raw =
      read.result.ok && read.lines > 0 && (missing.length > 0 || read.terminals.length < read.lines)
        ? ` raw: ${rawLines(read.result.stdout)}`
        : ''
    if (missing.length > 0 || !read.result.ok) {
      deps.log?.warn(
        'runs',
        `terminals on ${location}: ${summary}; just opened but not listed: ${missing.join(', ') || 'none'}${raw}`,
      )
    } else {
      deps.log?.info('runs', `terminals on ${location}: ${summary}${raw}`)
    }
  }

  const notifyChanged = () => {
    broadcastToWindows(RUNS_CHANNEL.changed, [], contents)
  }

  function build(settings: WorkspacesSettings): Registry {
    const sources = new Map(deps.createSources(settings).map((s) => [s.location.id, s] as const))
    for (const source of sources.values()) {
      void attachments.reapStaleViewers(source.tmux, source.location.kind === 'local')
    }
    stopWatch?.()
    stopWatch = watchRunsRoot(expandHome(settings.local.root), notifyChanged)
    return { settings, sources }
  }

  let registry: Promise<Registry> = deps.settings.load().then((stored) => build(stored.settings))
  const tmuxVersions = createTmuxVersionCache()

  function sinkFor(sender: WebContents): RunSink {
    const sendRemote = (key: SessionKey, shell: RemoteShell | null) => {
      if (!sender.isDestroyed()) sender.send(RUNS_CHANNEL.remote, key, shell)
    }
    return {
      id: sender.id,
      data: (key, data) => {
        if (sender.isDestroyed()) return
        sender.send(RUNS_CHANNEL.data, key, data)
        if (parseSessionKey(key)?.kind === 'term') remote.poke(key, sender.id, sendRemote)
      },
      status: (key, status) => {
        if (sender.isDestroyed()) return
        sender.send(RUNS_CHANNEL.status, key, status)
        if (status === 'disconnected') remote.forget(key)
      },
    }
  }

  const trusted = (event: IpcMainEvent | IpcMainInvokeEvent) => {
    if (event.senderFrame !== event.sender.mainFrame) return false
    if (event.sender === contents) return true
    try {
      return event.sender.getType() === 'window'
    } catch {
      return false
    }
  }

  const handled: string[] = []
  const listeners: [string, (event: IpcMainEvent, ...args: unknown[]) => void][] = []

  function handle(channel: string, fn: (...args: unknown[]) => unknown): void {
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      if (!trusted(event)) throw new Error('Untrusted sender')
      return fn(...args)
    })
    handled.push(channel)
  }

  function handleWithEvent(
    channel: string,
    fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown,
  ): void {
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      if (!trusted(event)) throw new Error('Untrusted sender')
      return fn(event, ...args)
    })
    handled.push(channel)
  }

  function on(channel: string, fn: (...args: unknown[]) => void): void {
    const listener = (event: IpcMainEvent, ...args: unknown[]) => {
      if (trusted(event)) fn(...args)
    }
    ipcMain.on(channel, listener)
    listeners.push([channel, listener])
  }

  function onWithEvent(
    channel: string,
    fn: (event: IpcMainEvent, ...args: unknown[]) => void,
  ): void {
    const listener = (event: IpcMainEvent, ...args: unknown[]) => {
      if (trusted(event)) fn(event, ...args)
    }
    ipcMain.on(channel, listener)
    listeners.push([channel, listener])
  }

  function requireKey(raw: unknown): { key: SessionKey; ref: SessionRef } {
    const ref = parseSessionKey(raw)
    if (!ref) throw new Error('Invalid session key')
    return { key: sessionKey(ref), ref }
  }

  function requireLocation(raw: unknown): LocationId {
    const location = parseLocationId(raw)
    if (!location) throw new Error('Invalid location')
    return location
  }

  async function sourceFor(location: LocationId): Promise<RunsSource> {
    const source = (await registry).sources.get(location)
    if (!source) throw new RunsSourceError('That location is no longer in Settings → Workspaces.')
    return source
  }

  function view(stored: StoredWorkspaces, sources: Iterable<RunsSource>): WorkspacesSettingsView {
    return {
      settings: stored.settings,
      locations: [...sources].map((source) => source.location),
      recentFolders: stored.recentFolders,
      fromEnv: stored.fromEnv,
    }
  }

  async function listLocation(source: RunsSource) {
    const located = (summary: RunSummary): LocatedRun => ({
      ...summary,
      location: source.location.id,
      key: sessionKey({ kind: 'run', location: source.location.id, id: summary.id }),
    })
    try {
      const [{ records, problem }, terminals] = await Promise.all([
        source.list(),
        listTerminals(source, (read) => logTerminalsRead(source, read)),
      ])
      const listing: LocationListing = terminals
        ? { ...source.location, problem }
        : { ...source.location, problem, terminalsUnread: true }
      return {
        listing,
        runs: records.map((r) => located(r.summary)),
        terminals: terminals ?? [],
      }
    } catch (error) {
      const problem = problemOf(error, 'Could not read the runs.')
      return { listing: { ...source.location, problem }, runs: [], terminals: [] }
    }
  }

  handle(RUNS_CHANNEL.list, async (): Promise<RunsListing> => {
    const startedAt = Date.now()
    const { sources } = await registry
    const parts = await Promise.all([...sources.values()].map(listLocation))
    const tookMs = Date.now() - startedAt
    if (tookMs >= SLOW_LIST_MS) deps.log?.warn('runs', `listing took ${tookMs} ms`)
    const terminals: TerminalSummary[] = [...parts.flatMap((p) => p.terminals), ...plain.list()]
    return {
      locations: parts.map((p) => p.listing),
      runs: parts.flatMap((p) => p.runs).sort(byStart),
      terminals: terminals.filter((t) => sources.has(t.location)),
    }
  })

  async function attachTerminal(
    sink: RunSink,
    key: SessionKey,
    ref: SessionRef,
    size: TermSize,
  ): Promise<AttachResult> {
    if (plain.attach(sink, key)) return { kind: 'live', control: 'control' }
    const source = await sourceFor(ref.location)
    const target = { session: TERMINAL_SESSION, window: ref.id }
    try {
      const control = await attachments.attach(sink, key, target, size, source, 'control')
      deps.log?.info('runs', `attach ${key} live (${control})`)
      return { kind: 'live', control }
    } catch (error) {
      deps.log?.warn('runs', `attach ${key} failed`, error)
      return { kind: 'error', reason: 'This terminal has ended.' }
    }
  }

  handleWithEvent(
    RUNS_CHANNEL.attach,
    async (event, rawKey, rawCols, rawRows): Promise<AttachResult> => {
      const sink = sinkFor(event.sender)
      const { key, ref } = requireKey(rawKey)
      const size = parseSize(rawCols, rawRows)
      if (!size) throw new Error('Invalid terminal size')
      try {
        if (ref.kind === 'term') return await attachTerminal(sink, key, ref, size)
        const source = await sourceFor(ref.location)
        const run = await source.find(ref.id)
        if (!run) return { kind: 'error', reason: 'This run no longer exists.' }
        if (run.target && run.summary.live) {
          const control = await attachments.attach(sink, key, run.target, size, source)
          return { kind: 'live', control }
        }
        return { kind: 'log', text: await source.readLog(run) }
      } catch (error) {
        deps.log?.warn('runs', `attach ${key} failed`, error)
        return {
          kind: 'error',
          reason: problemOf(error, 'Could not attach to the tmux window.'),
        }
      }
    },
  )

  handle(RUNS_CHANNEL.control, async (rawKey, rawControl): Promise<RunControl> => {
    const { key } = requireKey(rawKey)
    const control = parseControl(rawControl)
    if (!control) throw new Error('Invalid control')
    if (plain.has(key)) return 'control'
    return attachments.setControl(key, control)
  })

  handle(RUNS_CHANNEL.settings, async (): Promise<WorkspacesSettingsView> => {
    const stored = await deps.settings.load()
    return view(stored, (await registry).sources.values())
  })

  handle(RUNS_CHANNEL.saveSettings, async (raw): Promise<SaveSettingsResult> => {
    const settings = parseWorkspacesSettings(raw)
    if (typeof settings === 'string') return { ok: false, reason: settings }
    const before = (await registry).settings
    const stored = await deps.settings.save(settings)
    const next = build(settings)
    const changed = (location: LocationId) =>
      JSON.stringify(placeOf(before, location)) !== JSON.stringify(placeOf(settings, location))
    attachments.disposeWhere((key) => {
      const ref = parseSessionKey(key)
      return ref !== null && changed(ref.location)
    }, 'disconnected')
    plain.closeWhere((terminal) => !next.sources.has(terminal.location))
    registry = Promise.resolve(next)
    notifyChanged()
    return { ok: true, view: view(stored, next.sources.values()) }
  })

  handle(RUNS_CHANNEL.capabilities, async (rawLocation): Promise<LocationCapabilities> => {
    const location = requireLocation(rawLocation)
    try {
      return await probe(await sourceFor(location))
    } catch (error) {
      const problem = problemOf(error, 'Could not check that location.')
      return { location, tmux: false, problem }
    }
  })

  async function openTerminal(
    input: OpenTerminalInput,
    command?: readonly string[],
  ): Promise<OpenTerminalResult> {
    const location = input.location
    const folder = parseAbsolutePath(input.folder)
    if (!folder) return { ok: false, reason: 'Enter a folder that starts with / or ~.' }
    const typed = command === undefined || command.length === 0 ? null : shellJoin(command)
    try {
      const source = await sourceFor(location)
      const id = newTerminalId()
      const shellStarted = Date.now()
      const shell = source.location.kind === 'local' ? localLoginShell(deps.env) : undefined
      const result = await source.exec(
        'sh -s',
        openTerminalScript(id, folder, shell, command, source.location.kind === 'local'),
      )
      const shellMs = Date.now() - shellStarted
      if (!result.ok) {
        deps.log?.warn('runs', `open terminal on ${location} failed: ${result.problem}`)
        return { ok: false, reason: result.problem }
      }
      const opened = parseOpenTerminal(result.stdout)
      let terminal: TerminalSummary
      if (opened.ok) {
        const name = opened.cwd.split('/').pop() || opened.cwd
        const key = terminalKey(source, id)
        terminal = { key, location, name, cwd: opened.cwd, persistent: true }
        justOpened.set(key, Date.now())
        deps.log?.info(
          'runs',
          `open terminal ${key}: shell tmux ${openTerminalTmux(result.stdout) ?? 'unknown'}; ${localeOf(deps.env)}`,
        )
        void tmuxVersions.version(source).then((app) => {
          deps.log?.info('runs', `open terminal ${key}: app tmux -V ${app}`)
        })
      } else if (opened.missing === 'tmux') {
        terminal = plain.open(source, folder, NEW_TERMINAL_SIZE)
        if (typed !== null) plain.input(terminal.key, `${typed}\r`)
        deps.log?.info('runs', `open terminal ${terminal.key}: no tmux on ${location}, plain shell`)
      } else {
        const reason =
          opened.missing === 'folder'
            ? `That folder does not exist on ${source.location.label}.`
            : `tmux on ${source.location.label} could not open a terminal.`
        deps.log?.warn('runs', `open terminal on ${location} failed: ${reason}`)
        return { ok: false, reason }
      }
      void deps.settings
        .remember(location, folder)
        .catch((error: unknown) => console.error('runs:', error))
      void deps.audit({
        action: 'open-terminal',
        key: terminal.key,
        detail: { persistent: terminal.persistent },
      })
      return { ok: true, terminal, shellMs }
    } catch (error) {
      deps.log?.warn('runs', `open terminal on ${location} failed`, error)
      return { ok: false, reason: problemOf(error, 'Could not open a terminal.') }
    }
  }

  handle(RUNS_CHANNEL.openTerminal, async (raw): Promise<OpenTerminalResult> => {
    const input = (raw ?? {}) as Record<string, unknown>
    const location = requireLocation(input.location)
    const folder = parseAbsolutePath(input.folder)
    if (!folder) return { ok: false, reason: 'Enter a folder that starts with / or ~.' }
    return openTerminal({ location, folder })
  })

  handle(RUNS_CHANNEL.closeTerminal, async (rawKey): Promise<StopResult> => {
    const { key, ref } = requireKey(rawKey)
    if (ref.kind !== 'term') throw new Error('Not a terminal')
    void deps.audit({ action: 'close-terminal', key, detail: {} })
    if (plain.close(key)) return { ok: true }
    attachments.disposeWhere((k) => k === key, 'disconnected')
    const source = (await registry).sources.get(ref.location)
    if (!source) return { ok: true }
    await source.tmux(
      withTmuxSocket(
        TERMINAL_SESSION,
        ['kill-window', '-t', `=${TERMINAL_SESSION}:=${ref.id}`],
        source.location.kind === 'local',
      ),
    )
    return { ok: true }
  })

  onWithEvent(RUNS_CHANNEL.detach, (event, rawKey) => {
    const ref = parseSessionKey(rawKey)
    if (!ref) return
    const key = sessionKey(ref)
    const sinkId = event.sender.id
    if (plain.has(key)) plain.detach(sinkId, key)
    else attachments.detach(sinkId, key)
    remote.unlisten(sinkId, key)
  })

  on(RUNS_CHANNEL.input, (rawKey, rawData) => {
    const ref = parseSessionKey(rawKey)
    const data = parseInput(rawData)
    if (!ref || data === null) return
    const key = sessionKey(ref)
    if (plain.has(key)) plain.input(key, data)
    else attachments.input(key, data)
  })

  on(RUNS_CHANNEL.resize, (rawKey, rawCols, rawRows) => {
    const ref = parseSessionKey(rawKey)
    const size = parseSize(rawCols, rawRows)
    if (!ref || !size) return
    const key = sessionKey(ref)
    if (plain.has(key)) plain.resize(key, size)
    else attachments.resize(key, size)
  })

  on(RUNS_CHANNEL.scroll, (rawKey, rawLines) => {
    const ref = parseSessionKey(rawKey)
    const lines = parseScroll(rawLines)
    if (ref && lines !== null) void attachments.scroll(sessionKey(ref), lines)
  })

  handle(RUNS_CHANNEL.stop, async (rawKey): Promise<StopResult> => {
    const { ref } = requireKey(rawKey)
    if (ref.kind !== 'run') throw new Error('Not a run')
    try {
      const source = await sourceFor(ref.location)
      const run = await source.find(ref.id)
      return run ? await stop(source, run) : { ok: false, reason: 'This run no longer exists.' }
    } catch (error) {
      return { ok: false, reason: problemOf(error, 'Could not stop the run.') }
    }
  })

  handle(RUNS_CHANNEL.copy, (raw) => {
    if (typeof raw !== 'string' || raw.length > COPY_MAX_CHARS) throw new Error('Invalid copy')
    deps.clipboard.writeText(raw)
  })

  handle(RUNS_CHANNEL.readClipboard, () => deps.clipboard.readText())

  handle(RUNS_CHANNEL.placeFiles, async (rawTarget, rawInput) => {
    const target = parseDropTarget(rawTarget)
    const parsed = target ? parseDropInput(rawInput) : null
    if (!target || !parsed) return { ok: false as const, reason: 'Could not place the file.' }
    if ('reason' in parsed) return { ok: false as const, reason: parsed.reason }
    const input = parsed
    const clock = {
      now: Date.now(),
      newId: () => randomBytes(8).toString('hex'),
      toPng: deps.toPng ?? (() => null),
    }
    const home = deps.home ?? homedir()
    try {
      if (target.kind === 'here') {
        return await placeTerminalDrop({ kind: 'local', home }, input, clock)
      }
      if (target.kind === 'ssh') {
        const upload = deps.uploadExec?.(target.host)
        if (!upload) return { ok: false as const, reason: 'Could not upload the file.' }
        return await placeTerminalDrop({ kind: 'ssh', exec: asDropExec(upload) }, input, clock)
      }
      const ref = parseSessionKey(target.key)
      if (!ref) return { ok: false as const, reason: 'Could not place the file.' }
      const source = await sourceFor(ref.location)
      if (source.location.kind === 'local') {
        return await placeTerminalDrop({ kind: 'local', home }, input, clock)
      }
      const host = ref.location.slice(4)
      if (!isSshHost(host)) return { ok: false as const, reason: 'Could not upload the file.' }
      const upload = deps.uploadExec?.(host) ?? source.exec
      return await placeTerminalDrop({ kind: 'ssh', exec: asDropExec(upload) }, input, clock)
    } catch (error) {
      return { ok: false as const, reason: problemOf(error, 'Could not place the file.') }
    }
  })

  const onNavigate = (details: { isMainFrame: boolean; isSameDocument: boolean }) => {
    if (details.isMainFrame && !details.isSameDocument) {
      attachments.detachAll(contents.id)
      plain.detachAll(contents.id)
      remote.unlisten(contents.id)
    }
  }
  contents.on('did-start-navigation', onNavigate)

  let disposed = false
  return {
    dispose: () => {
      if (disposed) return
      disposed = true
      stopWatch?.()
      stopWatch = null
      remote.dispose()
      attachments.dispose()
      plain.dispose()
      for (const channel of handled) ipcMain.removeHandler(channel)
      for (const [channel, listener] of listeners) ipcMain.removeListener(channel, listener)
      if (!contents.isDestroyed()) contents.removeListener('did-start-navigation', onNavigate)
    },
    openTerminal,
  }
}
