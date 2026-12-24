import { spawn, type ChildProcess } from "node:child_process";
import { chmod, mkdir } from "node:fs/promises";
import { PassThrough, type Readable, type Writable } from "node:stream";
import { DEFAULT_RUNS_SESSION, describeSshFailure, remotePath, shellQuote, sshErrorLine, sshOptions } from "@chaeyn/classify-runner";
import type { AcpEndSignal } from "./acp-end.js";

const KILL_AFTER_MS = 1_000;
const REMOTE_STOP_MS = 15_000;
const DIRECTORY_MODE = 0o700;
const STDERR_MAX = 8_192;
const START_PID_MS = 5_000;
const WINDOW_MAX = 128;
const DEFAULT_MIN_MS = 1_000;
const DEFAULT_MAX_MS = 30_000;
const DEFAULT_LIMIT_MS = 600_000;
const TIMING_MIN = 50;
const TIMING_MAX = 3_600_000;
const PGID_LINE = /^classify-acp-pgid ([1-9][0-9]{0,9})$/;
const EXIT_LINE = /^classify-acp-exit ([0-9]+)$/;
const NO_FOLDER = "classify-acp: no-folder";
const NOT_INSTALLED = "classify-acp: not-installed";
const NO_TMUX = "classify-acp: no-tmux";
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const PGID_VALUE = /^[1-9][0-9]{0,9}$/;

const REMOTE_PATH_DIRS = "$HOME/.grok/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$HOME/.npm-global/bin";

export const RECONNECTING_PREFIX = "reconnecting to ";

export interface AcpTransport {
  readonly stdout: Readable;
  readonly stdin: Writable;
  readonly stderr: Readable | null;
  readonly exited: Promise<number | null>;
  failure(): string | null;
  endSignal(): AcpEndSignal | null;
  stop(): Promise<void>;
}

interface LocalAcpSpawn {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
}

interface SshAcpTarget {
  readonly host: string;
  readonly deviceName: string;
  readonly socketDir: string;
  readonly folder: string;
  readonly command: readonly string[];
  readonly remoteEnv: Readonly<Record<string, string>>;
  readonly localEnv: NodeJS.ProcessEnv;
  readonly label: string;
  readonly window: string;
  readonly onLink?: (progress: string | null) => void;
}

interface ReconnectTiming {
  readonly minMs: number;
  readonly maxMs: number;
  readonly limitMs: number;
}

export function remoteAgentPathPrelude(): string {
  return `if [ -d "$HOME/.nvm/versions/node" ]; then
  for _classify_nvm in "$HOME"/.nvm/versions/node/*/bin; do
    [ -d "$_classify_nvm" ] || continue
    PATH="$_classify_nvm:$PATH"
  done
  unset _classify_nvm
fi
PATH="${REMOTE_PATH_DIRS}:$PATH"
export PATH`;
}

export function acpRelayWindow(workerId: string): string {
  const cleaned = workerId.replace(/[^A-Za-z0-9._-]/g, "").replace(/^-+/, "");
  const body = cleaned.length > 0 ? cleaned : "worker";
  return `acp-${body}`.slice(0, WINDOW_MAX);
}

function reconnectingProgress(deviceName: string): string {
  return `${RECONNECTING_PREFIX}${deviceName}…`;
}

export function sshReconnectTiming(env: NodeJS.ProcessEnv): ReconnectTiming {
  return {
    minMs: clampMs(env["CLASSIFY_ACP_RECONNECT_MIN_MS"], DEFAULT_MIN_MS),
    maxMs: clampMs(env["CLASSIFY_ACP_RECONNECT_MAX_MS"], DEFAULT_MAX_MS),
    limitMs: clampMs(env["CLASSIFY_ACP_RECONNECT_LIMIT_MS"], DEFAULT_LIMIT_MS),
  };
}

export function nextReconnectDelay(current: number, maxMs: number): number {
  return Math.min(maxMs, current * 2);
}

