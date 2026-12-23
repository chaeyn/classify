import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { errorCode } from "../../daemon/errors.js";
import { followCodex } from "../../engines/codex-transcript.js";
import { storedRow } from "../../engines/rows.js";
import { followLines, type TranscriptRow } from "../../engines/transcript.js";
import { redactStoredText } from "../../tools/redact.js";
import type { CountSkip, NamedCount } from "../model.js";
import type { AgentReadInput } from "./registry.js";
import { isClassifyWorkerSession, CLASSIFY_WORKER_REASON, type ImportSessionPlan, type ImportSessionRow } from "./sessions.js";

const TITLE_MAX = 120;
const PROMPT_MAX = 8000;
const FALLBACK = "(imported session)";
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u;

interface ThreadTitle {
  readonly name: string;
  readonly updatedAt: string;
}

interface SessionMeta {
  readonly id: string;
  readonly folder: string | null;
}

interface CodexSessionLanding {
  readonly counts: readonly NamedCount[];
  readonly skipped: readonly CountSkip[];
  readonly sessions: readonly ImportSessionPlan[];
}

export async function planCodexSessions(input: AgentReadInput): Promise<CodexSessionLanding> {
  const skipped: CountSkip[] = [];
  const titles = await readTitles(input.root, skipped);
  const files = await listRollouts(input.root);
  const sessions: ImportSessionPlan[] = [];
  const seen = new Set<string>();
  let messages = 0;
  let steps = 0;
  for (const relativePath of files) {
    const session = await planRollout(input, relativePath, titles, seen, skipped);
    if (session === null) continue;
    sessions.push(session);
    for (const row of session.rows) {
      if (row.row.kind === "step") steps += 1;
      else messages += 1;
    }
  }
  return {
    counts: [
      { kind: "sessions", source: files.length, imported: sessions.length },
      { kind: "messages", source: messages, imported: messages },
      { kind: "steps", source: steps, imported: steps },
    ],
    skipped,
    sessions,
  };
}

async function planRollout(
  input: AgentReadInput,
  relativePath: string,
  titles: ReadonlyMap<string, ThreadTitle>,
  seen: Set<string>,
  skipped: CountSkip[],
): Promise<ImportSessionPlan | null> {
  const text = await readRegular(join(input.root, ...relativePath.split("/")));
  if (text === null) throw new Error(`codex rollout ${relativePath} is not a regular file`);
  const fileLines = linesOf(text);
  const meta = sessionOf(fileLines[0]);
  if (meta === null) {
    skipped.push({ kind: "session", item: relativePath, reason: "unsupported format" });
    return null;
  }
  if (seen.has(meta.id)) {
    skipped.push({ kind: "session", item: meta.id, reason: "duplicate session" });
    return null;
  }
  const body = text.endsWith("\n") ? text : `${text}\n`;
  const fed = followLines(followCodex, body);
  if (fed.lines.length !== fileLines.length) throw new Error(`codex session ${meta.id} line count does not match`);
  const firstUser = firstUserText(fed.state.rows);
  if (isClassifyWorkerSession(input.db, input.dataDir, firstUser)) {
    seen.add(meta.id);
    skipped.push({ kind: "session", item: meta.id, reason: CLASSIFY_WORKER_REASON });
    return null;
  }
  seen.add(meta.id);
  noteBrokenLines(relativePath, fileLines, skipped);
  const fallback = input.now;
  const times = recordTimes(fileLines, fallback);
  const named = titles.get(meta.id);
  return {
    sourceId: `codex:${meta.id}`,
    sessionId: meta.id,
    engine: "codex",
    title: titleFor(named === undefined ? null : named.name, firstUser),
    prompt: promptFor(firstUser),
    folder: meta.folder,
    startedAt: times.startedAt,
    updatedAt: times.updatedAt,
    links: null,
    rows: rowsOf(meta.id, fileLines, fed.lines, fed.state.rows, fallback),
  };
}

