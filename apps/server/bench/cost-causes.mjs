import { readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

export const WEIGHTS = { read: 0.05, write5m: 1.25, write1h: 2, output: 5 };
export const ENGINES = {
  claude: { accounts: "claude%", events: "claude process ", weights: WEIGHTS, written: "coalesce(u.cache_write, 0)", label: "Cache write" },
  antigravity: {
    accounts: "engine:antigravity%",
    events: "antigravity process ",
    weights: { ...WEIGHTS, write5m: 1, write1h: 1 },
    written: "u.input - coalesce(u.cache_read, 0)",
    label: "Uncached input",
  },
};
const CACHE_MINUTES = 60;
const SHORT_TRIGGERS = new Set(["routine", "check-in"]);

export const FIXES = [
  { id: "ledger", label: "Keep the session when only unsent prompts differ", reasons: ["history changed"] },
  {
    id: "resume",
    label: "Resume a closed session inside the cache lifetime",
    reasons: [
      "restart after idle",
      "restart after process cap",
      "restart after agent command changed",
      "agent command changed",
      "restart after turn stopped",
      "restart after turn failed",
      "restart after turn did not stop",
      "first turn",
    ],
  },
  { id: "lifetime", label: "One cache lifetime per session", reasons: ["cache lifetime changed"] },
  { id: "system", label: "Send changed system parts as a note", reasons: ["system prompt changed"] },
];

export function parseEvents(text) {
  return text.split("\n").flatMap((line) => {
    try {
      const row = JSON.parse(line);
      return typeof row.event === "string" && / process (start|reuse)$/.test(row.event) && typeof row.conversation === "string" ? [row] : [];
    } catch {
      return [];
    }
  });
}

export function weigh(turn, weights = WEIGHTS) {
  const uncached = Math.max(0, turn.input - turn.read - turn.write);
  const write = SHORT_TRIGGERS.has(turn.trigger) ? weights.write5m : weights.write1h;
  return uncached + turn.read * weights.read + turn.write * write + turn.output * weights.output;
}

function quantile(values, part) {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted.length === 0 ? 0 : sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))];
}

export function classify(turns, events, compactions = []) {
  const bySession = new Map();
  for (const event of events) {
    const key = `${event.conversation}\0${event.bot}`;
    const list = bySession.get(key) ?? [];
    list.push(event);
    bySession.set(key, list);
  }
  const previous = new Map();
  return turns.flatMap((turn) => {
    const key = `${turn.conversation}\0${turn.bot}`;
    const before = previous.get(key);
    previous.set(key, turn);
    const event = (bySession.get(key) ?? []).find((item) => item.ts >= turn.startedAt && item.ts <= turn.endedAt);
    if (event === undefined) return [];
    const minutes = before === undefined ? null : (Date.parse(turn.startedAt) - Date.parse(before.startedAt)) / 60_000;
    const compacted = before !== undefined && compactions.some((item) => item.conversation === turn.conversation && item.at > before.startedAt && item.at <= turn.endedAt);
    return [
      {
        ...turn,
        reason: event.event.endsWith("reuse") ? "reuse" : event.reason,
        window: before === undefined ? "new" : before.account !== turn.account || before.model !== turn.model ? "other account or model" : minutes < CACHE_MINUTES ? "warm" : "expired",
        compacted,
      },
    ];
  });
}

export function causes(rows) {
  const total = rows.reduce((sum, row) => sum + row.write, 0);
  const groups = new Map();
  for (const row of rows) {
    const group = groups.get(row.reason) ?? { reason: row.reason, turns: 0, write: 0, warmTurns: 0, warmWrite: 0 };
    group.turns += 1;
    group.write += row.write;
    if (row.window === "warm") {
      group.warmTurns += 1;
      group.warmWrite += row.write;
    }
    groups.set(row.reason, group);
  }
  return [...groups.values()].map((group) => ({ ...group, share: total === 0 ? 0 : group.write / total })).sort((left, right) => right.write - left.write);
}