export function localAcpTransport(spawned: LocalAcpSpawn): AcpTransport {
  const child = spawn(spawned.command, [...spawned.args], {
    cwd: spawned.cwd,
    env: spawned.env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  return fromChild(child, () => null, (error) => error.message);
}

export async function openSshAcpTransport(target: SshAcpTarget): Promise<AcpTransport> {
  await mkdir(target.socketDir, { recursive: true, mode: DIRECTORY_MODE });
  await chmod(target.socketDir, DIRECTORY_MODE);
  const link = createLink(target);
  void maintain(link).catch((error: unknown) => {
    if (link.failure === null) link.failure = error instanceof Error ? error.message : "the ssh connection failed";
    finishLink(link, null, "transport-close");
  });
  return {
    stdout: link.stdout,
    stdin: link.stdin,
    stderr: link.stderr,
    exited: link.exited,
    failure: () => link.failure,
    endSignal: () => link.endSignal,
    stop: () => stopLink(link),
  };
}

export function sshAcpCommand(target: Pick<SshAcpTarget, "folder" | "command" | "remoteEnv" | "window">): string {
  const bin = target.command[0] ?? "";
  const dir = runDir(target.window);
  const prelude = loginPathPrelude();
  return `set -u
cd ${shellFolder(target.folder)} 2>/dev/null || { echo '${NO_FOLDER}' >&2; exit 127; }
${prelude}
command -v tmux >/dev/null 2>&1 || { echo '${NO_TMUX}' >&2; exit 127; }
command -v ${shellQuote(bin)} >/dev/null 2>&1 || { echo '${NOT_INSTALLED}' >&2; exit 127; }
dir=${dir}
if [ -f "$dir/pgid" ]; then
  _classify_old=$(sed -n 's/^classify-acp-pgid //p' "$dir/pgid" | head -n 1 | tr -d '[:space:]')
  case "\${_classify_old:-}" in
    ''|*[!0-9]*) ;;
    *) kill -TERM -"$_classify_old" 2>/dev/null || true; kill -KILL -"$_classify_old" 2>/dev/null || true ;;
  esac
  unset _classify_old
fi
${tmuxBin()} kill-window -t ${shellQuote(tmuxTarget(target.window))} 2>/dev/null || true
rm -rf "$dir"
mkdir -p "$dir"
mkfifo "$dir/to-agent"
: > "$dir/from-agent"
cat > "$dir/agent.sh" << 'CLASSIFY_AGENT_END'
${agentScript(target)}
CLASSIFY_AGENT_END
cat > "$dir/attach.sh" << 'CLASSIFY_ATTACH_END'
${attachScript(target.window)}
CLASSIFY_ATTACH_END
_classify_user_shell=\${SHELL:-/bin/sh}
printf '%s\\n' "$_classify_user_shell" > "$dir/shell"
# tmux runs the window command with $SHELL -c. A SHELL that ignores -c would
# never start the agent, so a new server uses /bin/sh. The saved shell is the
# login shell the agent script puts on PATH.
if ${tmuxBin()} has-session -t =${DEFAULT_RUNS_SESSION} 2>/dev/null; then
  ${tmuxBin()} new-window -d -t =${DEFAULT_RUNS_SESSION}: -n ${shellQuote(target.window)} /bin/sh "$dir/agent.sh"
else
  SHELL=/bin/sh ${tmuxBin()} new-session -d -s ${DEFAULT_RUNS_SESSION} -n ${shellQuote(target.window)} /bin/sh "$dir/agent.sh"
fi
exec /bin/sh "$dir/attach.sh" 1
`;
}

function agentScript(target: Pick<SshAcpTarget, "folder" | "command" | "remoteEnv" | "window">): string {
  const args = target.command.map((arg) => shellQuote(arg)).join(" ");
  const exports = Object.entries(target.remoteEnv)
    .filter(([name]) => ENV_NAME.test(name))
    .map(([name, value]) => `export ${name}=${shellQuote(value)}`)
    .join("\n");
  const dir = runDir(target.window);
  return `set -u
rm -f "$0"
_classify_saved=$(sed -n '1p' ${dir}/shell 2>/dev/null || true)
if [ -n "\${_classify_saved:-}" ]; then SHELL="$_classify_saved"; export SHELL; fi
unset _classify_saved
cd ${shellFolder(target.folder)} || exit 1
${loginPathPrelude()}
${exports}
mkdir -m 700 -p ${dir}/tmp 2>/dev/null || mkdir -p ${dir}/tmp
TMPDIR=${dir}/tmp
export TMPDIR
exec 3<> ${dir}/to-agent
if command -v setsid >/dev/null 2>&1; then
  setsid ${args} <&3 >> ${dir}/from-agent 2>/dev/null &
  pid=$!
else
  ${args} <&3 >> ${dir}/from-agent 2>/dev/null &
  pid=$!
fi
echo "classify-acp-pgid $pid" > ${dir}/pgid
wait "$pid"
echo "$?" > ${dir}/exit
`;
}

function attachScript(window: string): string {
  const dir = runDir(window);
  return `set -u
dir=${dir}
offset=$1
case "$offset" in
  ''|*[!0-9]*) offset=1 ;;
esac
# A background command loses stdin unless it is redirected. Keep the ssh input on fd 4.
exec 4<&0
cat > "$dir/to-agent" <&4 &
writer=$!
sent=0
while :; do
  if ! kill -0 "$writer" 2>/dev/null; then
    cat > "$dir/to-agent" <&4 &
    writer=$!
  fi
  if [ "$sent" -eq 0 ] && [ -f "$dir/pgid" ]; then
    cat "$dir/pgid" >&2
    sent=1
  fi
  if [ -f "$dir/exit" ]; then
    size=$(wc -c < "$dir/from-agent" 2>/dev/null | tr -d '[:space:]')
    if [ -n "$size" ] && [ "$size" -ge "$offset" ]; then
      tail -c +"$offset" "$dir/from-agent" 2>/dev/null || true
    fi
    code=$(tr -d '[:space:]' < "$dir/exit")
    echo "classify-acp-exit $code" >&2
    kill "$writer" 2>/dev/null || true
    exit 0
  fi
  size=$(wc -c < "$dir/from-agent" 2>/dev/null | tr -d '[:space:]')
  if [ -n "$size" ] && [ "$size" -ge "$offset" ]; then
    count=$((size - offset + 1))
    tail -c +"$offset" "$dir/from-agent" 2>/dev/null | head -c "$count" 2>/dev/null || true
    offset=$((size + 1))
  fi
  sleep 0.05
done
`;
}

function attachCommand(window: string, offset: number): string {
  const start = Number.isInteger(offset) && offset > 0 ? offset : 1;
  return `exec sh ${runDir(window)}/attach.sh ${String(start)}`;
}

export function sshAcpStopCommand(window: string, pgid: string | null): string {
  const safe = pgid !== null && PGID_VALUE.test(pgid) ? pgid : null;
  const lead =
    safe === null
      ? "kill -TERM 999999999 2>/dev/null || true"
      : `kill -TERM -${safe} 2>/dev/null || true; kill -KILL -${safe} 2>/dev/null || true`;
  const reap =
    safe === null
      ? ""
      : `_classify_i=0; while kill -0 ${safe} 2>/dev/null && [ "$_classify_i" -lt 40 ]; do _classify_i=$((_classify_i + 1)); sleep 0.05; done; unset _classify_i; `;
  return `${lead}; ${reap}${tmuxBin()} kill-window -t ${shellQuote(tmuxTarget(window))} 2>/dev/null || true; true`;
}

function loginPathPrelude(): string {
  return `_classify_shell=\${SHELL:-/bin/sh}
_classify_login_path=$(
  "$_classify_shell" -lc 'printf "CLASSIFY_PATH:%s\\n" "$PATH"' </dev/null 2>/dev/null | sed -n 's/^CLASSIFY_PATH://p' | tail -n 1
)
if [ -n "\${_classify_login_path:-}" ]; then PATH="$_classify_login_path"; fi
unset _classify_login_path _classify_shell
${remoteAgentPathPrelude()}`;
}

function shellFolder(folder: string): string {
  return folder === "~" ? '"$HOME"' : remotePath(folder);
}

function runDir(window: string): string {
  return `"$HOME"/.maru/runs/${shellQuote(window)}`;
}

function tmuxTarget(window: string): string {
  return `=${DEFAULT_RUNS_SESSION}:=${window}`;
}

function tmuxBin(): string {
  return "tmux -f /dev/null -u";
}

function clampMs(value: string | undefined, fallback: number): number {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < TIMING_MIN || parsed > TIMING_MAX) return fallback;
  return parsed;
}

interface SshLink {
  readonly target: SshAcpTarget;
  readonly timing: ReconnectTiming;
  readonly stdout: PassThrough;
  readonly stdin: PassThrough;
  readonly stderr: PassThrough;
  readonly exited: Promise<number | null>;
  offset: number;
  wasUp: boolean;
  downSince: number | null;
  delay: number;
  pgid: string | null;
  failure: string | null;
  endSignal: AcpEndSignal | null;
  stopping: boolean;
  finished: boolean;
  generation: number;
  broken: boolean;
  writing: boolean;
  readonly queue: Buffer[];
  active: ChildProcess | null;
  wake: (() => void) | null;
  resolveExited: (code: number | null) => void;
}

type ConnectOutcome =
  | { readonly kind: "agent-exit"; readonly code: number }
  | { readonly kind: "start-failed"; readonly reason: string; readonly code: number | null }
  | { readonly kind: "dropped"; readonly reason: string; readonly code: number | null; readonly via: "transport-close" | "relay-eof" };

function createLink(target: SshAcpTarget): SshLink {
  const stdout = new PassThrough();
  const stdin = new PassThrough();
  const stderr = new PassThrough();
  ignoreError(stdout);
  ignoreError(stdin);
  ignoreError(stderr);
  const timing = sshReconnectTiming(target.localEnv);
  let resolveExited: (code: number | null) => void = () => undefined;
  const exited = new Promise<number | null>((resolve) => {
    resolveExited = resolve;
  });
  const link: SshLink = {
    target,
    timing,
    stdout,
    stdin,
    stderr,
    exited,
    offset: 1,
    wasUp: false,
    downSince: null,
    delay: timing.minMs,
    pgid: null,
    failure: null,
    endSignal: null,
    stopping: false,
    finished: false,
    generation: 0,
    broken: true,
    writing: false,
    queue: [],
    active: null,
    wake: null,
    resolveExited,
  };
  stdin.on("data", (chunk: Buffer | string) => {
    link.queue.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    pump(link);
  });
  return link;
}

async function maintain(link: SshLink): Promise<void> {
  while (!link.stopping && !link.finished) {
    const outcome = await connectOnce(link).catch((error: unknown): ConnectOutcome =>
      connectFailure(link, error instanceof Error ? error.message : "the ssh connection failed"),
    );
    if (linkEnded(link)) return;
    if (outcome.kind === "agent-exit") {
      finishLink(link, outcome.code, "agent-exit");
      return;
    }
    if (outcome.kind === "start-failed" || !link.wasUp) {
      if (link.failure === null) link.failure = outcome.reason;
      finishLink(link, outcome.code, "transport-close");
      return;
    }
    const now = Date.now();
    if (link.downSince === null) link.downSince = now;
    if (now - link.downSince >= link.timing.limitMs) {
      if (link.failure === null) link.failure = outcome.reason;
      finishLink(link, outcome.code, outcome.via);
      return;
    }
    safeOnLink(link.target, reconnectingProgress(link.target.deviceName));
    await sleep(link, link.delay);
    if (linkEnded(link)) return;
    link.delay = nextReconnectDelay(link.delay, link.timing.maxMs);
  }
}

function connectOnce(link: SshLink): Promise<ConnectOutcome> {
  const reconnecting = link.wasUp;
  const command = reconnecting ? attachCommand(link.target.window, link.offset) : sshAcpCommand(link.target);
  return new Promise((resolve) => {
    const proc = spawn("ssh", [...sshOptions({ host: link.target.host, socketDir: link.target.socketDir }), link.target.host, command], {
      env: link.target.localEnv,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stderrText = "";
    let lineBuf = "";
    let sawExit: number | null = null;
    let sawPgid = false;
    let timedOut = false;
    let settled = false;
    const stdin = proc.stdin;
    const stdout = proc.stdout;
    const stderr = proc.stderr;
    ignoreError(stdin);
    ignoreError(stdout);
    ignoreError(stderr);
    link.generation += 1;
    link.broken = false;
    link.writing = false;
    link.active = proc;
    const startTimer = reconnecting
      ? null
      : setTimeout(() => {
          timedOut = true;
          try {
            proc.kill("SIGKILL");
          } catch {
            return;
          }
        }, START_PID_MS);
    const settle = (outcome: ConnectOutcome): void => {
      if (settled) return;
      settled = true;
      if (startTimer !== null) clearTimeout(startTimer);
      if (link.active === proc) link.active = null;
      link.broken = true;
      link.generation += 1;
      link.writing = false;
      resolve(outcome);
    };
    stdout.on("data", (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      link.offset += buf.length;
      link.stdout.write(buf);
    });
    stderr.setEncoding("utf8");
    stderr.on("data", (chunk: string) => {
      stderrText = tailText(stderrText, chunk);
      lineBuf += chunk;
      const parsed = takeLines(lineBuf);
      lineBuf = parsed.rest;
      for (const line of parsed.lines) noteLine(link, line, reconnecting, { sawPgid: () => sawPgid, setPgid: () => { sawPgid = true; }, setExit: (code) => { sawExit = code; }, clearTimer: () => { if (startTimer !== null) clearTimeout(startTimer); } });
    });
    stdin.on("error", () => {
      link.broken = true;
    });
    proc.on("error", (error: Error) => {
      const reason = spawnFailure(error);
      settle(reconnecting || link.wasUp ? { kind: "dropped", reason, code: null, via: "transport-close" } : { kind: "start-failed", reason, code: null });
    });
    proc.on("close", (code, signal) => {
      if (lineBuf.trim() !== "") {
        noteLine(link, lineBuf, reconnecting, { sawPgid: () => sawPgid, setPgid: () => { sawPgid = true; }, setExit: (exitCode) => { sawExit = exitCode; }, clearTimer: () => undefined });
      }
      settle(classifyClose(link, reconnecting, sawPgid, sawExit, timedOut, code, signal, stderrText));
    });
    pump(link);
  });
}

interface LineState {
  sawPgid: () => boolean;
  setPgid: () => void;
  setExit: (code: number) => void;
  clearTimer: () => void;
}

function noteLine(link: SshLink, line: string, reconnecting: boolean, state: LineState): void {
  const trimmed = line.trim();
  const pgid = PGID_LINE.exec(trimmed);
  const pgidValue = pgid?.[1];
  if (pgidValue !== undefined) {
    link.pgid = pgidValue;
    if (!state.sawPgid() && reconnecting) {
      link.downSince = null;
      link.delay = link.timing.minMs;
      safeOnLink(link.target, null);
    }
    state.setPgid();
    state.clearTimer();
    link.wasUp = true;
    return;
  }
  const exit = EXIT_LINE.exec(trimmed);
  const exitCode = exit?.[1];
  if (exitCode !== undefined) {
    state.setExit(Number(exitCode));
    return;
  }
  if (trimmed === "" || isControlLine(trimmed)) return;
  link.stderr.write(`${trimmed}\n`);
}

function classifyClose(
  link: SshLink,
  reconnecting: boolean,
  sawPgid: boolean,
  sawExit: number | null,
  timedOut: boolean,
  code: number | null,
  signal: NodeJS.Signals | null,
  stderrText: string,
): ConnectOutcome {
  if (sawExit !== null) return { kind: "agent-exit", code: sawExit };
  const reason = closeReason(link, timedOut, code, signal, stderrText);
  if (!reconnecting && !sawPgid) return { kind: "start-failed", reason, code };
  return { kind: "dropped", reason, code, via: dropVia(timedOut, code, signal, stderrText) };
}

function dropVia(timedOut: boolean, code: number | null, signal: NodeJS.Signals | null, stderrText: string): "transport-close" | "relay-eof" {
  if (timedOut || signal !== null || code === 255 || sshDetail(stderrText) !== null) return "transport-close";
  if (code === 0) return "relay-eof";
  return "transport-close";
}

function connectFailure(link: SshLink, reason: string): ConnectOutcome {
  if (link.wasUp) return { kind: "dropped", reason, code: null, via: "transport-close" };
  return { kind: "start-failed", reason, code: null };
}

function closeReason(link: SshLink, timedOut: boolean, code: number | null, signal: NodeJS.Signals | null, stderrText: string): string {
  const failed = sshFailure(link.target, code, signal, stderrText, false);
  if (timedOut) return failed ?? `the agent on ${link.target.deviceName} did not start`;
  return failed ?? `the ssh connection to ${link.target.host} dropped`;
}

async function stopLink(link: SshLink): Promise<void> {
  if (link.finished) return;
  link.stopping = true;
  wake(link);
  const current = link.active;
  await Promise.all([killRemote(link.target, link.pgid), current === null ? Promise.resolve() : endChild(current)]);
  finishLink(link, null, "agent-exit");
}

function finishLink(link: SshLink, code: number | null, signal: AcpEndSignal): void {
  if (link.finished) return;
  link.endSignal = signal;
  link.finished = true;
  wake(link);
  link.resolveExited(code);
  link.stdout.end();
  link.stdin.end();
  link.stderr.end();
}

function linkEnded(link: SshLink): boolean {
  return link.stopping || link.finished;
}

function wake(link: SshLink): void {
  const pending = link.wake;
  link.wake = null;
  pending?.();
}

function sleep(link: SshLink, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      link.wake = null;
      resolve();
    }, ms);
    link.wake = () => {
      clearTimeout(timer);
      resolve();
    };
  });
}

