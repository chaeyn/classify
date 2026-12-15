import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Tmux } from './tmux.js'
import { windowKey } from './tmux-target.js'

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

export function createFakeTmux(windows: string[] = []) {
  const state = {
    windows: new Set(windows.map((w) => w.replace(':', '\t'))),
    sessions: [] as string[],
    pane: '',
    calls: [] as string[][],
  }
  const tmux: Tmux = (args) => {
    state.calls.push([...args])
    const ok = (stdout = '') => Promise.resolve({ ok: true as const, stdout })
    switch (args[0]) {
      case 'list-windows': {
        const formatAt = args.indexOf('-F')
        const targetAt = args.indexOf('-t')
        const format = formatAt === -1 ? '' : (args[formatAt + 1] ?? '')
        const target = targetAt === -1 ? '' : (args[targetAt + 1] ?? '')
        const sessionFilter = target.startsWith('=') ? (target.slice(1).split(':')[0] ?? '') : ''
        const rows = [...state.windows].flatMap((w) => {
          const tab = w.indexOf('\t')
          const session = tab === -1 ? '' : w.slice(0, tab)
          const name = tab === -1 ? w : w.slice(tab + 1)
          if (sessionFilter !== '' && session !== sessionFilter) return []
          return [format.includes('@maru-id') ? `\t${name}\t` : w]
        })
        return ok(rows.map((row) => `${row}\n`).join(''))
      }
      case 'link-window':
        return state.windows.has(keyOf(args[args.indexOf('-s') + 1]))
          ? ok()
          : Promise.resolve({ ok: false })
      case 'kill-window':
        return state.windows.delete(keyOf(args[2])) ? ok() : Promise.resolve({ ok: false })
      case 'list-clients':
        return ok('/dev/pts/9\n')
      case 'list-sessions':
        return ok(state.sessions.map((s) => `${s}\n`).join(''))
      case 'display-message':
        if (args.at(-1)?.includes('pane_current_command')) return ok(state.pane)
        return ok('')
      default:
        return ok()
    }
  }
  const callsTo = (command: string) => state.calls.filter((call) => call[0] === command)
  return { tmux, state, callsTo }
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
