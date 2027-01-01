import { randomBytes } from 'node:crypto'
import { posix } from 'node:path'
import {
  TERMINAL_SESSION,
  parseRunId,
  sessionKey,
  type LaunchEngine,
  type LaunchInput,
  type LocationCapabilities,
  type PlaceSettings,
  type RunEngine,
  type RunId,
  type SessionKey,
  type TerminalSummary,
} from './model.js'
import { remotePath } from './remote-discovery.js'
import { shellJoin, shellQuote } from './shell.js'
import type { RunsSource } from './source.js'
import type { TmuxResult } from './tmux.js'
import { socketOfSession, withTmuxSocket } from './tmux-target.js'

export const ENGINES: Record<
  RunEngine,
  { readonly bins: readonly string[]; readonly label: string }
> = {
  'claude-code': { bins: ['claude'], label: 'Claude Code' },
  cursor: { bins: ['cursor-agent'], label: 'Cursor CLI' },
}

export const LAUNCH_ENGINES: Record<
  LaunchEngine,
  { readonly bins: readonly string[]; readonly label: string }
> = {
  ...ENGINES,
  codex: { bins: ['codex'], label: 'Codex' },
}

const PATH_PRELUDE = `set -u
PATH="$PATH:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin"; export PATH
`

function givenBin(variable: string, bin: string): string {
  return `${variable}=${shellQuote(bin)}; [ -x "$${variable}" ] || ${variable}=''; PATH=${shellQuote(posix.dirname(bin))}":$PATH"; export PATH`
}

function findBin(variable: string, bins: readonly string[]): string {
  const tries = bins.map((bin) => `command -v ${shellQuote(bin)} 2>/dev/null`)
  return `${variable}=$(${tries.join(' || ')})`
}

export function probeScript(): string {
  return `${PATH_PRELUDE}command -v tmux >/dev/null 2>&1 && echo tmux
exit 0
`
}

export function parseProbe(
  stdout: string,
  location: LocationCapabilities['location'],
): LocationCapabilities {
  const lines = new Set(stdout.split('\n').map((line) => line.trim()))
  return { location, tmux: lines.has('tmux'), problem: null }
}

export async function probe(source: RunsSource): Promise<LocationCapabilities> {
  const result = await source.exec('sh -s', probeScript())
  const location = source.location.id
  if (result.ok) return parseProbe(result.stdout, location)
  return { location, tmux: false, problem: result.problem }
}


function shellPath(path: string): string {
  return path === '~' ? '"$HOME"' : remotePath(path)
}

const SLUG_WORDS = 5
const SLUG_MAX = 40
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

export function slugOf(prompt: string): string {
  const words = prompt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter((word) => word !== '')
    .slice(0, SLUG_WORDS)
  const slug = words.join('-').slice(0, SLUG_MAX).replace(/-+$/, '')
  return slug || 'run'
}


export function runKey(prompt: string, now: Date): RunId {
  const pad = (n: number) => String(n).padStart(2, '0')
  const stamp = `${String(now.getFullYear())}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`
  return parseRunId(`${stamp}-${slugOf(prompt)}`) as RunId
}


function delimiterFor(text: string, random: () => string): string {
  const lines = new Set(text.split('\n'))
  for (;;) {
    const candidate = `CLASSIFY_PROMPT_${random()}`
    if (!lines.has(candidate)) return candidate
  }
}







const RUN_SH = `dir=$1
cd "$2" || exit 1
cli=$3
shift 3
if [ -f "$dir/env.sh" ]; then
  set -a
  . "$dir/env.sh"
  set +a
  rm -f "$dir/env.sh"
fi
tmp="$dir/tmp"
[ -d "$tmp" ] || mkdir -m 700 "$tmp" || exit 1
TMPDIR="$tmp"
export TMPDIR
CLASSIFY_RUN_DIR="$dir"
export CLASSIFY_RUN_DIR
"$cli" "$@" -- "$(cat "$dir/prompt.txt")"
code=$?
printf '%s\\n' "$code" > "$dir/exit_code"
date -u +%Y-%m-%dT%H:%M:%SZ > "$dir/ended_at"
`

export interface LaunchPlan {
  readonly place: PlaceSettings
  readonly key: RunId
  readonly engine: LaunchEngine
  readonly folder: string
  readonly prompt: string
  
  readonly ownerSession: string | null
  
