#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { drainControlPending, emptyControlFile, writeControlFile } from './control.mjs'
import { buildStartRecord, runCommand } from './job.mjs'
import { looksLikeSecret, nowIso, readJob, resolveJobsDir, writeJob } from './record.mjs'
import { reconcileWorkers } from './reconcile.mjs'
import { claudeSessionPath, claudeTranscript, claudeTurnEnded, readJsonlTail } from './transcript.mjs'

const ENGINES = {
  claude: 'claude',
  codex: 'codex',
  cursor: 'cursor-agent',
}

const ENGINE_RE = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,59}$/
export const OUTPUT_CHARS = 8000
const TAIL_BYTES = 64 * 1024
const POLL_MS = 1000
const HEARTBEAT_MS = 60_000
const STOP_GRACE_MS = 5000
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]/g
const CONTROL_CHARS = /[\x00-\x08\x0b-\x1f\x7f]/g

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export function parseLaunchArgs(argv) {
  const args = [...argv]
  const flags = {}
  while (args.length) {
    const flag = args.shift()
    if (!flag) break
    if (flag === '--no-tmux' || flag === '--stoppable' || flag === '--wait') {
      flags[flag.slice(2)] = true
      continue
    }
    if (!flag.startsWith('--')) throw new Error(`unknown argument: ${flag}`)
    const key = flag.slice(2)
    const value = args.shift()
    if (value == null) throw new Error(`${flag} needs a value`)
    flags[key] = value
  }
  return flags
}

const RUN_ENGINES = { claude: 'claude-code', codex: 'codex', cursor: 'cursor' }

export function resolveRunsRoot(flags, env = process.env) {
  const raw = String(flags['runs-root'] ?? env.MARU_RUNS_ROOT ?? '~/.maru/runs').trim()
  if (raw === '' || raw === 'none') return null
  return raw === '~' || raw.startsWith('~/') ? join(homedir(), raw.slice(1)) : raw
}

export function registerRun(input) {
  const dir = join(input.runsRoot, input.id)
  if (existsSync(join(dir, 'started_at'))) throw new Error(`run ${input.id} already exists in ${input.runsRoot}`)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const meta = [`engine=${RUN_ENGINES[input.engine] ?? input.engine.replace(/\s+/g, '-')}`, 'notify=0', 'worker=1']
  if (input.session && /^agent:[^\s]+$/.test(input.session)) meta.push(`owner_session=${input.session}`)
  writeFileSync(join(dir, 'meta.txt'), `${meta.join(' ')}\n`, { mode: 0o600 })
  writeFileSync(join(dir, 'tmux_target'), `${input.target}\n`, { mode: 0o600 })
  writeFileSync(join(dir, 'tty.log'), '', { mode: 0o600 })
  writeFileSync(join(dir, 'started_at'), `${nowIso()}\n`, { mode: 0o600 })
  return dir
}

export function finishRun(dir, result) {
  if (result.status === 'cancelled') {
    writeFileSync(join(dir, '.stopped'), `${nowIso()}\n`, { mode: 0o600 })
  } else if (result.status === 'done') {
    const lines = result.output.split('\n').filter((line) => line.trim() !== '')
    writeFileSync(join(dir, 'result.md'), `${lines.at(-1) ?? 'Worker finished.'}\n`, { mode: 0o600 })
  }
  writeFileSync(join(dir, 'exit_code'), result.status === 'done' ? '0\n' : '1\n', { mode: 0o600 })
  writeFileSync(join(dir, 'ended_at'), `${nowIso()}\n`, { mode: 0o600 })
}

export function buildLaunchCommand(flags) {
  const engine = String(flags.engine ?? 'claude')
  if (!ENGINE_RE.test(engine)) throw new Error('engine must be a short name')
  const bin = typeof flags.bin === 'string' ? flags.bin : ENGINES[engine]
  if (!bin) {
    throw new Error(`engine must be one of ${Object.keys(ENGINES).join(', ')}, or pass --bin`)
  }
  const prompt = String(flags.prompt ?? '')
  if (!prompt) throw new Error('launch needs --prompt')
  return { bin, args: ['--', prompt], engine }
}

