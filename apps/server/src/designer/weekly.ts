import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  DesignCard,
  DesignProposal,
  Params,
  Result,
} from "@chaeyn/classify-protocol";
import { writeAudit } from "../approvals/audit.js";
import { listBots, readBot } from "../bots/bots.js";
import { readSoulSnapshot } from "../bots/soul.js";
import {
  appendEvent,
} from "../db/database.js";
import { text, textOrNull } from "../db/rows.js";
import { insertMessage } from "../conversations/messages.js";
import { slugify } from "../import/agents/skills.js";
import type { Caller, Services } from "../protocol/dispatch.js";
import { readRoutine } from "../routines/routines.js";
import type { SchedulerJob } from "../routines/scheduler.js";
import { scopeOverlap, scopeTokens } from "./proposals.js";
import { designText } from "./recommend.js";
import { readDesignerBot } from "./state.js";

const WEEK_MS = 7 * 24 * 3_600_000;
const DISMISS_MS = 28 * 24 * 3_600_000;
const ENABLED_KEY = "designer.weekly.enabled";
const SINCE_KEY = "designer.weekly.since";
const setKeys = new WeakMap<DatabaseSync, Map<string, Result<"designer.weekly.set">>>();

interface Finding {
  readonly proposal: DesignProposal;
  readonly kind: "scope" | "routine" | "merge";
  readonly key: string;
}

export function readWeeklyState(
  services: Services,
  now: Date = services.now(),
): Result<"designer.weekly.get"> {
  const enabled = readEnabled(services.db);
  const last = lastRunAt(services.db);
  const next = enabled ? nextWeeklyAt(services.db, now) : null;
  return { enabled, lastRunAt: last, nextRunAt: next?.toISOString() ?? null };
}

export function setWeekly(
  services: Services,
  caller: Caller,
  params: Params<"designer.weekly.set">,
): Result<"designer.weekly.set"> {
  const prior = setKeys.get(services.db)?.get(params.key);
  if (prior !== undefined) return prior;
  const now = services.now();
  const nowIso = now.toISOString();
  const was = readEnabled(services.db);
  if (params.enabled !== was) {
    writeSetting(services.db, ENABLED_KEY, JSON.stringify(params.enabled));
    if (params.enabled) writeSetting(services.db, SINCE_KEY, JSON.stringify(nowIso));
  } else if (params.enabled && readSetting(services.db, SINCE_KEY) === null) {
    writeSetting(services.db, SINCE_KEY, JSON.stringify(nowIso));
  }
  let ran: "card" | "quiet" | "error" | undefined;
  if (params.run === true) ran = runWeeklyCheck(services, { force: true, now }).status;
  const result: Result<"designer.weekly.set"> = { ...readWeeklyState(services, now), ...(ran === undefined ? {} : { ran }) };
  remember(services.db, params.key, result);
  writeAudit(
    services.db,
    nowIso,
    actor(caller),
    "designer.weekly.set",
    `enabled=${String(params.enabled)} run=${String(params.run === true)}`,
  );
  return result;
}

export function designerWeeklyJob(services: Services): SchedulerJob {
  return {
    name: "designer-weekly",
    next: () => {
      const state = readWeeklyState(services);
      return state.nextRunAt === null ? null : new Date(state.nextRunAt);
    },
    run: () => {
      runWeeklyCheck(services);
    },
  };
}

export function runWeeklyCheck(
  services: Services,
  options: { readonly force?: boolean; readonly now?: Date } = {},
): { readonly status: "card" | "quiet" | "error"; readonly skipped?: boolean } {
  const now = options.now ?? services.now();
  if (options.force !== true) {
    const next = nextWeeklyAt(services.db, now);
    if (next === null || next.getTime() > now.getTime()) return { status: "quiet", skipped: true };
  }
  const nowIso = now.toISOString();
  const designer = readDesignerBot(services.db);
  if (designer === null) {
    recordRun(services.db, nowIso, "quiet", null, null, null);
    return { status: "quiet" };
  }
  const findings = collectFindings(services, now).filter(
    (finding) => !dismissedFindingIds(services.db, now).has(finding.key),
  );
  if (findings.length === 0) {
    recordRun(services.db, nowIso, "quiet", null, null, null);
    return { status: "quiet" };
  }
  const design: DesignCard = {
    origin: "weekly",
    packs: [],
    proposals: findings.map((finding) => finding.proposal),
  };
  const conversationId = mainConversation(services.db, designer.id);
  const id = randomUUID();
  insertMessage(services.db, {
    id,
    conversationId,
    kind: "assistant",
    authorBotId: designer.id,
    turnId: null,
    text: designText(design, services.db),
    data: { post: "reply", attachments: [], model: null, design },
    createdAt: nowIso,
    unread: true,
  });
  appendEvent(services.db, { type: "message", ref: id, createdAt: nowIso });
  recordRun(
    services.db,
    nowIso,
    "card",
    findings[0]?.kind ?? null,
    findings[0]?.key ?? null,
    id,
  );
  writeAudit(
    services.db,
    nowIso,
    "local",
    "designer.weekly.run",
    `findings=${String(findings.length)} card=${id}`,
  );
  return { status: "card" };
}

