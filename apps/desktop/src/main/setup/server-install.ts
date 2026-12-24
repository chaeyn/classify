import { spawn } from 'node:child_process'
import { join } from 'node:path'
import {
  shellJoin,
  shellQuote,
  sshOptions,
  type ShellExec,
  type SshTarget,
} from '@chaeyn/classify-runner'
import type { ClassifyServerPairInput, ClassifyServerPairResult } from '../../shared/connection'
import type { ServerInstallOutcome, SetupServerView } from '../../shared/setup'

export const SERVER_INSTALL_ARGS = ['--server', '--service'] as const
export const CLASSIFY_SERVER_LOCAL_URL = 'ws://127.0.0.1:8787'
export const INSTALL_SCRIPT_NAME = 'install.sh'

export const SERVER_DIR = '${MARU_SERVER_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/maru-server}'
const PAIR_ATTEMPTS = 10
const PAIR_RETRY_MS = 1000
const SCRIPT_PREFIX = 'classify install: '

export const SERVER_PROBE_SCRIPT = `d="${SERVER_DIR}"; if [ -x "$d/bin/maru" ] && [ -d "$d/app" ]; then echo installed; cat "$d/version" 2>/dev/null || true; fi`

export function serverPairCommand(deviceName: string): string {
  return `"${SERVER_DIR}/bin/maru" device pair ${shellQuote(deviceName)}`
}

export function installScriptPath(
  packaged: boolean,
  resourcesPath: string,
  appPath: string,
): string {
  return packaged
    ? join(resourcesPath, INSTALL_SCRIPT_NAME)
    : join(appPath, '..', '..', 'scripts', INSTALL_SCRIPT_NAME)
}

export function parseServerProbe(stdout: string): SetupServerView {
  const lines = stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  if (lines[0] !== 'installed') return { installed: false, version: null }
  return { installed: true, version: lines[1] ?? null }
}

export function parsePairCode(stdout: string): string | null {
  return /^code:\s*(\S+)/m.exec(stdout)?.[1] ?? null
}

export function installFailureReason(
  stderr: string,
  exitCode: number | null,
  label: string,
): string {
  const lines = stderr
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const scripted = lines.findLast((line) => line.startsWith(SCRIPT_PREFIX))
  if (scripted) return scripted.slice(SCRIPT_PREFIX.length)
  const last = lines.at(-1)
  if (last) return last
  return `The installer stopped on ${label} (exit ${String(exitCode)}).`
}

export type InstallRun = (
  script: string,
  args: readonly string[],
  onLine: (line: string) => void,
  signal: AbortSignal,
) => Promise<{ exitCode: number | null; stderr: string }>

export interface ServerInstallTarget {
  readonly label: string
  readonly local: boolean
  readonly exec: ShellExec
  readonly run: InstallRun
}

