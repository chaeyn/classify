import type { DatabaseSync } from "node:sqlite";
import type { Attachment, MessageComment, Params, TeamPlan, TeamPlanStep, TeamRoute } from "@chaeyn/classify-protocol";
import { parse, teamPlan, teamRoute } from "@chaeyn/classify-protocol";
import { appendEvent, withTransaction } from "../db/database.js";
import { text, textOrNull } from "../db/rows.js";
import { bindAttachments } from "../media/store.js";
import { MethodError } from "../protocol/errors.js";
import type { Caller } from "../protocol/dispatch.js";
import { noteSchedule, type SchedulerJob } from "../routines/scheduler.js";
import { bodyWithComments } from "./comments.js";
import { commentsOf, insertMessage } from "./messages.js";
import {
  deliverTeamStep,
  launchHeld,
  onTurnFinished,
  startTurn,
  withdrawTurn,
  type FinishedTurn,
  type LoopHost,
} from "../loop/engine.js";
import { planReportInput, planStepInput, type PlanResultLine } from "./team-plan-input.js";
import { recoverMemberTurn } from "./team-recovery.js";
import { recentTeamLines, seatOf, teamThreadBlock } from "./teams.js";

export interface ActivePlan {
  readonly postId: string;
  readonly plan: TeamPlan;
}

export type PlanCommand =
  | { readonly kind: "stop" }
  | { readonly kind: "replace"; readonly from: string; readonly to: string };

export const TEAM_PLAN_PAUSED_TTL_MS = 600_000;

const STOP = /^\s*(?:stop|cancel|halt|never\s*mind)[\s.!]*$/i;
const REPLACE = /^\s*use\s+@?(.+?)\s+instead\s+of\s+@?(.+?)[\s.!]*$/iu;

export function storePlanPost(
  host: LoopHost,
  params: Params<"conversation.send">,
  planPostId: string,
  comments: readonly MessageComment[] = [],
): void {
  const now = host.now().toISOString();
  insertMessage(host.db, {
    id: params.id,
    conversationId: params.conversation,
    kind: "user",
    authorBotId: null,
    turnId: null,
    text: params.text,
    data: {
      attachments: bindAttachments(host.db, params.conversation, params.attachments ?? []),
      teamPost: true,
      planResume: planPostId,
      ...(comments.length === 0 ? {} : { comments }),
      ...(params.replyTo === undefined ? {} : { replyTo: params.replyTo }),
    },
    createdAt: now,
    unread: false,
  });
  appendEvent(host.db, { type: "message", ref: params.id, createdAt: now });
}

export function planCommand(body: string): PlanCommand | null {
  if (STOP.test(body)) return { kind: "stop" };
  const match = REPLACE.exec(body);
  if (match === null) return null;
  const to = match[1];
  const from = match[2];
  if (to === undefined || from === undefined) return null;
  return { kind: "replace", from, to };
}

export function findActivePlan(db: DatabaseSync, teamId: string): ActivePlan | null {
  const row = db
    .prepare(
      `SELECT id, data FROM messages
       WHERE conversation_id = ? AND kind = 'user' AND replaced_by IS NULL
         AND json_extract(data, '$.teamPlan.state') IN ('running', 'paused')
       ORDER BY created_at DESC, seq DESC LIMIT 1`,
    )
    .get(teamId);
  if (row === undefined) return null;
  const plan = parsePlan(text(row, "data"));
  if (plan === null) return null;
  return { postId: text(row, "id"), plan };
}

export function resumePlan(
  host: LoopHost,
  teamId: string,
  postId: string,
  answer: string,
  resumePostId?: string,
): { readonly turn: string } {
  const now = host.now().toISOString();
  const resumed = withTransaction(host.db, () => {
    const plan = readPlan(host.db, postId);
    if (plan === null) return null;
    const steps = plan.steps.map((step) => {
      if (step.state !== "blocked") return step;
      const resume = [step.resume?.trim() ?? "", answer.trim()].filter((part) => part.length > 0).join("\n");
      const { error: _error, turn: _turn, ...rest } = step;
      return { ...rest, state: "waiting" as const, resume };
    });
    const { askTurn: _askTurn, pausedAt: _pausedAt, ...rest } = plan;
    return writePlan(host.db, postId, { ...rest, state: "running", asked: false, steps }, now);
  });
  if (resumed === null) return { turn: postId };
  let first: string | null = null;
  for (const step of resumed.steps) {
    if (step.state !== "waiting") continue;
    if (!step.after.every((id) => resumed.steps.find((item) => item.id === id)?.state === "done")) continue;
    const turn = startStep(host, teamId, postId, step.id, resumePostId);
    if (first === null) first = turn;
  }
  return { turn: first ?? resumed.askTurn ?? postId };
}

