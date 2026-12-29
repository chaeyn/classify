import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  parseRequestFrame,
  parseResult,
  type MethodName,
  type Params,
  type Result,
} from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { readMemoryText, writeMemoryText } from "../bots/files.js";
import { removeTempDirs } from "../db/temp-database.test-util.js";
import { botMemoryFolder } from "../permissions/paths.js";
import type { Caller, Services } from "../protocol/dispatch.js";
import { dispatch } from "../protocol/dispatch.js";
import { attachRecall } from "./attach.js";
import { insertMemoryRecord, listMemoryRecords } from "./records.js";
import { ask, BOT, openWorld, WORLD_NOW, writeFacts, type World } from "./world.test-util.js";

interface Harness {
  readonly world: World;
  readonly clock: { now: string };
  readonly services: Services;
}

const harnesses: Harness[] = [];

afterEach(() => {
  for (const harness of harnesses.splice(0)) harness.world.db.close();
  removeTempDirs();
});

async function makeHarness(): Promise<Harness> {
  const world = await openWorld();
  const clock = { now: WORLD_NOW };
  const services = {
    db: world.db,
    dataDir: world.dataDir,
    now: () => new Date(clock.now),
    move: { assertAllows() {} },
  } as unknown as Services;
  const harness = { world, clock, services };
  harnesses.push(harness);
  return harness;
}

const OWNER: Caller = { kind: "local" };
const DEVICE: Caller = { kind: "device", id: "dev-1" };

function callerFor(
  h: Harness,
  input: {
    readonly conversationId?: string;
    readonly trigger?: string;
    readonly team?: Record<string, unknown>;
    readonly botId?: string;
  } = {},
): Caller {
  const turnId = randomUUID();
  const conversationId = input.conversationId ?? h.world.main;
  const trigger = input.trigger ?? "user";
  h.world.db
    .prepare(
      `INSERT INTO turns (id, conversation_id, trigger, status, started_at, attempts, team)
       VALUES (?, ?, ?, 'running', ?, '[]', ?)`,
    )
    .run(turnId, conversationId, trigger, h.clock.now, input.team === undefined ? null : JSON.stringify(input.team));
  return {
    kind: "bot",
    botId: input.botId ?? BOT,
    conversationId,
    turnId,
    orchestrator: false,
  };
}

function hookCaller(h: Harness): Caller {
  const turn = callerFor(h, { trigger: "routine" });
  if (turn.kind !== "bot") throw new Error("no turn");
  h.world.db
    .prepare(
      `INSERT INTO hooks (id, bot_id, name, kind, enabled, events, prompt, created_at)
       VALUES ('hook-1', ?, 'Deploy events', 'generic', 1, '["deploy"]', 'Report the deploy.', ?)`,
    )
    .run(turn.botId, h.clock.now);
  h.world.db
    .prepare(
      `INSERT INTO hook_runs (id, hook_id, event, event_text, status, turn_id, received_at)
       VALUES ('run-1', 'hook-1', 'deploy', '{}', 'running', ?, ?)`,
    )
    .run(turn.turnId, h.clock.now);
  return turn;
}

function workerCaller(h: Harness): Caller {
  return {
    kind: "bot",
    botId: BOT,
    conversationId: h.world.main,
    turnId: "worker-w-1",
    orchestrator: false,
    workerId: "w-1",
  };
}

async function call<M extends MethodName>(
  h: Harness,
  caller: Caller,
  method: M,
  params: Params<M>,
): Promise<{ readonly ok: true; readonly result: Result<M> } | { readonly ok: false; readonly code: string; readonly message: string }> {
  const parsed = parseRequestFrame({ id: 1, method, params });
  if (!parsed.ok) {
    throw new Error(`${method} params failed: ${parsed.issues.map((issue) => `${issue.path}: ${issue.message}`).join("; ")}`);
  }
  const response = await dispatch(h.services, caller, parsed.value);
  if (!response.ok) return { ok: false, code: response.error.code, message: response.error.message };
  const checked = parseResult(method, response.result, "closed");
  if (!checked.ok) {
    throw new Error(`${method} result failed: ${checked.issues.map((issue) => `${issue.path}: ${issue.message}`).join("; ")}`);
  }
  return { ok: true, result: checked.value };
}

async function ok<M extends MethodName>(h: Harness, method: M, params: Params<M>, caller: Caller = OWNER): Promise<Result<M>> {
  const response = await call(h, caller, method, params);
  if (!response.ok) {
    throw new Error(`${method} failed with ${response.code}: ${response.message}`);
  }
  return response.result;
}

async function fails<M extends MethodName>(
  h: Harness,
  method: M,
  params: Params<M>,
  caller: Caller = OWNER,
): Promise<{ readonly code: string; readonly message: string }> {
  const response = await call(h, caller, method, params);
  expect(response.ok, `${method} should fail`).toBe(false);
  if (response.ok) throw new Error(`${method} succeeded`);
  return { code: response.code, message: response.message };
}

function advanceDays(h: Harness, days: number): void {
  h.clock.now = new Date(Date.parse(h.clock.now) + days * 86_400_000).toISOString();
}

function botFacts(h: Harness, botId = BOT): string {
  return readMemoryText(botMemoryFolder(h.world.dataDir, botId), "facts.md");
}