  readonly notify: boolean
  readonly env?: Readonly<Record<string, string>>
  readonly envUnset?: readonly string[]
  readonly bin?: string
  readonly args?: readonly string[]
}

export interface CommandLaunchPlan {
  readonly place: PlaceSettings
  readonly key: RunId
  readonly folder: string
  readonly command: string
  readonly progress: string
  readonly workerId: string
  readonly clearProgress?: boolean
  readonly env?: Readonly<Record<string, string>>
  readonly envUnset?: readonly string[]
}

const COMMAND_RUN_SH = `dir=$1
folder=$2
rel=$3
cd "$folder" || exit 1
cwd=$(pwd)
if [ -f "$dir/env.sh" ]; then
  set -a
  . "$dir/env.sh"
  set +a
  rm -f "$dir/env.sh"
fi
tmp="$dir/tmp"
[ -d "$tmp" ] || mkdir -m 700 "$tmp" || exit 1
TMPDIR="$tmp"
export TMPDIR
export CLASSIFY_WORKER_ID=${shellQuote("__WORKER_ID__")}
export CLASSIFY_RUN_DIR="$dir"
export CLASSIFY_WORKER_PROGRESS="$cwd/$rel"
status="$dir/exit_status"
rm -f "$status"
{
  sh -lc "$(cat "$dir/command.txt")" 2>&1
  code=$?
  printf '%s\\n' "$code" > "$status"
} | tee "$dir/output.log"
code=$(cat "$status" 2>/dev/null || true)
case "$code" in ''|*[!0-9]*) code=1 ;; esac
printf '%s\\n' "$code" > "$dir/exit_code"
date -u +%Y-%m-%dT%H:%M:%SZ > "$dir/ended_at"
exit "$code"
`;

export function commandLaunchScript(
  plan: CommandLaunchPlan,
  random = () => randomBytes(8).toString('hex'),
): string {
  const delimiter = delimiterFor(plan.command, random)
  const session = shellQuote(plan.place.session)
  const socket = socketOfSession(plan.place.session)
  const tmux = socket === null ? 'tmux' : `tmux -L ${shellQuote(socket)}`
  const progress = shellQuote(plan.progress)
  const progressVar = `"$folder"/${progress}`
  const clear = plan.clearProgress === true ? 'rm -f "$progress"\n' : ''
  const runSh = COMMAND_RUN_SH.replace('__WORKER_ID__', shellQuote(plan.workerId))
  return `${PATH_PRELUDE}unset TMUX TMUX_PANE
q() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }
command -v tmux >/dev/null 2>&1 || { echo 'E no-tmux'; exit 0; }
cd ${shellPath(plan.folder)} 2>/dev/null || { echo 'E no-folder'; exit 0; }
folder=$(pwd)
progress=${progressVar}
mkdir -p "$(dirname "$progress")" 2>/dev/null || true
${clear}mkdir -p ${shellPath(plan.place.root)} 2>/dev/null && cd ${shellPath(plan.place.root)} || { echo 'E no-root'; exit 0; }
root=$(pwd)
base=${shellQuote(plan.key)}
key=$base
n=1
until mkdir -m 700 "$key" 2>/dev/null; do
  n=$((n + 1))
  [ "$n" -gt 50 ] && { echo 'E exists'; exit 0; }
  key="$base-$n"
done
dir="$root/$key"
mkdir -m 700 "$dir/tmp" || { echo 'E no-root'; exit 0; }
${envFileScript(plan)}cat > "$dir/command.txt" <<'${delimiter}'
${plan.command}
${delimiter}
cat > "$dir/meta.txt" <<'CLASSIFY_META'
engine=command
notify=0
CLASSIFY_META
printf '%s:%s\\n' ${session} "$key" > "$dir/tmux_target"
cat > "$dir/run.sh" <<'CLASSIFY_COMMAND_SH'
${runSh}CLASSIFY_COMMAND_SH
date -u +%Y-%m-%dT%H:%M:%SZ > "$dir/started_at"
chan="classify-start-$key"
cmd="${tmux} wait-for $chan; exec env PATH=$(q "$PATH") sh $(q "$dir/run.sh") $(q "$dir") $(q "$folder") ${progress}"
if ${tmux} has-session -t =${session} 2>/dev/null; then
  ${tmux} new-window -d -t =${session}: -n "$key" -c "$folder" "$cmd"
else
  ${tmux} new-session -d -s ${session} -n "$key" -c "$folder" "$cmd"
fi || { echo 'E tmux'; exit 0; }
echo "W $key"
ready=0
cleanup() {
  if [ "$ready" -eq 0 ]; then
    rm -f "$dir/env.sh"
    ${tmux} wait-for -S "$chan" 2>/dev/null || true
    ${tmux} kill-window -t "=${plan.place.session}:=$key" 2>/dev/null || true
  fi
}
trap 'cleanup' EXIT
${tmux} set-option -w -t "=${plan.place.session}:=$key" alternate-screen off 2>/dev/null || true
${tmux} wait-for -S "$chan"
ready=1
echo "K $key"
`
}

