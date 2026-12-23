import { readFile } from 'node:fs/promises'
import { TERMINAL_SESSION, type SessionKey } from '../../shared/runs'
import { parseOsc7, remoteShell, sshHost, type RemoteShell } from '../../shared/remote-shell'
import { withTmuxSocket, type RunsSource, type ShellExec } from '@chaeyn/classify-runner'

export interface ForegroundProbe {
  readonly argv: readonly string[]
  readonly path: string
  readonly title: string
  readonly shellHost: string | null
}

export type ReadForeground = (source: RunsSource, shellPid: number) => Promise<string[] | null>

type RemoteListener = (key: SessionKey, remote: RemoteShell | null) => void

const REMOTE_PROBE_DELAY_MS = 500

const REMOTE_COMMANDS = new Set(['ssh', 'mosh', 'mosh-client', 'perl'])
const PANE_FORMAT = '#{pane_current_command}\t#{pane_pid}\t#{pane_path}\t#{pane_title}'

const validPid = (pid: number) => Number.isInteger(pid) && pid > 0

type ReadText = (path: string) => Promise<string>

async function procForeground(readText: ReadText, pid: number): Promise<string[] | null> {
  try {
    const stat = await readText(`/proc/${pid}/stat`)
    const tpgid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[5])
    if (!validPid(tpgid)) return null
    const cmdline = await readText(`/proc/${tpgid}/cmdline`)
    return cmdline.split('\0').filter((arg) => arg !== '')
  } catch {
    return null
  }
}

async function psForeground(exec: ShellExec, pid: number): Promise<string[] | null> {
  const result = await exec(
    `t=$(ps -o tpgid= -p ${pid} | tr -d ' ') && [ "$t" -gt 0 ] && ps -o args= -p "$t"`,
  )
  if (!result.ok) return null
  const argv = result.stdout.trim().split(/\s+/)
  return argv[0] ? argv : null
}

export function createForegroundReader(
  platform: NodeJS.Platform = process.platform,
  readText: ReadText = (path) => readFile(path, 'utf8'),
): ReadForeground {
  return async (source, pid) => {
    if (!validPid(pid)) return null
    if (source.location.kind === 'local' && platform === 'linux')
      return procForeground(readText, pid)
    return psForeground(source.exec, pid)
  }
}

export async function probeTmuxPane(
  source: RunsSource,
  window: string,
  read: ReadForeground,
  shellHost: string | null,
): Promise<ForegroundProbe | null> {
  const result = await source.tmux(
    withTmuxSocket(
      TERMINAL_SESSION,
      ['display-message', '-p', '-t', `=${TERMINAL_SESSION}:=${window}`, PANE_FORMAT],
      source.location.kind === 'local',
    ),
  )
  if (!result.ok) return null
  const [command = '', pid = '', path = '', title = ''] = result.stdout
    .replace(/\n$/, '')
    .split('\t')
  if (source.location.kind !== 'local' && !REMOTE_COMMANDS.has(command)) {
    return { argv: [], path, title, shellHost }
  }
  const argv = await read(source, Number(pid))
  return argv ? { argv, path, title, shellHost } : null
}

interface Watched {
  readonly listeners: Map<number, RemoteListener>
  current: RemoteShell | null
  session: { readonly host: string; readonly path: string; readonly title: string } | null
  timer: ReturnType<typeof setTimeout> | null
  running: boolean
  dirty: boolean
}

const same = (a: RemoteShell | null, b: RemoteShell | null) =>
  a === b ||
  (a !== null && b !== null && a.host === b.host && a.cwd === b.cwd && a.shellHost === b.shellHost)

export function createRemoteShellWatch(deps: {
  readonly probe: (key: SessionKey) => Promise<ForegroundProbe | null>
  readonly delayMs?: number
}) {
  const watched = new Map<SessionKey, Watched>()
  const delayMs = deps.delayMs ?? REMOTE_PROBE_DELAY_MS

  function resolve(entry: Watched, probe: ForegroundProbe | null): RemoteShell | null {
    const host = probe ? sshHost(probe.argv) : null
    if (!probe || !host) {
      entry.session = null
      return null
    }
    if (entry.session?.host !== host) entry.session = { host, path: probe.path, title: probe.title }
    const known = probe.shellHost !== null
    const osc7 = known || probe.path !== entry.session.path ? parseOsc7(probe.path) : null
    const title = known || probe.title !== entry.session.title ? probe.title : null
    return remoteShell(host, probe.shellHost, osc7, title)
  }

  async function check(key: SessionKey, entry: Watched): Promise<void> {
    entry.timer = null
    entry.running = true
    entry.dirty = false
    const probe = await deps.probe(key).catch(() => null)
    entry.running = false
    if (watched.get(key) !== entry) return
    const next = resolve(entry, probe)
    if (!same(next, entry.current)) {
      entry.current = next
      for (const listener of entry.listeners.values()) listener(key, next)
    }
    if (entry.dirty) schedule(key, entry)
  }

  function schedule(key: SessionKey, entry: Watched): void {
    if (entry.running) {
      entry.dirty = true
      return
    }
    entry.timer ??= setTimeout(() => void check(key, entry), delayMs)
  }

  function drop(key: SessionKey, entry: Watched): void {
    if (entry.timer) clearTimeout(entry.timer)
    watched.delete(key)
  }

  return {
    poke(key: SessionKey, id: number, listener: RemoteListener): void {
      let entry = watched.get(key)
      if (!entry) {
        entry = {
          listeners: new Map(),
          current: null,
          session: null,
          timer: null,
          running: false,
          dirty: false,
        }
        watched.set(key, entry)
      }
      if (!entry.listeners.has(id)) {
        entry.listeners.set(id, listener)
        if (entry.current) listener(key, entry.current)
      }
      schedule(key, entry)
    },

    unlisten(id: number, key?: SessionKey): void {
      for (const [k, entry] of watched) {
        if (key !== undefined && k !== key) continue
        entry.listeners.delete(id)
        if (entry.listeners.size === 0) drop(k, entry)
      }
    },

    forget(key: SessionKey): void {
      const entry = watched.get(key)
      if (!entry) return
      drop(key, entry)
      if (entry.current) for (const listener of entry.listeners.values()) listener(key, null)
    },

    dispose(): void {
      for (const entry of watched.values()) if (entry.timer) clearTimeout(entry.timer)
      watched.clear()
    },
  }
}
