import { posix } from 'node:path'
import { parseRunId, type RunId } from './model.js'
import { byStart, toRunRecord, type RunFiles, type RunRecord } from './discovery.js'
import { shellQuote } from './shell.js'
import { windowKey } from './tmux-target.js'
import { lastLine, screenLastLine } from './tty-log.js'

export interface RemoteRunsConfig {
  readonly root: string
  readonly defaultSession: string
}

const HEAD_BYTES = 512
const RESULT_LINE_BYTES = 400
const TAIL_BYTES = 2048
const SCREEN_LINES = 15
const TEXT_FILES = ['started_at', 'ended_at', 'exit_code', 'tmux_target', 'meta.txt']
const MARKERS = ['.done', '.stopped', '.reported', 'run.sh']

export function remotePath(path: string): string {
  return path.startsWith('~/') ? `"$HOME"/${shellQuote(path.slice(2))}` : shellQuote(path)
}








export function discoveryScript(config: RemoteRunsConfig): string {
  const files = TEXT_FILES.map(shellQuote).join(' ')
  const markers = MARKERS.map(shellQuote).join(' ')
  return `set -u
session=${shellQuote(config.defaultSession)}
b64() { base64 | tr -d '\\n'; }
echo 'maru-runs 1'
if command -v tmux >/dev/null 2>&1; then
  tmux -u list-windows -a -F 'W	#{session_name}	#{window_name}	#{pane_dead}' 2>/dev/null
else
  echo 'E	no-tmux'
fi
cd ${remotePath(config.root)} 2>/dev/null || { echo 'E	no-root'; exit 0; }
if command -v tmux >/dev/null 2>&1; then
  seen_workers='|'
  for k in *; do
    case $k in *[!A-Za-z0-9._-]*|-*|.*) continue ;; esac
    [ -f "$k/started_at" ] || continue
    t=$(head -n 1 "$k/tmux_target" 2>/dev/null || true)
    s=\${t%%:*}
    case $s in
      maru-w-*)
        case "$seen_workers" in
          *"|$s|"*) ;;
          *) seen_workers="$seen_workers$s|" ;;
        esac ;;
      *) s='' ;;
    esac
  done
  printf '%s\\n' "$seen_workers" | tr '|' '\\n' | while IFS= read -r s; do
    [ -n "$s" ] || continue
    tmux -u -L "$s" list-windows -a -F 'W	#{session_name}	#{window_name}	#{pane_dead}' 2>/dev/null
  done
fi
for k in *; do
  case $k in *[!A-Za-z0-9._-]*|-*|.*) continue ;; esac
  [ -f "$k/started_at" ] || continue
  printf 'R\\t%s\\n' "$k"
  for f in ${files}; do
    [ -f "$k/$f" ] && { printf 'F\\t%s\\t' "$f"; head -c ${String(HEAD_BYTES)} "$k/$f" | b64; echo; }
  done
  for f in ${markers}; do [ -e "$k/$f" ] && printf 'X\\t%s\\n' "$f"; done
  for f in result.md tty.log; do
    [ -f "$k/$f" ] && printf 'T\\t%s\\t%s\\n' "$f" "$(date -r "$k/$f" +%s 2>/dev/null)"
  done
  if [ -f "$k/result.md" ]; then
    printf 'F\\tresult.md\\t'
    grep -m 1 '[^[:space:]]' "$k/result.md" | head -c ${String(RESULT_LINE_BYTES)} | b64
    echo
    continue
  fi
  t=$(head -n 1 "$k/tmux_target" 2>/dev/null || true)
  run_session=\${t%%:*}
  [ -n "$run_session" ] || run_session=$session
  case $run_session in
    maru-w-*) screen=$(tmux -u -L "$run_session" capture-pane -p -J -t "=$run_session:=$k" 2>/dev/null | tail -n ${String(SCREEN_LINES)}) ;;
    *) screen=$(tmux -u capture-pane -p -J -t "=$run_session:=$k" 2>/dev/null | tail -n ${String(SCREEN_LINES)}) ;;
  esac
  if [ -n "$screen" ]; then
    printf 'P\\t'; printf '%s\\n' "$screen" | b64; echo
  elif [ -f "$k/tty.log" ]; then
    printf 'L\\t'; tail -c ${String(TAIL_BYTES)} "$k/tty.log" | b64; echo
  fi
done
exit 0
`
}

