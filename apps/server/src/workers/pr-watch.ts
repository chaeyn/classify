import { spawn } from "node:child_process";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { TURN_TOKEN_ENV } from "../approvals/token.js";
import { text, textOrNull, type Row } from "../db/rows.js";
import { startTurn } from "../loop/engine.js";
import { mentionsPr } from "../loop/wake-events.js";
import { skillFolder } from "../skills/skills.js";
import type { WorkerHost } from "./launch.js";
import { readWorker, settleWorker } from "./workers.js";

export const PR_POLL_MS = 60_000;
const PR_TRACK_MS = 24 * 60 * 60_000;
const READ_TIMEOUT_MS = 30_000;
const KEY_PREFIX = "worker-pr:";
const PR_URL = /https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+)\/pull\/(\d+)/g;
const LIVE = ["running", "stale", "needs-input", "waiting", "queued", "blocked", "done"];

type PrChecks = "none" | "pending" | "passed" | "failed";
type PrWake = "checks-passed" | "checks-failed" | "merged" | "closed";

export interface PrState {
  readonly state: "open" | "merged" | "closed";
  readonly checks: PrChecks;
  readonly title: string;
  readonly createdAt: string;
}

type PrReader = (host: WorkerHost, repo: string, number: number) => Promise<PrState | null>;

interface PrWatchHost extends WorkerHost {
  readonly readPr?: PrReader;
}

interface Tracked {
  readonly repo: string;
  readonly number: number;
  readonly since: number;
  readonly notified: PrWake | null;
  readonly closed: boolean;
}

const lastRuns = new WeakMap<DatabaseSync, number>();
const queues = new WeakMap<DatabaseSync, Promise<void>>();
const queued = new WeakMap<DatabaseSync, number>();

export function prsIn(value: string): { readonly repo: string; readonly number: number }[] {
  const found = new Map<string, { repo: string; number: number }>();
  for (const match of value.matchAll(PR_URL)) {
    const repo = match[1];
    const number = Number(match[2]);
    if (repo === undefined || !Number.isSafeInteger(number)) continue;
    found.set(`${repo}#${String(number)}`, { repo, number });
  }
  return [...found.values()];
}

export function wakeFor(state: PrState): PrWake | null {
  if (state.state === "merged") return "merged";
  if (state.state === "closed") return "closed";
  if (state.checks === "passed") return "checks-passed";
  if (state.checks === "failed") return "checks-failed";
  return null;
}

export function watchWorkerPrs(host: PrWatchHost): Promise<void> {
  const waiting = (queued.get(host.db) ?? 0) + 1;
  const tail = queues.get(host.db) ?? Promise.resolve();
  if (waiting > 2) return tail;
  queued.set(host.db, waiting);
  const next = tail.then(async () => {
    try {
      const now = host.now().getTime();
      const last = lastRuns.get(host.db);
      if (last !== undefined && now - last < PR_POLL_MS) return;
      lastRuns.set(host.db, now);
      await sweep(host, now);
    } catch {
      return;
    } finally {
      queued.set(host.db, (queued.get(host.db) ?? 1) - 1);
    }
  });
  queues.set(host.db, next);
  return next;
}

async function sweep(host: PrWatchHost, now: number): Promise<void> {
  const reader = host.readPr ?? readPrWithAdapter;
  for (const row of candidates(host.db, now)) {
    const id = text(row, "id");
    const tracked = readTracked(host.db, id);
    const startedAt = Date.parse(text(row, "started_at"));
    const known = new Set(tracked.map((item) => `${item.repo}#${String(item.number)}`));
    const fresh = detect(host.db, row).filter((pr) => !known.has(`${pr.repo}#${String(pr.number)}`));
    const next: Tracked[] = [...tracked, ...fresh.map((pr) => ({ ...pr, since: now, notified: null, closed: false }))];
    if (fresh.length > 0) showPr(host, id, fresh[0]);
    const polled: Tracked[] = [];
    for (const item of next) polled.push(await poll(host, reader, id, startedAt, item, now));
    writeTracked(host.db, id, polled);
  }
  dropOrphans(host.db);
}