function collectFindings(services: Services, now: Date): Finding[] {
  const since = new Date(now.getTime() - WEEK_MS).toISOString();
  const findings: Finding[] = [];
  const scope = scopeFinding(services.db, since);
  if (scope !== null) findings.push(scope);
  const routine = routineFinding(services.db, since);
  if (routine !== null) findings.push(routine);
  const merge = mergeFinding(services, since);
  if (merge !== null) findings.push(merge);
  return findings;
}

function scopeFinding(db: DatabaseSync, since: string): Finding | null {
  const row = db
    .prepare(
      `SELECT bot_id, target, topic, COUNT(*) AS n
       FROM handoff_choices
       WHERE choice = 'undone' AND created_at >= ?
       GROUP BY bot_id, target, topic
       HAVING COUNT(*) >= 2
       ORDER BY n DESC, target, topic
       LIMIT 1`,
    )
    .get(since);
  if (row === undefined) return null;
  const target = text(row, "target");
  const bot = readBot(db, target);
  if (bot === null) return null;
  const topic = text(row, "topic");
  const count = Number(row.n);
  const line = `Do not take hand-offs about ${topic}.`;
  const key = `finding-scope-${target}-${slugify(topic).slice(0, 40)}`.slice(0, 120);
  return {
    kind: "scope",
    key,
    proposal: {
      id: key,
      kind: "finding",
      state: "proposed",
      name: bot.name,
      template: "assistant",
      job: `Add a line to ${bot.name}'s Out of scope.`,
      notDo: [line],
      teamNames: [],
      projectKeys: [],
      reasons: [
        `${bot.name} received ${String(count)} hand-offs about ${topic}.`,
        `The same hand-off was undone ${String(count)} times this week.`,
        "Out of scope keeps the next route away.",
      ],
      skills: [],
      connectors: [],
      routine: null,
      existingBotId: bot.id,
    },
  };
}

function routineFinding(db: DatabaseSync, since: string): Finding | null {
  const row = db
    .prepare(
      `SELECT routine_id, COUNT(*) AS n, SUM(CASE WHEN status = 'quiet' THEN 1 ELSE 0 END) AS quiet
       FROM routine_runs
       WHERE started_at >= ?
       GROUP BY routine_id
       HAVING COUNT(*) >= 3 AND quiet = COUNT(*)
       ORDER BY n DESC, routine_id
       LIMIT 1`,
    )
    .get(since);
  if (row === undefined) return null;
  const routineId = text(row, "routine_id");
  const routine = readRoutine(db, routineId);
  if (routine === null) return null;
  const count = Number(row.n);
  const key = `finding-routine-${routineId}`.slice(0, 120);
  return {
    kind: "routine",
    key,
    proposal: {
      id: key,
      kind: "finding",
      state: "proposed",
      name: routine.name,
      template: "assistant",
      job: `Turn off ${routine.name}.`,
      notDo: [],
      teamNames: [],
      projectKeys: [],
      reasons: [
        `${routine.name} ran ${String(count)} times this week.`,
        "Every run was quiet.",
        "Turning it off stops the empty runs.",
      ],
      skills: [],
      connectors: [],
      routine: null,
      existingBotId: routine.bot,
    },
  };
}

function mergeFinding(services: Services, since: string): Finding | null {
  const bots = listBots(services.db).bots.filter((bot) => bot.builtIn === undefined);
  const scopes = new Map(
    bots.map((bot) => {
      const soul = readSoulSnapshot(services.dataDir, bot.id);
      return [bot.id, scopeTokens(`${soul.role}\n${soul["in-scope"]}`)] as const;
    }),
  );
  let best: { left: string; right: string; score: number; moves: number } | null = null;
  for (let index = 0; index < bots.length; index += 1) {
    for (let other = index + 1; other < bots.length; other += 1) {
      const left = bots[index];
      const right = bots[other];
      if (left === undefined || right === undefined) continue;
      const score = scopeOverlap(scopes.get(left.id) ?? new Set(), scopes.get(right.id) ?? new Set());
      if (score < 0.5) continue;
      const moves = movedWork(services.db, since, left.id, right.id);
      if (moves < 2) continue;
      if (
        best === null ||
        score > best.score ||
        (score === best.score && moves > best.moves) ||
        (score === best.score && moves === best.moves && `${left.id}:${right.id}` < `${best.left}:${best.right}`)
      ) {
        best = { left: left.id, right: right.id, score, moves };
      }
    }
  }
  if (best === null) return null;
  const leftCount = attachmentsFor(services.db, best.left);
  const rightCount = attachmentsFor(services.db, best.right);
  const smaller =
    leftCount < rightCount || (leftCount === rightCount && best.left.localeCompare(best.right) <= 0)
      ? best.left
      : best.right;
  const larger = smaller === best.left ? best.right : best.left;
  const largerBot = readBot(services.db, larger);
  const smallerBot = readBot(services.db, smaller);
  if (largerBot === null || smallerBot === null) return null;
  const projectKeys = services.db
    .prepare(
      "SELECT project_key FROM designer_attachments WHERE bot_id = ? ORDER BY project_key LIMIT 10",
    )
    .all(smaller)
    .map((row) => text(row, "project_key"));
  if (projectKeys.length === 0) return null;
  const key = `finding-merge-${smaller}`.slice(0, 120);
  return {
    kind: "merge",
    key,
    proposal: {
      id: key,
      kind: "finding",
      state: "proposed",
      name: largerBot.name,
      template: "assistant",
      job: `Add this work to ${largerBot.name}.`,
      notDo: [],
      teamNames: [],
      projectKeys,
      reasons: [
        `${largerBot.name} and ${smallerBot.name} share ${best.score.toFixed(2)} of their scope.`,
        `${String(best.moves)} hand-offs moved work between them this week.`,
        `${smallerBot.name} has fewer attached projects.`,
      ],
      skills: [],
      connectors: [],
      routine: null,
      existingBotId: larger,
    },
  };
}

