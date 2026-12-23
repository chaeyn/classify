import { readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import type { Worker } from "@chaeyn/classify-protocol";
import type { LoopHost } from "../loop/engine.js";
import { recordModelUsage } from "../usage/model-usage.js";
import { workerEngineName } from "../engines/followers.js";
import { text, textOrNull } from "../db/rows.js";
import { transcriptPath } from "./transcript-paths.js";

type Totals = {
  readonly input: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly output: number;
};

type Reported = {
  readonly input: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly output: number;
};

const reported = new WeakMap<DatabaseSync, Map<string, Reported>>();

function empty(): Totals {
  return { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
}

function add(total: Totals, next: Totals): Totals {
  return {
    input: total.input + next.input,
    cacheRead: total.cacheRead + next.cacheRead,
    cacheWrite: total.cacheWrite + next.cacheWrite,
    output: total.output + next.output,
  };
}

function whole(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

function claudeTranscriptUsage(path: string): { readonly usage: Totals; readonly model: string | null } | null {
  let textValue: string;
  try {
    textValue = readFileSync(path, "utf8");
  } catch {
    return null;
  }
  const seen = new Map<string, Totals>();
  let model: string | null = null;
  let index = 0;
  for (const line of textValue.split("\n")) {
    index += 1;
    if (line.trim().length === 0) continue;
    let row: unknown;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof row !== "object" || row === null || Array.isArray(row)) continue;
    const record = row as Record<string, unknown>;
    if (record["type"] !== "assistant") continue;
    const message = record["message"];
    if (typeof message !== "object" || message === null || Array.isArray(message)) continue;
    const fields = message as Record<string, unknown>;
    if (typeof fields["model"] === "string" && fields["model"].length > 0) model = fields["model"];
    const usage = fields["usage"];
    if (typeof usage !== "object" || usage === null || Array.isArray(usage)) continue;
    const values = usage as Record<string, unknown>;
    const uncached = whole(values["input_tokens"]);
    const cacheRead = whole(values["cache_read_input_tokens"]);
    const cacheWrite = whole(values["cache_creation_input_tokens"]);
    const next: Totals = { input: uncached + cacheRead + cacheWrite, cacheRead, cacheWrite, output: whole(values["output_tokens"]) };
    const id = typeof fields["id"] === "string" ? fields["id"] : `line-${String(index)}`;
    seen.set(id, next);
  }
  const usage = [...seen.values()].reduce(add, empty());
  return usage.input + usage.output === 0 ? null : { usage, model };
}

function codexTranscriptUsage(path: string): { readonly usage: Totals; readonly model: string | null } | null {
  let textValue: string;
  try {
    textValue = readFileSync(path, "utf8");
  } catch {
    return null;
  }
  let latest: Totals | null = null;
  const summed = { usage: empty(), model: null as string | null };
  for (const line of textValue.split("\n")) {
    if (line.trim().length === 0) continue;
    let row: unknown;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof row !== "object" || row === null || Array.isArray(row)) continue;
    const record = row as Record<string, unknown>;
    if (record["type"] !== "event_msg") continue;
    const payload = record["payload"];
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) continue;
    const fields = payload as Record<string, unknown>;
    if (fields["type"] !== "token_count") continue;
    const info = fields["info"];
    if (typeof info !== "object" || info === null || Array.isArray(info)) continue;
    const details = info as Record<string, unknown>;
    const total = details["total_token_usage"];
    const last = details["last_token_usage"];
    const source = typeof total === "object" && total !== null && !Array.isArray(total) ? total : last;
    if (typeof source !== "object" || source === null || Array.isArray(source)) continue;
    const usage = source as Record<string, unknown>;
    const input = whole(usage["input_tokens"]) || whole(usage["prompt_tokens"]);
    const found: Totals = {
      input,
      cacheRead: whole(usage["cached_input_tokens"]) || whole(usage["cached_prompt_tokens"]),
      cacheWrite: 0,
      output: whole(usage["output_tokens"]) || whole(usage["completion_tokens"]),
    };
    if (typeof total === "object" && total !== null && !Array.isArray(total)) latest = found;
    else summed.usage = add(summed.usage, found);
  }
  const usage = latest ?? summed.usage;
  return usage.input + usage.output === 0 ? null : { usage, model: summed.model };
}