export function project(rows, fixes = FIXES, weights = WEIGHTS) {
  const residual = quantile(rows.filter((row) => row.reason === "reuse").map((row) => row.write), 0.9);
  const before = rows.reduce((sum, row) => sum + weigh(row, weights), 0);
  let current = rows;
  const steps = fixes.map((fix) => {
    current = current.map((row) => {
      if (!fix.reasons.includes(row.reason) || row.window !== "warm" || row.compacted || row.write <= residual) return row;
      return { ...row, read: row.read + row.write - residual, write: residual };
    });
    const after = current.reduce((sum, row) => sum + weigh(row, weights), 0);
    return { id: fix.id, label: fix.label, after, saved: before === 0 ? 0 : 1 - after / before };
  });
  return { before, residual, steps };
}

function readTurns(db, engine, since, until) {
  return db
    .prepare(
      `select t.conversation_id conversation, u.bot_id bot, u.account_id account, u.model model, u.input input, coalesce(u.cache_read, 0) read,
        ${engine.written} "write", u.output output, case when u.kind = 'chat' then t.trigger else u.kind end "trigger",
        t.started_at startedAt, coalesce(t.ended_at, u.created_at) endedAt
       from model_usage u join turns t on t.id = u.turn_id
       where u.wire = 'agent' and u.kind in ('chat', 'check-in', 'routine') and u.account_id like ? and t.started_at >= ? and t.started_at < ?
       order by t.started_at`,
    )
    .all(engine.accounts, since, until);
}

function readCompactions(db, since, until) {
  return db.prepare("select conversation_id conversation, created_at at from model_usage where kind = 'compaction' and conversation_id is not null and created_at >= ? and created_at < ?").all(since, until);
}

const millions = (value) => `${(value / 1_000_000).toFixed(2)}M`;
const percent = (value) => `${(value * 100).toFixed(1)}%`;

export function render(rows, engine = ENGINES.claude) {
  const total = rows.reduce((sum, row) => sum + row.write, 0);
  const input = rows.reduce((sum, row) => sum + row.input, 0);
  const projected = project(rows, FIXES, engine.weights);
  return [
    `Turns: ${String(rows.length)}. Input ${millions(input)}, ${engine.label.toLowerCase()} ${millions(total)} (${percent(input === 0 ? 0 : total / input)} of input).`,
    "",
    `| Session event | Turns | ${engine.label} | Share | Turns in 60 min, same account and model | Their ${engine.label.toLowerCase()} |`,
    "| --- | ---: | ---: | ---: | ---: | ---: |",
    ...causes(rows).map((row) => `| ${row.reason} | ${String(row.turns)} | ${millions(row.write)} | ${percent(row.share)} | ${String(row.warmTurns)} | ${millions(row.warmWrite)} |`),
    "",
    `Cost in input-token equivalents: ${millions(projected.before)}. A kept session is counted as writing ${String(Math.round(projected.residual))} tokens, the 90th percentile of reused turns.`,
    "",
    "| After this fix and those above it | Cost | Saved |",
    "| --- | ---: | ---: |",
    ...projected.steps.map((step) => `| ${step.label} | ${millions(step.after)} | ${percent(step.saved)} |`),
    "",
  ].join("\n");
}

const USAGE = "Use --db <maru.db> --events <file with the daemon's log lines> --since <ISO time> [--until <ISO time>] [--engine claude|antigravity]. The database is opened read-only.";

function main() {
  const options = Object.fromEntries(process.argv.slice(2).flatMap((item, index, all) => (index % 2 === 0 ? [[item.replace(/^--/, ""), all[index + 1]]] : [])));
  if (!options.db || !options.events || !options.since) throw new Error(USAGE);
  const engine = ENGINES[options.engine ?? "claude"];
  if (engine === undefined) throw new Error(USAGE);
  const db = new DatabaseSync(path.resolve(options.db), { readOnly: true });
  try {
    const until = options.until ?? "9999";
    const turns = readTurns(db, engine, options.since, until);
    const rows = classify(turns, parseEvents(readFileSync(options.events, "utf8")).filter((event) => event.event.startsWith(engine.events)), readCompactions(db, options.since, until));
    process.stdout.write(`${render(rows, engine)}Turns with no session event, left out: ${String(turns.length - rows.length)}.\n`);
  } finally {
    db.close();
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`bench:cost-causes: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