function pump(link: SshLink): void {
  if (link.writing || link.broken || link.active === null || link.queue.length === 0) return;
  const stdin = link.active.stdin;
  if (stdin === null || !stdin.writable) return;
  const chunk = link.queue[0];
  if (chunk === undefined) return;
  const generation = link.generation;
  link.writing = true;
  let settled = false;
  const finishWrite = (error: Error | null): void => {
    if (settled) return;
    settled = true;
    if (error !== null) {
      if (generation === link.generation) {
        link.writing = false;
        link.broken = true;
      }
      return;
    }
    if (link.queue[0] === chunk) link.queue.shift();
    if (generation !== link.generation) return;
    link.writing = false;
    pump(link);
  };
  try {
    stdin.write(chunk, (error) => {
      finishWrite(error ?? null);
    });
  } catch (error) {
    finishWrite(error instanceof Error ? error : new Error("write failed"));
  }
}

function safeOnLink(target: SshAcpTarget, progress: string | null): void {
  try {
    target.onLink?.(progress);
  } catch {
    return;
  }
}

function ignoreError(stream: NodeJS.EventEmitter): void {
  stream.on("error", () => undefined);
}

function takeLines(buffer: string): { lines: string[]; rest: string } {
  const parts = buffer.split("\n");
  const rest = parts.pop() ?? "";
  return { lines: parts, rest };
}