export function stopPlan(host: LoopHost, teamId: string, postId: string): { readonly turn: string } {
  const now = host.now().toISOString();
  const plan = readPlan(host.db, postId);
  if (plan === null) return { turn: postId };
  const stepTurns = plan.steps.flatMap((step) => (step.state === "running" && step.turn !== undefined ? [step.turn] : []));
  const activeSteps = host.db
    .prepare(
      `SELECT id FROM turns
       WHERE team_post_id = ? AND plan_step IS NOT NULL AND status = 'running'`,
    )
    .all(postId)
    .map((row) => text(row, "id"));
  const running = [...new Set([...stepTurns, ...activeSteps])];
  withTransaction(host.db, () => {
    const current = readPlan(host.db, postId);
    if (current === null) return;
    const { pausedAt: _pausedAt, ...rest } = current;
    const steps = current.steps.map((step) =>
      step.state === "running" ? { ...step, state: "blocked" as const, error: "stopped" } : step,
    );
    writePlan(host.db, postId, { ...rest, state: "stopped", steps }, now);
  });
  for (const turn of running) withdrawTurn(host, turn);
  return { turn: running[0] ?? plan.reportTurn ?? plan.askTurn ?? postId };
}

export function replacePlanBot(
  host: LoopHost,
  teamId: string,
  postId: string,
  from: string,
  to: string,
): { readonly turn: string } | null {
  const now = host.now().toISOString();
  let changed = false;
  const stopped: string[] = [];
  const plan = withTransaction(host.db, () => {
    const current = readPlan(host.db, postId);
    if (current === null) return null;
    const steps = current.steps.map((step) => {
      if (step.state === "blocked") {
        const { error: _error, turn: _turn, ...rest } = step;
        if (step.bot !== from) return { ...rest, state: "waiting" as const };
        changed = true;
        return { ...rest, bot: to, state: "waiting" as const };
      }
      if (step.bot !== from) return step;
      if (step.state === "running") {
        const { turn, message: _message, conversation: _conversation, result: _result, attachments: _files, error: _error, ...rest } = step;
        if (turn !== undefined) stopped.push(turn);
        changed = true;
        return { ...rest, bot: to, state: "waiting" as const };
      }
      if (step.state !== "waiting") return step;
      changed = true;
      return { ...step, bot: to };
    });
    if (!changed) return null;
    const { pausedAt: _pausedAt, ...rest } = current;
    return writePlan(host.db, postId, { ...rest, state: "running", asked: false, steps }, now);
  });
  if (plan === null) return null;
  for (const turn of stopped) withdrawTurn(host, turn);
  let first: string | null = null;
  for (const step of plan.steps) {
    if (step.state !== "waiting") continue;
    if (!step.after.every((id) => plan.steps.find((item) => item.id === id)?.state === "done")) continue;
    const turn = startStep(host, teamId, postId, step.id);
    if (first === null) first = turn;
  }
  return { turn: first ?? plan.reportTurn ?? plan.askTurn ?? postId };
}