function candidates(db: DatabaseSync, now: number) {
  const marks = LIVE.map(() => "?").join(", ");
  const recent = new Date(now - PR_TRACK_MS).toISOString();
  return db
    .prepare(
      `SELECT id, conversation_id, transcript_conversation_id, links, started_at FROM workers
       WHERE status IN (${marks}) AND (status != 'done' OR updated_at >= ? OR EXISTS (
         SELECT 1 FROM work_items i JOIN work_requests r ON r.id=i.request
         WHERE i.worker=workers.id AND i.required!='run' AND i.run IS NOT NULL AND r.delivered IS NULL
       ))
         AND (engine IS NOT NULL OR tmux_target IS NOT NULL OR transcript_conversation_id IS NOT NULL)
       ORDER BY started_at, id`,
    )
    .all(...LIVE, recent);
}

function detect(db: DatabaseSync, row: Row): { readonly repo: string; readonly number: number }[] {
  const links = textOrNull(row, "links");
  const transcript = textOrNull(row, "transcript_conversation_id");
  const parts: string[] = [];
  if (links !== null) parts.push(links);
  if (transcript !== null) {
    const rows = db
      .prepare(
        `SELECT text FROM messages
         WHERE conversation_id = ? AND kind IN ('assistant', 'step') AND text LIKE '%/pull/%' AND replaced_by IS NULL
         ORDER BY seq`,
      )
      .all(transcript);
    for (const message of rows) parts.push(text(message, "text"));
    const open = db
      .prepare("SELECT partial_text FROM turns WHERE conversation_id = ? AND partial_text LIKE '%/pull/%' ORDER BY rowid")
      .all(transcript);
    for (const turn of open) parts.push(text(turn, "partial_text"));
  }
  return prsIn(parts.join("\n"));
}

async function poll(host: PrWatchHost, reader: PrReader, id: string, startedAt: number, item: Tracked, now: number): Promise<Tracked> {
  if (item.closed) return item;
  const attempt = host.db.prepare(`SELECT i.run FROM work_items i JOIN work_requests r ON r.id=i.request
    WHERE i.worker=? AND i.required!='run' AND r.delivered IS NULL`).get(id);
  const run = attempt === undefined ? null : textOrNull(attempt, "run");
  const url = `https://github.com/${item.repo}/pull/${String(item.number)}`;
  if (now - item.since > PR_TRACK_MS && (run === null || readWorker(host.db, id)?.links?.prUrl !== url)) {
    return { ...item, closed: true };
  }
  const state = await reader(host, item.repo, item.number).catch(() => null);
  if (state === null) return item;
  const created = Date.parse(state.createdAt);
  if (Number.isFinite(created) && Number.isFinite(startedAt) && created < startedAt) return { ...item, closed: true };
  const current = readWorker(host.db, id);
  if (run !== null && host.db.prepare("SELECT run FROM work_items WHERE worker=?").get(id)?.run !== run) return item;
  if (run !== null && current?.links?.prUrl === url) {
    const evidence = state.checks === "failed" ? "failed" : state.state === "closed" ? "closed"
      : state.checks !== "passed" ? null : state.state === "merged" ? "merged" : "passed";
    host.db.prepare("UPDATE work_items SET evidence=? WHERE worker=? AND run=? AND required!='run'").run(evidence, id, run);
    if (state.state === "merged" && state.checks !== "passed") return item;
  }
  const wake = wakeFor(state);
  if (wake === null || wake === item.notified) return item;
  const worker = readWorker(host.db, id);
  if (worker === null) return { ...item, closed: true };
  const handled = (wake === "merged" || wake === "closed") && ownerHandledPr(host.db, worker, item);
  if (!handled) {
    startTurn(host, { conversationId: worker.conversation, trigger: "worker", prompt: wakeLine(id, item.number, wake, state.title) });
    host.hub.flush();
  }
  return { ...item, notified: wake, closed: wake === "merged" || wake === "closed" };
}