export async function launchCommand(
  source: RunsSource,
  place: PlaceSettings,
  input: Omit<CommandLaunchPlan, 'key' | 'place'>,
  now = new Date(),
): Promise<LaunchOutcome> {
  const plan: CommandLaunchPlan = {
    ...input,
    place,
    key: runKey(input.command, now),
  }
  const result = await source.exec('sh -s', commandLaunchScript(plan))
  if (!result.ok) {
    const id = parseLaunchWindow(result.stdout)
    if (id) await abandonLaunch(source, place.session, id)
    return { ok: false, reason: result.problem }
  }
  const outcome = parseLaunch(result.stdout, source.location.label, 'claude-code')
  if (!outcome.ok) {
    const id = parseLaunchWindow(result.stdout)
    if (id) await abandonLaunch(source, place.session, id)
  }
  return outcome
}

export function isEnvName(name: string): boolean {
  return ENV_NAME.test(name)
}

const ISOLATED_ENV: ReadonlySet<string> = new Set(['TMUX', 'TMUX_PANE'])

function envFileScript(plan: Pick<LaunchPlan, 'env' | 'envUnset'>): string {
  const lines = [
    ...(plan.envUnset ?? []).filter((name) => isEnvName(name) && !ISOLATED_ENV.has(name)).map((name) => `unset ${name}`),
    ...Object.entries(plan.env ?? {})
      .filter(([name]) => isEnvName(name) && !ISOLATED_ENV.has(name))
      .map(([name, value]) => `${name}=${shellQuote(value)}`),
  ]
  if (lines.length === 0) return ''
  return `umask 077
printf '%s\\n' ${lines.map((line) => shellQuote(line)).join(' ')} > "$dir/env.sh"
`
}

function launchArgs(args: readonly string[] = []): string {
  return args.map((arg) => ` $(q ${shellQuote(arg)})`).join('')
}


export function metaTxt(plan: Pick<LaunchPlan, 'engine' | 'ownerSession' | 'notify'>): string {
  const lines = [`engine=${plan.engine}`]
  if (plan.ownerSession) lines.push(`owner_session=${plan.ownerSession}`)
  lines.push(`notify=${plan.notify ? '1' : '0'}`)
  return `${lines.join('\n')}\n`
}






const TRUST_CLAUDE_JS = [
  'const fs=require("fs"),path=require("path"),os=require("os");',
  'const file=path.join(process.env.CLAUDE_CONFIG_DIR||os.homedir(),".claude.json"),folder=process.argv[1];',
  'let config={},mode=0o600;',
  'try{const stat=fs.lstatSync(file);if(!stat.isFile())process.exit(0);mode=stat.mode&0o777;config=JSON.parse(fs.readFileSync(file,"utf8"))}',
  'catch(error){if(error.code!=="ENOENT")process.exit(0)}',
  'if(typeof config!=="object"||config===null||Array.isArray(config))process.exit(0);',
  'const projects=config.projects??={},entry=projects[folder]??={};',
  'if(entry.hasTrustDialogAccepted===true)process.exit(0);',
  'entry.hasTrustDialogAccepted=true;',
  'const temp=file+".classify-"+process.pid;',
  'fs.writeFileSync(temp,JSON.stringify(config,null,2),{mode});fs.renameSync(temp,file)',
].join('')

export function trustFolderScript(engine: LaunchEngine, env: Readonly<Record<string, string>> = {}): string {
  if (engine !== 'claude-code') return ''
  const folder = env['CLAUDE_CONFIG_DIR']
  const config = folder === undefined ? '' : `CLAUDE_CONFIG_DIR=${shellQuote(folder)} `
  return `command -v node >/dev/null 2>&1 && ${config}node -e ${shellQuote(TRUST_CLAUDE_JS)} "$(pwd -P)" >/dev/null 2>&1 || true
`
}