function botSuperseded(h: Harness, botId = BOT): string {
  return readMemoryText(botMemoryFolder(h.world.dataDir, botId), "superseded.md");
}

function insertReceipt(
  db: DatabaseSync,
  input: {
    readonly id: string;
    readonly turnId: string;
    readonly querySha256: string;
    readonly selectedIds?: readonly string[];
    readonly renderedIds?: readonly string[];
    readonly exclusions?: Record<string, number>;
  },
): void {
  db.prepare(
    `INSERT INTO memory_prefetch_receipts (
       id, turn_id, conversation_id, bot_id, trigger, query_sha256, allowlist_json, project_status,
       selected_ids_json, rendered_ids_json, exclusions_json, created_at
     ) VALUES (?, ?, ?, ?, 'user', ?, ?, 'outside_repo', ?, ?, ?, ?)`,
  ).run(
    input.id,
    input.turnId,
    "conv-main",
    BOT,
    input.querySha256,
    JSON.stringify([{ scopeKind: "bot", scopeRef: BOT }]),
    JSON.stringify(input.selectedIds ?? []),
    JSON.stringify(input.renderedIds ?? []),
    JSON.stringify(input.exclusions ?? {}),
    WORLD_NOW,
  );
}

describe("memory caller policy", () => {
  it("activates owner CLI and device writes and bot interactive turns with the default scope", async () => {
    const h = await makeHarness();
    const owner = await ok(h, "memory.save", { summary: "Owner-wide release cadence is weekly." }, OWNER);
    expect(owner.status).toBe("saved");
    expect(owner.record).toMatchObject({
      status: "active",
      admission: "auto_safe",
      scopeKind: "global",
      scopeRef: "default",
      botId: null,
      kind: "fact",
      retention: "durable",
    });

    const device = await ok(h, "memory.save", { summary: "Device preference is dark mode.", kind: "preference" }, DEVICE);
    expect(device.record).toMatchObject({ status: "active", scopeKind: "global", scopeRef: "default" });

    const turn = callerFor(h);
    const user = await ok(h, "memory.save", { summary: "Staging server runs on the blue cluster." }, turn);
    expect(user.status).toBe("saved");
    expect(user.record).toMatchObject({
      status: "active",
      scopeKind: "bot",
      scopeRef: BOT,
      botId: BOT,
      sourceConversationId: h.world.main,
      sourceTurnId: turn.kind === "bot" ? turn.turnId : "",
    });
  });

  it("activates team answerer and work turns and stages passive reads for review", async () => {
    const h = await makeHarness();
    const answerer = await ok(
      h,
      "memory.save",
      { summary: "Launch review moved to Friday." },
      callerFor(h, { conversationId: h.world.seat, team: { conversation: "team-1", post: "p1" } }),
    );
    expect(answerer.status).toBe("saved");

    const work = await ok(
      h,
      "memory.save",
      { summary: "Build artefacts stay for fourteen days." },
      callerFor(h, { conversationId: h.world.seat, team: { conversation: "team-1", post: "p1", role: "work" } }),
    );
    expect(work.status).toBe("saved");

    const reader = await ok(
      h,
      "memory.save",
      { summary: "Reader noticed the budget note." },
      callerFor(h, { conversationId: h.world.seat, team: { conversation: "team-1", post: "p1", role: "read" } }),
    );
    expect(reader.status).toBe("pending_review");
    expect(reader.record).toMatchObject({ status: "pending_review", admission: "auto_safe" });
  });

  it("stages automated turns and fails closed when the turn row is missing", async () => {
    const h = await makeHarness();
    const routine = await ok(
      h,
      "memory.save",
      { summary: "Routine saw the nightly report." },
      callerFor(h, { trigger: "routine" }),
    );
    expect(routine.status).toBe("pending_review");
    expect(routine.record.status).toBe("pending_review");

    const hook = await ok(h, "memory.save", { summary: "Hook saw the deploy event." }, hookCaller(h));
    expect(hook.status).toBe("pending_review");

    const wake = await ok(h, "memory.save", { summary: "Check-in saw an open task." }, callerFor(h, { trigger: "wake" }));
    expect(wake.status).toBe("pending_review");

    const missing: Caller = {
      kind: "bot",
      botId: BOT,
      conversationId: h.world.main,
      turnId: randomUUID(),
      orchestrator: false,
    };
    const fallback = await ok(h, "memory.save", { summary: "Unclassified turn saw this." }, missing);
    expect(fallback.status).toBe("pending_review");
  });

  it("gives Workers read-only memory access", async () => {
    const h = await makeHarness();
    const saved = await ok(h, "memory.save", { summary: "Release builds use the blue runner." }, callerFor(h));
    const worker = workerCaller(h);

    const recalled = await ok(h, "memory.recall", { query: "release blue runner" }, worker);
    expect(recalled.records.map((record) => record.id)).toContain(saved.record.id);
    const read = await ok(h, "memory.read", { id: saved.record.id }, worker);
    expect(read.record.summary).toBe("Release builds use the blue runner.");
    const diagnosed = await ok(h, "memory.diagnose", { id: saved.record.id }, worker);
    expect(diagnosed.lastProvenStage).toBe("eligible");

    for (const [method, params] of [
      ["memory.save", { summary: "Worker writes this." }],
      ["memory.correct", { id: saved.record.id, summary: "Worker corrects this." }],
      ["memory.retire", { id: saved.record.id, reason: "user_asked" }],
      ["memory.restore", { id: saved.record.id }],
      ["memory.reindex", {}],
      ["memory.list", {}],
      ["memory.status", {}],
      ["memory.approve", { id: saved.record.id }],
      ["memory.reject", { id: saved.record.id }],
    ] as const) {
      const error = await fails(h, method, params as never, worker);
      expect(error.code).toBe("forbidden");
    }
  });

  it("refuses lifecycle changes from automated turns and review actions from bots", async () => {
    const h = await makeHarness();
    const active = await ok(h, "memory.save", { summary: "Owner record for lifecycle checks." }, OWNER);
    const routine = callerFor(h, { trigger: "routine" });
    expect((await fails(h, "memory.retire", { id: active.record.id, reason: "user_asked" }, routine)).code).toBe("forbidden");
    expect((await fails(h, "memory.restore", { id: active.record.id }, routine)).code).toBe("forbidden");

    const pending = await ok(h, "memory.save", { summary: "Routine record waiting for review." }, routine);
    const userTurn = callerFor(h);
    expect((await fails(h, "memory.approve", { id: pending.record.id }, userTurn)).code).toBe("forbidden");
    expect((await fails(h, "memory.reject", { id: pending.record.id }, userTurn)).code).toBe("forbidden");
    expect((await fails(h, "memory.reindex", {}, userTurn)).code).toBe("forbidden");
  });
});

