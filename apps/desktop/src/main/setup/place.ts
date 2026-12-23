import type { ShellExec } from '@chaeyn/classify-runner'
import {
  CLASSIFY_SERVER_PORT,
  type ClassifyServerPairResult,
  type ClassifyServerReach,
} from '../../shared/connection'
import {
  placeError,
  placeStages,
  type PlaceEvent,
  type PlaceOutcome,
  type PlaceStage,
  type ServerPlace,
} from '../../shared/setup'
import {
  installFailureReason,
  issuePairCode,
  SERVER_DIR,
  SERVER_INSTALL_ARGS,
  type InstallRun,
} from './server-install'

const MIN_NODE_MAJOR = 24
const MIN_TMUX = [3, 2] as const
const MIN_FREE_KB = 1024 * 1024

export const PLACE_PROBE_SCRIPT = `set -u
n=$(ls -d "$HOME"/.nvm/versions/node/*/bin 2>/dev/null | sort -V | tail -n 1)
PATH="\${n:+$n:}$PATH:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin"; export PATH
os=$(uname -s 2>/dev/null || echo unknown)
echo "os $os"
if command -v node >/dev/null 2>&1; then echo "node $(node -p process.versions.node 2>/dev/null)"; fi
if command -v npm >/dev/null 2>&1; then echo "npm yes"; fi
if command -v tmux >/dev/null 2>&1; then echo "tmux $(tmux -V 2>/dev/null)"; fi
echo "free $(df -Pk "$HOME" 2>/dev/null | awk 'NR==2 {print $4}')"
d="${SERVER_DIR}"
if [ -x "$d/bin/maru" ] && [ -d "$d/app" ]; then echo "server $(head -n 1 "$d/version" 2>/dev/null)"; fi
c="\${MARU_HOME:-$HOME/.maru}/config.json"
if [ -r "$c" ]; then echo "config $(tr -d ' \\n' < "$c")"; fi
if [ "$os" = Linux ] && command -v loginctl >/dev/null 2>&1; then echo "linger $(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null)"; fi
exit 0
`

interface PlaceProbe {
  readonly os: string
  readonly node: string | null
  readonly npm: boolean
  readonly tmux: string | null
  readonly freeKb: number | null
  readonly server: string | null
  readonly port: number
  readonly linger: boolean | null
}

function configPort(json: string | undefined): number {
  try {
    const port = (JSON.parse(json ?? '') as { port?: unknown }).port
    return typeof port === 'number' && Number.isInteger(port) && port > 0 && port < 65536
      ? port
      : CLASSIFY_SERVER_PORT
  } catch {
    return CLASSIFY_SERVER_PORT
  }
}

export function parsePlaceProbe(stdout: string): PlaceProbe {
  const fields = new Map<string, string>()
  for (const line of stdout.split('\n')) {
    const match = /^(\w+) ?(.*)$/.exec(line.trim())
    if (match?.[1]) fields.set(match[1], (match[2] ?? '').trim())
  }
  const free = Number.parseInt(fields.get('free') ?? '', 10)
  const linger = fields.get('linger')
  return {
    os: fields.get('os') ?? 'unknown',
    node: fields.get('node') || null,
    npm: fields.has('npm'),
    tmux: fields.get('tmux')?.replace(/^tmux\s+/, '') || null,
    freeKb: Number.isFinite(free) ? free : null,
    server: fields.has('server') ? fields.get('server') || 'unknown version' : null,
    port: configPort(fields.get('config')),
    linger: linger === 'yes' ? true : linger === 'no' ? false : null,
  }
}

function versionAtLeast(version: string, min: readonly number[]): boolean {
  const parts = (/(\d+(?:\.\d+)*)/.exec(version)?.[1] ?? '').split('.').map(Number)
  for (const [index, need] of min.entries()) {
    const have = parts[index] ?? 0
    if (have !== need) return have > need
  }
  return true
}

export function placeBlockers(probe: PlaceProbe): string[] {
  const blockers: string[] = []
  if (probe.os !== 'Linux' && probe.os !== 'Darwin') {
    blockers.push(`Classify Server runs on Linux or macOS, not ${probe.os}.`)
  }
  if (!probe.node) blockers.push(`Node ${String(MIN_NODE_MAJOR)} or newer is not installed.`)
  else if (!versionAtLeast(probe.node, [MIN_NODE_MAJOR])) {
    blockers.push(
      `Node is ${probe.node}; Classify Server needs ${String(MIN_NODE_MAJOR)} or newer.`,
    )
  }
  if (!probe.npm) blockers.push('npm is not installed.')
  if (!probe.tmux) blockers.push('tmux 3.2 or newer is not installed.')
  else if (!versionAtLeast(probe.tmux, MIN_TMUX)) {
    blockers.push(`tmux is ${probe.tmux}; Classify Server needs 3.2 or newer.`)
  }
  if (!probe.server && probe.freeKb !== null && probe.freeKb < MIN_FREE_KB) {
    blockers.push('Less than 1 GB is free in the home folder.')
  }
  return blockers
}

export interface PlaceHost {
  readonly label: string
  readonly exec: ShellExec
  readonly run: InstallRun
  reach(port: number): ClassifyServerReach
}

export interface PlaceDeps {
  readonly host: PlaceHost | null
  readonly script: () => Promise<string | null>
  readonly pairAt: (reach: ClassifyServerReach, code: string) => Promise<ClassifyServerPairResult>
  readonly deviceName: string
  readonly emit: (event: PlaceEvent) => void
  readonly signal: AbortSignal
  readonly sleep?: (ms: number) => Promise<void>
}

type StageResult = { ok: true } | { ok: false; reason: string }

interface HostRun {
  probe: PlaceProbe | null
  code: string | null
}

const OK: StageResult = { ok: true }

