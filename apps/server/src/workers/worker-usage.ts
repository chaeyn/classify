import { readFileSync } from "node:fs";
import { readAccount } from "../accounts/accounts.js";
import { withTransaction } from "../db/database.js";
import { wireForProvider } from "../providers/index.js";
import { readDshSessionId, readDshUsageRecords } from "./dsh-session.js";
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

type Usage = Totals & {
  readonly costUsd: number | null;
};

type ModelUsage = {
  readonly model: string;
  readonly usage: Usage;
};

type ClaudeUsage =
  | { readonly perModel: true; readonly entries: readonly ModelUsage[] }
  | { readonly perModel: false; readonly model: string | null; readonly usage: Usage };

const SYNTHETIC = "<synthetic>";

const reported = new WeakMap<DatabaseSync, Map<string, Map<string, Usage>>>();

function empty(): Totals {
  return { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
}

function noUsage(): Usage {
  return { ...empty(), costUsd: null };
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

function costOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function costStateUsage(record: Record<string, unknown>): { readonly totalCostUsd: number | null; readonly entries: readonly ModelUsage[] } {
  const totalCostUsd = costOrNull(record["totalCostUSD"]);
  const raw = record["modelUsage"];
  const entries: ModelUsage[] = [];
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    for (const [model, value] of Object.entries(raw as Record<string, unknown>)) {
      if (model.length === 0 || model === SYNTHETIC) continue;
      if (typeof value !== "object" || value === null || Array.isArray(value)) continue;
      const fields = value as Record<string, unknown>;
      const cacheRead = whole(fields["cacheReadInputTokens"]);
      const cacheWrite = whole(fields["cacheCreationInputTokens"]);
      const uncached = whole(fields["inputTokens"]);
      const output = whole(fields["outputTokens"]);
      const usage: Usage = {
        input: uncached + cacheRead + cacheWrite,
        cacheRead,
        cacheWrite,
        output,
        costUsd: costOrNull(fields["costUSD"]),
      };
      if (usage.input + usage.output === 0 && (usage.costUsd === null || usage.costUsd === 0)) continue;
      entries.push({ model, usage });
    }
  }
  if (entries.length === 1 && entries[0]?.usage.costUsd === null && totalCostUsd !== null) {
    const only = entries[0];
    return { totalCostUsd, entries: [{ model: only.model, usage: { ...only.usage, costUsd: totalCostUsd } }] };
  }
  return { totalCostUsd, entries };
}

function claudeTranscriptUsage(path: string): ClaudeUsage | null {
  let textValue: string;
  try {
    textValue = readFileSync(path, "utf8");
  } catch {
    return null;
  }
  const seen = new Map<string, Totals>();
  let model: string | null = null;
  let costState: { readonly totalCostUsd: number | null; readonly entries: readonly ModelUsage[] } | null = null;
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
    if (record["type"] === "cost-state") {
      costState = costStateUsage(record);
      continue;
    }
    if (record["type"] !== "assistant") continue;
    const message = record["message"];
    if (typeof message !== "object" || message === null || Array.isArray(message)) continue;
    const fields = message as Record<string, unknown>;
    const name = fields["model"];
    if (name === SYNTHETIC) continue;
    if (typeof name === "string" && name.length > 0) model = name;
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
  if (costState !== null && costState.entries.length > 0) {
    return { perModel: true, entries: costState.entries };
  }
  const usage = [...seen.values()].reduce(add, empty());
  const costUsd = costState?.totalCostUsd ?? null;
  if (usage.input + usage.output === 0 && (costUsd === null || costUsd === 0)) return null;
  return { perModel: false, model, usage: { ...usage, costUsd } };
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
    if (record["type"] === "turn_context") {
      const context = record["payload"];
      if (typeof context === "object" && context !== null && !Array.isArray(context)) {
        const name = (context as Record<string, unknown>)["model"];
        if (typeof name === "string" && name.length > 0) summed.model = name;
      }
      continue;
    }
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

function stateOf(db: DatabaseSync): Map<string, Map<string, Usage>> {
  let known = reported.get(db);
  if (known === undefined) {
    known = new Map<string, Map<string, Usage>>();
    reported.set(db, known);
  }
  return known;
}

function sumUsages(items: Iterable<Usage>): Usage {
  let input = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let output = 0;
  let costUsd: number | null = null;
  for (const item of items) {
    input += item.input;
    cacheRead += item.cacheRead;
    cacheWrite += item.cacheWrite;
    output += item.output;
    if (item.costUsd !== null) costUsd = (costUsd ?? 0) + item.costUsd;
  }
  return { input, cacheRead, cacheWrite, output, costUsd };
}

function difference(current: Usage, previous: Usage): Usage | null {
  const input = current.input - previous.input;
  const cacheRead = current.cacheRead - previous.cacheRead;
  const cacheWrite = current.cacheWrite - previous.cacheWrite;
  const output = current.output - previous.output;
  if (input < 0 || cacheRead < 0 || cacheWrite < 0 || output < 0) return null;
  let costUsd: number | null = null;
  if (current.costUsd !== null) {
    const delta = current.costUsd - (previous.costUsd ?? 0);
    if (delta < 0) return null;
    costUsd = delta;
  }
  return { input, cacheRead, cacheWrite, output, costUsd };
}

function increased(usage: Usage): boolean {
  return usage.input + usage.output > 0 || (usage.costUsd !== null && usage.costUsd > 0);
}

function takeSingleDelta(db: DatabaseSync, worker: Worker, entry: ModelUsage): ModelUsage | null {
  const known = stateOf(db);
  const previousMap = known.get(worker.id);
  const previous = previousMap === undefined ? noUsage() : sumUsages(previousMap.values());
  const delta = difference(entry.usage, previous);
  if (delta === null) return null;
  if (!increased(delta)) return null;
  known.set(worker.id, new Map([[entry.model, entry.usage]]));
  return { model: entry.model, usage: delta };
}

function takeModelDeltas(db: DatabaseSync, worker: Worker, entries: readonly ModelUsage[]): readonly ModelUsage[] | null {
  const known = stateOf(db);
  const previousMap = known.get(worker.id);
  if (previousMap !== undefined) {
    for (const model of previousMap.keys()) {
      if (!entries.some((entry) => entry.model === model)) return null;
    }
  }
  const deltas: ModelUsage[] = [];
  const next = new Map<string, Usage>();
  for (const entry of entries) {
    const previous = previousMap?.get(entry.model) ?? noUsage();
    const delta = difference(entry.usage, previous);
    if (delta === null) return null;
    next.set(entry.model, entry.usage);
    if (increased(delta)) deltas.push({ model: entry.model, usage: delta });
  }
  if (deltas.length === 0) return null;
  known.set(worker.id, next);
  return deltas;
}

export function reportWorkerUsage(host: LoopHost, worker: Worker): void {
  if (worker.engine === "claude-sdk") return;
  const engine = workerEngineName(worker.engine);
  if (engine === null) return;
  if (engine === "dsh") {
    reportDshUsage(host, worker);
    return;
  }
  let entries: readonly ModelUsage[];
  let perModel = false;
  if (engine === "claude") {
    const path = transcriptPath(host.db, worker.id);
    if (path === null) return;
    const parsed = claudeTranscriptUsage(path);
    if (parsed === null) return;
    if (parsed.perModel) {
      entries = parsed.entries;
      perModel = true;
    } else {
      entries = [{ model: parsed.model ?? worker.model ?? "claude", usage: parsed.usage }];
    }
  } else if (engine === "antigravity" || engine === "grok") {
    const usage = acpUsage(host.db, worker);
    if (usage.input + usage.output === 0) return;
    const model = worker.model ?? (engine === "antigravity" ? "gemini-4-neon" : engine);
    entries = [{ model, usage: { ...usage, costUsd: null } }];
  } else if (engine === "codex") {
    const path = transcriptPath(host.db, worker.id);
    if (path === null) return;
    const parsed = codexTranscriptUsage(path);
    if (parsed === null) return;
    entries = [{ model: parsed.model ?? worker.model ?? "codex", usage: { ...parsed.usage, costUsd: null } }];
  } else {
    return;
  }
  const first = entries[0];
  if (first === undefined) return;
  const deltas = perModel ? takeModelDeltas(host.db, worker, entries) : singleDeltas(takeSingleDelta(host.db, worker, first));
  if (deltas === null) return;
  for (const delta of deltas) {
    if (delta.model === SYNTHETIC) continue;
    recordModelUsage(
      host.db,
      { kind: "worker", bot: worker.bot, conversation: worker.conversation, account: accountFor(host.db, worker, engine), model: delta.model, wire: "agent", at: host.now().toISOString() },
      {
        input: delta.usage.input,
        output: delta.usage.output,
        cacheRead: delta.usage.cacheRead,
        cacheWrite: delta.usage.cacheWrite,
        ...(delta.usage.costUsd === null ? {} : { costUsd: delta.usage.costUsd }),
      },
    );
  }
}

function singleDeltas(delta: ModelUsage | null): readonly ModelUsage[] | null {
  return delta === null ? null : [delta];
}

function dshAccountWire(db: DatabaseSync, worker: Worker, account: string): string {
  if (worker.account !== undefined) {
    const row = readAccount(db, worker.account);
    if (row?.kind === "api-key") return wireForProvider(row.provider) ?? "agent";
  }
  if (account.length > 0) {
    const row = readAccount(db, account);
    if (row?.kind === "api-key") return wireForProvider(row.provider) ?? "agent";
  }
  return "agent";
}

function reportDshUsage(host: LoopHost, worker: Worker): void {
  if (host.dataDir === undefined) return;
  const session = readDshSessionId(host.db, worker.id);
  if (session === null) return;
  const events = readDshUsageRecords(host.dataDir, session, worker.model ?? "dsh");
  if (events === null || events.length === 0) return;
  const seenRows = host.db.prepare("SELECT seq FROM dsh_usage_seen WHERE worker = ? AND session = ?").all(worker.id, session);
  const seen = new Set(seenRows.map((row) => Number(row["seq"])));
  const unseen = events.filter((event) => !seen.has(event.seq));
  if (unseen.length === 0) return;
  const account = accountFor(host.db, worker, "dsh");
  const wire = dshAccountWire(host.db, worker, account);
  const totals = new Map<string, Totals>();
  for (const event of unseen) {
    totals.set(event.model, add(totals.get(event.model) ?? empty(), {
      input: event.input,
      cacheRead: event.cacheRead,
      cacheWrite: event.cacheWrite,
      output: event.output,
    }));
  }
  const at = host.now().toISOString();
  withTransaction(host.db, () => {
    const remember = host.db.prepare("INSERT OR IGNORE INTO dsh_usage_seen (worker, session, seq) VALUES (?, ?, ?)");
    for (const event of unseen) remember.run(worker.id, session, event.seq);
    for (const [model, usage] of totals) {
      if (model === SYNTHETIC || usage.input + usage.output === 0) continue;
      recordModelUsage(
        host.db,
        { kind: "worker", bot: worker.bot, conversation: worker.conversation, account, model, wire, at },
        { input: usage.input, output: usage.output, cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite },
      );
    }
  });
}
