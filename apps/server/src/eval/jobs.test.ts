import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../db/database.js";
import { MethodError } from "../protocol/errors.js";
import type { Caller, Services } from "../protocol/dispatch.js";
import { normalizeEvalAccount } from "./account.js";
import {
  BOT_TURN_BASELINE_REVISION,
  BOT_TURN_BASELINE_SHA256,
  BOT_TURN_CANDIDATE_REVISION,
  BOT_TURN_CANDIDATE_SHA256,
  BOT_TURN_DESTINATION,
  BOT_TURN_MODEL,
  BOT_TURN_PSTACK_SHA256,
  BOT_TURN_PSTACK_VERSION,
  BOT_TURN_PROVIDER,
  BOT_TURN_PURPOSE,
  BOT_TURN_SCORING_REVISION,
} from "./fixtures.js";
import {
  consumeGlobalStep,
  consumeTrialStep,
  createEvalJob,
  failEvalJob,
  finishEvalJob,
  interruptEvalJobs,
  markTrialStarted,
  noteAuthQuotaFailure,
  readJobRow,
  reserveProbe,
  stopEvalJob,
  verifyJobBinding,
} from "./jobs.js";

const NOW = "2027-01-02T00:00:00.000Z";
const dirs: string[] = [];
const databases: DatabaseSync[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDb(): { readonly db: DatabaseSync; readonly file: string } {
  const dir = mkdtempSync(join(tmpdir(), "classify-eval-jobs-"));
  dirs.push(dir);
  const file = join(dir, "classify.sqlite");
  const db = openDatabase(file);
  databases.push(db);
  migrate(db);
  return { db, file };
}

function insertJob(
  db: DatabaseSync,
  id: string,
  limits: { readonly trials: number; readonly steps: number; readonly stepsPerTrial: number; readonly probes: number } = {
    trials: 2,
    steps: 5,
    stepsPerTrial: 3,
    probes: 1,
  },
): void {
  db.prepare(
    `INSERT INTO eval_jobs (
      id, request_key, purpose, principal, account_id, provider, model, destination,
      baseline_revision, baseline_sha256, candidate_revision, candidate_sha256,
      scoring_revision, pstack_version, pstack_sha256,
      max_trials, max_steps, max_steps_per_trial, max_probes,
      state, created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?)`,
  ).run(
    id,
    `key-${id}`,
    BOT_TURN_PURPOSE,
    "local",
    "acct-gateway",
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
    limits.trials,
    limits.steps,
    limits.stepsPerTrial,
    limits.probes,
    NOW,
    "2027-01-02T00:30:00.000Z",
  );
}

describe("eval job durable gates", () => {
  it("claims each trial once and enforces the persistent trial limit", () => {
    const { db } = tempDb();
    insertJob(db, "eval-1");
    expect(markTrialStarted(db, "eval-1", "baseline", "case-a", 0, NOW)).toBe(true);
    expect(markTrialStarted(db, "eval-1", "baseline", "case-a", 0, NOW)).toBe(false);
    expect(markTrialStarted(db, "eval-1", "baseline", "case-a", 1, NOW)).toBe(true);
    expect(markTrialStarted(db, "eval-1", "baseline", "case-b", 0, NOW)).toBe(false);
    expect(readJobRow(db, "eval-1")?.trialsUsed).toBe(2);
    expect(db.prepare("SELECT count(*) AS count FROM eval_trials WHERE job_id = 'eval-1'").get()).toEqual({ count: 2 });
  });

  it("enforces per-trial and total step limits atomically across retries", () => {
    const { db } = tempDb();
    insertJob(db, "eval-2");
    expect(markTrialStarted(db, "eval-2", "baseline", "case-a", 0, NOW)).toBe(true);
    expect(consumeTrialStep(db, "eval-2", "baseline", "case-a", 0)).toBe(true);
    expect(consumeTrialStep(db, "eval-2", "baseline", "case-a", 0)).toBe(true);
    expect(consumeTrialStep(db, "eval-2", "baseline", "case-a", 0)).toBe(true);
    expect(consumeTrialStep(db, "eval-2", "baseline", "case-a", 0)).toBe(false);
    expect(markTrialStarted(db, "eval-2", "baseline", "case-a", 1, NOW)).toBe(true);
    expect(consumeTrialStep(db, "eval-2", "baseline", "case-a", 1)).toBe(true);
    expect(consumeTrialStep(db, "eval-2", "baseline", "case-a", 1)).toBe(true);
    expect(consumeTrialStep(db, "eval-2", "baseline", "case-a", 1)).toBe(false);
    const job = readJobRow(db, "eval-2");
    expect(job?.stepsUsed).toBe(5);
    expect(db.prepare("SELECT steps FROM eval_trials WHERE job_id = 'eval-2' ORDER BY trial").all()).toEqual([{ steps: 3 }, { steps: 2 }]);
  });

  it("ignores steps for a finished trial and refuses steps after the job stops", () => {
    const { db } = tempDb();
    insertJob(db, "eval-3");
    expect(markTrialStarted(db, "eval-3", "baseline", "case-a", 0, NOW)).toBe(true);
    db.prepare("UPDATE eval_trials SET finished_at = ? WHERE job_id = 'eval-3'").run(NOW);
    expect(consumeTrialStep(db, "eval-3", "baseline", "case-a", 0)).toBe(false);
    expect(consumeGlobalStep(db, "eval-3")).toBe(true);
    expect(stopEvalJob(db, "eval-3", "budget", NOW)).toBe(true);
    expect(stopEvalJob(db, "eval-3", "budget", NOW)).toBe(false);
    expect(consumeGlobalStep(db, "eval-3")).toBe(false);
    expect(markTrialStarted(db, "eval-3", "baseline", "case-a", 1, NOW)).toBe(false);
    expect(readJobRow(db, "eval-3")?.state).toBe("stopped");
  });

  it("allows one probe, stops on recurring authorization or quota failures, and records terminal transitions once", () => {
    const { db } = tempDb();
    insertJob(db, "eval-4");
    expect(reserveProbe(db, "eval-4")).toBe(true);
    expect(reserveProbe(db, "eval-4")).toBe(false);
    expect(noteAuthQuotaFailure(db, "eval-4", "auth", NOW)).toBe(false);
    expect(readJobRow(db, "eval-4")?.state).toBe("running");
    expect(noteAuthQuotaFailure(db, "eval-4", "auth", NOW)).toBe(true);
    expect(readJobRow(db, "eval-4")).toMatchObject({ state: "stopped", stopReason: "auth", authQuotaFailures: 2 });
    expect(noteAuthQuotaFailure(db, "eval-4", "quota", NOW)).toBe(false);
    expect(stopEvalJob(db, "eval-4", "budget", NOW)).toBe(false);
    expect(failEvalJob(db, "eval-4", "internal", NOW)).toBe(false);
    const audit = db.prepare("SELECT action, target FROM audit ORDER BY id").all();
    expect(audit).toEqual([{ action: "eval.stop", target: "eval-4 auth" }]);

    insertJob(db, "eval-5");
    expect(noteAuthQuotaFailure(db, "eval-5", "quota", NOW)).toBe(false);
    expect(noteAuthQuotaFailure(db, "eval-5", "quota", NOW)).toBe(true);
    expect(readJobRow(db, "eval-5")).toMatchObject({ state: "stopped", stopReason: "quota", authQuotaFailures: 2 });
  });

  it("persists counters across a reopen and interrupts a running job without resuming it", () => {
    const { db, file } = tempDb();
    insertJob(db, "eval-6");
    expect(markTrialStarted(db, "eval-6", "baseline", "case-a", 0, NOW)).toBe(true);
    expect(consumeTrialStep(db, "eval-6", "baseline", "case-a", 0)).toBe(true);
    expect(consumeTrialStep(db, "eval-6", "baseline", "case-a", 0)).toBe(true);
    expect(reserveProbe(db, "eval-6")).toBe(true);
    expect(consumeGlobalStep(db, "eval-6")).toBe(true);
    db.close();
    databases.splice(databases.indexOf(db), 1);

    const reopened = openDatabase(file);
    databases.push(reopened);
    migrate(reopened);
    expect(readJobRow(reopened, "eval-6")).toMatchObject({
      state: "running",
      trialsUsed: 1,
      stepsUsed: 3,
      probesUsed: 1,
    });
    expect(interruptEvalJobs(reopened, "2027-01-02T00:10:00.000Z")).toBe(1);
    expect(readJobRow(reopened, "eval-6")).toMatchObject({
      state: "interrupted",
      stopReason: "interrupted",
      trialsUsed: 1,
      stepsUsed: 3,
      probesUsed: 1,
    });
    expect(consumeTrialStep(reopened, "eval-6", "baseline", "case-a", 0)).toBe(false);
    expect(markTrialStarted(reopened, "eval-6", "baseline", "case-a", 1, NOW)).toBe(false);
    expect(finishEvalJob(reopened, "eval-6", {
      provider: BOT_TURN_PROVIDER,
      model: BOT_TURN_MODEL,
      purpose: BOT_TURN_PURPOSE,
      conditions: [],
      guideIdentifiers: [],
      usage: { input: 0, output: 0, cacheRead: null, cacheWrite: null, costUsd: null },
    }, NOW)).toBe(false);
  });

  it("refuses bots, worker tokens, and non-client devices before touching job state", () => {
    const { db } = tempDb();
    const services = { db } as Services;
    const params = { account: "acct-gateway", key: "k-bot" };
    const bot: Caller = { kind: "bot", botId: "bot-1", conversationId: "conv-1", turnId: "turn-1", orchestrator: true };
    const worker: Caller = { ...bot, workerId: "worker-1" };
    const joined: Caller = { kind: "device", id: "device-missing" };
    for (const caller of [bot, worker, joined]) {
      let thrown: unknown;
      try {
        createEvalJob(services, caller, params);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(MethodError);
      expect((thrown as MethodError).code).toBe("forbidden");
    }
  });

  it("normalizes only the accepted OpenGateway stored account shapes", () => {
    for (const [provider, baseUrl] of [
      ["openai-compatible", BOT_TURN_DESTINATION],
      ["openai-compatible", `${BOT_TURN_DESTINATION}/`],
      ["anthropic", "https://apis.opengateway.ai"],
      ["anthropic", "https://apis.opengateway.ai/"],
      ["anthropic", BOT_TURN_DESTINATION],
      ["anthropic", `${BOT_TURN_DESTINATION}/`],
    ] as const) {
      expect(normalizeEvalAccount(provider, baseUrl), `${provider} ${baseUrl}`).toEqual({
        provider: "openai-compatible",
        wire: "chat-completions",
        baseUrl: BOT_TURN_DESTINATION,
        bearer: true,
      });
    }
    for (const [provider, baseUrl] of [
      ["openai-compatible", null],
      ["openai-compatible", "https://apis.opengateway.ai"],
      ["openai-compatible", "https://apis.opengateway.ai/v2"],
      ["openai-compatible", "http://apis.opengateway.ai/v1"],
      ["openai-compatible", "https://apis.opengateway.ai/v1?x=1"],
      ["openai-compatible", "https://apis.opengateway.ai/v1#x"],
      ["openai-compatible", "https://user:pass@apis.opengateway.ai/v1"],
      ["openai-compatible", "https://apis.opengateway.ai:443/v1"],
      ["openai-compatible", "https://apis.opengateway.ai:8443/v1"],
      ["openai-compatible", "https://example.test/v1"],
      ["openai-compatible", "https://apis.opengateway.ai.evil.test/v1"],
      ["anthropic", null],
      ["anthropic", "https://apis.opengateway.ai/v2"],
      ["anthropic", "https://apis.opengateway.ai/v1/v1"],
      ["anthropic", "https://apis.opengateway.ai:443"],
      ["anthropic", "https://apis.opengateway.ai:8443"],
      ["anthropic", "http://apis.opengateway.ai"],
      ["anthropic", "https://user:pass@apis.opengateway.ai"],
      ["anthropic", "https://apis.opengateway.ai?x=1"],
      ["anthropic", "https://apis.opengateway.ai#x"],
      ["anthropic", "https://example.test"],
      ["anthropic", "https://apis.opengateway.ai.evil.test"],
      ["anthropic", "https://apis.opengateway.ai@evil.test"],
      ["anthropic", "not a url"],
      ["openai", BOT_TURN_DESTINATION],
      ["google", BOT_TURN_DESTINATION],
    ] as const) {
      expect(normalizeEvalAccount(provider, baseUrl), `${provider} ${String(baseUrl)}`).toBeNull();
    }
  });

  it("rejects altered jobs and changed stored accounts", () => {
    const { db } = tempDb();
    const accepted = [
      { provider: "openai-compatible", baseUrl: BOT_TURN_DESTINATION, account: "acct-gateway" },
      { provider: "anthropic", baseUrl: "https://apis.opengateway.ai", account: "acct-anthropic" },
    ] as const;
    for (const [index, shape] of accepted.entries()) {
      const id = `eval-7-${String(index)}`;
      insertJob(db, id, { trials: 342, steps: 2395, stepsPerTrial: 7, probes: 1 });
      db.prepare(
        "UPDATE eval_jobs SET account_id = ?, baseline_revision = ?, baseline_sha256 = ?, candidate_revision = ?, candidate_sha256 = ? WHERE id = ?",
      ).run(shape.account, BOT_TURN_BASELINE_REVISION, BOT_TURN_BASELINE_SHA256, BOT_TURN_CANDIDATE_REVISION, BOT_TURN_CANDIDATE_SHA256, id);
      db.prepare(
        "INSERT INTO accounts (id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error) VALUES (?, ?, 'api-key', ?, ?, 'ok', NULL, 'fresh', NULL, NULL)",
      ).run(shape.account, shape.provider, "OpenGateway", shape.baseUrl);
      const job = readJobRow(db, id);
      if (job === null) throw new Error("missing job");
      expect(() => {
        verifyJobBinding(db, job);
      }, shape.provider).not.toThrow();
    }
    const job = readJobRow(db, "eval-7-0");
    if (job === null) throw new Error("missing job");
    expect(() => {
      verifyJobBinding(db, { ...job, model: "other/model" });
    }).toThrow(MethodError);
    expect(() => {
      verifyJobBinding(db, { ...job, maxSteps: 2396 });
    }).toThrow(MethodError);
    db.prepare("UPDATE accounts SET base_url = ? WHERE id = ?").run("https://example.test/v1", "acct-gateway");
    expect(() => {
      verifyJobBinding(db, job);
    }).toThrow(MethodError);
    db.prepare("UPDATE accounts SET base_url = ?, provider = ? WHERE id = ?").run(BOT_TURN_DESTINATION, "openai", "acct-gateway");
    expect(() => {
      verifyJobBinding(db, job);
    }).toThrow(MethodError);
    const anthropicJob = readJobRow(db, "eval-7-1");
    if (anthropicJob === null) throw new Error("missing job");
    db.prepare("UPDATE accounts SET base_url = ? WHERE id = ?").run("https://apis.opengateway.ai/v2", "acct-anthropic");
    expect(() => {
      verifyJobBinding(db, anthropicJob);
    }).toThrow(MethodError);
  });
});