function startStep(
  host: LoopHost,
  teamId: string,
  postId: string,
  stepId: string,
  resumePostId?: string,
): string | null {
  const now = host.now().toISOString();
  const plan = readPlan(host.db, postId);
  const step = plan?.steps.find((item) => item.id === stepId);
  const post = postRow(host.db, postId);
  if (plan === null || step === undefined || post === null || plan.state !== "running") return null;
  const conversation = seatOf(host.db, teamId, step.bot, now);
  const active = host.db
    .prepare(
      `SELECT id FROM turns
       WHERE conversation_id = ? AND team_post_id = ? AND plan_step = ? AND status = 'running' AND queued = 0
       LIMIT 1`,
    )
    .get(conversation, postId, stepId);
  if (active !== undefined) return text(active, "id");
  const results = stepResults(host.db, plan, step);
  const attachments = [...post.attachments, ...results.flatMap((result) => result.attachments)];
  const thread = teamThreadBlock(
    recentTeamLines(host.db, teamId, {
      excludePost: resumePostId === undefined ? postId : [postId, resumePostId],
    }),
    step.bot,
  );
  const previous = host.db
    .prepare(
      `SELECT 1 FROM turns JOIN messages ON messages.turn_id = turns.id
       WHERE turns.conversation_id = ? AND turns.team_post_id = ? AND turns.plan_step = ? AND messages.kind = 'user'
       LIMIT 1`,
    )
    .get(conversation, postId, stepId);
  const resumeOnly = previous !== undefined && step.resume !== undefined && step.resume.trim().length > 0;
  const stepText = planStepInput({
    post: postPrompt(post),
    task: step.task,
    results: results.map((result) => ({ bot: result.bot, text: result.text })),
    ...(step.resume === undefined ? {} : { resume: step.resume }),
    ...(resumeOnly ? { resumeOnly: true } : {}),
  });
  const delivered = deliverTeamStep(host, {
    teamId,
    postId,
    stepId,
    conversationId: conversation,
    text: stepText,
    attachments,
    ...(thread.length === 0 ? {} : { thread }),
  });
  withTransaction(host.db, () => {
    const current = readPlan(host.db, postId);
    if (current === null) return;
    const steps = current.steps.map((item) =>
      item.id === stepId
        ? { ...item, state: "running" as const, turn: delivered.turnId, conversation, message: delivered.messageId }
        : item,
    );
    writePlan(host.db, postId, { ...current, steps }, now);
  });
  for (const turn of delivered.launches) launchHeld(host, turn);
  return delivered.turnId;
}

function startReport(host: LoopHost, teamId: string, postId: string): void {
  const now = host.now().toISOString();
  const plan = readPlan(host.db, postId);
  const post = postRow(host.db, postId);
  if (plan === null || post === null || plan.reportTurn !== undefined) return;
  const leader = leaderOf(host.db, teamId);
  const conversation = plan.answerer === leader ? teamId : seatOf(host.db, teamId, plan.answerer, now);
  const results = plan.steps.map((step) => ({
    bot: botName(host.db, step.bot),
    text: step.result ?? "",
    attachments: step.attachments ?? [],
  }));
  const thread = teamThreadBlock(recentTeamLines(host.db, teamId, { excludePost: postId }), plan.answerer);
  const prompt = planReportInput({
    post: postPrompt(post),
    results: results.map((result) => ({ bot: result.bot, text: withFiles(result.text, result.attachments) })),
    ...(thread.length === 0 ? {} : { thread }),
  });
  const attachments = results.flatMap((result) => result.attachments);
  let turn: string;
  try {
    turn = startTurn(host, {
      conversationId: conversation,
      trigger: "wake",
      prompt,
      team: { conversation: teamId, post: postId },
      teamPostId: postId,
      ...(attachments.length === 0 ? {} : { attachments, inputNote: "Files from the team's work:" }),
    }).turn;
  } catch {
    withTransaction(host.db, () => {
      const current = readPlan(host.db, postId);
      if (current !== null) writePlan(host.db, postId, { ...current, state: "done" }, now);
    });
    return;
  }
  withTransaction(host.db, () => {
    const current = readPlan(host.db, postId);
    if (current !== null) writePlan(host.db, postId, { ...current, reportTurn: turn }, now);
  });
  host.hub.flush();
}

function withFiles(body: string, attachments: readonly Attachment[]): string {
  if (attachments.length === 0) return body;
  const names = attachments.map((file) => file.name).join(", ");
  return `${body}\n[files: ${names}]`;
}

interface StepResult extends PlanResultLine {
  readonly attachments: readonly Attachment[];
}

function stepResults(db: DatabaseSync, plan: TeamPlan, step: TeamPlanStep): StepResult[] {
  return step.after.flatMap((id) => {
    const found = plan.steps.find((item) => item.id === id);
    if (found === undefined) return [];
    return [{ bot: botName(db, found.bot), text: found.result ?? "", attachments: found.attachments ?? [] }];
  });
}