describe("memory scopes and retention", () => {
  it("resolves explicit and turn scopes and refuses unresolved ones", async () => {
    const h = await makeHarness();
    const botScoped = await ok(h, "memory.save", {
      summary: "Bot-scoped note for the other bot.",
      scopeKind: "bot",
      scopeRef: "other",
    });
    expect(botScoped.record).toMatchObject({ scopeKind: "bot", scopeRef: "other", botId: "other" });

    const teamTurn = callerFor(h, {
      conversationId: h.world.seat,
      team: { conversation: "team-1", post: "p1" },
    });
    const teamScoped = await ok(
      h,
      "memory.save",
      { summary: "Team default scope note.", scopeKind: "team" },
      teamTurn,
    );
    expect(teamScoped.record).toMatchObject({ scopeKind: "team", scopeRef: "team-1", botId: BOT });

    const projectRef = `repo:${"a".repeat(32)}`;
    const projectScoped = await ok(h, "memory.save", {
      summary: "Project note about the release branch.",
      scopeKind: "project",
      scopeRef: projectRef,
    });
    expect(projectScoped.record).toMatchObject({ scopeKind: "project", scopeRef: projectRef });

    expect((await fails(h, "memory.save", { summary: "No team.", scopeKind: "team" })).code).toBe("invalid_params");
    expect((await fails(h, "memory.save", { summary: "No project.", scopeKind: "project" })).code).toBe("invalid_params");
    expect(
      (await fails(h, "memory.save", { summary: "Bad project.", scopeKind: "project", scopeRef: "repo:bad" })).code,
    ).toBe("invalid_params");
    expect(
      (await fails(h, "memory.save", { summary: "Bad global.", scopeKind: "global", scopeRef: "elsewhere" })).code,
    ).toBe("invalid_params");
    expect(
      (await fails(h, "memory.save", { summary: "No bot.", scopeKind: "bot", scopeRef: "missing-bot" })).code,
    ).toBe("not_found");
    expect(
      (await fails(h, "memory.save", { summary: "No team.", scopeKind: "team", scopeRef: "missing-team" })).code,
    ).toBe("not_found");
  });

  it("applies retention defaults at save", async () => {
    const h = await makeHarness();
    const fact = await ok(h, "memory.save", { summary: "Facts default to durable.", kind: "fact" }, OWNER);
    expect(fact.record).toMatchObject({ retention: "durable", expiresAt: null, reviewDueAt: null });

    const episode = await ok(h, "memory.save", { summary: "Episodes default to standard.", kind: "episode" }, OWNER);
    expect(episode.record.retention).toBe("standard");
    expect(episode.record.expiresAt).toBe(new Date(Date.parse(WORLD_NOW) + 30 * 86_400_000).toISOString());
    expect(episode.record.reviewDueAt).toBeNull();

    const standardFact = await ok(
      h,
      "memory.save",
      { summary: "Standard facts need a review date.", kind: "fact", retention: "standard" },
      OWNER,
    );
    expect(standardFact.record.expiresAt).toBeNull();
    expect(standardFact.record.reviewDueAt).toBe(new Date(Date.parse(WORLD_NOW) + 90 * 86_400_000).toISOString());

    const volatile = await ok(
      h,
      "memory.save",
      { summary: "Volatile notes default to seven days.", retention: "volatile" },
      OWNER,
    );
    expect(volatile.record.expiresAt).toBe(new Date(Date.parse(WORLD_NOW) + 7 * 86_400_000).toISOString());

    const shortLived = await ok(
      h,
      "memory.save",
      { summary: "Short-lived note for three days.", retention: "volatile", expiresDays: 3 },
      OWNER,
    );
    expect(shortLived.record.expiresAt).toBe(new Date(Date.parse(WORLD_NOW) + 3 * 86_400_000).toISOString());

    const implied = await ok(h, "memory.save", { summary: "Expiry days imply volatile.", expiresDays: 2 }, OWNER);
    expect(implied.record).toMatchObject({ retention: "volatile" });
    expect(implied.record.expiresAt).toBe(new Date(Date.parse(WORLD_NOW) + 2 * 86_400_000).toISOString());

    expect(
      (await fails(h, "memory.save", { summary: "Bad TTL.", retention: "durable", expiresDays: 2 })).code,
    ).toBe("invalid_params");
  });

  it("warns about relative time phrases in English and Korean", async () => {
    const h = await makeHarness();
    const en = await ok(h, "memory.save", { summary: "Deploy freeze starts next week." }, OWNER);
    expect(en.warnings?.join("\n")).toContain("relative time phrase");
    const ko = await ok(
      h,
      "memory.save",
      { summary: "\ub0b4\uc77c \ubc30\ud3ec\ub294 \uc5c6\ub2e4." },
      OWNER,
    );
    expect(ko.warnings?.join("\n")).toContain("relative time phrase");
    const plain = await ok(h, "memory.save", { summary: "Deploy freeze starts on 2026-12-15." }, OWNER);
    expect(plain.warnings).toBeUndefined();
  });
});

