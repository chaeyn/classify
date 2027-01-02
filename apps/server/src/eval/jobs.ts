import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { EvalGuideId, EvalJob, EvalJobResult, Params, Result } from "@chaeyn/classify-protocol";
import { readAccount } from "../accounts/accounts.js";
import { writeAudit } from "../approvals/audit.js";
import { withTransaction } from "../db/database.js";
import { int, text, textOrNull, type Row } from "../db/rows.js";
import { readDevice } from "../devices/devices.js";
import { MethodError } from "../protocol/errors.js";
import type { Caller, Services } from "../protocol/dispatch.js";
import {
  BOT_TURN_ACCOUNT_PROVIDER,
  BOT_TURN_BASELINE_REVISION,
  BOT_TURN_BASELINE_SHA256,
  BOT_TURN_CANDIDATE_REVISION,
  BOT_TURN_CANDIDATE_SHA256,
  BOT_TURN_DESTINATION,
  BOT_TURN_EXPIRY_MS,
  BOT_TURN_MODEL,
  BOT_TURN_PSTACK_SHA256,
  BOT_TURN_PSTACK_VERSION,
  BOT_TURN_PROVIDER,
  BOT_TURN_PURPOSE,
  BOT_TURN_SCORING_REVISION,
  EvalSetupFailure,
  botTurnBudget,
  verifyTrustedFixtures,
  type EvalCondition,
} from "./fixtures.js";

type EvalJobState = EvalJob["state"];

export interface EvalJobRow {
  readonly id: string;
  readonly requestKey: string;
  readonly purpose: string;
  readonly principal: string;
  readonly accountId: string;
  readonly provider: string;
  readonly model: string;
  readonly destination: string;
  readonly baselineRevision: string;
  readonly baselineSha256: string;
  readonly candidateRevision: string;
  readonly candidateSha256: string;
  readonly scoringRevision: string;
  readonly pstackVersion: string;
  readonly pstackSha256: string;
  readonly maxTrials: number;
  readonly maxSteps: number;
  readonly maxStepsPerTrial: number;
  readonly maxProbes: number;
  readonly state: EvalJobState;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly decidedBy: string | null;
  readonly decidedAt: string | null;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  readonly trialsUsed: number;
  readonly stepsUsed: number;
  readonly probesUsed: number;
  readonly authQuotaFailures: number;
  readonly stopReason: string | null;
  readonly resultJson: string | null;
}

export interface EvalTrialRow {
  readonly jobId: string;
  readonly condition: EvalCondition;
  readonly caseId: string;
  readonly trial: number;
  readonly steps: number;
  readonly correct: boolean;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheRead: number | null;
  readonly cacheWrite: number | null;
  readonly costUsd: number | null;
  readonly guides: readonly EvalGuideId[];
  readonly failure: string | null;
}

export interface TrialFinish {
  readonly jobId: string;
  readonly condition: EvalCondition;
  readonly caseId: string;
  readonly trial: number;
  readonly finishedAt: string;
  readonly correct: boolean;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheRead: number | null;
  readonly cacheWrite: number | null;
  readonly costUsd: number | null;
  readonly guides: readonly EvalGuideId[];
  readonly failure: string | null;
}

const GATE_ROLLBACK = new Error("eval gate rollback");

function gate<T>(db: DatabaseSync, fn: () => T): T | null {
  try {
    return withTransaction(db, fn);
  } catch (error) {
    if (error === GATE_ROLLBACK) return null;
    throw error;
  }
}

function numberOrNull(row: Row, key: string): number | null {
  const value = row[key];
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`expected ${key} to be a number or null`);
  return value;
}