export interface ServerInstallDeps {
  readonly target: ServerInstallTarget
  readonly script: () => Promise<string | null>
  readonly paired: () => string | null
  readonly pair: (input: ClassifyServerPairInput) => Promise<ClassifyServerPairResult>
  readonly deviceName: string
  readonly onLine: (line: string) => void
  readonly signal: AbortSignal
  readonly sleep?: (ms: number) => Promise<void>
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

interface PairCodeDeps {
  readonly exec: ShellExec
  readonly deviceName: string
  readonly signal: AbortSignal
  readonly sleep?: (ms: number) => Promise<void>
}

export async function issuePairCode(deps: PairCodeDeps): Promise<string | null> {
  const sleep = deps.sleep ?? wait
  for (let attempt = 0; attempt < PAIR_ATTEMPTS; attempt += 1) {
    if (deps.signal.aborted) return null
    const result = await deps.exec(serverPairCommand(deps.deviceName))
    const code = result.ok ? parsePairCode(result.stdout) : null
    if (code) return code
    await sleep(PAIR_RETRY_MS)
  }
  return null
}

export async function installClassifyServer(
  deps: ServerInstallDeps,
): Promise<ServerInstallOutcome> {
  const { target, signal, onLine } = deps
  const probed = await target.exec(SERVER_PROBE_SCRIPT)
  if (!probed.ok) return { kind: 'failed', reason: probed.problem }
  if (signal.aborted) return { kind: 'cancelled' }

  const found = parseServerProbe(probed.stdout)
  let installed = false
  if (found.installed) {
    onLine(
      `Classify Server is already installed on ${target.label}${found.version ? ` (${found.version})` : ''}.`,
    )
  } else {
    const script = await deps.script()
    if (script === null) {
      return {
        kind: 'failed',
        reason: 'This build of Classify does not include the installer script.',
      }
    }
    const result = await target.run(script, SERVER_INSTALL_ARGS, onLine, signal)
    if (signal.aborted) return { kind: 'cancelled' }
    if (result.exitCode !== 0) {
      return {
        kind: 'failed',
        reason: installFailureReason(result.stderr, result.exitCode, target.label),
      }
    }
    installed = true
  }

  if (!target.local) return { kind: 'installed-remote', label: target.label, installed }

  const existing = deps.paired()
  if (existing) return { kind: 'already-paired', url: existing, installed }

  onLine('Asking Classify Server for a pairing code…')
  const code = await issuePairCode({ ...deps, exec: target.exec })
  if (signal.aborted) return { kind: 'cancelled' }
  if (!code) {
    return {
      kind: 'failed',
      reason: `Classify Server is installed, but it did not give a pairing code. Run classify status on ${target.label}, then pair in Settings → Connection.`,
    }
  }

  onLine('Pairing this computer…')
  const paired = await deps.pair({ url: CLASSIFY_SERVER_LOCAL_URL, code })
  if (!paired.ok) {
    return {
      kind: 'failed',
      reason: `Classify Server is installed, but pairing failed: ${paired.error}`,
    }
  }
  return { kind: 'paired', url: CLASSIFY_SERVER_LOCAL_URL, installed }
}

function streamLines(onLine: (line: string) => void) {
  let pending = ''
  return {
    push(chunk: string) {
      pending += chunk
      const parts = pending.split('\n')
      pending = parts.pop() ?? ''
      for (const part of parts) if (part.trim()) onLine(part)
    },
    flush() {
      if (pending.trim()) onLine(pending)
      pending = ''
    },
  }
}

interface ChildSpec {
  readonly command: string
  readonly args: readonly string[]
  readonly env: NodeJS.ProcessEnv
  readonly group: boolean
}

function runChild(
  { command, args, env, group }: ChildSpec,
  script: string,
  onLine: (line: string) => void,
  signal: AbortSignal,
): ReturnType<InstallRun> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: group,
    })
    let stderr = ''
    const out = streamLines(onLine)
    const err = streamLines(onLine)
    const stop = () => {
      if (child.exitCode !== null || child.pid === undefined) return
      try {
        if (group) process.kill(-child.pid, 'SIGTERM')
        else child.kill('SIGTERM')
      } catch {
        child.kill('SIGTERM')
      }
    }
    signal.addEventListener('abort', stop, { once: true })
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => out.push(chunk))
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk
      err.push(chunk)
    })
    child.stdin.on('error', () => undefined)
    child.on('error', (error) => {
      signal.removeEventListener('abort', stop)
      resolve({ exitCode: null, stderr: `${stderr}\n${error.message}` })
    })
    child.on('close', (code) => {
      signal.removeEventListener('abort', stop)
      out.flush()
      err.flush()
      resolve({ exitCode: code, stderr })
    })
    child.stdin.end(script)
  })
}

export function localInstallRun(env: NodeJS.ProcessEnv): InstallRun {
  return (script, args, onLine, signal) =>
    runChild(
      { command: '/bin/sh', args: ['-s', '--', ...args], env, group: true },
      script,
      onLine,
      signal,
    )
}

export function sshInstallRun(target: SshTarget, env: NodeJS.ProcessEnv): InstallRun {
  return (script, args, onLine, signal) =>
    runChild(
      {
        command: 'ssh',
        args: [...sshOptions(target), target.host, shellJoin(['sh', '-s', '--', ...args])],
        env,
        group: false,
      },
      script,
      onLine,
      signal,
    )
}