function acpUsage(db: DatabaseSync, worker: Worker): Totals {
  if (worker.transcript === null) return empty();
  const rows = db
    .prepare(
      `SELECT json_extract(data, '$.summary') AS summary FROM messages
       WHERE conversation_id = ? AND kind = 'step' AND json_extract(data, '$.tool') = 'usage'
       ORDER BY seq`,
    )
    .all(worker.transcript);
  let total = empty();
  for (const row of rows) {
    const summary = textOrNull(row, "summary");
    if (summary === null) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(summary);
    } catch {
      continue;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) continue;
    const fields = parsed as Record<string, unknown>;
    const cached = whole(fields["cached"]);
    total = add(total, {
      input: whole(fields["input"]),
      cacheRead: cached,
      cacheWrite: 0,
      output: whole(fields["output"]),
    });
  }
  return total;
}

function accountFor(db: DatabaseSync, worker: Worker, engine: string | null): string {
  if (worker.account !== undefined && worker.account.length > 0) return worker.account;
  if (engine !== null) {
    const row = db.prepare("SELECT id FROM accounts WHERE kind = 'agent' AND provider = ? ORDER BY id LIMIT 1").get(engine);
    if (row !== undefined) return text(row, "id");
  }
  return engine ?? "unknown";
}

function takeDelta(db: DatabaseSync, worker: Worker, current: Totals): Totals | null {
  let known = reported.get(db);
  if (known === undefined) {
    known = new Map<string, Reported>();
    reported.set(db, known);
  }
  const previous = known.get(worker.id) ?? { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  const delta: Totals = {
    input: current.input - previous.input,
    cacheRead: current.cacheRead - previous.cacheRead,
    cacheWrite: current.cacheWrite - previous.cacheWrite,
    output: current.output - previous.output,
  };
  if (delta.input < 0 || delta.cacheRead < 0 || delta.cacheWrite < 0 || delta.output < 0) return null;
  if (delta.input + delta.output === 0) return null;
  known.set(worker.id, {
    input: current.input,
    cacheRead: current.cacheRead,
    cacheWrite: current.cacheWrite,
    output: current.output,
  });
  return delta;
}

export function reportWorkerUsage(host: LoopHost, worker: Worker): void {
  if (worker.engine === "claude-sdk") return;
  const engine = workerEngineName(worker.engine);
  if (engine === null) return;
  let usage: Totals;
  let model: string;
  if (engine === "claude") {
    const path = transcriptPath(host.db, worker.id);
    if (path === null) return;
    const parsed = claudeTranscriptUsage(path);
    if (parsed === null) return;
    usage = parsed.usage;
    model = parsed.model ?? worker.model ?? "claude";
  } else if (engine === "antigravity" || engine === "grok") {
    usage = acpUsage(host.db, worker);
    if (usage.input + usage.output === 0) return;
    model = worker.model ?? (engine === "antigravity" ? "gemini-4-neon" : engine);
  } else if (engine === "codex") {
    const path = transcriptPath(host.db, worker.id);
    if (path === null) return;
    const parsed = codexTranscriptUsage(path);
    if (parsed === null) return;
    usage = parsed.usage;
    model = parsed.model ?? worker.model ?? "codex";
  } else {
    return;
  }
  const delta = takeDelta(host.db, worker, usage);
  if (delta === null) return;
  recordModelUsage(
    host.db,
    { kind: "worker", bot: worker.bot, conversation: worker.conversation, account: accountFor(host.db, worker, engine), model, wire: "agent", at: host.now().toISOString() },
    { input: delta.input, output: delta.output, cacheRead: delta.cacheRead, cacheWrite: delta.cacheWrite },
  );
}