function mapJob(row: Row): EvalJobRow {
  return {
    id: text(row, "id"),
    requestKey: text(row, "request_key"),
    purpose: text(row, "purpose"),
    principal: text(row, "principal"),
    accountId: text(row, "account_id"),
    provider: text(row, "provider"),
    model: text(row, "model"),
    destination: text(row, "destination"),
    baselineRevision: text(row, "baseline_revision"),
    baselineSha256: text(row, "baseline_sha256"),
    candidateRevision: text(row, "candidate_revision"),
    candidateSha256: text(row, "candidate_sha256"),
    scoringRevision: text(row, "scoring_revision"),
    pstackVersion: text(row, "pstack_version"),
    pstackSha256: text(row, "pstack_sha256"),
    maxTrials: int(row, "max_trials"),
    maxSteps: int(row, "max_steps"),
    maxStepsPerTrial: int(row, "max_steps_per_trial"),
    maxProbes: int(row, "max_probes"),
    state: text(row, "state") as EvalJobState,
    createdAt: text(row, "created_at"),
    expiresAt: text(row, "expires_at"),
    decidedBy: textOrNull(row, "decided_by"),
    decidedAt: textOrNull(row, "decided_at"),
    startedAt: textOrNull(row, "started_at"),
    finishedAt: textOrNull(row, "finished_at"),
    trialsUsed: int(row, "trials_used"),
    stepsUsed: int(row, "steps_used"),
    probesUsed: int(row, "probes_used"),
    authQuotaFailures: int(row, "auth_quota_failures"),
    stopReason: textOrNull(row, "stop_reason"),
    resultJson: textOrNull(row, "result_json"),
  };
}

export function readJobRow(db: DatabaseSync, id: string): EvalJobRow | null {
  const row = db.prepare("SELECT * FROM eval_jobs WHERE id = ?").get(id);
  return row === undefined ? null : mapJob(row);
}

function readJobByKey(db: DatabaseSync, key: string): EvalJobRow | null {
  const row = db.prepare("SELECT * FROM eval_jobs WHERE request_key = ?").get(key);
  return row === undefined ? null : mapJob(row);
}

function parseGuides(raw: unknown): readonly EvalGuideId[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is EvalGuideId => typeof item === "string");
}

function mapTrial(row: Row): EvalTrialRow {
  let guides: readonly EvalGuideId[];
  try {
    guides = parseGuides(JSON.parse(text(row, "guides")) as unknown);
  } catch {
    guides = [];
  }
  return {
    jobId: text(row, "job_id"),
    condition: text(row, "condition") as EvalCondition,
    caseId: text(row, "case_id"),
    trial: int(row, "trial"),
    steps: int(row, "steps"),
    correct: int(row, "correct") === 1,
    inputTokens: int(row, "input_tokens"),
    outputTokens: int(row, "output_tokens"),
    cacheRead: numberOrNull(row, "cache_read"),
    cacheWrite: numberOrNull(row, "cache_write"),
    costUsd: numberOrNull(row, "cost_usd"),
    guides,
    failure: textOrNull(row, "failure"),
  };
}

export function readTrialRows(db: DatabaseSync, jobId: string): readonly EvalTrialRow[] {
  return db
    .prepare("SELECT * FROM eval_trials WHERE job_id = ? ORDER BY condition, case_id, trial")
    .all(jobId)
    .map(mapTrial);
}

export function matchesTrustedDestination(baseUrl: string | null): boolean {
  if (baseUrl === null) return false;
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" || parsed.username !== "" || parsed.password !== "") return false;
  if (parsed.search !== "" || parsed.hash !== "") return false;
  return baseUrl.replace(/\/+$/u, "") === BOT_TURN_DESTINATION;
}

function accountMatches(db: DatabaseSync, accountId: string): boolean {
  const account = readAccount(db, accountId);
  if (account === null || account.kind !== "api-key") return false;
  if (account.provider !== BOT_TURN_ACCOUNT_PROVIDER) return false;
  return matchesTrustedDestination(account.baseUrl);
}

function personActor(db: DatabaseSync, caller: Caller): string {
  if (caller.kind === "local") return "local";
  if (caller.kind === "device" && readDevice(db, caller.id)?.kind === "client") return `device:${caller.id}`;
  throw new MethodError("forbidden", "only the person can use evaluation jobs");
}

function assertTrustedFixtures(): void {
  try {
    verifyTrustedFixtures();
  } catch (error) {
    if (error instanceof EvalSetupFailure) throw new MethodError("unavailable", "the trusted evaluation fixtures do not match their pinned digest");
    throw error;
  }
}