export function launchScript(
  plan: LaunchPlan,
  random = () => randomBytes(8).toString('hex'),
): string {
  const delimiter = delimiterFor(plan.prompt, random)
  const session = shellQuote(plan.place.session)
  const socket = socketOfSession(plan.place.session)
  const tmux = socket === null ? 'tmux' : `tmux -L ${shellQuote(socket)}`
  return `${PATH_PRELUDE}unset TMUX TMUX_PANE
q() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\\\\\''/g")"; }
${plan.bin === undefined ? findBin('cli', LAUNCH_ENGINES[plan.engine].bins) : givenBin('cli', plan.bin)}
[ -n "$cli" ] || { echo 'E no-engine'; exit 0; }
command -v tmux >/dev/null 2>&1 || { echo 'E no-tmux'; exit 0; }
cd ${shellPath(plan.folder)} 2>/dev/null || { echo 'E no-folder'; exit 0; }
folder=$(pwd)
${trustFolderScript(plan.engine, plan.env)}mkdir -p ${shellPath(plan.place.root)} 2>/dev/null && cd ${shellPath(plan.place.root)} || { echo 'E no-root'; exit 0; }
root=$(pwd)
base=${shellQuote(plan.key)}
key=$base
n=1
until mkdir -m 700 "$key" 2>/dev/null; do
  n=$((n + 1))
  [ "$n" -gt 50 ] && { echo 'E exists'; exit 0; }
  key="$base-$n"
done
dir="$root/$key"
mkdir -m 700 "$dir/tmp" || { echo 'E no-root'; exit 0; }
${envFileScript(plan)}cat > "$dir/prompt.txt" <<'${delimiter}'
${plan.prompt}
${delimiter}
printf '\\n\\n---\\nClassify run folder: %s\\nRun id: %s\\nWhen you finish, write a summary of at most 15 lines (what changed, how you verified it, open problems) to %s/result.md, then create %s/.done.\\nWrite result.md and .done only in this run folder; do not write them in the working folder or in any other run folder. The environment variable CLASSIFY_RUN_DIR names this same folder.\\n' "$dir" "$key" "$dir" "$dir" >> "$dir/prompt.txt"
cat > "$dir/meta.txt" <<'CLASSIFY_META'
${metaTxt(plan)}CLASSIFY_META
printf '%s:%s\\n' ${session} "$key" > "$dir/tmux_target"
cat > "$dir/run.sh" <<'CLASSIFY_RUN_SH'
${RUN_SH}CLASSIFY_RUN_SH
date -u +%Y-%m-%dT%H:%M:%SZ > "$dir/started_at"
chan="classify-start-$key"
cmd="${tmux} wait-for $chan; exec env PATH=$(q "$PATH") sh $(q "$dir/run.sh") $(q "$dir") $(q "$folder") $(q "$cli")${launchArgs(plan.args)}"
if ${tmux} has-session -t =${session} 2>/dev/null; then
  ${tmux} new-window -d -t =${session}: -n "$key" -c "$folder" "$cmd"
else
  ${tmux} new-session -d -s ${session} -n "$key" -c "$folder" "$cmd"
fi || { echo 'E tmux'; exit 0; }
echo "W $key"
ready=0
cleanup() {
  if [ "$ready" -eq 0 ]; then
    rm -f "$dir/env.sh"
    ${tmux} wait-for -S "$chan" 2>/dev/null || true
    ${tmux} kill-window -t "=${plan.place.session}:=$key" 2>/dev/null || true
  fi
}
trap 'cleanup' EXIT
${tmux} set-option -w -t "=${plan.place.session}:=$key" alternate-screen off 2>/dev/null || true
${tmux} pipe-pane -t "=${plan.place.session}:=$key" "cat >> $(q "$dir/tty.log")" || exit 1
${tmux} wait-for -S "$chan"
ready=1
echo "K $key"
`
}

const LAUNCH_PROBLEMS: Record<string, (label: string, engine: LaunchEngine) => string> = {
  'no-engine': (label, engine) => `${LAUNCH_ENGINES[engine].label} is not installed on ${label}.`,
  'no-tmux': (label) =>
    `tmux is not installed on ${label}. Runs need tmux. Open Settings → Setup check to install it.`,
  'no-folder': (label) => `That folder does not exist on ${label}.`,
  'no-root': (label) => `Classify could not create the runs folder on ${label}.`,
  exists: () => 'A run with that name already exists. Try again in a minute.',
  tmux: (label) => `tmux on ${label} could not open the run’s window.`,
}