export function readableText(raw, max = OUTPUT_CHARS) {
  const text = raw
    .replace(ANSI, '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => (line.split('\r').at(-1) ?? '').replace(CONTROL_CHARS, ''))
    .map((line) => (looksLikeSecret(line) ? '[redacted]' : line))
    .join('\n')
    .trim()
  return text.length > max ? text.slice(-max) : text
}

function readTail(path) {
  let fd
  try {
    const { size } = statSync(path)
    const length = Math.min(size, TAIL_BYTES)
    const buffer = Buffer.alloc(length)
    fd = openSync(path, 'r')
    readSync(fd, buffer, 0, length, size - length)
    return buffer.toString('utf8')
  } catch {
    return ''
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

async function defaultTmux(tmuxArgs) {
  const child = spawn('tmux', tmuxArgs, { stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stdout?.on('data', (chunk) => {
    stdout += String(chunk)
  })
  child.stderr?.on('data', (chunk) => {
    stderr += String(chunk)
  })
  const code = await new Promise((resolve) => child.on('close', resolve))
  return { ok: code === 0, stdout, stderr }
}

export async function runLaunch(options) {
  const { flags } = options
  const id = String(flags.id ?? '')
  const title = String(flags.title ?? '')
  if (!id || !title) throw new Error('launch needs --id and --title')

  const jobsDir = resolveJobsDir(typeof flags['jobs-dir'] === 'string' ? flags['jobs-dir'] : undefined)
  const cwd = String(flags.cwd ?? process.cwd())
  const jobLog = join(jobsDir, `${id}.log`)
  mkdirSync(jobsDir, { recursive: true, mode: 0o700 })

  const { bin, args: promptArgs, engine } = buildLaunchCommand(flags)
  const claudeSession = engine === 'claude' || basename(bin) === 'claude' ? randomUUID() : null
  const args = claudeSession ? ['--session-id', claudeSession, ...promptArgs] : promptArgs
  const useTmux = flags['no-tmux'] !== true
  const supervised = flags.wait === true
  const tmuxSession = String(flags['tmux-session'] ?? 'jobs')
  const target = `${tmuxSession}:${id}`
  const runsRoot = useTmux ? resolveRunsRoot(flags) : null
  const runDir = runsRoot
    ? registerRun({
        runsRoot,
        id,
        target,
        engine,
        ...(typeof flags.session === 'string' ? { session: flags.session } : {}),
      })
    : null
  const logPath = runDir ? join(runDir, 'tty.log') : jobLog
  if (runDir) {
    try {
      symlinkSync(logPath, jobLog)
    } catch {}
  } else {
    writeFileSync(logPath, '', { encoding: 'utf8', mode: 0o600 })
  }
  const runTmux = options.runTmux ?? defaultTmux
  const waitMs = options.waitMs ?? sleep

  const startFlags = {
    id,
    title,
    kind: 'local-agent',
    'where-kind': String(flags['where-kind'] ?? 'gateway'),
    'where-label': String(flags['where-label'] ?? 'gateway host'),
    progress: `Starting ${engine}`,
    'log-path': jobLog,
    stoppable: true,
  }
  if (typeof flags.session === 'string') startFlags.session = flags.session
  if (typeof flags.agent === 'string') startFlags.agent = flags.agent

  const record = buildStartRecord(startFlags)
  const instruction = readableText(String(flags.prompt), Infinity).slice(0, OUTPUT_CHARS)
  if (instruction) record.instruction = instruction
  record.engine = engine
  if (claudeSession) record.claudeSessionId = claudeSession
  if (useTmux) record.attach = { kind: 'tmux', target }
  if (!supervised) {
    delete record.control
    record.capabilities = useTmux ? ['takeControl'] : []
  }

  writeControlFile(jobsDir, emptyControlFile(id))
  let current = writeJob(jobsDir, record)
  let lastWrite = Date.now()
  const update = (fields) => {
    current = writeJob(jobsDir, { ...current, ...fields, updatedAt: nowIso() })
    lastWrite = Date.now()
  }

  let child = null
  let exited = null
  let exit = Promise.resolve()

  if (useTmux) {
    const has = await runTmux(['has-session', '-t', tmuxSession])
    if (!has.ok) await runTmux(['new-session', '-d', '-s', tmuxSession])
    const newWin = await runTmux([
      'new-window',
      '-d',
      '-t',
      tmuxSession,
      '-n',
      id,
      '-c',
      cwd,
      'sh',
      '-c',
      'read _ && exec "$0" "$@"',
      bin,
      ...args,
    ])
    if (!newWin.ok) throw new Error(newWin.stderr || 'tmux new-window failed')
    const escapedLog = logPath.replace(/'/g, `'\"'\"'`)
    await runTmux(['pipe-pane', '-t', target, '-o', `cat >> '${escapedLog}'`])
    await runTmux(['send-keys', '-t', target, 'Enter'])
  } else {
    const spawnImpl = options.spawnImpl ?? spawn
    child = spawnImpl(bin, args, {
      cwd,
      detached: !supervised,
      stdio: [supervised ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    })
    const append = (chunk) => appendFileSync(logPath, chunk)
    child.stdout?.on('data', append)
    child.stderr?.on('data', append)
    child.stdin?.on('error', () => undefined)
    exit = new Promise((resolve) => {
      child?.once('exit', (code) => {
        exited = { code }
        resolve()
      })
      child?.once('error', (error) => {
        append(`\n${error.message}\n`)
        exited = { code: 127 }
        resolve()
      })
    })
    if (!supervised) child.unref()
  }

  update({ status: 'running', progress: useTmux ? `tmux ${target}` : 'background process' })

  if (!supervised) {
    return { ok: true, record: current, waiting: false }
  }

  let stopRequested = false
  let lastOutput = ''
  let lastTranscript = ''
  let sessionPath = null
  const readSession = () => {
    if (!claudeSession) return ''
    sessionPath ??= claudeSessionPath(cwd, claudeSession)
    return sessionPath ? readJsonlTail(sessionPath) : ''
  }
  const runningProgress = useTmux ? `tmux ${target}` : 'background process'
  const mirrorOutput = () => {
    const fields = {}
    const output = readableText(readTail(logPath))
    if (output && output !== lastOutput) {
      lastOutput = output
      fields.output = output
    }
    const jsonl = readSession()
    const turns = jsonl ? claudeTranscript(jsonl) : []
    const json = JSON.stringify(turns)
    if (turns.length > 0 && json !== lastTranscript) {
      lastTranscript = json
      fields.transcript = turns
    }
    if (jsonl) {
      const [status, progress] = claudeTurnEnded(jsonl) ? ['done', 'Finished'] : ['running', runningProgress]
      if (current.status !== status) Object.assign(fields, { status, progress })
    }
    if (Object.keys(fields).length > 0 || Date.now() - lastWrite > HEARTBEAT_MS) update(fields)
  }

  const applyControl = async (req) => {
    if (req.action === 'steer') {
      const text = typeof req.text === 'string' ? req.text.trim() : ''
      if (!text) return { ...req, status: 'failed', error: 'empty steer text' }
      if (useTmux) {
        const sent = await runTmux(['send-keys', '-t', target, '-l', text])
        if (!sent.ok) return { ...req, status: 'failed', error: sent.stderr || 'send-keys failed' }
        await runTmux(['send-keys', '-t', target, 'Enter'])
      } else if (child?.stdin?.writable) {
        child.stdin.write(`${text}\n`)
      } else {
        return { ...req, status: 'failed', error: 'the worker no longer reads input' }
      }
      update({ progress: looksLikeSecret(text) ? 'Steered' : `Steered: ${text.slice(0, 80)}` })
      return { ...req, status: 'done' }
    }
    if (req.action === 'stop') {
      stopRequested = true
      if (useTmux) await runTmux(['kill-window', '-t', target])
      else child?.kill('SIGTERM')
      return { ...req, status: 'done' }
    }
    if (req.action === 'release') {
      return { ...req, status: 'done' }
    }
    return { ...req, status: 'failed', error: `unknown action ${String(req.action)}` }
  }

  for (;;) {
    await drainControlPending(jobsDir, id, applyControl)
    mirrorOutput()
    if (stopRequested) break
    if (useTmux) {
      const listed = await runTmux(['list-windows', '-t', tmuxSession, '-F', '#W'])
      const names = (listed.stdout ?? '').split('\n').map((line) => line.trim())
      if (!names.includes(id)) break
    } else if (exited) {
      break
    }
    await waitMs(POLL_MS)
  }

  if (child && !exited) await Promise.race([exit, waitMs(STOP_GRACE_MS)])
  mirrorOutput()

  const code = exited?.code
  const [status, progress] = stopRequested
    ? ['cancelled', 'stopped via worker control']
    : useTmux
      ? ['done', 'tmux window closed']
      : code === 0
        ? ['done', 'exited']
        : ['failed', `exited with code ${String(code)}`]
  if (runDir) finishRun(runDir, { status, output: lastOutput })
  return runCommand({
    command: 'finish',
    flags: { id, status, progress, 'jobs-dir': jobsDir },
  })
}

const SUPERVISOR_ENV = ['PATH', 'HOME', 'CLASSIFY_JOBS_DIR', 'MARU_JOBS_DIR', 'MARU_RUNS_ROOT', 'CLAUDE_CONFIG_DIR', 'TMUX_TMPDIR']

export function supervisorCommand(input) {
  const env = input.env ?? process.env
  const node = [process.execPath, fileURLToPath(import.meta.url), ...input.argv, '--wait']
  if (!input.systemd) return { command: node[0], args: node.slice(1), detached: true }
  const unit = `maru-launch-${input.id.replace(/[^A-Za-z0-9_.-]/g, '-')}-${String(input.stamp ?? Date.now())}`
  const setenv = SUPERVISOR_ENV.filter((name) => env[name]).map((name) => `--setenv=${name}`)
  return {
    command: 'systemd-run',
    args: ['--user', '--collect', '--quiet', '--same-dir', '-p', 'KillMode=none', `--unit=${unit}`, ...setenv, '--', ...node],
    detached: false,
  }
}

function hasSystemdUser() {
  const probe = spawnSync('systemctl', ['--user', 'show-environment'], { stdio: 'ignore' })
  return !probe.error && probe.status === 0
}

async function startSupervisor(plan) {
  const child = spawn(plan.command, plan.args, { detached: plan.detached, stdio: 'ignore' })
  if (plan.detached) {
    child.unref()
    return true
  }
  const code = await new Promise((resolve) => {
    child.once('error', () => resolve(-1))
    child.once('exit', resolve)
  })
  return code === 0
}

async function launchInBackground(argv, flags) {
  const { engine } = buildLaunchCommand(flags)
  const id = String(flags.id ?? '')
  if (!id || !flags.title) throw new Error('launch needs --id and --title')
  const jobsDir = resolveJobsDir(typeof flags['jobs-dir'] === 'string' ? flags['jobs-dir'] : undefined)
  reconcileWorkers({ jobsDir })
  const supervisor =
    hasSystemdUser() && (await startSupervisor(supervisorCommand({ argv, id, systemd: true })))
      ? 'systemd'
      : (await startSupervisor(supervisorCommand({ argv, id, systemd: false })))
        ? 'detached'
        : null
  if (!supervisor) throw new Error(`worker ${id} supervisor did not start`)
  for (let attempt = 0; attempt < 100; attempt += 1) {
    await sleep(100)
    try {
      const record = readJob(jobsDir, id)
      if (record.progress !== `Starting ${engine}`) {
        return { ok: true, record, supervisor }
      }
    } catch {}
  }
  throw new Error(`worker ${id} did not start; see ${join(jobsDir, `${id}.log`)}`)
}

async function main(argv = process.argv.slice(2)) {
  try {
    const flags = parseLaunchArgs(argv)
    const result =
      flags.wait === true ? await runLaunch({ flags }) : await launchInBackground(argv, flags)
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    return 0
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    return 1
  }
}

const entry = process.argv[1]?.replace(/\\/g, '/')
if (entry?.endsWith('/launch.mjs') || entry?.endsWith('/jobs/scripts/launch.mjs')) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      process.stderr.write(`${err instanceof Error ? err.message : err}\n`)
      process.exit(1)
    },
  )
}

export { main }