function movedWork(db: DatabaseSync, since: string, left: string, right: string): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM handoff_choices
       WHERE choice = 'handed' AND created_at >= ?
         AND ((bot_id = ? AND target = ?) OR (bot_id = ? AND target = ?))`,
    )
    .get(since, left, right, right, left);
  return row === undefined ? 0 : Number(row.n);
}

function attachmentsFor(db: DatabaseSync, botId: string): number {
  const row = db
    .prepare("SELECT COUNT(*) AS n FROM designer_attachments WHERE bot_id = ?")
    .get(botId);
  return row === undefined ? 0 : Number(row.n);
}

function dismissedFindingIds(db: DatabaseSync, now: Date): Set<string> {
  const since = new Date(now.getTime() - DISMISS_MS).toISOString();
  const ids = new Set<string>();
  const rows = db
    .prepare(
      `SELECT data FROM messages
       WHERE kind = 'assistant' AND created_at >= ? AND data LIKE '%"design"%'`,
    )
    .all(since);
  for (const row of rows) {
    try {
      const data = JSON.parse(text(row, "data")) as {
        design?: { proposals?: { id?: unknown; kind?: unknown; state?: unknown }[] };
      };
      for (const proposal of data.design?.proposals ?? []) {
        if (proposal.kind !== "finding" || proposal.state !== "skipped") continue;
        if (typeof proposal.id === "string") ids.add(proposal.id);
      }
    } catch {
      continue;
    }
  }
  return ids;
}

function recordRun(
  db: DatabaseSync,
  startedAt: string,
  status: "card" | "quiet" | "error",
  findingKind: string | null,
  findingKey: string | null,
  cardMessageId: string | null,
): void {
  db.prepare(
    `INSERT INTO designer_runs (id, started_at, status, finding_kind, finding_key, card_message_id)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(randomUUID(), startedAt, status, findingKind, findingKey, cardMessageId);
}

function mainConversation(db: DatabaseSync, botId: string): string {
  const row = db
    .prepare(
      "SELECT id FROM conversations WHERE bot_id = ? AND kind = 'main' ORDER BY created_at, id LIMIT 1",
    )
    .get(botId);
  if (row === undefined) throw new Error("Designer has no main conversation");
  return text(row, "id");
}

function lastRunAt(db: DatabaseSync): string | null {
  const row = db
    .prepare("SELECT started_at FROM designer_runs ORDER BY started_at DESC LIMIT 1")
    .get();
  return row === undefined ? null : textOrNull(row, "started_at");
}

function nextWeeklyAt(db: DatabaseSync, now: Date): Date | null {
  if (!readEnabled(db)) return null;
  const base = lastRunAt(db) ?? readSetting(db, SINCE_KEY) ?? now.toISOString();
  const parsed = new Date(base);
  if (Number.isNaN(parsed.getTime())) return null;
  const after = new Date(parsed.getTime() + WEEK_MS);
  const next = new Date(after);
  next.setHours(5, 0, 0, 0);
  if (next.getTime() < after.getTime()) next.setDate(next.getDate() + 1);
  return next;
}

function readEnabled(db: DatabaseSync): boolean {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(ENABLED_KEY);
  if (row === undefined) return false;
  try {
    return (JSON.parse(text(row, "value")) as unknown) === true;
  } catch {
    return false;
  }
}

function readSetting(db: DatabaseSync, key: string): string | null {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key);
  if (row === undefined) return null;
  try {
    const parsed = JSON.parse(text(row, "value")) as unknown;
    return typeof parsed === "string" ? parsed : null;
  } catch {
    return null;
  }
}

function writeSetting(db: DatabaseSync, key: string, value: string): void {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  ).run(key, value);
}

function remember(
  db: DatabaseSync,
  key: string,
  result: Result<"designer.weekly.set">,
): void {
  let map = setKeys.get(db);
  if (map === undefined) {
    map = new Map();
    setKeys.set(db, map);
  }
  map.set(key, result);
}

function actor(caller: Caller): string {
  if (caller.kind === "bot") return `bot:${caller.botId}`;
  if (caller.kind === "device") return `device:${caller.id}`;
  return "local";
}