function tailText(current: string, chunk: string): string {
  const next = current.length >= STDERR_MAX ? current : current + chunk;
  return next.length > STDERR_MAX ? next.slice(-STDERR_MAX) : next;
}

function isControlLine(line: string): boolean {
  return line.startsWith("classify-acp-pgid ") || line.startsWith("classify-acp-exit ") || line.startsWith("classify-acp:");
}

function fromChild(
  child: ChildProcess,
  classify: (code: number | null, signal: NodeJS.Signals | null, stopping: boolean) => string | null,
  onSpawnError: (error: Error) => string,
): AcpTransport {
  const stdin = child.stdin;
  const stdout = child.stdout;
  if (stdin === null || stdout === null) throw new Error("the acp transport has no stdio");
  let failure: string | null = null;
  let endSignal: AcpEndSignal | null = null;
  let stopping = false;
  let settled = false;
  const exited = new Promise<number | null>((resolve) => {
    const finish = (code: number | null, signal: NodeJS.Signals | null, classifyExit: boolean): void => {
      if (settled) return;
      settled = true;
      if (classifyExit) {
        endSignal = "agent-exit";
        const reason = classify(code, signal, stopping);
        if (failure === null && reason !== null) failure = reason;
      } else {
        endSignal = "transport-close";
      }
      resolve(code);
    };
    child.on("error", (error: Error) => {
      if (failure === null && !stopping) failure = onSpawnError(error);
      finish(null, null, false);
    });
    child.on("close", (code, signal) => {
      finish(code, signal, true);
    });
  });
  return {
    stdin,
    stdout,
    stderr: child.stderr,
    exited,
    failure: () => failure,
    endSignal: () => endSignal,
    stop: async () => {
      stopping = true;
      await endChild(child);
    },
  };
}

