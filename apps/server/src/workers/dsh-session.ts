import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { zstdDecompressSync } from "node:zlib";
import { dshHomePath, dshSessionDirectoryName, dshSessionsRoot } from "../engines/dsh.js";
import { textOrNull } from "../db/rows.js";

const LOG_FILE = /^session(?:\.v(\d+))?\.jsonl(\.zstd)?$/;
const MAX_SCAN_FILES = 2_000;

export type DshUsageRecord = {
  readonly seq: number;
  readonly model: string;
  readonly provider: string;
  readonly input: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly output: number;
};

type Candidate = {
  readonly path: string;
  readonly version: number;
  readonly compressed: boolean;
};

export function rememberDshSession(db: DatabaseSync, workerId: string, sessionId: string): void {
  db.prepare("UPDATE workers SET engine_session_id = ? WHERE id = ?").run(sessionId, workerId);
}

export function readDshSessionId(db: DatabaseSync, workerId: string): string | null {
  const row = db.prepare("SELECT engine_session_id FROM workers WHERE id = ?").get(workerId);
  return row === undefined ? null : textOrNull(row, "engine_session_id");
}

function logText(path: string, compressed: boolean): string | null {
  try {
    const bytes = readFileSync(path);
    return (compressed ? zstdDecompressSync(bytes) : bytes).toString("utf8");
  } catch {
    return null;
  }
}

function headerId(path: string, compressed: boolean): string | null {
  const content = logText(path, compressed);
  if (content === null) return null;
  const first = content.split("\n")[0];
  if (first === undefined) return null;
  try {
    const parsed: unknown = JSON.parse(first);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    return record["type"] === "session" && typeof record["id"] === "string" ? record["id"] : null;
  } catch {
    return null;
  }
}

function candidatesUnder(root: string): Candidate[] {
  const found: Candidate[] = [];
  const visit = (dir: string, depth: number): void => {
    if (found.length >= MAX_SCAN_FILES || depth > 4) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(path, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      const match = LOG_FILE.exec(entry.name);
      if (match === null) continue;
      found.push({
        path,
        version: match[1] === undefined ? 0 : Number(match[1]),
        compressed: match[2] !== undefined,
      });
      if (found.length >= MAX_SCAN_FILES) return;
    }
  };
  visit(root, 0);
  return found;
}

function newest(files: readonly Candidate[]): Candidate | null {
  if (files.length === 0) return null;
  return [...files].sort((left, right) => right.version - left.version || left.path.localeCompare(right.path))[0] ?? null;
}

export function dshSessionLogPath(dataDir: string, sessionId: string): string | null {
  const root = dshSessionsRoot(dshHomePath(dataDir));
  if (!existsSync(root)) return null;
  const encoded = dshSessionDirectoryName(sessionId);
  const candidates = candidatesUnder(root);
  if (candidates.length === 0) return null;
  const byDirectory = candidates.filter((candidate) => basename(dirname(candidate.path)) === encoded);
  const chosen = newest(byDirectory.length > 0 ? byDirectory : candidates.filter((candidate) => candidate.path.includes(encoded) || candidate.path.includes(sessionId)));
  if (chosen !== null) return chosen.path;
  for (const candidate of candidates) {
    if (headerId(candidate.path, candidate.compressed) === sessionId) return candidate.path;
  }
  return null;
}

function whole(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
}

type ParsedUsage = {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
};

function usageOf(value: unknown): ParsedUsage | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const inputTokens = whole(record["inputTokens"]);
  const outputTokens = whole(record["outputTokens"]);
  if (inputTokens === null || outputTokens === null) return null;
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens: whole(record["cacheReadTokens"]) ?? 0,
    cacheWriteTokens: whole(record["cacheWriteTokens"]) ?? 0,
  };
}

function streamUsage(stream: unknown): ParsedUsage | null {
  if (!Array.isArray(stream)) return null;
  let found: ParsedUsage | null = null;
  for (const item of stream) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const chunk = record["type"] === "chunk" ? record["chunk"] : record;
    if (typeof chunk !== "object" || chunk === null || Array.isArray(chunk)) continue;
    const fields = chunk as Record<string, unknown>;
    if (fields["type"] !== "usage") continue;
    const usage = usageOf(fields["usage"]);
    if (usage !== null) found = usage;
  }
  return found;
}

function eventUsage(data: Record<string, unknown>): ParsedUsage | null {
  return usageOf(data["usage"]) ?? streamUsage(data["stream"]);
}

function stringOf(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

export function readDshUsageRecords(dataDir: string, sessionId: string, fallbackModel: string): readonly DshUsageRecord[] | null {
  const path = dshSessionLogPath(dataDir, sessionId);
  if (path === null) return null;
  const content = logText(path, path.endsWith(".zstd"));
  if (content === null) return null;
  const records: DshUsageRecord[] = [];
  let currentProvider = "";
  let currentModel = fallbackModel;
  const lines = content.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (line.trim().length === 0) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    const event = recordOf(parsed);
    if (event === null) continue;
    const type = stringOf(event["type"]);
    const data = recordOf(event["data"]);
    if (type === null || data === null) continue;
    if (type === "request/context") {
      currentProvider = stringOf(data["provider"]) ?? currentProvider;
      currentModel = stringOf(data["model"]) ?? currentModel;
      continue;
    }
    if (type === "request/header") {
      const config = recordOf(recordOf(data["header"])?.["config"]);
      currentProvider = stringOf(config?.["provider"]) ?? currentProvider;
      currentModel = stringOf(config?.["model"]) ?? currentModel;
      continue;
    }
    if (type !== "assistant/message" && type !== "assistant/attempt") continue;
    const usage = eventUsage(data);
    if (usage === null) continue;
    const message = recordOf(data["message"]);
    const source = recordOf(message?.["source"]);
    const provider = stringOf(source?.["provider"]) ?? stringOf(data["provider"]) ?? currentProvider;
    const model = stringOf(source?.["model"]) ?? stringOf(data["model"]) ?? currentModel;
    if (type === "assistant/message") {
      currentProvider = provider;
      currentModel = model;
    }
    const seq = typeof event["seq"] === "number" && Number.isSafeInteger(event["seq"]) ? event["seq"] : -(index + 1);
    const input = usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
    records.push({
      seq,
      model,
      provider,
      input,
      cacheRead: usage.cacheReadTokens,
      cacheWrite: usage.cacheWriteTokens,
      output: usage.outputTokens,
    });
  }
  return records;
}