async function probeHost(host: PlaceHost, run: HostRun): Promise<PlaceProbe | string> {
  if (run.probe) return run.probe
  const result = await host.exec(PLACE_PROBE_SCRIPT)
  if (!result.ok) return result.problem
  run.probe = parsePlaceProbe(result.stdout)
  return run.probe
}

function macHostRefusal(host: string): string {
  return `${host} is a Mac. Install the Classify app there; it runs Classify Server.`
}

async function checkHost(
  place: ServerPlace,
  host: PlaceHost,
  run: HostRun,
  deps: PlaceDeps,
): Promise<StageResult> {
  const line = (text: string) => deps.emit({ kind: 'line', stage: 'check', line: text })
  line(`Checking ${host.label}…`)
  const probe = await probeHost(host, run)
  if (typeof probe === 'string') return { ok: false, reason: probe }
  if (place.kind === 'ssh' && probe.os === 'Darwin' && !probe.server) {
    return { ok: false, reason: macHostRefusal(host.label) }
  }
  const blockers = placeBlockers(probe)
  if (blockers.length > 0) return { ok: false, reason: blockers.join(' ') }
  line(`${probe.os}, Node ${probe.node ?? '?'}, tmux ${probe.tmux ?? '?'}.`)
  if (probe.server) {
    deps.emit({
      kind: 'note',
      text: `${host.label} already runs Classify. This app will pair with it.`,
    })
  }
  if (probe.linger === false) {
    deps.emit({
      kind: 'note',
      text: `Classify Server on ${host.label} stops when you sign out of it. To keep it running, run there: sudo loginctl enable-linger $USER`,
    })
  }
  return OK
}

async function installHost(host: PlaceHost, run: HostRun, deps: PlaceDeps): Promise<StageResult> {
  const probe = await probeHost(host, run)
  if (typeof probe === 'string') return { ok: false, reason: probe }
  const line = (text: string) => deps.emit({ kind: 'line', stage: 'install', line: text })
  if (probe.server) {
    line(`Classify Server is already installed (${probe.server}).`)
    return OK
  }
  const script = await deps.script()
  if (script === null) {
    return { ok: false, reason: 'This build of Classify does not include the installer script.' }
  }
  const result = await host.run(script, SERVER_INSTALL_ARGS, line, deps.signal)
  if (deps.signal.aborted || result.exitCode === 0) {
    run.probe = null
    return OK
  }
  return { ok: false, reason: installFailureReason(result.stderr, result.exitCode, host.label) }
}

async function startHost(host: PlaceHost, run: HostRun, deps: PlaceDeps): Promise<StageResult> {
  deps.emit({ kind: 'line', stage: 'start', line: 'Waiting for Classify Server to answer…' })
  run.code = await issuePairCode({ ...deps, exec: host.exec })
  if (run.code || deps.signal.aborted) return OK
  return {
    ok: false,
    reason: `Classify Server is installed on ${host.label}, but it does not answer. Run classify service install there, then try again.`,
  }
}

async function connectHost(host: PlaceHost, run: HostRun, deps: PlaceDeps): Promise<StageResult> {
  run.code ??= await issuePairCode({ ...deps, exec: host.exec })
  if (deps.signal.aborted) return OK
  if (!run.code) {
    return { ok: false, reason: `Classify Server on ${host.label} did not give a pairing code.` }
  }
  const probe = await probeHost(host, run)
  if (typeof probe === 'string') return { ok: false, reason: probe }
  deps.emit({ kind: 'line', stage: 'connect', line: `Pairing this app with ${host.label}…` })
  const paired = await deps.pairAt(host.reach(probe.port), run.code)
  return paired.ok ? OK : { ok: false, reason: paired.error }
}

async function runStage(
  place: ServerPlace,
  stage: PlaceStage,
  run: HostRun,
  deps: PlaceDeps,
): Promise<StageResult> {
  if (place.kind === 'address') {
    if (stage === 'check') {
      const error = placeError(place)
      return error ? { ok: false, reason: error } : OK
    }
    deps.emit({ kind: 'line', stage, line: `Pairing this app with ${place.url}…` })
    const paired = await deps.pairAt({ kind: 'address', url: place.url }, place.code)
    return paired.ok ? OK : { ok: false, reason: paired.error }
  }
  const host = deps.host
  if (!host) return { ok: false, reason: 'That place is not available.' }
  switch (stage) {
    case 'check':
      return checkHost(place, host, run, deps)
    case 'install':
      return installHost(host, run, deps)
    case 'start':
      return startHost(host, run, deps)
    case 'connect':
      return connectHost(host, run, deps)
  }
}

export async function runPlace(
  place: ServerPlace,
  from: PlaceStage,
  deps: PlaceDeps,
): Promise<PlaceOutcome> {
  const stages = placeStages(place)
  const start = stages.indexOf(from)
  if (start < 0) return { kind: 'failed', stage: from, reason: 'That stage does not apply here.' }
  const run: HostRun = { probe: null, code: null }
  for (const stage of stages.slice(start)) {
    if (deps.signal.aborted) return { kind: 'cancelled' }
    deps.emit({ kind: 'stage', stage })
    const result = await runStage(place, stage, run, deps)
    if (deps.signal.aborted) return { kind: 'cancelled' }
    if (!result.ok) return { kind: 'failed', stage, reason: result.reason }
  }
  return { kind: 'connected' }
}

export function sshConfigHosts(text: string): string[] {
  const hosts = new Set<string>()
  for (const line of text.split('\n')) {
    const match = /^\s*Host\s+(.+)$/i.exec(line)
    if (!match?.[1]) continue
    for (const name of match[1].split(/\s+/)) {
      if (name && !/[*?!]/.test(name)) hosts.add(name)
    }
  }
  return [...hosts]
}
