import { spawn, type ChildProcess } from "node:child_process";
import { posix } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { remotePath, shellQuote, sshOptions, type ShellExec } from "@chaeyn/maru-runner";
import { nextReconnectDelay, sshReconnectTiming } from "../engines/acp-transport.js";
import { workerEngineName } from "../engines/index.js";

const HEAD_BYTES = 1024 * 1024;
const NEWLINE = 0x0a;
const FILE_LINE = "F ";
const END_LINE = ".";

interface RemoteTailTarget {
  readonly host: string;
  readonly socketDir: string;
  readonly env: NodeJS.ProcessEnv;
}

type RemoteLines = (text: string, end: number) => void;

interface Tail {
  readonly path: string;
  readonly target: RemoteTailTarget;
  readonly onLines: RemoteLines;
  child: ChildProcess | null;
  received: number;
  pending: Buffer;
  delay: number;
  retryAt: number;
}

interface RemoteRun {
  readonly marker: string;
  readonly dir?: string;
}

interface RemotePlace {
  readonly root: string;
  readonly depth: number;
}

const tails = new WeakMap<DatabaseSync, Map<string, Tail>>();

function remoteTranscriptPlace(engine: string | null): RemotePlace | null {
  const name = workerEngineName(engine);
  if (name === "claude") return { root: '"${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects"', depth: 1 };
  if (name === "codex") return { root: '"${CODEX_HOME:-$HOME/.codex}/sessions"', depth: 3 };
  return null;
}

function remoteFindScript(place: RemotePlace, run: RemoteRun): string {
  const depth = String(place.depth + 1);
  const since = run.dir === undefined ? null : remotePath(posix.join(run.dir, "started_at"));
  return `root=${place.root}
[ -d "$root" ] || exit 0
marker=${shellQuote(run.marker)}
set --
${since === null ? "" : `[ -f ${since} ] && set -- -newer ${since}`}
find "$root" -mindepth ${depth} -maxdepth ${depth} -type f -name '*.jsonl' "$@" 2>/dev/null | while IFS= read -r f; do
  head -c ${String(HEAD_BYTES)} "$f" | grep -q -F -e "$marker" || continue
  printf '${FILE_LINE}%s\\n' "$f"
  head -c ${String(HEAD_BYTES)} "$f" | base64
  printf '${END_LINE}\\n'
done
exit 0
`;
}

export function parseRemoteFind(stdout: string): readonly { readonly path: string; readonly head: string }[] {
  const found: { path: string; head: string }[] = [];
  let path: string | null = null;
  let encoded = "";
  for (const line of stdout.split("\n")) {
    if (path === null) {
      if (line.startsWith(FILE_LINE)) {
        path = line.slice(FILE_LINE.length);
        encoded = "";
      }
      continue;
    }
    if (line.trim() !== END_LINE) {
      encoded += line.trim();
      continue;
    }
    const bytes = Buffer.from(encoded, "base64");
    const end = bytes.lastIndexOf(NEWLINE);
    const whole = bytes.length < HEAD_BYTES ? bytes : bytes.subarray(0, end + 1);
    found.push({ path, head: whole.toString("utf8") });
    path = null;
  }
  return found;
}

export interface RemoteTranscriptFile {
  readonly path: string;
  readonly head: string;
}

export async function findRemoteTranscriptFile(
  exec: ShellExec,
  engine: string | null,
  run: RemoteRun,
  owns: (head: string) => boolean,
): Promise<RemoteTranscriptFile | null> {
  const place = remoteTranscriptPlace(engine);
  if (place === null) return null;
  const result = await exec("sh -s", remoteFindScript(place, run));
  if (!result.ok) return null;
  const found = parseRemoteFind(result.stdout).find((item) => owns(item.head));
  return found === undefined ? null : { path: found.path, head: found.head };
}

export async function findRemoteTranscript(
  exec: ShellExec,
  engine: string | null,
  run: RemoteRun,
  owns: (head: string) => boolean,
): Promise<string | null> {
  return (await findRemoteTranscriptFile(exec, engine, run, owns))?.path ?? null;
}

export function armRemoteTail(
  db: DatabaseSync,
  workerId: string,
  target: RemoteTailTarget,
  path: string,
  offset: number,
  onLines: RemoteLines,
  now = Date.now(),
): void {
  const known = tailMap(db);
  let tail = known.get(workerId);
  if (tail !== undefined && tail.path !== path) {
    closeRemoteTail(db, workerId);
    tail = undefined;
  }
  if (tail === undefined) {
    tail = { path, target, onLines, child: null, received: offset, pending: Buffer.alloc(0), delay: sshReconnectTiming(target.env).minMs, retryAt: 0 };
    known.set(workerId, tail);
  }
  if (tail.child !== null || now < tail.retryAt) return;
  startTail(db, workerId, tail);
}

export function closeRemoteTail(db: DatabaseSync, workerId: string): void {
  const known = tails.get(db);
  const tail = known?.get(workerId);
  if (tail === undefined) return;
  known?.delete(workerId);
  tail.child?.kill("SIGTERM");
  tail.child = null;
}

export function closeRemoteTails(db: DatabaseSync): void {
  for (const workerId of [...(tails.get(db)?.keys() ?? [])]) closeRemoteTail(db, workerId);
}

function startTail(db: DatabaseSync, workerId: string, tail: Tail): void {
  const command = `exec tail -c +${String(tail.received + 1)} -F ${shellQuote(tail.path)}`;
  let child: ChildProcess;
  try {
    child = spawn("ssh", [...sshOptions({ host: tail.target.host, socketDir: tail.target.socketDir }), tail.target.host, command], {
      env: tail.target.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    ended(tail, null);
    return;
  }
  tail.child = child;
  tail.pending = Buffer.alloc(0);
  child.stderr?.resume();
  child.stdout?.on("data", (chunk: Buffer) => {
    if (tail.child !== child || tailMap(db).get(workerId) !== tail) return;
    const joined = tail.pending.length === 0 ? chunk : Buffer.concat([tail.pending, chunk]);
    const end = joined.lastIndexOf(NEWLINE);
    if (end < 0) {
      tail.pending = joined;
      return;
    }
    const lines = joined.subarray(0, end + 1);
    tail.pending = Buffer.from(joined.subarray(end + 1));
    tail.received += lines.length;
    tail.delay = sshReconnectTiming(tail.target.env).minMs;
    tail.onLines(lines.toString("utf8"), tail.received);
  });
  child.on("error", () => {
    ended(tail, child);
  });
  child.on("close", () => {
    ended(tail, child);
  });
}

function ended(tail: Tail, child: ChildProcess | null): void {
  if (child !== null && tail.child !== child) return;
  tail.child = null;
  tail.pending = Buffer.alloc(0);
  tail.retryAt = Date.now() + tail.delay;
  tail.delay = nextReconnectDelay(tail.delay, sshReconnectTiming(tail.target.env).maxMs);
}

function tailMap(db: DatabaseSync): Map<string, Tail> {
  const known = tails.get(db) ?? new Map<string, Tail>();
  tails.set(db, known);
  return known;
}
