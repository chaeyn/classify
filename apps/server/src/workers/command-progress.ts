import { randomBytes } from "node:crypto";
import { posix } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Worker } from "@chaeyn/classify-protocol";
import { parseRunId, remotePath, shellQuote, stripAnsi } from "@chaeyn/classify-runner";
import { openSource, requireRunnable } from "../runs/runs.js";
import { redactStoredText } from "../tools/redact.js";
import { COMMAND_DEFAULT_PROGRESS_FILE } from "./command.js";

const COMMAND_PROGRESS_MAX = 4000;
const COMMAND_PROGRESS_READ_BYTES = 16 * 1024;
const OUTPUT_TAIL_BYTES = 64 * 1024;
const FALLBACK_LINES = 12;
const FALLBACK_LINE_MAX = 200;
const ACTIVITY_MAX = 200;

export interface CommandRawRead {
  readonly progressRaw: string;
  readonly outputRaw: string;
}

export interface CommandResolvedReport {
  readonly progress: string | null;
  readonly activity: string | null;
  readonly changed: boolean;
}

interface ProgressHost {
  readonly db: DatabaseSync;
  readonly dataDir: string;
  readonly runEnv: NodeJS.ProcessEnv;
  readonly now?: () => Date;
}

const readTimes = new WeakMap<DatabaseSync, Map<string, number>>();
const reportSources = new WeakMap<DatabaseSync, Map<string, "file" | "output">>();

export function resetCommandProgress(db: DatabaseSync, id: string): void {
  readTimes.get(db)?.delete(id);
  reportSources.get(db)?.delete(id);
}

function lastCommandProgressRead(db: DatabaseSync, id: string): number | undefined {
  return readTimes.get(db)?.get(id);
}

function markCommandProgressRead(db: DatabaseSync, id: string, at: number): void {
  const map = readTimes.get(db) ?? new Map<string, number>();
  if (!readTimes.has(db)) readTimes.set(db, map);
  map.set(id, at);
}

function sourceMap(db: DatabaseSync): Map<string, "file" | "output"> {
  const map = reportSources.get(db) ?? new Map<string, "file" | "output">();
  if (!reportSources.has(db)) reportSources.set(db, map);
  return map;
}

function clipBytes(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  return Buffer.from(text, "utf8").subarray(0, maxBytes).toString("utf8");
}

function clipCommandProgress(text: string): string {
  if (text.length <= COMMAND_PROGRESS_MAX) return text;
  const marker = "\n[report clipped]";
  const room = COMMAND_PROGRESS_MAX - marker.length;
  const head = text.slice(0, room).replace(/\n+$/u, "");
  return `${head}${marker}`;
}

function trimBlankLines(text: string): string {
  const lines = text.split("\n");
  let start = 0;
  let end = lines.length;
  while (start < end && (lines[start] ?? "").trim() === "") start += 1;
  while (end > start && (lines[end - 1] ?? "").trim() === "") end -= 1;
  return lines.slice(start, end).join("\n");
}

function formatCommandReport(raw: string): string {
  const clipped = clipBytes(raw, COMMAND_PROGRESS_READ_BYTES);
  const normalized = clipped.replace(/\r\n?/g, "\n");
  const trimmed = trimBlankLines(normalized);
  if (trimmed === "") return "";
  return clipCommandProgress(redactStoredText(trimmed));
}

function fallbackCommandReport(rawLog: string): string | null {
  const cleaned = stripAnsi(rawLog).replace(/\r\n?/g, "\n");
  const lines = cleaned
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .map((line) => line.slice(0, FALLBACK_LINE_MAX));
  const last = lines.slice(-FALLBACK_LINES);
  if (last.length === 0) return null;
  return clipCommandProgress(redactStoredText(`\`\`\`\n${last.join("\n")}\n\`\`\``));
}

function commandReportActivity(report: string): string | null {
  for (const rawLine of report.split("\n")) {
    let line = rawLine.trim();
    if (line === "" || /^`{3,}/.test(line)) continue;
    line = line.replace(/^#{1,6}\s*/u, "");
    line = line.replace(/^([-*+]|\d+\.)\s+/u, "");
    line = line.replace(/^\[[ xX]\]\s+/u, "");
    line = line.replace(/[*_`~]/gu, "");
    line = line.replace(/\s+/gu, " ").trim();
    if (line === "") continue;
    return line.slice(0, ACTIVITY_MAX);
  }
  return null;
}

export function resolveCommandReport(
  db: DatabaseSync,
  worker: Worker,
  raw: CommandRawRead,
): CommandResolvedReport {
  const file = formatCommandReport(raw.progressRaw);
  if (file !== "") {
    sourceMap(db).set(worker.id, "file");
    return { progress: file, activity: commandReportActivity(file), changed: file !== worker.progress };
  }
  const prior = worker.progress;
  const kind = sourceMap(db).get(worker.id);
  if (prior !== null && prior !== "" && kind !== "output") {
    return { progress: null, activity: null, changed: false };
  }
  const fallback = fallbackCommandReport(raw.outputRaw);
  if (fallback !== null) {
    sourceMap(db).set(worker.id, "output");
    return { progress: fallback, activity: commandReportActivity(fallback), changed: fallback !== prior };
  }
  return { progress: null, activity: null, changed: false };
}

function folderExpr(folder: string): string {
  return folder === "~" ? '"$HOME"' : remotePath(folder);
}

