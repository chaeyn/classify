import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { sshFixHint, type SshProblem } from './model.js'
import { shellJoin, type ShellExec } from './shell.js'
import { TMUX_UTF8, type Tmux } from './tmux.js'

export type SshHostKeys = 'strict' | 'ssh-config'

export interface SshConnection {
  readonly socketDir: string
  readonly hostKeys?: SshHostKeys
}

export interface SshTarget extends SshConnection {
  readonly host: string
}

const SOCKET_PATH_MAX = 80
const CONNECT_TIMEOUT_S = 8
const PERSIST_S = 120

export function sshOptions(target: SshTarget): string[] {
  const socket = join(
    target.socketDir,
    createHash('sha256').update(target.host).digest('hex').slice(0, 12),
  )
  const multiplex =
    Buffer.byteLength(socket) <= SOCKET_PATH_MAX && !socket.includes('${')
      ? ['-o', 'ControlMaster=auto', '-S', socket.replaceAll('%', '%%'), '-o', `ControlPersist=${String(PERSIST_S)}`]
      : ['-o', 'ControlMaster=no', '-S', 'none']
  return [
    'BatchMode=yes',
    `ConnectTimeout=${String(CONNECT_TIMEOUT_S)}`,
    'ServerAliveInterval=15',
    'ServerAliveCountMax=2',
    'Compression=yes',
    ...(target.hostKeys === 'ssh-config' ? [] : ['StrictHostKeyChecking=yes', 'UpdateHostKeys=no']),
  ].flatMap((option) => ['-o', option]).concat(multiplex)
}


export function sshProblemOf(code: number | null, stderr: string): SshProblem | 'remote' {
  const text = stderr.toLowerCase()
  if (code === null) return 'timeout'
  if (code !== 255) return 'remote'
  if (text.includes('could not resolve hostname') || text.includes('name or service not known')) {
    return 'unknown-host'
  }
  if (text.includes('remote host identification has changed')) return 'host-key-changed'
  if (text.includes('host key verification failed')) return 'host-key-unknown'
  if (text.includes('permission denied') || text.includes('too many authentication failures')) {
    return 'no-key'
  }
  if (
    text.includes('timed out') ||
    text.includes('connection refused') ||
    text.includes('no route to host') ||
    text.includes('network is unreachable')
  ) {
    return 'unreachable'
  }
  return 'other'
}

export function describeSshFailure(host: string, code: number | null, stderr: string): string {
  switch (sshProblemOf(code, stderr)) {
    case 'timeout':
      return `Timed out talking to ${host}.`
    case 'remote':
      return `The command on ${host} failed (exit ${String(code)}).`
    case 'unknown-host':
      return `Could not find the host ${host}. Check the name or your ~/.ssh/config alias.`
    case 'host-key-unknown':
      return `${host} is not a known host yet. Connect once with ssh in a terminal to accept its key.`
    case 'host-key-changed':
      return `The host key of ${host} changed. Check it in a terminal before connecting.`
    case 'no-key':
      return `${host} refused the ssh key. Classify needs key-based login without a password prompt.`
    case 'unreachable':
      return `Could not reach ${host}.`
    case 'no-ssh':
      return 'Could not start ssh. Is OpenSSH installed?'
    case 'other': {
      const detail = sshErrorLine(stderr)
      return detail
        ? `ssh to ${host} failed: ${detail}`
        : `ssh to ${host} failed (exit ${String(code)}).`
    }
  }
}


export function sshErrorLine(stderr: string): string | null {
  const lines = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !/^warning:/i.test(line))
  const last = lines.at(-1)?.replace(/^ssh:\s*/i, '')
  if (!last) return null
  const sentence = /[.!?]$/.test(last) ? last : `${last}.`
  return sentence.length > 200 ? `${sentence.slice(0, 199)}…` : sentence
}


export function describeSshFailureWithFix(
  host: string,
  code: number | null,
  stderr: string,
): string {
  const reason = describeSshFailure(host, code, stderr)
  const problem = sshProblemOf(code, stderr)
  return problem === 'remote' ? reason : `${reason} ${sshFixHint(problem, host)}`
}


export function createSshExec(target: SshTarget, timeoutMs = 15_000, env = process.env): ShellExec {
  return (command, stdin) =>
    new Promise((resolve) => {
      const child = spawn('ssh', [...sshOptions(target), target.host, command], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env,
      })
      let stdout = ''
      let stderr = ''
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        child.kill('SIGKILL')
      }, timeoutMs)
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk))
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk))
      child.on('error', () => {
        clearTimeout(timer)
        resolve({
          ok: false,
          problem: `Could not start ssh. Is OpenSSH installed? ${sshFixHint('no-ssh', target.host)}`,
          stdout,
        })
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        if (!timedOut && code === 0) {
          resolve({ ok: true, stdout })
          return
        }
        const exit = timedOut ? null : code
        const problem = describeSshFailureWithFix(target.host, exit, stderr)
        resolve(
          exit !== null && sshProblemOf(exit, stderr) === 'remote'
            ? { ok: false, problem, stdout, exitCode: exit }
            : { ok: false, problem, stdout },
        )
      })
      child.stdin.on('error', () => {})
      child.stdin.end(stdin ?? '')
    })
}

export function sshTmux(exec: ShellExec): Tmux {
  return async (args) => {
    const result = await exec(shellJoin(['tmux', TMUX_UTF8, ...args]))
    if (result.ok) return result
    return result.exitCode === undefined
      ? { ok: false, error: result.problem, unanswered: true }
      : { ok: false, error: result.problem }
  }
}


export function sshPtyCommand(target: SshTarget, remote: readonly string[]): [string, string[]] {
  return ['ssh', [...sshOptions(target), '-tt', target.host, shellJoin(remote)]]
}