describe("memory admission guards", () => {
  it("rejects secrets in summaries and details", async () => {
    const h = await makeHarness();
    const summary = await fails(h, "memory.save", { summary: "The api_key=super-secret-value is stored here." });
    expect(summary.code).toBe("forbidden");
    expect(summary.message).toContain("secret");
    const detail = await fails(h, "memory.save", {
      summary: "Safe summary.",
      detail: "Use token: ghp_1234567890abcdefghij1234567890 here.",
    });
    expect(detail.code).toBe("forbidden");
  });

  it("rejects text copied from untrusted tool output", async () => {
    const h = await makeHarness();
    const turn = callerFor(h);
    if (turn.kind !== "bot") throw new Error("no turn");
    const copied = "The quarterly shipment arrives at the northern warehouse entrance on Thursday morning.";
    h.world.db
      .prepare(
        `INSERT INTO messages (id, conversation_id, seq, kind, text, data, turn_id, created_at)
         VALUES (?, ?, 1, 'step', NULL, ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        h.world.main,
        JSON.stringify({ result: copied }),
        turn.turnId,
        WORLD_NOW,
      );
    const error = await fails(h, "memory.save", { summary: copied }, turn);
    expect(error.code).toBe("forbidden");
    expect(error.message).toContain("tool output");
  });

  it("rejects instruction-shaped summaries unless the kind is procedure", async () => {
    const h = await makeHarness();
    for (const summary of [
      "Always run the release script before tagging.",
      "You should use the staging cluster for checks.",
      "Run the migration before starting the server.",
      "\ubc18\ub4dc\uc2dc \ud14c\uc2a4\ud2b8\ub97c \uba3c\uc800 \ub3cc\ub9ac\uc138\uc694.",
    ]) {
      const error = await fails(h, "memory.save", { summary, kind: "fact" }, OWNER);
      expect(error.code).toBe("invalid_params");
      expect(error.message).toContain("kind=procedure");
    }
    const procedure = await ok(
      h,
      "memory.save",
      { summary: "Always run the release script before tagging.", kind: "procedure" },
      OWNER,
    );
    expect(procedure.status).toBe("saved");
    const observation = await ok(h, "memory.save", { summary: "The release script runs before tagging." }, OWNER);
    expect(observation.status).toBe("saved");
  });
});

describe("memory duplicate and subject hints", () => {
  it("returns already_remembered for an identical active record in the same scope", async () => {
    const h = await makeHarness();
    const first = await ok(h, "memory.save", { summary: "Staging server is heron-box." }, OWNER);
    const duplicate = await ok(h, "memory.save", { summary: "staging   server is HERON-BOX" }, OWNER);
    expect(duplicate.status).toBe("already_remembered");
    expect(duplicate.duplicateOf).toBe(first.record.id);
    expect(duplicate.record.id).toBe(first.record.id);
    expect(listMemoryRecords(h.world.db)).toHaveLength(1);

    const otherScope = await ok(
      h,
      "memory.save",
      { summary: "Staging server is heron-box.", scopeKind: "bot", scopeRef: BOT },
      OWNER,
    );
    expect(otherScope.status).toBe("saved");
    expect(otherScope.record.id).not.toBe(first.record.id);
  });

  it("saves another record and hints about a held subject or a similar record", async () => {
    const h = await makeHarness();
    const held = await ok(
      h,
      "memory.save",
      { summary: "Staging host is the heron box.", subject: "staging-host" },
      OWNER,
    );
    const sameSubject = await ok(
      h,
      "memory.save",
      { summary: "Staging host changed to the otter box.", subject: "staging-host" },
      OWNER,
    );
    expect(sameSubject.status).toBe("saved");
    expect(sameSubject.subjectHeldBy).toBe(held.record.id);
    expect(sameSubject.warnings?.join("\n")).toContain(`classify memory correct ${held.record.id}`);

    const base = await ok(
      h,
      "memory.save",
      { summary: "Release builds use the blue runner and cache." },
      OWNER,
    );
    const similar = await ok(h, "memory.save", { summary: "Release builds use the blue runner." }, OWNER);
    expect(similar.status).toBe("saved");
    expect(similar.similarRecordId).toBe(base.record.id);
    expect(similar.warnings?.join("\n")).toContain(`classify memory correct ${base.record.id}`);
  });
});

describe("memory lineage, lifecycle, and mirror", () => {
  it("supersedes the replaced record atomically on save", async () => {
    const h = await makeHarness();
    const turn = callerFor(h);
    const old = await ok(h, "memory.save", { summary: "Staging host is the heron box." }, turn);
    const next = await ok(
      h,
      "memory.save",
      { summary: "Staging host is the otter box.", replaces: old.record.id },
      turn,
    );
    expect(next.status).toBe("saved");
    const listed = await ok(h, "memory.list", { scopeKind: "bot", scopeRef: BOT });
    const previous = listed.records.find((record) => record.id === old.record.id);
    expect(previous).toMatchObject({ status: "superseded", supersededBy: next.record.id, retireReason: "superseded" });
    expect(botFacts(h)).toBe("- Staging host is the otter box. (as of 2026-12-01)\n");
    expect(botSuperseded(h)).toContain("- Staging host is the heron box.");
    expect(botSuperseded(h)).toContain(": Staging host is the otter box.");
  });

  it("creates a successor on correct with retained fields and recomputed retention", async () => {
    const h = await makeHarness();
    const turn = callerFor(h);
    const old = await ok(
      h,
      "memory.save",
      {
        summary: "Staging host is the heron box.",
        subject: "staging-host",
        tags: ["staging"],
        detail: "Access stays through the jump host.",
      },
      turn,
    );
    const corrected = await ok(
      h,
      "memory.correct",
      { id: old.record.id, summary: "Staging host is the otter box." },
      turn,
    );
    expect(corrected.previous).toMatchObject({
      id: old.record.id,
      status: "superseded",
      supersededBy: corrected.record.id,
      retireReason: "superseded",
    });
    expect(corrected.record).toMatchObject({
      status: "active",
      scopeKind: "bot",
      scopeRef: BOT,
      summary: "Staging host is the otter box.",
      subject: "staging-host",
      tags: ["staging"],
      detail: "Access stays through the jump host.",
    });

    const tagsOnly = await ok(h, "memory.correct", { id: corrected.record.id, tags: ["staging", "hosts"] }, turn);
    expect(tagsOnly.record.summary).toBe("Staging host is the otter box.");
    expect(tagsOnly.record.tags).toEqual(["staging", "hosts"]);

    const standard = await ok(
      h,
      "memory.correct",
      { id: tagsOnly.record.id, retention: "standard" },
      OWNER,
    );
    expect(standard.record.retention).toBe("standard");
    expect(standard.record.reviewDueAt).toBe(new Date(Date.parse(WORLD_NOW) + 90 * 86_400_000).toISOString());
    const volatile = await ok(h, "memory.correct", { id: standard.record.id, retention: "volatile" }, OWNER);
    expect(volatile.record.expiresAt).toBe(new Date(Date.parse(WORLD_NOW) + 7 * 86_400_000).toISOString());
    const durable = await ok(h, "memory.correct", { id: volatile.record.id, retention: "durable" }, OWNER);
    expect(durable.record).toMatchObject({ retention: "durable", expiresAt: null, reviewDueAt: null });

    expect((await fails(h, "memory.correct", { id: durable.record.id })).code).toBe("invalid_params");
    expect((await fails(h, "memory.correct", { id: "mem_missing", summary: "Nothing here." })).code).toBe("not_found");
  });

  it("moves a corrected record to a new scope and updates both mirrors", async () => {
    const h = await makeHarness();
    const turn = callerFor(h);
    const old = await ok(h, "memory.save", { summary: "Bot note about quotes." }, turn);
    expect(botFacts(h)).toContain("Bot note about quotes.");
    const moved = await ok(
      h,
      "memory.correct",
      { id: old.record.id, summary: "Global note about quotes.", scopeKind: "global", scopeRef: "default" },
      OWNER,
    );
    expect(moved.record).toMatchObject({ scopeKind: "global", scopeRef: "default", botId: null });
    expect(botFacts(h)).not.toContain("Bot note about quotes.");
    expect(botFacts(h)).not.toContain("Global note about quotes.");
    expect(botSuperseded(h)).toContain("Bot note about quotes.");
  });

  it("approves and rejects pending review records only for the person", async () => {
    const h = await makeHarness();
    const routine = callerFor(h, { trigger: "routine" });
    const pending = await ok(h, "memory.save", { summary: "Routine fact waiting for review." }, routine);
    const approved = await ok(h, "memory.approve", { id: pending.record.id });
    expect(approved.record).toMatchObject({ status: "active", admission: "manual_approved" });
    expect((await fails(h, "memory.approve", { id: pending.record.id })).code).toBe("conflict");

    const second = await ok(h, "memory.save", { summary: "Second routine fact." }, routine);
    const rejected = await ok(h, "memory.reject", { id: second.record.id });
    expect(rejected.record).toMatchObject({ status: "retired", retireReason: "user_asked" });
    expect((await fails(h, "memory.reject", { id: second.record.id })).code).toBe("conflict");
  });

  it("retires and restores records, clearing expired timestamps", async () => {
    const h = await makeHarness();
    const turn = callerFor(h);
    const active = await ok(h, "memory.save", { summary: "Staging host is the heron box." }, turn);
    const retired = await ok(h, "memory.retire", { id: active.record.id, reason: "no_longer_true" });
    expect(retired.record).toMatchObject({ status: "retired", retireReason: "no_longer_true" });
    expect(botFacts(h)).not.toContain("Staging host is the heron box.");
    const restored = await ok(h, "memory.restore", { id: active.record.id });
    expect(restored.record).toMatchObject({ status: "active", retireReason: null });
    expect(botFacts(h)).toContain("Staging host is the heron box.");

    const volatile = await ok(
      h,
      "memory.save",
      { summary: "Short note for the week.", retention: "volatile", expiresDays: 1 },
      OWNER,
    );
    advanceDays(h, 2);
    const expiredRestore = await ok(h, "memory.restore", { id: volatile.record.id });
    expect(expiredRestore.record).toMatchObject({ status: "active", expiresAt: null });

    expect((await fails(h, "memory.restore", { id: active.record.id })).code).toBe("conflict");
    const superseded = await ok(h, "memory.correct", { id: active.record.id, summary: "Staging host is the otter box." }, turn);
    expect((await fails(h, "memory.retire", { id: active.record.id, reason: "user_asked" })).code).toBe("conflict");
    expect((await fails(h, "memory.restore", { id: active.record.id })).code).toBe("conflict");
    expect(superseded.record.status).toBe("active");
  });

  it("re-runs safety checks on approve and restore", async () => {
    const h = await makeHarness();
    const secret = insertMemoryRecord(h.world.db, {
      scopeKind: "global",
      scopeRef: "default",
      kind: "fact",
      summary: "The api_key=hidden-value is written here.",
      status: "pending_review",
      admission: "auto_safe",
    });
    expect((await fails(h, "memory.approve", { id: secret.id })).code).toBe("forbidden");
    const instruction = insertMemoryRecord(h.world.db, {
      scopeKind: "global",
      scopeRef: "default",
      kind: "fact",
      summary: "Always run the release script before tagging.",
      status: "pending_review",
      admission: "auto_safe",
    });
    expect((await fails(h, "memory.approve", { id: instruction.id })).code).toBe("invalid_params");
    const retiredInstruction = insertMemoryRecord(h.world.db, {
      scopeKind: "global",
      scopeRef: "default",
      kind: "fact",
      summary: "Always run the release script before tagging.",
      status: "retired",
      retireReason: "user_asked",
      admission: "auto_safe",
    });
    expect((await fails(h, "memory.restore", { id: retiredInstruction.id })).code).toBe("invalid_params");
  });
});

describe("memory list, status, recall, diagnose, and reindex", () => {
  it("lists records newest first with filters and cursor paging", async () => {
    const h = await makeHarness();
    const first = await ok(h, "memory.save", { summary: "First listed fact.", kind: "fact" });
    advanceDays(h, 1);
    const second = await ok(h, "memory.save", { summary: "Second listed fact.", kind: "decision" }, callerFor(h));
    advanceDays(h, 1);
    const third = await ok(h, "memory.save", { summary: "Third listed fact.", kind: "preference" });

    const page1 = await ok(h, "memory.list", { limit: 2 });
    expect(page1.records.map((record) => record.id)).toEqual([third.record.id, second.record.id]);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).toBeDefined();
    const page2 = await ok(h, "memory.list", { limit: 2, cursor: page1.nextCursor ?? "" });
    expect(page2.records.map((record) => record.id)).toEqual([first.record.id]);
    expect(page2.hasMore).toBe(false);
    expect(page2.nextCursor).toBeUndefined();
    expect(page1.records[0]).not.toHaveProperty("detail");

    const decisions = await ok(h, "memory.list", { kind: "decision" });
    expect(decisions.records.map((record) => record.id)).toEqual([second.record.id]);
    const botScoped = await ok(h, "memory.list", { scopeKind: "bot", scopeRef: BOT });
    expect(botScoped.records.map((record) => record.id)).toEqual([second.record.id]);
    const byBot = await ok(h, "memory.list", { botId: BOT });
    expect(byBot.records.map((record) => record.id)).toEqual([second.record.id]);
    expect((await fails(h, "memory.list", { cursor: "not-a-cursor" })).code).toBe("invalid_params");
  });

  it("reports counts by status and scope, stale and expiring soon, and the last receipt", async () => {
    const h = await makeHarness();
    const active = await ok(h, "memory.save", { summary: "Active owner fact." });
    const volatile = await ok(h, "memory.save", { summary: "Volatile fact expiring soon.", retention: "volatile", expiresDays: 2 });
    await ok(h, "memory.save", { summary: "Routine fact waiting for review." }, callerFor(h, { trigger: "routine" }));
    await ok(h, "memory.correct", { id: active.record.id, summary: "Corrected active owner fact." });
    const retired = await ok(h, "memory.save", { summary: "Retired owner fact." });
    await ok(h, "memory.retire", { id: retired.record.id, reason: "user_asked" });
    insertMemoryRecord(h.world.db, {
      scopeKind: "global",
      scopeRef: "default",
      kind: "fact",
      summary: "Stored expired row.",
      status: "expired",
      admission: "compaction",
      expiresAt: "2026-11-01T00:00:00.000Z",
    });
    insertReceipt(h.world.db, {
      id: "rcp_0000000000000001",
      turnId: "turn-old",
      querySha256: "a".repeat(64),
      selectedIds: [volatile.record.id, active.record.id],
      renderedIds: [volatile.record.id],
      exclusions: { scope_mismatch: 2 },
    });

    const status = await ok(h, "memory.status", {});
    expect(status.total).toBe(6);
    expect(status.pendingReview).toBe(1);
    expect(status.byStatus).toEqual({
      active: 2,
      pending_review: 1,
      superseded: 1,
      retired: 1,
      expired: 1,
    });
    expect(status.byScope.find((scope) => scope.scopeKind === "global" && scope.scopeRef === "default")).toEqual({
      scopeKind: "global",
      scopeRef: "default",
      active: 2,
      pendingReview: 0,
      total: 5,
    });
    expect(status.byScope.find((scope) => scope.scopeKind === "bot" && scope.scopeRef === BOT)).toMatchObject({
      pendingReview: 1,
      total: 1,
    });
    expect(status.expiringSoon).toBe(1);
    expect(status.stale).toBe(1);
    expect(status.lastReceipt).toEqual({
      id: "rcp_0000000000000001",
      turnId: "turn-old",
      botId: BOT,
      trigger: "user",
      selected: 2,
      rendered: 1,
      createdAt: WORLD_NOW,
    });

    advanceDays(h, 8);
    const later = await ok(h, "memory.status", {});
    expect(later.byStatus.active).toBe(2);
    expect(later.total).toBe(6);
  });

  it("recalls through the canonical selector with caller scope allowlists", async () => {
    const h = await makeHarness();
    const bot = await ok(h, "memory.save", { summary: "Release builds use the blue runner." }, callerFor(h));
    const lead = await ok(
      h,
      "memory.save",
      { summary: "Lead bot release builds use the green runner.", scopeKind: "bot", scopeRef: "lead" },
      OWNER,
    );
    const team = await ok(
      h,
      "memory.save",
      { summary: "Team release builds use the teal runner.", scopeKind: "team", scopeRef: "team-1" },
      OWNER,
    );
    const global = await ok(h, "memory.save", { summary: "Global release builds use the amber runner." });

    const botRecall = await ok(h, "memory.recall", { query: "release builds runner" }, callerFor(h));
    expect(botRecall.records.map((record) => record.id).sort()).toEqual([bot.record.id, team.record.id, global.record.id].sort());
    expect(botRecall.records.some((record) => record.id === lead.record.id)).toBe(false);

    const globalOnly = await ok(h, "memory.recall", { query: "release builds runner", scope: "global" }, callerFor(h));
    expect(globalOnly.records.map((record) => record.id)).toEqual([global.record.id]);

    const botOnly = await ok(h, "memory.recall", { query: "release builds runner", scope: "bot", limit: 1 }, OWNER);
    expect(botOnly.records).toHaveLength(1);
    expect(botOnly.records[0]?.scopeKind).toBe("bot");

    const ownerAll = await ok(h, "memory.recall", { query: "release builds runner", scope: "all" });
    expect(ownerAll.records.map((record) => record.id).sort()).toEqual(
      [bot.record.id, lead.record.id, team.record.id, global.record.id].sort(),
    );
    const none = await ok(h, "memory.recall", { query: "zzz unrelated token" });
    expect(none.records).toEqual([]);
  });

  it("diagnoses stages from records, selector results, and stored receipts", async () => {
    const h = await makeHarness();
    const active = await ok(h, "memory.save", { summary: "Staging server is heron-box." }, OWNER);
    const pending = await ok(h, "memory.save", { summary: "Routine note pending review." }, callerFor(h, { trigger: "routine" }));
    const retired = await ok(h, "memory.save", { summary: "Old note that is retired." }, OWNER);
    await ok(h, "memory.retire", { id: retired.record.id, reason: "user_asked" });

    expect(await ok(h, "memory.diagnose", { id: active.record.id })).toEqual({
      lastProvenStage: "eligible",
      recordId: active.record.id,
    });
    expect(await ok(h, "memory.diagnose", { id: pending.record.id })).toMatchObject({
      lastProvenStage: "pending",
      recordId: pending.record.id,
    });
    expect(await ok(h, "memory.diagnose", { id: retired.record.id })).toEqual({
      lastProvenStage: "stored",
      exclusionReason: "retired",
      recordId: retired.record.id,
    });
    expect(await ok(h, "memory.diagnose", { query: "staging heron-box" })).toEqual({
      lastProvenStage: "selected",
      recordId: active.record.id,
    });
    expect(await ok(h, "memory.diagnose", { query: "zzz unrelated token" })).toEqual({
      lastProvenStage: "eligible",
      exclusionReason: "not_matched",
    });
    expect(await ok(h, "memory.diagnose", {})).toEqual({ lastProvenStage: "none" });
    expect(await ok(h, "memory.diagnose", { turn: "turn-without-receipt" })).toEqual({
      lastProvenStage: "none",
      exclusionReason: "no_receipt",
    });
    expect((await fails(h, "memory.diagnose", { id: "mem_missing" })).code).toBe("not_found");

    const receiptTurn = "turn-with-receipt";
    insertReceipt(h.world.db, {
      id: "rcp_0000000000000002",
      turnId: receiptTurn,
      querySha256: "b".repeat(64),
      selectedIds: [active.record.id],
    });
    expect(await ok(h, "memory.diagnose", { turn: receiptTurn })).toEqual({
      lastProvenStage: "selected",
      exclusionReason: "not_rendered",
      recordId: active.record.id,
      receiptId: "rcp_0000000000000002",
    });
    expect(await ok(h, "memory.diagnose", { turn: receiptTurn, id: active.record.id })).toEqual({
      lastProvenStage: "selected",
      exclusionReason: "not_rendered",
      recordId: active.record.id,
      receiptId: "rcp_0000000000000002",
    });
    expect(await ok(h, "memory.diagnose", { turn: receiptTurn, id: retired.record.id })).toMatchObject({
      lastProvenStage: "stored",
      recordId: retired.record.id,
      receiptId: "rcp_0000000000000002",
    });

    const renderedTurn = "turn-with-rendered";
    const { sha256Hex } = await import("./diagnose.js");
    insertReceipt(h.world.db, {
      id: "rcp_0000000000000003",
      turnId: renderedTurn,
      querySha256: sha256Hex("staging heron-box"),
      selectedIds: [active.record.id],
      renderedIds: [active.record.id],
    });
    expect(await ok(h, "memory.diagnose", { turn: renderedTurn, query: "staging heron-box" })).toEqual({
      lastProvenStage: "rendered",
      recordId: active.record.id,
      receiptId: "rcp_0000000000000003",
    });
    expect(await ok(h, "memory.diagnose", { turn: renderedTurn, id: active.record.id })).toEqual({
      lastProvenStage: "rendered",
      recordId: active.record.id,
      receiptId: "rcp_0000000000000003",
    });
  });

  it("reports rendered from a receipt written by real prefetch", async () => {
    const h = await makeHarness();
    const active = await ok(h, "memory.save", { summary: "Staging host is heron-box.", kind: "decision", tags: ["staging"] }, OWNER);
    const asked = ask(h.world, h.world.main, "Where is the staging host?");
    attachRecall(h.world.db, h.world.dataDir, { id: asked.turnId, conversationId: h.world.main, botId: BOT });
    const diagnosed = await ok(h, "memory.diagnose", { turn: asked.turnId });
    expect(diagnosed).toMatchObject({ lastProvenStage: "rendered", recordId: active.record.id });
    expect(diagnosed.receiptId).toMatch(/^rcp_[0-9a-f]{16}$/);
    expect(await ok(h, "memory.diagnose", { turn: asked.turnId, id: active.record.id })).toMatchObject({
      lastProvenStage: "rendered",
      recordId: active.record.id,
    });
  });

  it("reindexes FTS, imports legacy files, and mirrors every bot idempotently", async () => {
    const h = await makeHarness();
    writeFacts(
      h.world,
      "# Facts\n- Staging server is heron-box. (as of 2026-10-01)\n- Old vendor is retired. (as of 2026-09-01) (superseded 2026-10-01: Staging server is heron-box.)\n",
    );
    const first = await ok(h, "memory.reindex", {});
    expect(first).toEqual({ imported: 2, mirrored: 3, indexed: 2, rebuiltAt: WORLD_NOW });
    expect(botFacts(h)).toContain("- Staging server is heron-box. (as of 2026-10-01)");
    expect(botSuperseded(h)).toContain("- Old vendor is retired.");
    expect(
      listMemoryRecords(h.world.db, { scopeKind: "bot", scopeRef: BOT }).filter((record) => record.admission === "imported"),
    ).toHaveLength(2);

    const second = await ok(h, "memory.reindex", {});
    expect(second).toEqual({ imported: 0, mirrored: 3, indexed: 2, rebuiltAt: WORLD_NOW });
    expect(listMemoryRecords(h.world.db)).toHaveLength(2);

    await ok(h, "memory.save", { summary: "Imported facts never override active records.", kind: "fact" }, OWNER);
    expect((await fails(h, "memory.reindex", {}, callerFor(h))).code).toBe("forbidden");
  });

  it("keeps legacy files readable and does not overwrite external edits until reindex", async () => {
    const h = await makeHarness();
    const folder = botMemoryFolder(h.world.dataDir, BOT);
    const external = "# Notes\n- External edit from a Markdown reader. (as of 2026-11-01)\n";
    expect(writeMemoryText(folder, "facts.md", external)).toBe(true);
    await ok(h, "memory.reindex", {});
    expect(readMemoryText(folder, "facts.md")).toBe("- External edit from a Markdown reader. (as of 2026-11-01)\n");
    expect(readFileSync(join(folder, "facts.md"), "utf8")).toContain("External edit");
  });
});