function completeStep(host: LoopHost, postId: string, step: TeamPlanStep, turn: FinishedTurn): void {
  const now = host.now().toISOString();
  const result = turnAnswer(host.db, turn.id);
  const attachments = turnAttachments(host.db, turn.id);
  const outcome = withTransaction(host.db, () => {
    const current = readPlan(host.db, postId);
    if (current === null) return { ready: [] as string[], report: false };
    const steps = current.steps.map((item) =>
      item.id === step.id
        ? { ...item, state: "done" as const, result, attachments, turn: turn.id, conversation: turn.conversationId }
        : item,
    );
    const data = postData(host.db, postId);
    if (data !== null) markDone(data, step.bot);
    const next = { ...current, steps };
    const report = steps.every((item) => item.state === "done");
    const ready = report
      ? []
      : steps
          .filter(
            (item) =>
              item.state === "waiting" &&
              item.after.every((id) => steps.find((candidate) => candidate.id === id)?.state === "done"),
          )
          .map((item) => item.id);
    writePlanWithData(host.db, postId, next, data, now);
    return { ready, report };
  });
  for (const stepId of outcome.ready) startStep(host, postTeam(host.db, postId), postId, stepId);
  if (outcome.report) startReport(host, postTeam(host.db, postId), postId);
  host.hub.flush();
}

function blockStep(host: LoopHost, postId: string, step: TeamPlanStep, turn: FinishedTurn): void {
  const now = host.now().toISOString();
  const reason = turn.needsInput ? "needs the person's answer" : turnError(host.db, turn.id);
  const outcome = withTransaction(host.db, () => {
    const current = readPlan(host.db, postId);
    if (current === null) return null;
    const steps = current.steps.map((item) =>
      item.id === step.id ? { ...item, state: "blocked" as const, error: reason, turn: turn.id } : item,
    );
    if (current.state === "paused") return { plan: writePlan(host.db, postId, { ...current, steps }, now), ask: false };
    return {
      plan: writePlan(host.db, postId, { ...current, state: "paused", asked: true, pausedAt: now, steps }, now),
      ask: true,
    };
  });
  if (outcome === null || !outcome.ask) return;
  askAnswerer(host, postTeam(host.db, postId), postId, step, reason);
  noteSchedule(host.db);
  host.hub.flush();
}

function askAnswerer(host: LoopHost, teamId: string, postId: string, step: TeamPlanStep, reason: string): void {
  const now = host.now().toISOString();
  const plan = readPlan(host.db, postId);
  const answerer = plan?.answerer ?? leaderOf(host.db, teamId);
  const leader = leaderOf(host.db, teamId);
  const conversation = answerer === leader ? teamId : seatOf(host.db, teamId, answerer, now);
  const post = postRow(host.db, postId);
  const prompt = [
    "A step in the team plan is blocked.",
    `Post: ${post === null ? "" : postPrompt(post)}`,
    `Step: ${botName(host.db, step.bot)} — ${step.task.trim().length === 0 ? "the post" : step.task.trim()}`,
    `Reason: ${reason}`,
    "Ask the person one short question in the thread to unblock this step. Do not do the step yourself.",
  ].join("\n\n");
  let turn: string;
  try {
    turn = startTurn(host, {
      conversationId: conversation,
      trigger: "wake",
      prompt,
      team: { conversation: teamId, post: postId },
      teamPostId: postId,
    }).turn;
  } catch {
    return;
  }
  withTransaction(host.db, () => {
    const current = readPlan(host.db, postId);
    if (current !== null) writePlan(host.db, postId, { ...current, askTurn: turn, asked: true }, now);
  });
}

function turnAnswer(db: DatabaseSync, turnId: string): string {
  const row = db.prepare("SELECT answer FROM turns WHERE id = ?").get(turnId);
  return row === undefined ? "" : (textOrNull(row, "answer") ?? "");
}

function turnError(db: DatabaseSync, turnId: string): string {
  const row = db.prepare("SELECT error FROM turns WHERE id = ?").get(turnId);
  const error = row === undefined ? null : textOrNull(row, "error");
  return error === null || error.length === 0 ? "the step failed" : error;
}