export interface Discovery {
  readonly records: RunRecord[]
  readonly problem: string | null
}

interface Draft {
  text: Map<string, string>
  markers: Set<string>
  times: Map<string, number>
  tail: string | null
  screen: string | null
}

const decode = (value: string) => Buffer.from(value, 'base64').toString('utf8')


export function decodeTail(base64: string, windowBytes: number): string {
  const bytes = Buffer.from(base64, 'base64')
  const text = bytes.toString('utf8')
  if (bytes.length < windowBytes) return text
  const newline = text.indexOf('\n')
  return newline === -1 ? '' : text.slice(newline + 1)
}

function toFiles(draft: Draft): RunFiles {
  const text = (name: string) => draft.text.get(name) ?? null
  const time = (name: string) => {
    const seconds = draft.times.get(name)
    return seconds === undefined ? null : seconds * 1000
  }
  return {
    startedAt: text('started_at'),
    endedAt: text('ended_at'),
    exitCode: text('exit_code'),
    tmuxTarget: text('tmux_target'),
    meta: text('meta.txt'),
    result: text('result.md'),
    resultModifiedAt: time('result.md'),
    done: draft.markers.has('.done'),
    stopped: draft.markers.has('.stopped'),
    reported: draft.markers.has('.reported'),
    hasRunScript: draft.markers.has('run.sh'),
    ttyModifiedAt: time('tty.log'),
    lastLine:
      (draft.screen === null ? null : screenLastLine(decode(draft.screen))) ??
      (draft.tail === null ? null : lastLine(decodeTail(draft.tail, TAIL_BYTES))),
  }
}

export function parseDiscovery(output: string, config: RemoteRunsConfig): Discovery {
  const lines = output.split('\n')
  if (lines[0] !== 'maru-runs 1') {
    return { records: [], problem: 'The runs host answered with something Classify did not expect.' }
  }
  const windows = new Set<string>()
  const drafts = new Map<RunId, Draft>()
  let current: Draft | null = null
  let error: string | null = null

  for (const line of lines.slice(1)) {
    const [tag, a = '', b = '', c = ''] = line.split('\t')
    switch (tag) {
      case 'W':
        if (c !== '1') windows.add(windowKey(a, b))
        break
      case 'E':
        error ??= a
        break
      case 'R': {
        const id = parseRunId(a)
        current = id
          ? { text: new Map(), markers: new Set(), times: new Map(), tail: null, screen: null }
          : null
        if (id && current) drafts.set(id, current)
        break
      }
      case 'F':
        current?.text.set(a, decode(b))
        break
      case 'X':
        current?.markers.add(a)
        break
      case 'T': {
        const seconds = Number(b)
        if (b !== '' && Number.isFinite(seconds)) current?.times.set(a, seconds)
        break
      }
      case 'L':
        if (current) current.tail = a
        break
      case 'P':
        if (current) current.screen = a
        break
    }
  }

  if (error === 'no-root') {
    return {
      records: [],
      problem: `The runs folder ${config.root} does not exist on the runs host.`,
    }
  }
  const alive = (target: { readonly session: string; readonly window: string } | null): boolean =>
    target !== null && windows.has(windowKey(target.session, target.window))
  const records = [...drafts].flatMap(([id, draft]) => {
    const dir = posix.join(config.root, id)
    const record = toRunRecord(id, dir, toFiles(draft), config.defaultSession, alive)
    return record ? [record] : []
  })
  records.sort((x, y) => byStart(x.summary, y.summary))
  const problem =
    error === 'no-tmux'
      ? 'tmux is not installed on the runs host. Open Settings → Setup check to install it.'
      : null
  return { records, problem }
}
