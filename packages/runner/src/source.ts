import { writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, posix } from 'node:path'
import {
  LOCAL_LOCATION,
  sshLocation,
  type LocationView,
  type PlaceSettings,
  type RemoteSettings,
  type RunId,
} from './model.js'
import { findRun, listRecords, type RunRecord } from './discovery.js'
import {
  decodeTail,
  discoveryScript,
  parseDiscovery,
  remotePath,
  type Discovery,
} from './remote-discovery.js'
import { localLoginShell, type ShellExec } from './shell.js'
import { createSshExec, sshPtyCommand, sshTmux, type SshConnection, type SshTarget } from './ssh.js'
import { TMUX_UTF8, type Tmux } from './tmux.js'
import { LOG_VIEW_MAX_BYTES, readTail } from './tty-log.js'

export interface PtyCommand {
  readonly file: string
  readonly args: string[]

  readonly cwd?: string
}

export interface RunsSource {
  readonly location: LocationView
  readonly tmux: Tmux

  readonly exec: ShellExec
  list(): Promise<{ readonly records: RunRecord[]; readonly problem: string | null }>
  find(id: RunId): Promise<RunRecord | null>

  readLog(run: RunRecord): Promise<string>
  markStopped(run: RunRecord): Promise<void>

  markReported(run: RunRecord): Promise<boolean>

  ptyCommand(tmuxArgs: readonly string[]): [string, string[]]

  plainShell(folder: string): PtyCommand

  readonly closeWindowAfterStop: boolean
}

export function expandHome(path: string, home = homedir()): string {
  return path.startsWith('~/') ? join(home, path.slice(2)) : path
}

export function localLabel(platform: NodeJS.Platform = process.platform): string {
  return platform === 'darwin' ? 'This Mac' : 'This computer'
}

export interface LocalSourceDeps {
  readonly tmux: Tmux
  readonly exec: ShellExec
  readonly shell?: string
  readonly home?: string
  readonly label?: string
}

export function createLocalSource(place: PlaceSettings, deps: LocalSourceDeps): RunsSource {
  const home = deps.home ?? homedir()
  const config = { root: expandHome(place.root, home), defaultSession: place.session }
  const { tmux } = deps
  const shell = deps.shell?.trim() || localLoginShell()
  return {
    location: { id: LOCAL_LOCATION, kind: 'local', label: deps.label ?? localLabel() },
    tmux,
    exec: deps.exec,
    list: async () => ({ records: await listRecords(config, tmux), problem: null }),
    find: (id) => findRun(config, tmux, id),
    readLog: async (run) => (await readTail(join(run.dir, 'tty.log'), LOG_VIEW_MAX_BYTES)) ?? '',
    async markStopped(run) {
      try {
        await writeFile(join(run.dir, '.stopped'), `${new Date().toISOString()}\n`, {
          flag: 'wx',
          mode: 0o600,
        })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
    },
    async markReported(run) {
      try {
        await writeFile(join(run.dir, '.reported'), `${new Date().toISOString()}\n`, {
          flag: 'wx',
          mode: 0o600,
        })
        return true
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
        throw error
      }
    },
    ptyCommand: (args) => ['tmux', [TMUX_UTF8, ...args]],
    plainShell: (folder) => ({
      file: shell,
      args: ['-l'],
      cwd: folder === '~' ? home : expandHome(folder, home),
    }),
    closeWindowAfterStop: true,
  }
}

const LISTING_REUSE_MS = 1_000

export class RunsSourceError extends Error {}

export function createSshSource(
  remote: RemoteSettings,
  ssh: SshConnection,
  exec: ShellExec = createSshExec({ ...ssh, host: remote.host }),
): RunsSource {
  const target: SshTarget = { ...ssh, host: remote.host }
  const config = { root: remote.root, defaultSession: remote.session }
  const script = discoveryScript(config)
  let pending: Promise<Discovery> | null = null
  let last: { readonly at: number; readonly listed: Discovery } | null = null

  async function discover(): Promise<Discovery> {
    const result = await exec('sh -s', script)
    const listed = result.ok
      ? parseDiscovery(result.stdout, config)
      : { records: [], problem: result.problem }
    last = { at: Date.now(), listed }
    return listed
  }

  function list(): Promise<Discovery> {
    pending ??= discover().finally(() => {
      pending = null
    })
    return pending
  }

  function recent(id: RunId): RunRecord | undefined {
    if (last === null || Date.now() - last.at >= LISTING_REUSE_MS) return undefined
    return last.listed.records.find((record) => record.summary.id === id)
  }

  return {
    location: { id: sshLocation(remote.host), kind: 'ssh', label: remote.host },
    tmux: sshTmux(exec),
    exec,
    list,
    async find(id) {
      const known = recent(id)
      if (known) return known
      const joined = pending !== null
      let { records, problem } = await list()
      if (joined && !records.some((record) => record.summary.id === id)) ({ records, problem } = await list())
      const run = records.find((record) => record.summary.id === id)
      if (!run && problem) throw new RunsSourceError(problem)
      return run ?? null
    },
    async readLog(run) {
      const log = remotePath(posix.join(run.dir, 'tty.log'))
      const result = await exec(`tail -c ${String(LOG_VIEW_MAX_BYTES)} ${log} 2>/dev/null | base64`)
      if (!result.ok) throw new RunsSourceError(result.problem)
      return decodeTail(result.stdout.replace(/\s/g, ''), LOG_VIEW_MAX_BYTES)
    },
    async markStopped(run) {
      const marker = remotePath(posix.join(run.dir, '.stopped'))
      const result = await exec(
        `(set -C; date -u +%Y-%m-%dT%H:%M:%SZ > ${marker}) 2>/dev/null; true`,
      )
      if (!result.ok) throw new RunsSourceError(result.problem)
    },
    async markReported(run) {
      const marker = remotePath(posix.join(run.dir, '.reported'))
      const result = await exec(
        `if (set -C; date -u +%Y-%m-%dT%H:%M:%SZ > ${marker}) 2>/dev/null; then echo OK; else echo EXISTS; fi`,
      )
      if (!result.ok) throw new RunsSourceError(result.problem)
      return result.stdout.trim() === 'OK'
    },
    ptyCommand: (args) => sshPtyCommand(target, ['tmux', TMUX_UTF8, ...args]),
    plainShell: (folder) => {
      const [file, args] = sshPtyCommand(target, [])
      const cd = folder === '~' ? 'cd' : `cd ${remotePath(folder)}`
      args[args.length - 1] = `${cd} && exec "\${SHELL:-/bin/sh}" -l`
      return { file, args }
    },
    closeWindowAfterStop: false,
  }
}
