import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { CLASSIFY_SERVER_PORT } from '../../shared/connection'
import { resolveServerDataDir } from './data-dir'
import { lastLine, type MacServerHost, type RunResult, type ServerHealth } from './install'
import { parseCommandV } from './cli-link'

const LAUNCHD_LABEL = 'com.maru.server'
const RUN_TIMEOUT_MS = 2 * 60 * 1000
const HEALTH_TIMEOUT_MS = 2000
const COMMAND_V_TIMEOUT_MS = 5000

const APP_REQUIREMENT = [
  '(identifier "com.chaeyn.classify" or identifier "com.chaeyn.maru")',
  'anchor apple generic',
  'certificate 1[field.1.2.840.113635.100.6.2.6]',
  'certificate leaf[field.1.2.840.113635.100.6.1.13]',
].join(' and ')

const HELPER_EXECUTABLE = join('Maru Server.app', 'Contents', 'MacOS', 'Maru Server')

function serverInstallDir(env: NodeJS.ProcessEnv, home: string): string {
  const custom = env['MARU_SERVER_DIR']?.trim()
  if (custom) return custom.replace(/\/+$/, '')
  const data = env['XDG_DATA_HOME']?.trim() || join(home, '.local', 'share')
  return join(data, 'classify-server')
}

export function classifyBinDir(env: NodeJS.ProcessEnv, home: string): string {
  return env['MARU_BIN_DIR']?.trim().replace(/\/+$/, '') || join(home, '.local', 'bin')
}

export function serverPort(env: NodeJS.ProcessEnv, home: string): number {
  const root = env['MARU_HOME']?.trim() || join(home, '.maru')
  try {
    const port = (JSON.parse(readFileSync(join(root, 'config.json'), 'utf8')) as { port?: unknown })
      .port
    return typeof port === 'number' && Number.isInteger(port) && port > 0 && port < 65536
      ? port
      : CLASSIFY_SERVER_PORT
  } catch {
    return CLASSIFY_SERVER_PORT
  }
}

function runFile(
  env: NodeJS.ProcessEnv,
  command: string,
  args: readonly string[],
  timeout = RUN_TIMEOUT_MS,
): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(
      command,
      [...args],
      { env, timeout, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' },
      (error, stdout, stderr) => {
        const code =
          error === null ? 0 : typeof error.code === 'number' ? error.code : error.killed ? null : 1
        resolve({ code, stdout, stderr: error && !stderr ? error.message : stderr })
      },
    )
  })
}

type MacServerHostInput = {
  readonly env: NodeJS.ProcessEnv
  readonly home: string
  readonly uid: number
  readonly resources: string
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>
}

export function createMacServerHost(input: MacServerHostInput): MacServerHost {
  const { env, home } = input
  const label = `gui/${String(input.uid)}/${LAUNCHD_LABEL}`
  const run = (command: string, args: readonly string[], runEnv?: NodeJS.ProcessEnv) =>
    runFile(runEnv ?? env, command, args)
  return {
    dir: serverInstallDir(env, home),
    dataDir: resolveServerDataDir(env, home),
    env,
    bundle: join(input.resources, 'server'),
    bundledNode: join(input.resources, HELPER_EXECUTABLE),
    installedNode: join(home, 'Library', 'Application Support', 'Maru', HELPER_EXECUTABLE),
    run,
    async copyTree(from, to) {
      const result = await run('/usr/bin/ditto', [from, to])
      if (result.code !== 0) throw new Error(lastLine(result))
    },
    async verifyBundle() {
      if (env['CLASSIFY_DEV_SERVER_BUNDLE'] === '1') return null
      const app = join(input.resources, '..', '..')
      const result = await run('/usr/bin/codesign', [
        '--verify',
        '--strict',
        `--test-requirement==${APP_REQUIREMENT}`,
        app,
      ])
      return result.code === 0
        ? null
        : 'This build of Classify is not signed with its Developer ID, so it does not install Classify Server.'
    },
    agentLoaded: async () => (await run('/bin/launchctl', ['print', label])).code === 0,
    restart: () => run('/bin/launchctl', ['kickstart', '-k', label]),
    async stopAgent() {
      await run('/bin/launchctl', ['bootout', label])
      await rm(join(home, 'Library', 'LaunchAgents', `${LAUNCHD_LABEL}.plist`), { force: true })
    },
    async health(): Promise<ServerHealth | null> {
      try {
        const response = await input.fetch(
          `http://127.0.0.1:${String(serverPort(env, home))}/healthz`,
          { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) },
        )
        if (!response.ok) return null
        const body = (await response.json()) as { version?: unknown; workers?: unknown }
        if (typeof body.version !== 'string') return null
        return {
          version: body.version,
          workers: typeof body.workers === 'number' ? body.workers : 0,
        }
      } catch {
        return null
      }
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
  }
}

export function loginCommandV(env: NodeJS.ProcessEnv): () => Promise<string | null> {
  const shell = env['SHELL'] || '/bin/zsh'
  return async () => {
    const result = await runFile(env, shell, ['-lc', 'command -v classify'], COMMAND_V_TIMEOUT_MS)
    return result.code === 0 ? parseCommandV(result.stdout) : null
  }
}

export function computerName(env: NodeJS.ProcessEnv, fallback: string): () => Promise<string> {
  return async () => {
    const result = await runFile(env, '/usr/sbin/scutil', ['--get', 'ComputerName'], 5000)
    const name = result.code === 0 ? result.stdout.trim() : ''
    return name || fallback.replace(/\.local$/, '')
  }
}

export function macServerSupported(
  platform: NodeJS.Platform,
  packaged: boolean,
  resources: string,
): boolean {
  if (platform !== 'darwin' || !packaged) return false
  try {
    readFileSync(join(resources, 'server', 'version'), 'utf8')
    return true
  } catch {
    return false
  }
}