function sshFailure(
  target: SshAcpTarget,
  code: number | null,
  signal: NodeJS.Signals | null,
  stderr: string,
  stopping: boolean,
): string | null {
  if (stderr.includes(NO_FOLDER)) return `the folder ${target.folder} does not exist`;
  if (stderr.includes(NOT_INSTALLED)) return `${target.label} is not installed on the device ${target.deviceName}`;
  if (stderr.includes(NO_TMUX)) return `tmux is not installed on the device ${target.deviceName}`;
  if (code === 0 && signal === null) return null;
  const detail = sshDetail(stderr);
  if (detail !== null && (code === 255 || code === null || signal !== null)) return `ssh to ${target.host} failed: ${detail}`;
  if (code !== null && code !== 255 && signal === null) return null;
  if (stopping) return null;
  if (code === 255) return describeSshFailure(target.host, code, stderr);
  return `the ssh connection to ${target.host} dropped`;
}

function sshDetail(stderr: string): string | null {
  const cleaned = stderr
    .split("\n")
    .filter((line) => !isControlLine(line.trim()) && !line.includes(NO_FOLDER) && !line.includes(NOT_INSTALLED) && !line.includes(NO_TMUX))
    .join("\n");
  return sshErrorLine(cleaned);
}

function killRemote(target: SshAcpTarget, pgid: string | null): Promise<void> {
  return new Promise((resolve) => {
    const killer = spawn(
      "ssh",
      [...sshOptions({ host: target.host, socketDir: target.socketDir }), target.host, sshAcpStopCommand(target.window, pgid)],
      { env: target.localEnv, stdio: "ignore" },
    );
    const timer = setTimeout(() => {
      killer.kill("SIGKILL");
      resolve();
    }, REMOTE_STOP_MS);
    const done = (): void => {
      clearTimeout(timer);
      resolve();
    };
    killer.on("error", done);
    killer.on("exit", done);
  });
}

function endChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(kill);
      resolve();
    };
    const kill = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill("SIGKILL");
        } catch {
          finish();
          return;
        }
      }
      finish();
    }, KILL_AFTER_MS);
    child.once("exit", finish);
    try {
      child.kill("SIGTERM");
    } catch {
      finish();
    }
  });
}

function spawnFailure(error: Error): string {
  return errnoOf(error) === "ENOENT" ? "Could not start ssh. Is OpenSSH installed?" : error.message;
}

function errnoOf(error: Error): string | undefined {
  if (!("code" in error)) return undefined;
  const code = error.code;
  return typeof code === "string" ? code : undefined;
}