function turnAttachments(db: DatabaseSync, turnId: string): Attachment[] {
  const rows = db.prepare("SELECT data FROM messages WHERE turn_id = ? AND kind IN ('file', 'assistant')").all(turnId);
  const found: Attachment[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const data = parseData(text(row, "data"));
    for (const attachment of attachmentsOf(data["attachments"])) {
      if (seen.has(attachment.media)) continue;
      seen.add(attachment.media);
      found.push(attachment);
    }
  }
  return found;
}

export function attachmentsOf(value: unknown): Attachment[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const record = item as Record<string, unknown>;
    const media = record["media"];
    const name = record["name"];
    const type = record["type"];
    const size = record["size"];
    if (typeof media !== "string" || typeof name !== "string" || typeof type !== "string" || typeof size !== "number") {
      return [];
    }
    return [{ media, name, type, size }];
  });
}

interface PostRow {
  readonly text: string;
  readonly attachments: readonly Attachment[];
  readonly comments: readonly MessageComment[];
}

function postRow(db: DatabaseSync, postId: string): PostRow | null {
  const row = db.prepare("SELECT text, data FROM messages WHERE id = ? AND kind = 'user'").get(postId);
  if (row === undefined) return null;
  const data = parseData(text(row, "data"));
  return { text: text(row, "text"), attachments: attachmentsOf(data["attachments"]), comments: commentsOf(data["comments"]) };
}

function postPrompt(post: PostRow): string {
  return bodyWithComments(post.comments, post.text);
}

function postData(db: DatabaseSync, postId: string): Record<string, unknown> | null {
  const row = db.prepare("SELECT data FROM messages WHERE id = ? AND kind = 'user'").get(postId);
  if (row === undefined) return null;
  return parseData(text(row, "data"));
}