export function verifyJobBinding(db: DatabaseSync, job: EvalJobRow): void {
  const budget = botTurnBudget();
  const matches =
    job.purpose === BOT_TURN_PURPOSE &&
    job.provider === BOT_TURN_PROVIDER &&
    job.model === BOT_TURN_MODEL &&
    job.destination === BOT_TURN_DESTINATION &&
    job.baselineRevision === BOT_TURN_BASELINE_REVISION &&
    job.baselineSha256 === BOT_TURN_BASELINE_SHA256 &&
    job.candidateRevision === BOT_TURN_CANDIDATE_REVISION &&
    job.candidateSha256 === BOT_TURN_CANDIDATE_SHA256 &&
    job.scoringRevision === BOT_TURN_SCORING_REVISION &&
    job.pstackVersion === BOT_TURN_PSTACK_VERSION &&
    job.pstackSha256 === BOT_TURN_PSTACK_SHA256 &&
    job.maxTrials === budget.trials &&
    job.maxSteps === budget.steps &&
    job.maxStepsPerTrial === budget.stepsPerTrial &&
    job.maxProbes === budget.probes;
  if (!matches || !accountMatches(db, job.accountId)) {
    throw new MethodError("forbidden", "the approved evaluation job no longer matches the trusted configuration");
  }
}

function effectiveState(job: EvalJobRow, now: Date): EvalJobState {
  if ((job.state === "pending" || job.state === "approved") && Date.parse(job.expiresAt) <= now.getTime()) return "expired";
  return job.state;
}

function toDto(job: EvalJobRow, now: Date): EvalJob {
  const state = effectiveState(job, now);
  const result = state === "completed" && job.resultJson !== null ? (JSON.parse(job.resultJson) as EvalJobResult) : null;
  return {
    id: job.id,
    state,
    createdAt: job.createdAt,
    expiresAt: job.expiresAt,
    decidedBy: job.decidedBy,
    decidedAt: job.decidedAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    stopReason: job.stopReason,
    purpose: job.purpose,
    principal: job.principal,
    account: job.accountId,
    provider: job.provider,
    model: job.model,
    destination: job.destination,
    baselineRevision: job.baselineRevision,
    baselineSha256: job.baselineSha256,
    candidateRevision: job.candidateRevision,
    candidateSha256: job.candidateSha256,
    scoringRevision: job.scoringRevision,
    pstackVersion: job.pstackVersion,
    pstackSha256: job.pstackSha256,
    budget: {
      trials: job.maxTrials,
      steps: job.maxSteps,
      stepsPerTrial: job.maxStepsPerTrial,
      probes: job.maxProbes,
    },
    progress: {
      trialsUsed: job.trialsUsed,
      stepsUsed: job.stepsUsed,
      probesUsed: job.probesUsed,
      authQuotaFailures: job.authQuotaFailures,
    },
    result,
  };
}

function note(services: Services, level: "info" | "error", event: string, fields: Readonly<Record<string, string>>): void {
  try {
    services.log?.(level, event, fields);
  } catch {
    return;
  }
}

function markExpired(db: DatabaseSync, jobId: string, nowIso: string, actor: string): boolean {
  return withTransaction(db, () => {
    const updated = db
      .prepare("UPDATE eval_jobs SET state = 'expired', finished_at = ? WHERE id = ? AND state IN ('pending', 'approved')")
      .run(nowIso, jobId);
    if (Number(updated.changes) === 1) writeAudit(db, nowIso, actor, "eval.expire", `${jobId} ${BOT_TURN_PURPOSE}`);
    return Number(updated.changes) === 1;
  });
}

