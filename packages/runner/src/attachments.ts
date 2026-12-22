import { TERMINAL_SESSION, type ConnectionStatus, type RunControl, type SessionKey } from './model.js'
import type { RunsAudit } from './audit.js'
import type { RunsSource } from './source.js'
import {
  isWindowAlive,
  targetTmuxArgs,
  windowArg,
  withTmuxSocket,
  type TmuxTarget,
} from './tmux-target.js'

export type Pty = {
  readonly pid: number
  onData(listener: (data: string) => void): { dispose(): void }
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): { dispose(): void }
  write(data: string): void
  resize(columns: number, rows: number): void
  kill(signal?: string): void
}

export type SpawnPty = (
  file: string,
  args: string[],
  options: {
    name: string
    cols: number
    rows: number
    env: Record<string, string>
    cwd?: string
  },
) => Pty

export interface TermSize {
  readonly cols: number
  readonly rows: number
}

export interface RunSink {
  readonly id: number
  data(key: SessionKey, data: string): void
  status(key: SessionKey, status: ConnectionStatus): void
}

export interface AttachmentDeps {
  readonly spawnPty: SpawnPty
  readonly audit: RunsAudit
  readonly env: NodeJS.ProcessEnv
  readonly pid: number
}

export const VIEWER_PREFIX = 'maru-view-'
const PLACEHOLDER_WINDOW = 'maru-placeholder'
export const RECONNECT_BACKOFF_MS = [250, 1000, 3000] as const

const STABLE_MS = 3000
const FLUSH_MS = 16

const PENDING_MAX_CHARS = 256 * 1024

type Phase =
  | { readonly kind: 'connecting'; readonly retries: number }
  | {
      readonly kind: 'connected'
      readonly retries: number
      readonly pty: Pty
      readonly viewer: string
      readonly since: number
    }
  | {
      readonly kind: 'reconnecting'
      readonly retries: number
      timer: ReturnType<typeof setTimeout> | null
    }
  | { readonly kind: 'closed' }

interface Attachment {
  readonly key: SessionKey
  readonly target: TmuxTarget
  readonly source: RunsSource
  control: RunControl
  size: TermSize
  phase: Phase
  readonly subscribers: Map<number, { readonly sink: RunSink; count: number }>
  inputBytes: number
  copyMode: boolean
  pendingInput: Promise<void> | null
  tmuxQueue: Promise<void>
  pending: string
  flushTimer: ReturnType<typeof setTimeout> | null
  monitor: ReturnType<typeof setInterval> | null
  ready: Promise<void>
}

const phaseOf = (att: Attachment): Phase => att.phase

export function ptyEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && key !== 'TMUX' && key !== 'TMUX_PANE') result[key] = value
  }
  return { ...result, TERM: 'xterm-256color', COLORTERM: 'truecolor' }
}