function parseData(raw: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function parsePlan(raw: string): TeamPlan | null {
  const data = parseData(raw);
  const parsed = parse(teamPlan, data["teamPlan"]);
  return parsed.ok ? parsed.value : null;
}

function readPlan(db: DatabaseSync, postId: string): TeamPlan | null {
  const row = db.prepare("SELECT data FROM messages WHERE id = ? AND kind = 'user'").get(postId);
  return row === undefined ? null : parsePlan(text(row, "data"));
}

function writePlan(db: DatabaseSync, postId: string, plan: TeamPlan, now: string): TeamPlan {
  return writePlanWithData(db, postId, plan, postData(db, postId), now);
}

function writePlanWithData(
  db: DatabaseSync,
  postId: string,
  plan: TeamPlan,
  data: Record<string, unknown> | null,
  now: string,
): TeamPlan {
  const next = { ...(data ?? {}), teamPlan: plan };
  db.prepare("UPDATE messages SET data = ? WHERE id = ?").run(JSON.stringify(next), postId);
  appendEvent(db, { type: "message", ref: postId, createdAt: now });
  return plan;
}

function markDone(data: Record<string, unknown>, bot: string): void {
  const parsed = parse(teamRoute, data["teamRoute"]);
  if (!parsed.ok) return;
  const route: TeamRoute = parsed.value;
  if (route.done.includes(bot) || route.done.length >= 6) return;
  data["teamRoute"] = { ...route, done: [...route.done, bot] };
}

function postTeam(db: DatabaseSync, postId: string): string {
  const row = db.prepare("SELECT conversation_id FROM messages WHERE id = ?").get(postId);
  if (row === undefined) throw new Error(`no team post ${postId}`);
  return text(row, "conversation_id");
}

function leaderOf(db: DatabaseSync, teamId: string): string {
  const row = db.prepare("SELECT bot_id FROM conversations WHERE id = ?").get(teamId);
  if (row === undefined) throw new Error(`no team ${teamId}`);
  return text(row, "bot_id");
}

function botName(db: DatabaseSync, botId: string): string {
  const row = db.prepare("SELECT name FROM bots WHERE id = ?").get(botId);
  return row === undefined ? botId : text(row, "name");
}

function finished(host: LoopHost, turn: FinishedTurn): void {
  recoverMemberTurn(host, turn);
  if (turn.teamPostId === null) return;
  const plan = readPlan(host.db, turn.teamPostId);
  if (plan === null || plan.state === "stopped") return;
  if (plan.reportTurn === turn.id) {
    const now = host.now().toISOString();
    const message = host.db
      .prepare("SELECT id FROM messages WHERE turn_id = ? AND kind = 'assistant' ORDER BY rowid DESC LIMIT 1")
      .get(turn.id);
    withTransaction(host.db, () => {
      const current = readPlan(host.db, turn.teamPostId ?? "");
      if (current === null) return;
      const data = postData(host.db, turn.teamPostId ?? "");
      if (data !== null) markDone(data, current.answerer);
      writePlanWithData(
        host.db,
        turn.teamPostId ?? "",
        {
          ...current,
          state: "done",
          ...(message === undefined ? {} : { reportMessage: text(message, "id") }),
        },
        data,
        now,
      );
    });
    host.hub.flush();
    return;
  }
  if (turn.planStep === null) return;
  const step = plan.steps.find((item) => item.id === turn.planStep);
  if (step === undefined || step.state !== "running") return;
  if (turn.state === "done" && !turn.needsInput) {
    completeStep(host, turn.teamPostId, step, turn);
    return;
  }
  blockStep(host, turn.teamPostId, step, turn);
}

onTurnFinished(finished);

export function cancelPlan(
  host: LoopHost,
  caller: Caller,
  params: Params<"team.plan.cancel">,
): Record<string, never> {
  const row = host.db
    .prepare(
      `SELECT messages.conversation_id AS conversation_id, messages.kind AS kind,
              conversations.kind AS conversation_kind
       FROM messages JOIN conversations ON conversations.id = messages.conversation_id
       WHERE messages.id = ?`,
    )
    .get(params.post);
  if (row === undefined || text(row, "kind") !== "user" || text(row, "conversation_kind") !== "team") {
    throw new MethodError("not_found", `no team post ${params.post}`);
  }
  const teamId = text(row, "conversation_id");
  if (caller.kind === "bot") {
    const member = host.db
      .prepare("SELECT 1 AS found FROM team_members WHERE conversation_id = ? AND bot_id = ?")
      .get(teamId, caller.botId);
    if (member === undefined) throw new MethodError("forbidden", "You are not a member of this team.");
  }
  const plan = readPlan(host.db, params.post);
  if (plan === null || (plan.state !== "running" && plan.state !== "paused")) return {};
  stopPlan(host, teamId, params.post);
  host.hub.flush();
  return {};
}

export function teamPlanExpiryJob(host: LoopHost): SchedulerJob {
  return {
    name: "team-plan-expiry",
    next() {
      const deadlines = pausedPlanDeadlines(host.db);
      let earliest: number | null = null;
      for (const deadline of deadlines.values()) {
        if (earliest === null || deadline < earliest) earliest = deadline;
      }
      return earliest === null ? null : new Date(earliest);
    },
    run() {
      const now = host.now().getTime();
      const deadlines = pausedPlanDeadlines(host.db);
      let expired = false;
      for (const [postId, deadline] of deadlines) {
        if (deadline > now) continue;
        const row = host.db.prepare("SELECT conversation_id FROM messages WHERE id = ?").get(postId);
        if (row === undefined) continue;
        stopPlan(host, text(row, "conversation_id"), postId);
        expired = true;
      }
      if (expired) host.hub.flush();
    },
  };
}

function pausedPlanDeadlines(db: DatabaseSync): Map<string, number> {
  const rows = db
    .prepare(
      `SELECT id, json_extract(data, '$.teamPlan.pausedAt') AS paused_at
       FROM messages
       WHERE kind = 'user' AND replaced_by IS NULL
         AND json_extract(data, '$.teamPlan.state') = 'paused'`,
    )
    .all();
  const deadlines = new Map<string, number>();
  for (const row of rows) {
    const raw = textOrNull(row, "paused_at");
    const at = raw === null ? NaN : Date.parse(raw);
    deadlines.set(text(row, "id"), Number.isFinite(at) ? at + TEAM_PLAN_PAUSED_TTL_MS : 0);
  }
  return deadlines;
}