export function createEvalJob(services: Services, caller: Caller, params: Params<"eval.botTurn.request">): Result<"eval.botTurn.request"> {
  const principal = personActor(services.db, caller);
  assertTrustedFixtures();
  const account = readAccount(services.db, params.account);
  if (account === null) throw new MethodError("not_found", `no account ${params.account}`);
  if (!accountMatches(services.db, params.account)) {
    throw new MethodError("forbidden", "the evaluation needs a stored OpenGateway account");
  }
  const now = services.now();
  const nowIso = now.toISOString();
  const existing = readJobByKey(services.db, params.key);
  if (existing !== null) {
    if (existing.principal === principal && existing.accountId === params.account) return toDto(existing, now);
    throw new MethodError("conflict", "the request key is already used");
  }
  const budget = botTurnBudget();
  const id = `eval-${randomUUID()}`;
  const expiresAt = new Date(now.getTime() + BOT_TURN_EXPIRY_MS).toISOString();
  try {
    withTransaction(services.db, () => {
      services.db
        .prepare(
          `INSERT INTO eval_jobs (
            id, request_key, purpose, principal, account_id, provider, model, destination,
            baseline_revision, baseline_sha256, candidate_revision, candidate_sha256,
            scoring_revision, pstack_version, pstack_sha256,
            max_trials, max_steps, max_steps_per_trial, max_probes,
            state, created_at, expires_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
        )
        .run(
          id,
          params.key,
          BOT_TURN_PURPOSE,
          principal,
          params.account,
          BOT_TURN_PROVIDER,
          BOT_TURN_MODEL,
          BOT_TURN_DESTINATION,
          BOT_TURN_BASELINE_REVISION,
          BOT_TURN_BASELINE_SHA256,
          BOT_TURN_CANDIDATE_REVISION,
          BOT_TURN_CANDIDATE_SHA256,
          BOT_TURN_SCORING_REVISION,
          BOT_TURN_PSTACK_VERSION,
          BOT_TURN_PSTACK_SHA256,
          budget.trials,
          budget.steps,
          budget.stepsPerTrial,
          budget.probes,
          nowIso,
          expiresAt,
        );
      writeAudit(services.db, nowIso, principal, "eval.request", `${id} ${BOT_TURN_PURPOSE}`);
    });
  } catch (error) {
    const raced = readJobByKey(services.db, params.key);
    if (raced !== null) {
      if (raced.principal === principal && raced.accountId === params.account) return toDto(raced, now);
      throw new MethodError("conflict", "the request key is already used");
    }
    throw error;
  }
  const row = readJobRow(services.db, id);
  if (row === null) throw new MethodError("internal", "the evaluation job could not be read");
  note(services, "info", "eval-job", { job: id, event: "request" });
  return toDto(row, now);
}

export function decideEvalJob(services: Services, caller: Caller, params: Params<"eval.botTurn.decide">): Result<"eval.botTurn.decide"> {
  const actor = personActor(services.db, caller);
  const row = readJobRow(services.db, params.id);
  if (row === null) throw new MethodError("not_found", `no evaluation job ${params.id}`);
  if (actor === row.principal) throw new MethodError("forbidden", "the requester cannot decide its own evaluation job");
  const now = services.now();
  const nowIso = now.toISOString();
  if (row.state === "pending") {
    const next = params.decision === "approve" ? "approved" : "denied";
    const decided = withTransaction(services.db, () => {
      const updated = services.db
        .prepare(
          `UPDATE eval_jobs SET state = ?, decided_by = ?, decided_at = ?, finished_at = ?
           WHERE id = ? AND state = 'pending' AND expires_at > ?`,
        )
        .run(next, actor, nowIso, next === "denied" ? nowIso : null, row.id, nowIso);
      if (Number(updated.changes) !== 1) return false;
      writeAudit(services.db, nowIso, actor, next === "approved" ? "eval.approve" : "eval.deny", `${row.id} ${row.purpose}`);
      return true;
    });
    if (!decided) {
      const current = readJobRow(services.db, row.id);
      if (current === null) throw new MethodError("not_found", `no evaluation job ${params.id}`);
      if (current.state === "pending" && Date.parse(current.expiresAt) <= now.getTime()) {
        markExpired(services.db, row.id, nowIso, actor);
        throw new MethodError("forbidden", "the evaluation approval expired");
      }
      throw new MethodError("conflict", "the evaluation job was already decided");
    }
    const updated = readJobRow(services.db, row.id);
    if (updated === null) throw new MethodError("internal", "the evaluation job could not be read");
    note(services, "info", "eval-job", { job: row.id, event: next });
    return toDto(updated, now);
  }
  const expected = params.decision === "approve" ? "approved" : "denied";
  if ((row.state === "approved" || row.state === "denied") && row.state === expected) return toDto(row, now);
  if (row.state === "expired") throw new MethodError("forbidden", "the evaluation approval expired");
  if (row.state === "approved" || row.state === "denied") throw new MethodError("conflict", "the evaluation job was already decided");
  throw new MethodError("conflict", "the evaluation job is no longer pending");
}

export function claimEvalJob(services: Services, caller: Caller, params: Params<"eval.botTurn.run">): Result<"eval.botTurn.run"> {
  const principal = personActor(services.db, caller);
  const row = readJobRow(services.db, params.id);
  if (row === null) throw new MethodError("not_found", `no evaluation job ${params.id}`);
  if (row.principal !== principal) throw new MethodError("forbidden", "only the requesting principal can start this evaluation job");
  if (params.account !== row.accountId) throw new MethodError("forbidden", "the account reference does not match the approved evaluation job");
  const now = services.now();
  const nowIso = now.toISOString();
  if ((row.state === "pending" || row.state === "approved") && Date.parse(row.expiresAt) <= now.getTime()) {
    markExpired(services.db, row.id, nowIso, principal);
    throw new MethodError("forbidden", "the evaluation approval expired");
  }
  if (row.state === "pending") throw new MethodError("forbidden", "the evaluation job has no approval");
  if (row.state === "running" || row.state === "completed" || row.state === "stopped" || row.state === "failed" || row.state === "interrupted") {
    throw new MethodError("conflict", "the evaluation job was already started");
  }
  if (row.state !== "approved") throw new MethodError("forbidden", "the evaluation job is not approved");
  if (services.secrets.locked()) throw new MethodError("unavailable", "unlock Classify Server before starting an evaluation job");
  assertTrustedFixtures();
  verifyJobBinding(services.db, row);
  const claimed = withTransaction(services.db, () => {
    const updated = services.db
      .prepare("UPDATE eval_jobs SET state = 'running', started_at = ? WHERE id = ? AND state = 'approved' AND expires_at > ?")
      .run(nowIso, row.id, nowIso);
    if (Number(updated.changes) !== 1) return false;
    writeAudit(services.db, nowIso, principal, "eval.run", `${row.id} ${row.purpose}`);
    return true;
  });
  if (!claimed) throw new MethodError("conflict", "the evaluation job was already started");
  const updated = readJobRow(services.db, row.id);
  if (updated === null) throw new MethodError("internal", "the evaluation job could not be read");
  note(services, "info", "eval-job", { job: row.id, event: "running" });
  return toDto(updated, now);
}

export function readEvalJob(services: Services, caller: Caller, params: Params<"eval.botTurn.get">): Result<"eval.botTurn.get"> {
  const actor = personActor(services.db, caller);
  const row = readJobRow(services.db, params.id);
  if (row === null) throw new MethodError("not_found", `no evaluation job ${params.id}`);
  if (actor !== row.principal && actor !== row.decidedBy) {
    throw new MethodError("forbidden", "this evaluation job belongs to another principal");
  }
  return toDto(row, services.now());
}

export function markTrialStarted(
  db: DatabaseSync,
  jobId: string,
  condition: EvalCondition,
  caseId: string,
  trial: number,
  nowIso: string,
): boolean {
  const started = gate(db, () => {
    const updated = db
      .prepare("UPDATE eval_jobs SET trials_used = trials_used + 1 WHERE id = ? AND state = 'running' AND trials_used < max_trials")
      .run(jobId);
    if (Number(updated.changes) !== 1) throw GATE_ROLLBACK;
    const inserted = db
      .prepare("INSERT OR IGNORE INTO eval_trials (job_id, condition, case_id, trial, started_at) VALUES (?, ?, ?, ?, ?)")
      .run(jobId, condition, caseId, trial, nowIso);
    if (Number(inserted.changes) !== 1) throw GATE_ROLLBACK;
    return true;
  });
  return started === true;
}

export function consumeTrialStep(
  db: DatabaseSync,
  jobId: string,
  condition: EvalCondition,
  caseId: string,
  trial: number,
): boolean {
  const consumed = gate(db, () => {
    const job = db
      .prepare("UPDATE eval_jobs SET steps_used = steps_used + 1 WHERE id = ? AND state = 'running' AND steps_used < max_steps")
      .run(jobId);
    if (Number(job.changes) !== 1) throw GATE_ROLLBACK;
    const row = db
      .prepare(
        `UPDATE eval_trials SET steps = steps + 1
         WHERE job_id = ? AND condition = ? AND case_id = ? AND trial = ? AND finished_at IS NULL
           AND steps < (SELECT max_steps_per_trial FROM eval_jobs WHERE id = ?)`,
      )
      .run(jobId, condition, caseId, trial, jobId);
    if (Number(row.changes) !== 1) throw GATE_ROLLBACK;
    return true;
  });
  return consumed === true;
}

export function reserveProbe(db: DatabaseSync, jobId: string): boolean {
  return gate(db, () => {
    const updated = db
      .prepare("UPDATE eval_jobs SET probes_used = probes_used + 1 WHERE id = ? AND state = 'running' AND probes_used < max_probes")
      .run(jobId);
    if (Number(updated.changes) !== 1) throw GATE_ROLLBACK;
    return true;
  }) === true;
}

export function consumeGlobalStep(db: DatabaseSync, jobId: string): boolean {
  return gate(db, () => {
    const updated = db
      .prepare("UPDATE eval_jobs SET steps_used = steps_used + 1 WHERE id = ? AND state = 'running' AND steps_used < max_steps")
      .run(jobId);
    if (Number(updated.changes) !== 1) throw GATE_ROLLBACK;
    return true;
  }) === true;
}

export function noteAuthQuotaFailure(db: DatabaseSync, jobId: string, kind: "auth" | "quota", nowIso: string): boolean {
  return withTransaction(db, () => {
    db.prepare("UPDATE eval_jobs SET auth_quota_failures = auth_quota_failures + 1 WHERE id = ? AND state = 'running'").run(jobId);
    const row = db.prepare("SELECT auth_quota_failures FROM eval_jobs WHERE id = ?").get(jobId);
    if (row === undefined) return false;
    if (int(row, "auth_quota_failures") < 2) return false;
    const stopped = db
      .prepare("UPDATE eval_jobs SET state = 'stopped', stop_reason = ?, finished_at = ? WHERE id = ? AND state = 'running'")
      .run(kind, nowIso, jobId);
    if (Number(stopped.changes) !== 1) return false;
    writeAudit(db, nowIso, "system:eval", "eval.stop", `${jobId} ${kind}`);
    return true;
  });
}

export function finishTrial(db: DatabaseSync, input: TrialFinish): void {
  db.prepare(
    `UPDATE eval_trials
     SET finished_at = ?, correct = ?, input_tokens = ?, output_tokens = ?, cache_read = ?, cache_write = ?, cost_usd = ?, guides = ?, failure = ?
     WHERE job_id = ? AND condition = ? AND case_id = ? AND trial = ? AND finished_at IS NULL`,
  ).run(
    input.finishedAt,
    input.correct ? 1 : 0,
    input.inputTokens,
    input.outputTokens,
    input.cacheRead,
    input.cacheWrite,
    input.costUsd,
    JSON.stringify(input.guides),
    input.failure,
    input.jobId,
    input.condition,
    input.caseId,
    input.trial,
  );
}

export function finishEvalJob(db: DatabaseSync, jobId: string, result: EvalJobResult, nowIso: string): boolean {
  return withTransaction(db, () => {
    const updated = db
      .prepare("UPDATE eval_jobs SET state = 'completed', result_json = ?, finished_at = ? WHERE id = ? AND state = 'running'")
      .run(JSON.stringify(result), nowIso, jobId);
    if (Number(updated.changes) !== 1) return false;
    writeAudit(db, nowIso, "system:eval", "eval.complete", `${jobId} ${BOT_TURN_PURPOSE}`);
    return true;
  });
}

export function stopEvalJob(db: DatabaseSync, jobId: string, reason: string, nowIso: string): boolean {
  return withTransaction(db, () => {
    const updated = db
      .prepare("UPDATE eval_jobs SET state = 'stopped', stop_reason = ?, finished_at = ? WHERE id = ? AND state = 'running'")
      .run(reason, nowIso, jobId);
    if (Number(updated.changes) !== 1) return false;
    writeAudit(db, nowIso, "system:eval", "eval.stop", `${jobId} ${reason}`);
    return true;
  });
}

export function failEvalJob(db: DatabaseSync, jobId: string, reason: string, nowIso: string): boolean {
  return withTransaction(db, () => {
    const updated = db
      .prepare("UPDATE eval_jobs SET state = 'failed', stop_reason = ?, finished_at = ? WHERE id = ? AND state = 'running'")
      .run(reason, nowIso, jobId);
    if (Number(updated.changes) !== 1) return false;
    writeAudit(db, nowIso, "system:eval", "eval.fail", `${jobId} ${reason}`);
    return true;
  });
}

export function interruptEvalJobs(db: DatabaseSync, nowIso: string): number {
  return withTransaction(db, () => {
    const running = db.prepare("SELECT id FROM eval_jobs WHERE state = 'running'").all();
    for (const row of running) {
      const id = text(row, "id");
      const updated = db
        .prepare(
          `UPDATE eval_jobs SET state = 'interrupted', stop_reason = COALESCE(stop_reason, 'interrupted'), finished_at = ?
           WHERE id = ? AND state = 'running'`,
        )
        .run(nowIso, id);
      if (Number(updated.changes) === 1) writeAudit(db, nowIso, "system:eval", "eval.interrupt", `${id} ${BOT_TURN_PURPOSE}`);
    }
    return running.length;
  });
}