export function createAttachments(deps: AttachmentDeps) {
  const attachments = new Map<SessionKey, Attachment>()
  let viewerSeq = 0
  const enqueueTmux = (att: Attachment, task: () => Promise<void>): Promise<void> => {
    const next = att.tmuxQueue.then(task, task)
    att.tmuxQueue = next.catch(() => undefined)
    return next
  }

  const localOf = (att: Attachment): boolean => att.source.location.kind === 'local'
  const tmuxArgs = (att: Attachment, args: readonly string[]): readonly string[] =>
    targetTmuxArgs(att.target, args, localOf(att))

  const killViewer = (att: Attachment, viewer: string) =>
    att.source.tmux(tmuxArgs(att, ['kill-session', '-t', `=${viewer}`]))

  const stopMonitor = (att: Attachment) => {
    if (att.monitor !== null) clearInterval(att.monitor)
    att.monitor = null
  }

  const startMonitor = (
    att: Attachment,
    phase: Extract<Phase, { readonly kind: 'connected' }>,
  ) => {
    if (att.source.location.kind !== 'local' || att.target.session !== TERMINAL_SESSION) return
    att.monitor = setInterval(() => {
      if (att.phase !== phase) return
      void att.source
        .tmux(tmuxArgs(att, ['display-message', '-p', '-t', windowArg(att.target), '#{pane_dead}']))
        .then((result) => {
          if (att.phase !== phase) return
          if (result.ok && result.stdout.trim() === '1') close(att, 'disconnected')
        })
    }, 500)
    att.monitor.unref()
  }

  




  async function openViewer(att: Attachment): Promise<{ viewer: string; pty: Pty }> {
    const viewer = `${VIEWER_PREFIX}${String(deps.pid)}-${String(++viewerSeq)}`
    const steps = [
      ['new-session', '-d', '-s', viewer, '-n', PLACEHOLDER_WINDOW, 'sleep', '86400'],
      ['link-window', '-k', '-s', windowArg(att.target), '-t', `=${viewer}:=${PLACEHOLDER_WINDOW}`],
      ['set-option', '-t', `=${viewer}:`, 'status', 'off'],
    ]
    try {
      for (const args of steps) {
        const result = await att.source.tmux(tmuxArgs(att, args))
        if (!result.ok) {
          throw new Error(`tmux ${String(args[0])} failed: ${result.error ?? 'no detail'}`)
        }
      }

      const flags = att.control === 'watching' ? 'ignore-size,read-only' : 'ignore-size'
      const [file, args] = att.source.ptyCommand(tmuxArgs(att, [
        'attach-session',
        '-f',
        flags,
        '-t',
        `=${viewer}`,
      ]))
      const pty = deps.spawnPty(file, args, {
        name: 'xterm-256color',
        cols: att.size.cols,
        rows: att.size.rows,
        env: ptyEnv(deps.env),
      })
      return { viewer, pty }
    } catch (error) {
      void killViewer(att, viewer)
      throw error
    }
  }

  function flush(att: Attachment): void {
    if (att.flushTimer) clearTimeout(att.flushTimer)
    att.flushTimer = null
    const data = att.pending
    att.pending = ''
    if (data) for (const { sink } of att.subscribers.values()) sink.data(att.key, data)
  }

  function broadcast(att: Attachment, status: ConnectionStatus): void {
    flush(att)
    for (const { sink } of att.subscribers.values()) sink.status(att.key, status)
  }

  async function connect(att: Attachment, retries: number): Promise<void> {
    stopMonitor(att)
    att.phase = { kind: 'connecting', retries }
    const { viewer, pty } = await openViewer(att)
    if (phaseOf(att).kind === 'closed') {
      pty.kill()
      void killViewer(att, viewer)
      return
    }
    const phase = { kind: 'connected', retries, pty, viewer, since: Date.now() } as const
    att.phase = phase
    startMonitor(att, phase)
    pty.onData((data) => {
      if (att.phase !== phase) return
      att.pending += data
      if (att.pending.length > PENDING_MAX_CHARS) {
        att.pending = att.pending.slice(-PENDING_MAX_CHARS)
      }
      att.flushTimer ??= setTimeout(() => {
        flush(att)
      }, FLUSH_MS)
    })
    pty.onExit(() => {
      if (att.phase !== phase) return
      void killViewer(att, viewer)
      void lost(att, retries, Date.now() - phase.since)
    })
  }

  async function lost(att: Attachment, retries: number, livedMs: number): Promise<void> {
    if (att.phase.kind === 'closed') return
    stopMonitor(att)
    const streak = livedMs >= STABLE_MS ? 0 : retries
    att.phase = { kind: 'reconnecting', retries: streak, timer: null }
    const alive = await isWindowAlive(att.source.tmux, att.target, localOf(att))
    const phase = phaseOf(att)
    if (phase.kind !== 'reconnecting') return
    const delay = RECONNECT_BACKOFF_MS[streak]
    if (!alive || delay === undefined) {
      close(att, 'disconnected')
      return
    }
    broadcast(att, 'reconnecting')
    phase.timer = setTimeout(() => void reconnect(att, streak + 1), delay)
  }

  
  async function reattach(att: Attachment): Promise<void> {
    const phase = att.phase
    if (phase.kind !== 'connected') return
    stopMonitor(att)
    att.phase = { kind: 'connecting', retries: 0 }
    phase.pty.kill()
    void killViewer(att, phase.viewer)
    try {
      await connect(att, 0)
    } catch {
      return lost(att, 0, 0)
    }
    if (phaseOf(att).kind === 'connected') broadcast(att, 'connected')
  }

  async function reconnect(att: Attachment, retries: number): Promise<void> {
    if (att.phase.kind !== 'reconnecting') return
    try {
      await connect(att, retries)
    } catch {
      return lost(att, retries, 0)
    }
    if (phaseOf(att).kind === 'connected') broadcast(att, 'connected')
  }

  function close(att: Attachment, status?: ConnectionStatus): void {
    const phase = att.phase
    if (phase.kind === 'closed') return
    stopMonitor(att)
    att.phase = { kind: 'closed' }
    if (attachments.get(att.key) === att) attachments.delete(att.key)
    if (phase.kind === 'reconnecting' && phase.timer) clearTimeout(phase.timer)
    if (phase.kind === 'connected') {
      phase.pty.kill()
      void killViewer(att, phase.viewer)
    }
    if (status) broadcast(att, status)
    if (att.flushTimer) clearTimeout(att.flushTimer)
    void deps.audit({ action: 'detach', key: att.key, detail: { inputBytes: att.inputBytes } })
  }

  async function redraw(att: Attachment, viewer: string): Promise<void> {
    const { tmux } = att.source
    const clients = await tmux(tmuxArgs(att, ['list-clients', '-t', `=${viewer}`, '-F', '#{client_tty}']))
    const tty = clients.ok ? clients.stdout.split('\n')[0] : undefined
    if (tty) await tmux(tmuxArgs(att, ['refresh-client', '-t', tty]))
  }

  function subscribe(att: Attachment, sink: RunSink): void {
    const subscription = att.subscribers.get(sink.id)
    if (subscription) subscription.count++
    else att.subscribers.set(sink.id, { sink, count: 1 })
  }

  function connected(key: SessionKey) {
    const att = attachments.get(key)
    return att?.phase.kind === 'connected' ? { att, phase: att.phase } : null
  }

  return {
    



    async attach(
      sink: RunSink,
      key: SessionKey,
      target: TmuxTarget,
      size: TermSize,
      source: RunsSource,
      control: RunControl = 'watching',
    ): Promise<RunControl> {
      const existing = attachments.get(key)
      if (existing) {
        subscribe(existing, sink)
        await existing.ready
        if (existing.phase.kind === 'connected') void redraw(existing, existing.phase.viewer)
        if (existing.phase.kind === 'reconnecting') sink.status(key, 'reconnecting')
        return existing.control
      }
      const att: Attachment = {
        key,
        target,
        source,
        control,
        size,
        phase: { kind: 'connecting', retries: 0 },
        subscribers: new Map(),
        inputBytes: 0,
        copyMode: false,
        pendingInput: null,
        tmuxQueue: Promise.resolve(),
        pending: '',
        flushTimer: null,
        monitor: null,
        ready: Promise.resolve(),
      }
      attachments.set(key, att)
      subscribe(att, sink)
      void deps.audit({
        action: 'attach',
        key,
        detail: { cols: size.cols, rows: size.rows, control },
      })
      att.ready = connect(att, 0).catch((error: unknown) => {
        close(att)
        throw error
      })
      await att.ready
      return att.control
    },

    async setControl(key: SessionKey, control: RunControl): Promise<RunControl> {
      const att = attachments.get(key)
      if (!att) return 'watching'
      if (att.control === control) return control
      att.control = control
      void deps.audit({ action: 'control', key, detail: { control } })
      await reattach(att)
      return att.control
    },

    detach(sinkId: number, key: SessionKey): void {
      const att = attachments.get(key)
      const subscription = att?.subscribers.get(sinkId)
      if (!att || !subscription) return
      if (--subscription.count === 0) att.subscribers.delete(sinkId)
      if (att.subscribers.size === 0) close(att)
    },

    detachAll(sinkId: number): void {
      for (const att of [...attachments.values()]) {
        if (att.subscribers.delete(sinkId) && att.subscribers.size === 0) close(att)
      }
    },

    input(key: SessionKey, data: string): void {
      const live = connected(key)
      if (!live || live.att.control !== 'control') return
      const { att, phase } = live
      att.inputBytes += Buffer.byteLength(data)
      const write = (): void => {
        if (att.phase === phase) phase.pty.write(data)
      }
      if (att.pendingInput === null && !att.copyMode) {
        write()
        return
      }
      const cancel = att.copyMode
      att.copyMode = false
      const run = async (): Promise<void> => {
        if (cancel) {
          await enqueueTmux(att, async () => {
            await att.source.tmux(tmuxArgs(att, ['send-keys', '-t', `=${phase.viewer}:`, '-X', 'cancel']))
          }).catch(() => undefined)
        }
        write()
      }
      const chain = (att.pendingInput ?? Promise.resolve()).then(run, run)
      att.pendingInput = chain
      const clear = () => {
        if (att.pendingInput === chain) att.pendingInput = null
      }
      void chain.then(clear, clear)
    },

    resize(key: SessionKey, size: TermSize): void {
      const att = attachments.get(key)
      if (!att) return
      att.size = size
      if (att.phase.kind === 'connected') att.phase.pty.resize(size.cols, size.rows)
    },

    async scroll(key: SessionKey, lines: number): Promise<void> {
      const live = connected(key)
      if (!live) return
      const { tmux } = live.att.source
      const pane = `=${live.phase.viewer}:`
      const count = String(Math.abs(lines))
      const up = lines < 0
      if (up) live.att.copyMode = true
      await enqueueTmux(live.att, async () => {
        if (up) await tmux(tmuxArgs(live.att, ['copy-mode', '-e', '-t', pane]))
        await tmux(tmuxArgs(live.att, ['send-keys', '-t', pane, '-X', '-N', count, up ? 'scroll-up' : 'scroll-down']))
      })
    },

    
    async reapStaleViewers(tmux: RunsSource['tmux'], local = false): Promise<void> {
      const own = `${VIEWER_PREFIX}${String(deps.pid)}-`
      const result = await tmux(
        withTmuxSocket(
          TERMINAL_SESSION,
          ['list-sessions', '-F', '#{session_name}\t#{session_attached}'],
          local,
        ),
      )
      if (!result.ok) return
      for (const line of result.stdout.split('\n')) {
        const [name = '', attached] = line.split('\t')
        if (name.startsWith(VIEWER_PREFIX) && !name.startsWith(own) && attached === '0') {
          await tmux(withTmuxSocket(TERMINAL_SESSION, ['kill-session', '-t', `=${name}`], local))
        }
      }
    },

    
    dispose(status?: ConnectionStatus): void {
      for (const att of [...attachments.values()]) close(att, status)
    },

    
    disposeWhere(match: (key: SessionKey) => boolean, status?: ConnectionStatus): void {
      for (const att of [...attachments.values()]) if (match(att.key)) close(att, status)
    },
  }
}

export type Attachments = ReturnType<typeof createAttachments>