function rowsOf(
  sessionId: string,
  fileLines: readonly string[],
  deltas: readonly { readonly line: string; readonly added: readonly TranscriptRow[] }[],
  stateRows: readonly TranscriptRow[],
  fallback: string,
): ImportSessionRow[] {
  const assigned: { sourceId: string; createdAt: string }[] = [];
  let cursor = stampOf(fileLines[0] ?? "") ?? fallback;
  for (let lineIndex = 0; lineIndex < deltas.length; lineIndex += 1) {
    const delta = deltas[lineIndex];
    const fileLine = fileLines[lineIndex];
    if (delta === undefined || fileLine === undefined || delta.line !== fileLine) {
      throw new Error(`codex session ${sessionId} line ${String(lineIndex + 1)} does not match`);
    }
    const stamp = stampOf(delta.line);
    if (stamp !== null) cursor = stamp;
    for (let index = 0; index < delta.added.length; index += 1) {
      assigned.push({
        sourceId: `codex:${sessionId}:${String(lineIndex + 1)}:${String(index)}`,
        createdAt: cursor,
      });
    }
  }
  if (assigned.length !== stateRows.length) throw new Error(`codex session ${sessionId} row count does not match`);
  return stateRows.map((row, index) => {
    const meta = assigned[index];
    if (meta === undefined) throw new Error(`codex session ${sessionId} row count does not match`);
    return { sourceId: meta.sourceId, createdAt: meta.createdAt, row: storedRow(row) };
  });
}

function noteBrokenLines(relativePath: string, lines: readonly string[], skipped: CountSkip[]): void {
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line === undefined || line.trim().length === 0 || parses(line)) continue;
    skipped.push({ kind: "transcript", item: `${relativePath}:${String(index + 1)}`, reason: "did not parse" });
  }
}

async function readTitles(root: string, skipped: CountSkip[]): Promise<Map<string, ThreadTitle>> {
  const absolute = join(root, "session_index.jsonl");
  let info;
  try {
    info = await lstat(absolute);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return new Map();
    throw error;
  }
  if (info.isSymbolicLink() || !info.isFile()) return new Map();
  return titlesFrom(normalize(await readFile(absolute, "utf8")), skipped);
}

function titlesFrom(text: string, skipped: CountSkip[]): Map<string, ThreadTitle> {
  const titles = new Map<string, ThreadTitle>();
  const lines = linesOf(text);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line === undefined || line.trim().length === 0) continue;
    if (!parses(line)) {
      skipped.push({ kind: "transcript", item: `session_index.jsonl:${String(index + 1)}`, reason: "did not parse" });
      continue;
    }
    const record = parseRecord(line);
    if (record === null) continue;
    const id = record["id"];
    const name = record["thread_name"];
    if (typeof id !== "string" || id.length === 0 || typeof name !== "string" || name.trim().length === 0) continue;
    const updatedAt = typeof record["updated_at"] === "string" ? record["updated_at"] : "";
    const current = titles.get(id);
    if (current !== undefined && updatedAt < current.updatedAt) continue;
    titles.set(id, { name, updatedAt });
  }
  return titles;
}

async function listRollouts(root: string): Promise<string[]> {
  const found: string[] = [];
  const years = await childNames(join(root, "sessions"), "dir");
  for (const year of years) {
    const months = await childNames(join(root, "sessions", year), "dir");
    for (const month of months) {
      const days = await childNames(join(root, "sessions", year, month), "dir");
      for (const day of days) {
        const files = await childNames(join(root, "sessions", year, month, day), "file");
        for (const name of files) {
          if (!isRolloutName(name)) continue;
          found.push(`sessions/${year}/${month}/${day}/${name}`);
        }
      }
    }
  }
  const archived = await childNames(join(root, "archived_sessions"), "file");
  for (const name of archived) {
    if (!isRolloutName(name)) continue;
    found.push(`archived_sessions/${name}`);
  }
  found.sort();
  return found;
}