function runIdOf(worker: Worker): string | null {
  if (worker.tmux === null) return null;
  const at = worker.tmux.lastIndexOf(":");
  if (at < 0) return null;
  return parseRunId(worker.tmux.slice(at + 1));
}

function progressScript(root: string, workers: readonly Worker[], token: string): string {
  const lines = ["set -u", "b64() { base64 | tr -d '\\n'; }"];
  workers.forEach((worker, index) => {
    const folder = folderExpr(worker.folder ?? "~");
    const rel = shellQuote(worker.progressFile ?? COMMAND_DEFAULT_PROGRESS_FILE);
    const runId = runIdOf(worker);
    const output = remotePath(posix.join(root, runId ?? "", "output.log"));
    lines.push(`printf '${token} P %s\\n' '${String(index)}'`);
    lines.push(`folder=$(cd ${folder} 2>/dev/null && pwd)`);
    lines.push(`p="$folder"/${rel}`);
    lines.push(`if [ -n "$folder" ] && [ -f "$p" ]; then head -c ${String(COMMAND_PROGRESS_READ_BYTES)} "$p" | b64; printf '\\n'; else printf '%s\\n' '-'; fi`);
    lines.push(`printf '${token} O %s\\n' '${String(index)}'`);
    lines.push(`o=${runId === null ? "''" : output}`);
    lines.push(`if [ -n "$o" ] && [ -f "$o" ]; then tail -c ${String(OUTPUT_TAIL_BYTES)} "$o" | b64; printf '\\n'; else printf '%s\\n' '-'; fi`);
  });
  lines.push(`printf '${token} E\\n'`);
  return `${lines.join("\n")}\nexit 0\n`;
}

function decodePayload(line: string): string {
  if (line === "-" || line === "") return "";
  try {
    return Buffer.from(line.trim(), "base64").toString("utf8");
  } catch {
    return "";
  }
}

function parseProgressOutput(
  stdout: string,
  workers: readonly Worker[],
  token: string,
): Map<string, CommandRawRead> {
  const reads = new Map<string, CommandRawRead>();
  const found = new Map<number, { progressRaw?: string; outputRaw?: string }>();
  const lines = stdout.split("\n");
  let pending: { index: number; kind: "P" | "O" } | null = null;
  for (const line of lines) {
    if (pending !== null) {
      const entry = found.get(pending.index) ?? {};
      if (pending.kind === "P") entry.progressRaw = decodePayload(line);
      else entry.outputRaw = decodePayload(line);
      found.set(pending.index, entry);
      pending = null;
      continue;
    }
    if (!line.startsWith(`${token} `)) continue;
    const [, kind = "", rawIndex = ""] = line.split(" ");
    if (kind === "E") break;
    if (kind !== "P" && kind !== "O") continue;
    const index = Number(rawIndex);
    if (!Number.isInteger(index) || index < 0 || index >= workers.length) continue;
    pending = { index, kind };
  }
  for (const [index, entry] of found) {
    const worker = workers[index];
    if (worker === undefined || entry.progressRaw === undefined || entry.outputRaw === undefined) continue;
    reads.set(worker.id, { progressRaw: entry.progressRaw, outputRaw: entry.outputRaw });
  }
  return reads;
}

export async function readCommandSources(
  host: ProgressHost,
  workers: readonly Worker[],
): Promise<Map<string, CommandRawRead>> {
  const groups = new Map<string, Worker[]>();
  for (const worker of workers) {
    if (worker.device === null || worker.tmux === null || runIdOf(worker) === null) continue;
    const list = groups.get(worker.device) ?? [];
    list.push(worker);
    groups.set(worker.device, list);
  }
  const reads = new Map<string, CommandRawRead>();
  for (const [deviceId, list] of groups) {
    let opened: ReturnType<typeof openSource>;
    try {
      const device = requireRunnable(host.db, deviceId);
      opened = openSource(device, host.dataDir, host.runEnv);
    } catch {
      continue;
    }
    const token = `CLASSIFY_PROGRESS_${randomBytes(6).toString("hex")}`;
    let result: Awaited<ReturnType<typeof opened.source.exec>>;
    try {
      result = await opened.source.exec("sh -s", progressScript(opened.place.root, list, token));
    } catch {
      continue;
    }
    if (!result.ok) continue;
    for (const [id, raw] of parseProgressOutput(result.stdout, list, token)) reads.set(id, raw);
  }
  return reads;
}

export async function readCommandReportNow(
  host: ProgressHost,
  worker: Worker,
): Promise<CommandResolvedReport | null> {
  const reads = await readCommandSources(host, [worker]);
  const raw = reads.get(worker.id);
  if (raw === undefined) return null;
  markCommandProgressRead(host.db, worker.id, (host.now ?? (() => new Date()))().getTime());
  return resolveCommandReport(host.db, worker, raw);
}

export function dueCommandWorkers(
  host: ProgressHost,
  workers: readonly Worker[],
  nowMs: number,
): Worker[] {
  return workers.filter((worker) => {
    if (worker.kind !== "command" || worker.status !== "running" || worker.tmux === null) return false;
    const every = (worker.progressEverySeconds ?? 10) * 1000;
    const last = lastCommandProgressRead(host.db, worker.id);
    return last === undefined || nowMs - last >= every;
  });
}

export function noteCommandRead(db: DatabaseSync, id: string, at: number): void {
  markCommandProgressRead(db, id, at);
}