export type LaunchOutcome =
  { readonly ok: true; readonly id: RunId } | { readonly ok: false; readonly reason: string }

export function parseLaunch(stdout: string, label: string, engine: LaunchEngine): LaunchOutcome {
  for (const line of stdout.split('\n')) {
    const [tag, value = ''] = line.split(' ')
    if (tag === 'K') {
      const id = parseRunId(value)
      if (id) return { ok: true, id }
    }
    if (tag === 'E') {
      const describe = LAUNCH_PROBLEMS[value]
      return { ok: false, reason: describe ? describe(label, engine) : `Could not start the run.` }
    }
  }
  return { ok: false, reason: `Could not start the run on ${label}.` }
}


export function parseLaunchWindow(stdout: string): RunId | null {
  for (const line of stdout.split('\n')) {
    const [tag, value = ''] = line.split(' ')
    if (tag === 'W' || tag === 'K') {
      const id = parseRunId(value)
      if (id) return id
    }
  }
  return null
}





export async function abandonLaunch(source: RunsSource, session: string, id: RunId): Promise<void> {
  await source.tmux(withTmuxSocket(session, ['wait-for', '-S', `classify-start-${id}`]))
  await source.tmux(withTmuxSocket(session, ['kill-window', '-t', `=${session}:=${id}`]))
}

export async function launch(
  source: RunsSource,
  place: PlaceSettings,
  input: Omit<LaunchInput, 'location'>,
  now = new Date(),
): Promise<LaunchOutcome> {
  const plan: LaunchPlan = {
    place,
    key: runKey(input.prompt, now),
    engine: input.engine,
    folder: input.folder,
    prompt: input.prompt,
    ownerSession: input.ownerSession ?? null,
    notify: input.notify !== false,
    ...(input.env === undefined ? {} : { env: input.env }),
    ...(input.envUnset === undefined ? {} : { envUnset: input.envUnset }),
    ...(input.bin === undefined ? {} : { bin: input.bin }),
    ...(input.args === undefined ? {} : { args: input.args }),
  }
  const result = await source.exec('sh -s', launchScript(plan))
  if (!result.ok) {
    const id = parseLaunchWindow(result.stdout)
    if (id) await abandonLaunch(source, place.session, id)
    return { ok: false, reason: result.problem }
  }
  const outcome = parseLaunch(result.stdout, source.location.label, input.engine)
  if (!outcome.ok) {
    const id = parseLaunchWindow(result.stdout)
    if (id) await abandonLaunch(source, place.session, id)
  }
  return outcome
}

const TERMINAL_PREFIX = 'term-'

function terminalName(cwd: string | null, id: string): string {
  if (!cwd) return id
  return posix.basename(cwd) || cwd
}

export function terminalKey(source: RunsSource, id: RunId): SessionKey {
  return sessionKey({ kind: 'term', location: source.location.id, id })
}


export interface TerminalsRead {
  readonly result: TmuxResult
  readonly lines: number
  readonly terminals: readonly TerminalSummary[]
}


export async function listTerminals(
  source: RunsSource,
  onRead?: (read: TerminalsRead) => void,
): Promise<TerminalSummary[] | null> {
  const local = source.location.kind === 'local'
  const result = await source.tmux(
    withTmuxSocket(
      TERMINAL_SESSION,
      [
        'list-windows',
        '-t',
        `=${TERMINAL_SESSION}`,
        '-F',
        '#{@maru-id}\t#{window_name}\t#{pane_current_path}\t#{pane_dead}\t#{pane_dead_status}',
      ],
      local,
    ),
  )
  if (!result.ok) {
    onRead?.({ result, lines: 0, terminals: [] })
    return result.unanswered ? null : []
  }
  const lines = result.stdout.split('\n').filter((line) => line !== '')
  const terminals: TerminalSummary[] = []
  for (const line of lines) {
    const [runId = '', name = '', path = '', dead = '', deadStatus = ''] = line.split('\t')
    const id = parseRunId(runId) ?? (name.startsWith(TERMINAL_PREFIX) ? parseRunId(name) : null)
    if (!id) continue
    const cwd = path || null
    let ended: TerminalSummary['ended']
    if (dead === '1') {
      const status = Number.parseInt(deadStatus.trim(), 10)
      const captured = await source.tmux(
        withTmuxSocket(
          TERMINAL_SESSION,
          [
            'capture-pane',
            '-p',
            '-S',
            '-',
            '-E',
            '-',
            '-t',
            `=${TERMINAL_SESSION}:=${id}`,
          ],
          local,
        ),
      )
      ended = {
        code: Number.isInteger(status) ? status : null,
        output: captured.ok ? outputTail(captured.stdout) : '',
      }
    }
    terminals.push({
      key: terminalKey(source, id),
      location: source.location.id,
      name: terminalName(cwd, id),
      cwd,
      persistent: true,
      ...(ended === undefined ? {} : { ended }),
    })
  }
  onRead?.({ result, lines: lines.length, terminals })
  return terminals
}