async function childNames(dir: string, kind: "dir" | "file"): Promise<string[]> {
  let info;
  try {
    info = await lstat(dir);
  } catch (error) {
    if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR") return [];
    throw error;
  }
  if (info.isSymbolicLink() || !info.isDirectory()) return [];
  const entries = await readdir(dir, { withFileTypes: true });
  const names: string[] = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    if (kind === "dir" && !entry.isDirectory()) continue;
    if (kind === "file" && !entry.isFile()) continue;
    names.push(entry.name);
  }
  names.sort();
  return names;
}

async function readRegular(absolute: string): Promise<string | null> {
  let info;
  try {
    info = await lstat(absolute);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
  if (info.isSymbolicLink() || !info.isFile()) return null;
  return normalize(await readFile(absolute, "utf8"));
}

function sessionOf(line: string | undefined): SessionMeta | null {
  if (line === undefined) return null;
  const record = parseRecord(line);
  if (record === null || record["type"] !== "session_meta") return null;
  const payload = record["payload"];
  if (!isRecord(payload)) return null;
  const id = payload["id"];
  if (typeof id !== "string" || id.length === 0 || /[\r\n]/u.test(id)) return null;
  const cwd = payload["cwd"];
  const folder = typeof cwd === "string" && cwd.length > 0 && cwd.length <= 1024 ? cwd : null;
  return { id, folder };
}

function recordTimes(lines: readonly string[], fallback: string): { readonly startedAt: string; readonly updatedAt: string } {
  let started: string | null = null;
  let updated: string | null = null;
  for (const line of lines) {
    const stamp = stampOf(line);
    if (stamp === null) continue;
    if (started === null) started = stamp;
    updated = stamp;
  }
  const startedAt = started ?? fallback;
  return { startedAt, updatedAt: updated ?? startedAt };
}

function stampOf(line: string): string | null {
  const record = parseRecord(line);
  if (record === null) return null;
  const own = validTime(record["timestamp"]);
  if (own !== null) return own;
  const payload = record["payload"];
  if (!isRecord(payload)) return null;
  return validTime(payload["timestamp"]);
}

function titleFor(name: string | null, firstUser: string | null): string {
  const fromIndex = name === null ? "" : oneLine(redactStoredText(name));
  const fromUser = firstUser === null ? "" : oneLine(redactStoredText(firstUser));
  const chosen = fromIndex.length > 0 ? fromIndex : fromUser;
  if (chosen.length === 0) return FALLBACK;
  return chosen.length <= TITLE_MAX ? chosen : chosen.slice(0, TITLE_MAX);
}

function promptFor(firstUser: string | null): string {
  if (firstUser === null) return FALLBACK;
  const redacted = redactStoredText(firstUser);
  if (redacted.length === 0) return FALLBACK;
  return redacted.length <= PROMPT_MAX ? redacted : redacted.slice(0, PROMPT_MAX);
}

function firstUserText(rows: readonly TranscriptRow[]): string | null {
  for (const row of rows) {
    if (row.kind === "user") return row.text;
  }
  return null;
}

function linesOf(text: string): string[] {
  if (text.length === 0) return [];
  const body = text.endsWith("\n") ? text.slice(0, -1) : text;
  if (body.length === 0) return [];
  return body.split("\n");
}

function normalize(text: string): string {
  return text.replace(/\r\n/gu, "\n").replace(/\r/gu, "\n");
}

function isRolloutName(name: string): boolean {
  return name.startsWith("rollout-") && name.endsWith(".jsonl");
}

function parses(line: string): boolean {
  try {
    JSON.parse(line);
    return true;
  } catch {
    return false;
  }
}

function parseRecord(line: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(line);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

function validTime(value: unknown): string | null {
  if (typeof value !== "string" || !TIME.test(value)) return null;
  return value;
}

function oneLine(value: string): string {
  return value.replace(/[\r\n\t]+/gu, " ").replace(/ {2,}/gu, " ").trim();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
