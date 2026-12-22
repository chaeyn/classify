import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Tmux } from './tmux.js'
import { socketOfSession, windowKey } from './tmux-target.js'

export async function writeRun(
  root: string,
  id: string,
  files: Record<string, string | undefined>,
): Promise<string> {
  const dir = join(root, id)
  await mkdir(dir, { recursive: true })
  for (const [name, content] of Object.entries(files)) {
    if (content !== undefined) await writeFile(join(dir, name), content)
  }
  return dir
}

function keyOf(target: string | undefined): string {
  const match = /^=([^:]+):=(.+)$/.exec(target ?? '')
  return match ? windowKey(match[1] ?? '', match[2] ?? '') : ''
}

function socketOf(args: readonly string[]): string | null {
  return args[0] === '-L' ? (args[1] ?? null) : null
}

function commandOf(args: readonly string[]): readonly string[] {
  return args[0] === '-L' ? args.slice(2) : args
}

function parseWindow(entry: string): { readonly socket: string | null; readonly key: string } {
  const bar = entry.indexOf('|')
  const rest = bar < 0 ? entry : entry.slice(bar + 1)
  const colon = rest.lastIndexOf(':')
  const session = colon < 0 ? rest : rest.slice(0, colon)
  return {
    socket: bar < 0 ? socketOfSession(session, true) : entry.slice(0, bar),
    key: colon < 0 ? rest.replace(':', '\t') : windowKey(session, rest.slice(colon + 1)),
  }
}

export function createFakeTmux(windows: string[] = []) {
  const defaultWindows = new Set<string>()
  const bySocket = new Map<string | null, Set<string>>([[null, defaultWindows]])
  const sessionsBySocket = new Map<string | null, string[]>()
  const windowsOn = (socket: string | null): Set<string> => {
    let set = bySocket.get(socket)
    if (!set) {
      set = new Set<string>()
      bySocket.set(socket, set)
    }
    return set
  }
  const sessionsOn = (socket: string | null): string[] => {
    let list = sessionsBySocket.get(socket)
    if (!list) {
      list = []
      sessionsBySocket.set(socket, list)
    }
    return list
  }
  for (const entry of windows) {
    const { socket, key } = parseWindow(entry)
    windowsOn(socket).add(key)
  }
  const state = {
    windows: defaultWindows,
    sessions: [] as string[],
    pane: '',
    calls: [] as string[][],
  }
  const sessionsFor = (socket: string | null): string[] =>
    socket === null ? state.sessions : (sessionsBySocket.get(socket) ?? [])
  const tmux: Tmux = (args) => {
    state.calls.push([...args])
    const socket = socketOf(args)
    const rest = commandOf(args)
    const ok = (stdout = '') => Promise.resolve({ ok: true as const, stdout })
    switch (rest[0]) {
      case 'list-windows': {
        const formatAt = rest.indexOf('-F')
        const targetAt = rest.indexOf('-t')
        const format = formatAt === -1 ? '' : (rest[formatAt + 1] ?? '')
        const target = targetAt === -1 ? '' : (rest[targetAt + 1] ?? '')
        const sessionFilter = target.startsWith('=') ? (target.slice(1).split(':')[0] ?? '') : ''
        const rows = [...(bySocket.get(socket) ?? [])].flatMap((w) => {
          const tab = w.indexOf('\t')
          const session = tab === -1 ? '' : w.slice(0, tab)
          const name = tab === -1 ? w : w.slice(tab + 1)
          if (sessionFilter !== '' && session !== sessionFilter) return []
          return [format.includes('@maru-id') ? `\t${name}\t` : w]
        })
        return ok(rows.map((row) => `${row}\n`).join(''))
      }
      case 'link-window': {
        const source = keyOf(rest[rest.indexOf('-s') + 1])
        return bySocket.get(socket)?.has(source) ? ok() : Promise.resolve({ ok: false })
      }
      case 'kill-window': {
        const set = bySocket.get(socket)
        const key = keyOf(rest[2])
        return set?.delete(key) ? ok() : Promise.resolve({ ok: false })
      }
      case 'list-clients':
        return ok('/dev/pts/9\n')
      case 'list-sessions':
        return ok(sessionsFor(socket).map((s) => `${s}\n`).join(''))
      case 'display-message':
        if (rest.at(-1)?.includes('pane_current_command')) return ok(state.pane)
        return ok('')
      default:
        return ok()
    }
  }
  const callsTo = (command: string) => state.calls.filter((call) => commandOf(call)[0] === command)
  return { tmux, state, callsTo, windowsOn, sessionsOn }
}

const FAKE_SSH = `
const { appendFileSync } = require('node:fs')
const net = require('node:net')
const args = process.argv.slice(2)
if (process.env.FAKE_SSH_MODE === 'password') {
  process.stderr.write('tester@test-box: Permission denied (publickey,password).\\n')
  process.exit(255)
}
const [, local, , remote] = args[args.indexOf('-L') + 1].split(':')
if (process.env.FAKE_SSH_PIDS) appendFileSync(process.env.FAKE_SSH_PIDS, process.pid + '\\n')
net
  .createServer((socket) => {
    const upstream = net.connect(Number(remote), '127.0.0.1')
    socket.pipe(upstream).pipe(socket)
    socket.on('error', () => upstream.destroy())
    upstream.on('error', () => socket.destroy())
  })
  .listen(Number(local), '127.0.0.1')
`

export async function writeFakeSsh(dir: string): Promise<string> {
  const path = join(dir, 'ssh')
  await writeFile(path, `#!${process.execPath}\n${FAKE_SSH}`, { mode: 0o755 })
  return path
}