function outputTail(text: string, maxChars = 2000): string {
  const trimmed = text.replace(/[ \t]+\n/g, '\n').replace(/\n+$/, '')
  return trimmed.length <= maxChars ? trimmed : trimmed.slice(-maxChars)
}

export function newTerminalId(random = () => randomBytes(3).toString('hex')): RunId {
  return parseRunId(`${TERMINAL_PREFIX}${Date.now().toString(36)}-${random()}`) as RunId
}

export function openTerminalScript(
  id: RunId,
  folder: string,
  shell?: string,
  command?: readonly string[],
  local = false,
): string {
  const name = shellQuote(id)
  const session = shellQuote(TERMINAL_SESSION)
  const socket = socketOfSession(TERMINAL_SESSION, local)
  const tmux = socket === null ? 'tmux' : `tmux -L ${shellQuote(socket)}`
  const shellWord = shell === undefined ? '"${SHELL:-/bin/sh}"' : shellQuote(shell)
  const typed =
    command === undefined || command.length === 0
      ? ''
      : `${tmux} send-keys -t =${session}:=${name} -l -- ${shellQuote(shellJoin(command))} || { echo 'E tmux'; exit 0; }
${tmux} send-keys -t =${session}:=${name} Enter || { echo 'E tmux'; exit 0; }
`
  return `${PATH_PRELUDE}cd ${shellPath(folder)} 2>/dev/null || { echo 'E no-folder'; exit 0; }
command -v tmux >/dev/null 2>&1 || { echo 'E no-tmux'; exit 0; }
dir=$(pwd)
if ${tmux} has-session -t =${session} 2>/dev/null; then
  ${tmux} new-window -d -t =${session}: -n ${name} -c "$dir" 'sleep 86400'
else
  ${tmux} new-session -d -s ${session} -n ${name} -c "$dir" 'sleep 86400'
fi || { echo 'E tmux'; exit 0; }
${tmux} set-option -w -t =${session}:=${name} remain-on-exit on
${tmux} set-option -w -t =${session}:=${name} automatic-rename off
${tmux} set-option -w -t =${session}:=${name} allow-rename off
${tmux} set-option -w -t =${session}:=${name} alternate-screen off
${tmux} set-option -w -t =${session}:=${name} @maru-id ${name}
${tmux} respawn-window -k -t =${session}:=${name} -c "$dir" ${shellWord} -l || { echo 'E tmux'; exit 0; }
${typed}printf 'D\\t%s\\t%s\\n' "$(command -v tmux)" "$(tmux -V 2>&1)"
printf 'O\\t%s\\n' "$dir"
`
}

export type OpenOutcome =
  | { readonly ok: true; readonly cwd: string }
  | { readonly ok: false; readonly missing: 'tmux' | 'folder' | 'other' }


export function openTerminalTmux(stdout: string): string | null {
  for (const line of stdout.split('\n')) {
    const [tag, path = '', version = ''] = line.split('\t')
    if (tag === 'D') return `${path} (${version})`.slice(0, 200)
  }
  return null
}

export function parseOpenTerminal(stdout: string): OpenOutcome {
  for (const line of stdout.split('\n')) {
    const [tag, value = ''] = line.split('\t')
    if (tag === 'O') return { ok: true, cwd: value }
    if (line === 'E no-tmux') return { ok: false, missing: 'tmux' }
    if (line === 'E no-folder') return { ok: false, missing: 'folder' }
  }
  return { ok: false, missing: 'other' }
}