function ownerHandledPr(
  db: DatabaseSync,
  worker: { readonly conversation: string; readonly bot: string },
  item: Tracked,
): boolean {
  const since = new Date(item.since).toISOString();
  const rows = db
    .prepare(
      `SELECT text, data FROM messages
       WHERE conversation_id = ? AND created_at >= ? AND replaced_by IS NULL
         AND kind IN ('step', 'assistant', 'progress', 'file')
         AND (author_bot_id IS NULL OR author_bot_id = ?)`,
    )
    .all(worker.conversation, since, worker.bot);
  return rows.some((row) => mentionsPr(`${textOrNull(row, "text") ?? ""}\n${textOrNull(row, "data") ?? ""}`, item.number));
}

function wakeLine(id: string, number: number, wake: PrWake, title: string): string {
  const what = wake === "checks-passed" ? "checks passed" : wake === "checks-failed" ? "checks failed" : wake;
  return `Worker ${id} PR #${String(number)} ${what}. ${title}`.trim();
}

function showPr(host: PrWatchHost, id: string, pr: { readonly repo: string; readonly number: number } | undefined): void {
  const worker = readWorker(host.db, id);
  if (worker === null || pr === undefined || worker.links?.prUrl !== undefined) return;
  settleWorker(host, id, { links: { ...worker.links, prUrl: `https://github.com/${pr.repo}/pull/${String(pr.number)}` } });
  host.hub.flush();
}

function readTracked(db: DatabaseSync, id: string): Tracked[] {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(`${KEY_PREFIX}${id}`);
  if (row === undefined) return [];
  try {
    const value: unknown = JSON.parse(text(row, "value"));
    return Array.isArray(value) ? value.filter(isTracked) : [];
  } catch {
    return [];
  }
}

function isTracked(value: unknown): value is Tracked {
  if (typeof value !== "object" || value === null) return false;
  const row = value as Record<string, unknown>;
  return typeof row["repo"] === "string" && typeof row["number"] === "number" && typeof row["since"] === "number" && typeof row["closed"] === "boolean";
}

function writeTracked(db: DatabaseSync, id: string, items: readonly Tracked[]): void {
  if (items.length === 0) return;
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(
    `${KEY_PREFIX}${id}`,
    JSON.stringify(items),
  );
}

function dropOrphans(db: DatabaseSync): void {
  db.prepare(`DELETE FROM settings WHERE key LIKE '${KEY_PREFIX}%' AND substr(key, ${String(KEY_PREFIX.length + 1)}) NOT IN (SELECT id FROM workers)`).run();
}

const readPrWithAdapter: PrReader = async (host, repo, number) => {
  const script = join(skillFolder(host.dataDir, "jobs"), "adapters", "github.mjs");
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(host.runEnv)) if (name !== TURN_TOKEN_ENV) env[name] = value;
  const key = await sealedGithubKey(host);
  if (key !== null) env["GH_TOKEN"] = key;
  const out = await run(process.execPath, [script, "pr-state", "--repo", repo, "--pr", String(number)], env);
  return out === null ? null : parseState(out);
};

async function sealedGithubKey(host: WorkerHost): Promise<string | null> {
  if (host.secrets.locked()) return null;
  try {
    return await host.secrets.get("adapter:github");
  } catch {
    return null;
  }
}

function run(command: string, args: string[], env: NodeJS.ProcessEnv): Promise<string | null> {
  return new Promise((resolve) => {
    let out = "";
    let child;
    try {
      child = spawn(command, args, { env, stdio: ["ignore", "pipe", "ignore"], timeout: READ_TIMEOUT_MS });
    } catch {
      resolve(null);
      return;
    }
    child.stdout.on("data", (chunk: Buffer) => {
      out += String(chunk);
    });
    child.once("error", () => {
      resolve(null);
    });
    child.once("close", (code) => {
      resolve(code === 0 ? out : null);
    });
  });
}

function parseState(raw: string): PrState | null {
  try {
    const row: unknown = JSON.parse(raw);
    if (typeof row !== "object" || row === null) return null;
    const value = row as Record<string, unknown>;
    const state = value["state"];
    const checks = value["checks"];
    if (state !== "open" && state !== "merged" && state !== "closed") return null;
    if (checks !== "none" && checks !== "pending" && checks !== "passed" && checks !== "failed") return null;
    return {
      state,
      checks,
      title: typeof value["title"] === "string" ? value["title"] : "",
      createdAt: typeof value["createdAt"] === "string" ? value["createdAt"] : "",
    };
  } catch {
    return null;
  }
}
