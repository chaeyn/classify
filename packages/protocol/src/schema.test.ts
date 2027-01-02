import { describe, expect, it } from "vitest";
import { METHODS, pairRequest, pairResponse } from "./methods.js";
import { account, botTeam, chain, COMMENT_QUOTE_MAX, COMMENT_TEXT_MAX, commentInput, connectionTool, connector, conversation, effort, filePath, id, isBackgroundUsage, MAX_CHAIN_ENTRIES, MAX_USAGE_WINDOWS, MESSAGE_COMMENTS_MAX, message, messageComment, MODEL_APPLY_BOTS_MAX, MODEL_APPLY_CONVERSATIONS_MAX, modelInfo, modelPricing, permissionMode, slug, TEAM_MEMBER_LIMIT, teamMembers, teamPlan, teamRouteLogContext, teamSeat, timestamp, worker } from "./model.js";
import { array, jsonValue, jsonValueOf, nullable, object, parse, string, tagged } from "./schema.js";
import { sampleBot, sampleConversation } from "./test/samples.js";

describe("field rules", () => {
  it("accepts ids and refuses ids with spaces, slashes, or a leading dot", () => {
    expect(parse(id, "bot-1.a_b:c").ok).toBe(true);
    for (const bad of ["", "has space", "a/b", ".hidden", "x".repeat(129)]) expect(parse(id, bad).ok).toBe(false);
  });

  it("refuses a timestamp that is not ISO 8601", () => {
    expect(parse(timestamp, "2026-01-02T03:04:05Z").ok).toBe(true);
    expect(parse(timestamp, "yesterday").ok).toBe(false);
  });

  it("reads model metadata as optional additive fields", () => {
    const base = { id: "model-a", label: null, efforts: [], contextWindow: null, images: false };
    expect(parse(modelInfo, base).ok).toBe(true);
    const full = {
      ...base,
      name: "Model A",
      status: "current",
      isNew: true,
      pricing: { input: 3, output: 15 },
      tools: true,
      family: "claude",
      description: "A sample model.",
      releasedAt: "2026-01-02T03:04:05.000Z",
    };
    expect(parse(modelInfo, full).ok).toBe(true);
    expect(parse(modelInfo, { ...base, pricing: null }).ok).toBe(true);
    expect(parse(modelPricing, { input: 0, output: 0 }).ok).toBe(true);
    for (const pricing of [
      { input: -1, output: 5 },
      { input: 1, output: -0.01 },
      { input: Number.POSITIVE_INFINITY, output: 5 },
      { input: 1 },
      { input: "1", output: 5 },
    ]) {
      expect(parse(modelPricing, pricing).ok, JSON.stringify(pricing)).toBe(false);
    }
    for (const bad of [
      { ...base, tools: "yes" },
      { ...base, family: "" },
      { ...base, description: "" },
      { ...base, description: "x".repeat(501) },
      { ...base, releasedAt: "yesterday" },
      { ...base, pricing: { input: 1, output: -1 } },
    ]) {
      expect(parse(modelInfo, bad).ok, JSON.stringify(bad).slice(0, 60)).toBe(false);
    }
    expect(parse(modelInfo, { ...base, description: "x".repeat(500) }).ok).toBe(true);
  });

  it("caps a fallback chain at one primary and 8 fallbacks", () => {
    const entry = { account: "a", model: "m" };
    expect(parse(chain, Array.from({ length: MAX_CHAIN_ENTRIES }, () => entry)).ok).toBe(true);
    expect(parse(chain, Array.from({ length: MAX_CHAIN_ENTRIES + 1 }, () => entry)).ok).toBe(false);
  });

  it("validates model.apply params and results for both scopes", () => {
    const params = METHODS["model.apply"].params;
    const result = METHODS["model.apply"].result;
    const names = (prefix: string, count: number) => Array.from({ length: count }, (_unused, index) => `${prefix}-${String(index + 1)}`);
    expect(MODEL_APPLY_BOTS_MAX).toBe(100);
    expect(MODEL_APPLY_CONVERSATIONS_MAX).toBe(500);
    const bots = {
      scope: "bots",
      key: "k-bots",
      ids: ["bot-1"],
      model: { model: "model-a" },
      keepFallbacks: true,
      includesNewBotDefault: true,
    };
    expect(parse(params, bots).ok).toBe(true);
    expect(parse(params, { ...bots, ids: names("bot", 100) }).ok).toBe(true);
    expect(parse(params, { ...bots, ids: names("bot", 101) }).ok).toBe(false);
    expect(parse(params, { ...bots, ids: [] }).ok).toBe(false);
    expect(parse(params, { ...bots, effort: "high" }).ok).toBe(true);
    expect(parse(params, { ...bots, effort: null }).ok).toBe(true);
    expect(parse(params, { ...bots, effort: 1 }).ok).toBe(false);
    expect(parse(params, { ...bots, model: { account: "acct-1", model: "model-a" } }).ok).toBe(true);
    expect(parse(params, { ...bots, model: { account: "acct-1" } }).ok).toBe(false);
    expect(parse(params, { ...bots, model: null }).ok).toBe(false);
    expect(parse(params, { ...bots, keepFallbacks: false }).ok).toBe(true);
    expect(parse(params, { ...bots, keepFallbacks: undefined }).ok).toBe(false);
    expect(parse(params, { ...bots, extra: true }).ok).toBe(false);
    const overrides = {
      scope: "overrides",
      key: "k-overrides",
      conversations: ["conv-1"],
      model: { model: "model-a" },
    };
    expect(parse(params, overrides).ok).toBe(true);
    expect(parse(params, { ...overrides, conversations: names("conv", 500) }).ok).toBe(true);
    expect(parse(params, { ...overrides, conversations: names("conv", 501) }).ok).toBe(false);
    expect(parse(params, { ...overrides, conversations: [] }).ok).toBe(false);
    expect(parse(params, { ...overrides, model: null }).ok).toBe(true);
    expect(parse(params, { ...overrides, effort: "low" }).ok).toBe(true);
    expect(parse(params, { ...overrides, effort: null }).ok).toBe(true);
    expect(parse(params, { ...overrides, effort: "high", extra: true }).ok).toBe(false);
    expect(parse(params, { ...overrides, scope: "unknown" }).ok).toBe(false);
    expect(parse(params, { ...overrides, scope: undefined }).ok).toBe(false);
    expect(parse(result, { scope: "bots", bots: [sampleBot], changed: 1, tierCleared: 0 }).ok).toBe(true);
    expect(parse(result, { scope: "bots", bots: names("bot", 100).map(() => sampleBot), changed: 100, tierCleared: 0 }).ok).toBe(true);
    expect(parse(result, { scope: "bots", bots: names("bot", 101).map(() => sampleBot), changed: 100, tierCleared: 0 }).ok).toBe(false);
    expect(parse(result, { scope: "bots", bots: [sampleBot], changed: 1 }).ok).toBe(false);
    expect(parse(result, { scope: "bots", bots: [sampleBot], changed: 1, tierCleared: 0, conversations: [] }).ok).toBe(false);
    expect(parse(result, { scope: "overrides", conversations: [sampleConversation], changed: 2 }).ok).toBe(true);
    expect(parse(result, { scope: "overrides", conversations: [], changed: 0 }).ok).toBe(true);
    expect(parse(result, { scope: "overrides", conversations: [sampleConversation] }).ok).toBe(false);
    expect(parse(result, { scope: "overrides", conversations: [sampleConversation], changed: 1, bots: [] }).ok).toBe(false);
    expect(parse(result, { scope: "other", conversations: [sampleConversation], changed: 1 }).ok).toBe(false);
  });

  it("caps a team at eight members", () => {
    expect(TEAM_MEMBER_LIMIT).toBe(8);
    const ids = (count: number) => Array.from({ length: count }, (_unused, index) => `bot-${String(index + 1)}`);
    const create = METHODS["team.create"].params;
    const update = METHODS["team.update"].params;
    for (const members of [ids(7), ids(8)]) {
      expect(parse(create, { id: "team-1", title: "Launch", coordinator: "bot-1", members }).ok).toBe(true);
      expect(parse(update, { id: "team-1", key: "k-1", coordinator: "bot-1", members }).ok).toBe(true);
    }
    for (const members of [ids(0), ids(9)]) {
      expect(parse(create, { id: "team-1", title: "Launch", coordinator: "bot-1", members }).ok).toBe(false);
      expect(parse(update, { id: "team-1", key: "k-1", coordinator: "bot-1", members }).ok).toBe(false);
    }
    const members = (count: number) => ids(count).map((bot, index) => ({ bot, role: index === 0 ? "leader" : "member" }));
    expect(parse(teamMembers, members(7)).ok).toBe(true);
    expect(parse(teamMembers, members(8)).ok).toBe(true);
    expect(parse(teamMembers, members(9)).ok).toBe(false);
    expect(parse(teamMembers, members(1)).ok).toBe(false);
    expect(parse(botTeam, { id: "team-1", name: "Launch", coordinatorId: "bot-1", memberIds: ids(8), sessionKey: "agent:bot-1:group-launch", createdAt: 1, updatedAt: 1 }).ok).toBe(true);
    expect(parse(botTeam, { id: "team-1", name: "Launch", coordinatorId: "bot-1", memberIds: ids(9), sessionKey: "agent:bot-1:group-launch", createdAt: 1, updatedAt: 1 }).ok).toBe(false);
    expect(parse(botTeam, { id: "team-1", name: "Launch", coordinatorId: "bot-1", memberIds: ids(1), sessionKey: "agent:bot-1:group-launch", createdAt: 1, updatedAt: 1 }).ok).toBe(false);
    const context = (count: number) => ({
      post: "status",
      leader: "bot-1",
      members: ids(count).map((bot) => ({ id: bot, name: bot, scope: bot })),
      named: ids(count),
      quotedAuthor: null,
      recent: [],
    });
    expect(parse(teamRouteLogContext, context(8)).ok).toBe(true);
    expect(parse(teamRouteLogContext, context(9)).ok).toBe(false);
  });

  it("treats inherited property names as unknown fields", () => {
    const schema = object({ a: string() }, { b: string() });
    const result = parse(schema, JSON.parse('{"a":"x","__proto__":{"b":"y"},"constructor":"z"}'));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.map((issue) => issue.path).sort()).toEqual(["__proto__", "constructor"]);
    }
  });

  it("passes over unknown fields at any depth only when open", () => {
    const schema = object({ items: array(nullable(object({ a: string() }))) }, { tag: tagged("kind", { one: object({ b: string() }, {}) }) });
    const later = { items: [{ a: "x", z: 1 }, null], tag: { kind: "one", b: "y", z: 2 }, z: 3 };
    expect(parse(schema, later, "open")).toEqual({ ok: true, value: later });
    const closed = parse(schema, later);
    expect(closed.ok).toBe(false);
    if (!closed.ok) expect(closed.issues.map((issue) => issue.path).sort()).toEqual(["items[0].z", "tag.z", "z"]);
    expect(parse(schema, { items: [{ a: 1, z: 1 }] }, "open")).toEqual({ ok: false, issues: [{ path: "items[0].a", message: "must be a string" }] });
  });

  it("takes optional pausedAt on a team plan and validates team.plan.cancel", () => {
    const plan = {
      answerer: "bot-1",
      state: "paused",
      source: "leader",
      steps: [{ id: "s0", bot: "bot-2", task: "work", after: [], state: "blocked" }],
    };
    const without = parse(teamPlan, plan);
    expect(without.ok).toBe(true);
    if (without.ok) expect(without.value).not.toHaveProperty("pausedAt");
    const withPausedAt = parse(teamPlan, { ...plan, pausedAt: "2026-01-02T03:04:05.000Z" });
    expect(withPausedAt.ok).toBe(true);
    if (withPausedAt.ok) expect(withPausedAt.value).toMatchObject({ pausedAt: "2026-01-02T03:04:05.000Z" });
    expect(parse(teamPlan, { ...plan, pausedAt: "yesterday" }).ok).toBe(false);
    const cancel = METHODS["team.plan.cancel"];
    expect(parse(cancel.params, { post: "msg-1", key: "k-1" }).ok).toBe(true);
    expect(parse(cancel.params, { post: "msg-1" }).ok).toBe(false);
    expect(parse(cancel.params, { post: "not an id", key: "k-1" }).ok).toBe(false);
    expect(parse(cancel.result, {}).ok).toBe(true);
    expect(parse(cancel.result, { ok: true }).ok).toBe(false);
  });

  it("reports a missing required field by path", () => {
    expect(parse(METHODS["conversation.send"].params, { conversation: "c", text: "hi" })).toEqual({
      ok: false,
      issues: [{ path: "id", message: "is required" }],
    });
  });

  it("refuses a bad connector slug, an unknown field, and default false", () => {
    expect(parse(slug, "notes").ok).toBe(true);
    expect(parse(slug, "Notes").ok).toBe(false);
    expect(parse(slug, "a/b").ok).toBe(false);
    expect(parse(slug, "").ok).toBe(false);
    const update = METHODS["connection.update"].params;
    expect(parse(update, { id: "notes-work", key: "k-1", default: true }).ok).toBe(true);
    expect(parse(update, { id: "notes-work", key: "k-1", default: false }).ok).toBe(false);
    expect(parse(update, { id: "notes-work", key: "k-1", default: true, secret: "x" }).ok).toBe(false);
  });

  it("parses comment inputs and stored comments with limits and occurrence counts", () => {
    expect(MESSAGE_COMMENTS_MAX).toBe(20);
    expect(parse(commentInput, { source: "m-1", quote: "quoted text" }).ok).toBe(true);
    expect(parse(commentInput, { source: "m-1", quote: "quoted text", comment: "note", occurrence: 0 }).ok).toBe(true);
    expect(parse(commentInput, { source: "m-1", quote: "quoted text", occurrence: 3 }).ok).toBe(true);
    expect(parse(commentInput, { source: "m-1", quote: "" }).ok).toBe(false);
    expect(parse(commentInput, { source: "m-1", quote: "x".repeat(COMMENT_QUOTE_MAX + 1) }).ok).toBe(false);
    expect(parse(commentInput, { source: "m-1", quote: "q", comment: "x".repeat(COMMENT_TEXT_MAX + 1) }).ok).toBe(false);
    expect(parse(commentInput, { source: "m-1", quote: "q", occurrence: -1 }).ok).toBe(false);
    expect(parse(commentInput, { source: "m-1", quote: "q", author: "Ada" }).ok).toBe(false);
    expect(parse(messageComment, { source: "m-1", quote: "q", comment: "note", occurrence: 1, author: "Ada" }).ok).toBe(true);
    expect(parse(messageComment, { source: "m-1", quote: "q", author: "Ada", extra: 1 }).ok).toBe(false);
    const many = (count: number) => Array.from({ length: count }, (_unused, index) => ({ source: `m-${String(index + 1)}`, quote: "q" }));
    expect(parse(METHODS["conversation.send"].params, { conversation: "c", id: "m", text: "hi", comments: many(MESSAGE_COMMENTS_MAX) }).ok).toBe(true);
    expect(parse(METHODS["conversation.send"].params, { conversation: "c", id: "m", text: "hi", comments: many(MESSAGE_COMMENTS_MAX + 1) }).ok).toBe(false);
    expect(parse(METHODS["conversation.edit"].params, { conversation: "c", message: "m", text: "", key: "k", comments: [] }).ok).toBe(true);
    expect(parse(METHODS["conversation.edit"].params, { conversation: "c", message: "m", text: "", key: "k", comments: many(MESSAGE_COMMENTS_MAX + 1) }).ok).toBe(false);
  });

  it("parses old send and edit params and message rows without comments unchanged", () => {
    const send = { conversation: "c", id: "m", text: "hi" };
    expect(parse(METHODS["conversation.send"].params, send)).toEqual({ ok: true, value: send });
    const edit = { conversation: "c", message: "m", text: "hi", key: "k" };
    expect(parse(METHODS["conversation.edit"].params, edit)).toEqual({ ok: true, value: edit });
    const row = {
      kind: "user",
      id: "m",
      conversation: "c",
      seq: 1,
      turn: null,
      createdAt: "2026-01-02T03:04:05Z",
      replaced: false,
      text: "hi",
      attachments: [],
    };
    expect(parse(message, row)).toEqual({ ok: true, value: row });
  });

  it("accepts team route log comments with nullable authors and rejects malformed entries", () => {
    const base = {
      post: "status",
      leader: "bot-1",
      members: [{ id: "bot-1", name: "bot-1", scope: "bot-1" }],
      named: [],
      quotedAuthor: null,
      recent: [],
    };
    const comment = { author: null, authorName: null, quote: "part", comment: "" };
    expect(parse(teamRouteLogContext, { ...base, comments: [comment] }).ok).toBe(true);
    expect(parse(teamRouteLogContext, { ...base, comments: [{ author: "bot-1", authorName: "Ada", quote: "part", comment: "change it" }] }).ok).toBe(true);
    expect(parse(teamRouteLogContext, { ...base, comments: [{ ...comment, author: "" }] }).ok).toBe(false);
    expect(parse(teamRouteLogContext, { ...base, comments: [{ ...comment, quote: "x".repeat(COMMENT_QUOTE_MAX + 1) }] }).ok).toBe(false);
    expect(parse(teamRouteLogContext, { ...base, comments: Array.from({ length: MESSAGE_COMMENTS_MAX + 1 }, () => comment) }).ok).toBe(false);
  });

  it("takes interrupt only as true and replyTo only as an id on conversation.send", () => {
    const send = METHODS["conversation.send"].params;
    const base = { conversation: "c", id: "m", text: "hi" };
    expect(parse(send, { ...base, interrupt: true, replyTo: "m-0" }).ok).toBe(true);
    expect(parse(send, { ...base, interrupt: false }).ok).toBe(false);
    expect(parse(send, { ...base, replyTo: "not an id" }).ok).toBe(false);
  });

  it("lets an old app ignore replySuggest and a new app read settings without it", () => {
    const oldSettings = object(
      { permission: permissionMode, effort: nullable(effort), device: nullable(id), folder: nullable(filePath) },
      {},
    );
    const newer = { permission: "guarded", effort: null, device: null, folder: "/srv/work", replySuggest: true };
    expect(parse(oldSettings, newer, "open").ok).toBe(true);
    const older = { permission: "guarded", effort: null, device: null, folder: "/srv/work" };
    expect(parse(METHODS["settings.get"].result, older, "open").ok).toBe(true);
    expect(parse(METHODS["settings.update"].params, { key: "k-rs", replySuggest: false }).ok).toBe(true);
  });

  it("accepts a command Worker with command fields and optional prompt", () => {
    const start = METHODS["worker.start"].params;
    const base = { id: "worker-1", title: "Train", kind: "command", command: "python train.py" };
    expect(parse(start, base).ok).toBe(true);
    expect(parse(start, { ...base, prompt: "Run training", progressFile: "reports/progress.md", progressEverySeconds: 15 }).ok).toBe(true);
    expect(parse(start, { ...base, command: undefined }).ok).toBe(false);
    for (const field of ["engine", "model", "account", "adapter", "worktree"] as const) {
      const value =
        field === "adapter"
          ? { name: "cursor-cloud", agentId: "agent-1" }
          : field === "worktree"
            ? true
            : field === "model"
              ? "model-a"
              : field === "account"
                ? "claude-2"
                : "claude";
      expect(parse(start, { ...base, [field]: value }).ok, field).toBe(false);
    }
    for (const progressFile of ["/abs.md", "../out.md", "a/../../out.md", "bad\nmode", "bad\0nul", "."]) {
      expect(parse(start, { ...base, progressFile }).ok, progressFile).toBe(false);
    }
    expect(parse(start, { ...base, progressFile: "reports/../progress.md" }).ok).toBe(true);
    expect(parse(start, { ...base, progressEverySeconds: 0 }).ok).toBe(false);
    expect(parse(start, { ...base, progressEverySeconds: 301 }).ok).toBe(false);
  });

  it("refuses command fields on other Worker kinds", () => {
    const start = METHODS["worker.start"].params;
    const base = { id: "worker-1", title: "Review", kind: "local-agent", prompt: "Review" };
    for (const [field, value] of [
      ["command", "echo hi"],
      ["progressFile", "progress.md"],
      ["progressEverySeconds", 10],
    ] as const) {
      expect(parse(start, { ...base, [field]: value }).ok, field).toBe(false);
    }
  });

  it("caps Worker progress at 4000 characters and accepts command fields on a Worker row", () => {
    const update = METHODS["worker.update"].params;
    const base = { id: "worker-1", key: "k", progress: "x".repeat(4000) };
    expect(parse(update, base).ok).toBe(true);
    expect(parse(update, { ...base, progress: "x".repeat(4001) }).ok).toBe(false);
    const row = {
      id: "worker-1",
      bot: "bot-test",
      conversation: "conv-main",
      turn: null,
      kind: "command",
      engine: null,
      prompt: "Run command: echo hi",
      status: "running",
      title: "Hello",
      progress: "x".repeat(4000),
      activity: "Hello",
      stopRequested: false,
      seen: true,
      device: "dev-1",
      folder: "/srv/work",
      placement: null,
      tmux: "maru-w-worker-1:20260102-0304-run-command-echo-hi",
      transcript: null,
      capabilities: ["stop", "rerun", "terminal"],
      links: null,
      command: "echo hi",
      progressFile: ".classify-progress.md",
      progressEverySeconds: 10,
      startedAt: "2026-01-02T03:04:05.000Z",
      updatedAt: "2026-01-02T03:04:05.000Z",
    };
    expect(parse(worker, row).ok).toBe(true);
    expect(parse(worker, { ...row, progress: "x".repeat(4001) }).ok).toBe(false);
  });

  it("accepts pstack states on Worker rows and keeps old rows valid", () => {
    const row = {
      id: "worker-1",
      bot: "bot-test",
      conversation: "conv-main",
      turn: null,
      kind: "local-agent",
      engine: "claude",
      prompt: "Fix the test",
      status: "running",
      title: "Fix",
      progress: null,
      activity: null,
      stopRequested: false,
      seen: true,
      device: "dev-1",
      folder: "/srv/work",
      placement: null,
      tmux: "maru-w-worker-1:20260102-0304-fix",
      transcript: null,
      capabilities: ["steer", "stop", "rerun", "terminal"],
      links: null,
      startedAt: "2026-01-02T03:04:05.000Z",
      updatedAt: "2026-01-02T03:04:05.000Z",
    };
    expect(parse(worker, row).ok).toBe(true);
    for (const state of ["active", "loaded", "missing", "unsupported", "disabled"]) {
      expect(parse(worker, { ...row, pstack: { state, version: "0.15.51", entry: "default", reason: "why" } }).ok, state).toBe(true);
    }
    expect(parse(worker, { ...row, pstack: { state: "active", version: "0.15.51", entry: "default" } }).ok).toBe(true);
    expect(parse(worker, { ...row, pstack: { state: "other" } }).ok).toBe(false);
    expect(parse(worker, { ...row, pstack: { state: "active", entry: "other" } }).ok).toBe(false);
    expect(parse(worker, { ...row, pstack: null }).ok).toBe(false);
    const start = METHODS["worker.start"].params;
    const base = { id: "worker-1", title: "Fix", kind: "local-agent", prompt: "Say hello" };
    expect(parse(start, { ...base, withoutPstack: true }).ok).toBe(true);
    expect(parse(start, { ...base, withoutPstack: false }).ok).toBe(false);
    const rerun = METHODS["worker.rerun"].params;
    expect(parse(rerun, { id: "worker-1", key: "k" }).ok).toBe(true);
    expect(parse(rerun, { id: "worker-1", key: "k", withoutPstack: true }).ok).toBe(true);
    expect(parse(rerun, { id: "worker-1", key: "k", withoutPstack: false }).ok).toBe(true);
    expect(parse(rerun, { id: "worker-1", key: "k", withoutPstack: "yes" }).ok).toBe(false);
    const version = METHODS["app.version"].result;
    expect(parse(version, { version: "0.2.0", minDesktop: "0.1.0" }).ok).toBe(true);
    expect(
      parse(version, {
        version: "0.2.0",
        minDesktop: "0.1.0",
        features: ["hello", "worker-pstack"],
        events: ["message"],
        pstack: { engines: ["claude", "claude-code", "claude-sdk", "dsh"], primaryOnly: true, version: "0.15.51" },
      }).ok,
    ).toBe(true);
  });

  it("takes an optional worktree flag on worker.start and on settings", () => {
    const start = METHODS["worker.start"].params;
    const base = { id: "worker-1", title: "Worktree", kind: "local-agent", prompt: "Say hello" };
    expect(parse(start, { ...base, worktree: true }).ok).toBe(true);
    expect(parse(start, { ...base, worktree: false }).ok).toBe(true);
    expect(parse(start, { ...base, worktree: "yes" }).ok).toBe(false);
    const older = { permission: "guarded", effort: null, device: null, folder: "/srv/work" };
    expect(parse(METHODS["settings.get"].result, older, "open").ok).toBe(true);
    expect(parse(METHODS["settings.get"].result, { ...older, worktree: true }).ok).toBe(true);
    expect(parse(METHODS["settings.update"].params, { key: "k-wt", worktree: true }).ok).toBe(true);
    expect(parse(METHODS["settings.update"].params, { key: "k-wt", worktree: "on" }).ok).toBe(false);
  });

  it("lets an old app ignore cleanup policy and a new app read settings without it", () => {
    const oldSettings = object(
      { permission: permissionMode, effort: nullable(effort), device: nullable(id), folder: nullable(filePath) },
      {},
    );
    const cleanup = {
      cacheMaxAgeDays: 7,
      cacheMaxBytes: 524_288_000,
      logsMaxAgeDays: 14,
      logsMaxBytes: 209_715_200,
      episodicRetentionDays: null,
    };
    const older = { permission: "guarded", effort: null, device: null, folder: "/srv/work" };
    expect(parse(oldSettings, { ...older, cleanup }, "open").ok).toBe(true);
    expect(parse(METHODS["settings.get"].result, older, "open").ok).toBe(true);
    expect(parse(METHODS["settings.get"].result, { ...older, cleanup }).ok).toBe(true);
    expect(parse(METHODS["settings.update"].params, { key: "k-cleanup", cleanup: { cacheMaxAgeDays: 30, episodicRetentionDays: 90 } }).ok).toBe(true);
    expect(parse(METHODS["settings.update"].params, { key: "k-cleanup-bad", cleanup: { cacheMaxAgeDays: 0 } }).ok).toBe(false);
  });

  it("reads a usage.tokens result holding a reply-suggest row", () => {
    const result = {
      since: "2026-03-10T00:00:00.000Z",
      until: "2026-03-10T18:00:00.000Z",
      rows: [
        {
          bot: "bot-a",
          botName: "Ada",
          model: "model-a",
          kind: "reply-suggest",
          calls: 1,
          input: 3_200,
          output: 60,
          cacheRead: null,
          cacheWrite: null,
          cacheInput: 0,
          costUsd: null,
        },
      ],
    };
    expect(parse(METHODS["usage.tokens"].result, result, "closed").ok).toBe(true);
    expect(parse(METHODS["usage.tokens"].result, result, "open").ok).toBe(true);
    expect(isBackgroundUsage("reply-suggest")).toBe(true);
  });

  it("lets an old app ignore replyStyle and a new app read settings without it", () => {
    const oldSettings = object(
      { permission: permissionMode, effort: nullable(effort), device: nullable(id), folder: nullable(filePath) },
      {},
    );
    const style = { text: "Short, casual Korean.", builtAt: "2026-01-02T03:04:05.000Z", fromCount: 40 };
    const newer = { permission: "guarded", effort: null, device: null, folder: "/srv/work", replyStyle: style };
    expect(parse(oldSettings, newer, "open").ok).toBe(true);
    const older = { permission: "guarded", effort: null, device: null, folder: "/srv/work" };
    expect(parse(METHODS["settings.get"].result, older, "open").ok).toBe(true);
    expect(parse(METHODS["settings.get"].result, { ...older, replyStyle: style }).ok).toBe(true);
    expect(parse(METHODS["conversation.suggestReply.reset"].params, { key: "k-reset" }).ok).toBe(true);
  });

  it("reads a usage.tokens result holding a reply-style row", () => {
    const result = {
      since: "2026-03-10T00:00:00.000Z",
      until: "2026-03-10T18:00:00.000Z",
      rows: [
        {
          bot: null,
          botName: null,
          model: "model-a",
          kind: "reply-style",
          calls: 1,
          input: 4_100,
          output: 120,
          cacheRead: null,
          cacheWrite: null,
          cacheInput: 0,
          costUsd: null,
        },
      ],
    };
    expect(parse(METHODS["usage.tokens"].result, result, "closed").ok).toBe(true);
    expect(parse(METHODS["usage.tokens"].result, result, "open").ok).toBe(true);
    expect(isBackgroundUsage("reply-style")).toBe(true);
  });

  it("lets an old app ignore replySuggest on a conversation and a new app read a row without it", () => {
    const row = {
      id: "c",
      bot: "b",
      kind: "main",
      title: null,
      model: null,
      effort: null,
      permission: null,
      lastSeq: 0,
      readSeq: 0,
      unread: 0,
    };
    expect(parse(conversation, row).ok).toBe(true);
    expect(parse(conversation, { ...row, replySuggest: false }).ok).toBe(true);
    const oldConversation = object(conversation.required);
    expect(parse(oldConversation, { ...row, replySuggest: false }, "open").ok).toBe(true);
    const settings = METHODS["conversation.settings"].params;
    expect(parse(settings, { conversation: "c", key: "k-rs-off", replySuggest: false }).ok).toBe(true);
    expect(parse(settings, { conversation: "c", key: "k-rs-null", replySuggest: null }).ok).toBe(true);
    expect(parse(settings, { conversation: "c", key: "k-rs-on", replySuggest: true }).ok).toBe(false);
  });

  it("accepts a connect card", () => {
    const row = {
      id: "m",
      conversation: "c",
      seq: 1,
      turn: null,
      createdAt: "2026-01-02T03:04:05Z",
      replaced: false,
      kind: "connect",
      text: "Connect GitHub",
      plugin: "github",
      connector: null,
      label: null,
      reason: "install",
      state: "needs_auth",
    };
    expect(parse(message, row).ok).toBe(true);
    expect(parse(message, { ...row, reason: "later" }).ok).toBe(false);
    expect(parse(message, { ...row, plugin: null, connector: null }).ok).toBe(true);
  });

  it("takes a connector with a data URL icon, a null icon, or no icon from an older server", () => {
    const row = {
      id: "wiki",
      title: "Team wiki",
      plugin: null,
      target: { transport: "http", url: "https://wiki.example.com/mcp" },
      auth: "none",
      keyFields: [],
      guidelines: "",
      toolRules: [],
      trustReadOnly: false,
      defaultConnection: null,
      enabled: true,
      connections: [],
    };
    expect(parse(connector, row).ok).toBe(true);
    expect(parse(connector, { ...row, icon: null }).ok).toBe(true);
    expect(parse(connector, { ...row, icon: "data:image/png;base64,iVBORw0KGgo=" })).toEqual({
      ok: true,
      value: { ...row, icon: "data:image/png;base64,iVBORw0KGgo=" },
    });
    expect(parse(connector, { ...row, icon: 1 }).ok).toBe(false);
    expect(parse(connector, { ...row, icon: "x".repeat(100_001) }).ok).toBe(false);
  });

  it("takes optional work step fields while an old step row still parses", () => {
    const row = { id: "m", conversation: "c", seq: 1, turn: "t", createdAt: "2026-01-02T03:04:05Z", replaced: false };
    const step = { ...row, kind: "step", tool: "shell", status: "done", summary: "ran tests", narration: null };
    expect(parse(message, step).ok).toBe(true);
    const image = { media: "a".repeat(64), name: "screenshot-1.png", type: "image/png", size: 12 };
    const full = {
      ...step,
      stepKind: "screen",
      purpose: "Check the settings window",
      images: [image, image, image, image],
    };
    expect(parse(message, full).ok).toBe(true);
    expect(parse(message, { ...step, stepKind: "shell", purpose: "x".repeat(160) }).ok).toBe(true);
    expect(parse(message, { ...step, stepKind: "unknown" }).ok).toBe(false);
    expect(parse(message, { ...step, stepKind: "shell", purpose: "" }).ok).toBe(false);
    expect(parse(message, { ...step, purpose: "x".repeat(161) }).ok).toBe(false);
    expect(parse(message, { ...step, images: [image, image, image, image, image] }).ok).toBe(false);
    expect(parse(message, { ...step, images: [{ ...image, media: "not an id" }] }).ok).toBe(false);
    expect(parse(message, { ...step, images: [{ ...image, name: "" }] }).ok).toBe(false);
  });

  it("takes a team tag on any message row, and a row without one from an older server", () => {
    const row = { id: "m", conversation: "c", seq: 1, turn: "t", createdAt: "2026-01-02T03:04:05Z", replaced: false };
    const team = { conversation: "team-1", post: "post-1" };
    const reply = { ...row, kind: "assistant", text: "x", post: "reply", attachments: [], model: null };
    const step = { ...row, kind: "step", tool: "read", status: "done", summary: "Read", narration: null };
    for (const value of [{ ...row, kind: "user", text: "hi", attachments: [] }, reply, step]) {
      expect(parse(message, value).ok).toBe(true);
      expect(parse(message, { ...value, team }).ok).toBe(true);
      expect(parse(message, { ...value, team: { conversation: "team-1" } }).ok).toBe(false);
    }
  });

  it("takes optional from and to on an event while old rows and old clients still work", () => {
    const row = {
      id: "m",
      conversation: "c",
      seq: 1,
      turn: null,
      createdAt: "2026-01-02T03:04:05Z",
      replaced: false,
      kind: "event",
      type: "bot-message",
      text: "Message from Research\nThe draft is four pages.",
    };
    expect(parse(message, row).ok).toBe(true);
    const newer = { ...row, from: "research", to: "writing" };
    expect(parse(message, newer).ok).toBe(true);
    expect(parse(message, { ...newer, from: "bad id" }).ok).toBe(false);
    expect(parse(message, { ...newer, to: 1 }).ok).toBe(false);
    const event = message.variants.event;
    const { from: _from, to: _to, ...olderOptional } = event.optional;
    const oldClient = tagged("kind", { event: object(event.required, olderOptional) });
    expect(parse(oldClient, row).ok).toBe(true);
    expect(parse(oldClient, newer).ok).toBe(false);
    expect(parse(oldClient, newer, "open").ok).toBe(true);
  });

  it("accepts a user row with or without replyTo and a conversation with an empty preview", () => {
    const row = { id: "m", conversation: "c", seq: 1, turn: null, createdAt: "2026-01-02T03:04:05Z", replaced: false };
    const user = { ...row, kind: "user", text: "hi", attachments: [] };
    expect(parse(message, user).ok).toBe(true);
    expect(parse(message, { ...user, replyTo: "m-0" }).ok).toBe(true);
    expect(parse(message, { ...user, text: "", attachments: [], comments: [{ source: "m-0", quote: "hi", comment: "more", author: "Ada" }] }).ok).toBe(true);
    expect(parse(message, { ...user, comments: [{ source: "m-0", quote: "hi", author: null }] }).ok).toBe(false);
    expect(parse(message, { ...user, comments: [{ source: "m-0", quote: "hi", unknown: true }] }).ok).toBe(false);
    expect(parse(message, { ...user, comments: Array.from({ length: MESSAGE_COMMENTS_MAX + 1 }, () => ({ source: "m-0", quote: "hi" })) }).ok).toBe(false);
    expect(parse(message, { ...row, kind: "assistant", text: "x", post: "reply", attachments: [], model: null, replyTo: "m-0" }).ok).toBe(
      false,
    );
    const empty = {
      id: "c",
      bot: "b",
      kind: "main",
      title: null,
      model: null,
      effort: null,
      permission: null,
      lastSeq: 0,
      readSeq: 0,
      unread: 0,
      lastAt: null,
      preview: null,
    };
    expect(parse(conversation, empty).ok).toBe(true);
    expect(parse(conversation, { ...empty, preview: "x".repeat(201) }).ok).toBe(false);
  });

  it("lets a team seat carry a model and effort and still accepts seats without them", () => {
    const seat = { bot: "bot-test", conversation: "conv-seat" };
    expect(parse(teamSeat, seat).ok).toBe(true);
    expect(parse(teamSeat, { ...seat, model: { account: "acct-1", model: "model-a" }, effort: "high" }).ok).toBe(true);
    expect(parse(teamSeat, { ...seat, model: { model: "model-a" }, effort: null }).ok).toBe(true);
    expect(parse(teamSeat, { ...seat, model: null, extra: 1 }).ok).toBe(false);
  });

  it("accepts a finite JSON value and refuses a non-finite number or 21 nested arrays", () => {
    expect(parse(jsonValue, { type: "object", ok: true, n: 1 }).ok).toBe(true);
    expect(parse(jsonValue, Number.NaN).ok).toBe(false);
    expect(parse(jsonValue, { n: Number.POSITIVE_INFINITY }).ok).toBe(false);
    let allowed: unknown = null;
    for (let depth = 0; depth < 20; depth += 1) allowed = [allowed];
    expect(parse(jsonValue, allowed).ok).toBe(true);
    let tooDeep: unknown = null;
    for (let depth = 0; depth < 21; depth += 1) tooDeep = [tooDeep];
    expect(parse(jsonValue, tooDeep).ok).toBe(false);
    expect(parse(jsonValue, "a".repeat(32_766)).ok).toBe(true);
    expect(parse(jsonValue, "a".repeat(32_767)).ok).toBe(false);
    expect(parse(jsonValue, "한".repeat(10_922)).ok).toBe(true);
    expect(parse(jsonValue, "한".repeat(10_923)).ok).toBe(false);
    expect(parse(jsonValue, "😀".repeat(8_191)).ok).toBe(true);
    expect(parse(jsonValue, "😀".repeat(8_192)).ok).toBe(false);
  });

  it("gives a connection tool's input schema 128 KiB and names the size it refused", () => {
    const tool = { name: "flow_create_tasks", title: "Create", description: "", effect: "write", definitionHash: "0".repeat(64) };
    const schema = (text: string) => ({ ...tool, inputSchema: { description: text } });
    expect(parse(connectionTool, schema("한".repeat(13_000))).ok).toBe(true);
    expect(parse(jsonValue, { description: "한".repeat(13_000) }).ok).toBe(false);
    const refused = parse(connectionTool, schema("한".repeat(44_000)));
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.issues).toEqual([{ path: "inputSchema", message: "must be at most 131072 UTF-8 bytes, not 132018" }]);
    }
    expect(parse(jsonValueOf(10), "12345678").ok).toBe(true);
    expect(parse(jsonValueOf(10), "123456789").ok).toBe(false);
  });

  it("parses each routine schedule and refuses cron, an extra field, and a bad zone", () => {
    const create = METHODS["routine.create"].params;
    const base = { id: "routine-1", bot: "bot-test", name: "Morning", prompt: "Check the inbox" };
    expect(parse(create, { ...base, schedule: { kind: "weekly", days: [1], times: [{ hour: 9, minute: 0 }], tz: "Asia/Seoul" } }).ok).toBe(true);
    expect(parse(create, { ...base, schedule: { kind: "every", minutes: 30 } }).ok).toBe(true);
    expect(parse(create, { ...base, schedule: { kind: "once", at: "2026-06-01T12:00:00.000Z" } }).ok).toBe(true);
    expect(parse(create, { ...base, schedule: { kind: "cron", expr: "0 9 * * 1" } }).ok).toBe(false);
    expect(
      parse(create, {
        ...base,
        schedule: { kind: "weekly", days: [1], times: [{ hour: 9, minute: 0 }], tz: "Asia/Seoul", expr: "0 9 * * 1" },
      }).ok,
    ).toBe(false);
    expect(parse(create, { ...base, schedule: { kind: "weekly", days: [1], times: [{ hour: 9, minute: 0 }], tz: "Not/AZone" } }).ok).toBe(false);
    expect(parse(create, { ...base, schedule: { kind: "weekly", days: [1, 1], times: [{ hour: 9, minute: 0 }], tz: "UTC" } }).ok).toBe(false);
    expect(parse(create, { ...base, schedule: { kind: "every", minutes: 0 } }).ok).toBe(false);
  });

  it("refuses an api-key account with an engine, and a subscription with a key", () => {
    const add = METHODS["account.add"].params;
    expect(parse(add, { kind: "api-key", id: "a", label: "A", provider: "openai", apiKey: "k", engine: "codex" }).ok).toBe(false);
    expect(parse(add, { kind: "subscription", id: "a", label: "A", engine: "codex", apiKey: "k" }).ok).toBe(false);
    expect(parse(add, { kind: "oauth", id: "a", label: "A" })).toEqual({
      ok: false,
      issues: [{ path: "kind", message: "must be one of api-key, subscription, chatgpt" }],
    });
  });

  it("reads an account with usage, with null usage, and with none", () => {
    const base = { kind: "chatgpt", id: "a", label: "A", status: "signed-in", skipUntil: null, error: null, clientId: "oaiapp_example" };
    const window = { id: "primary", label: "5-hour limit", usedPercent: 42, resetsAt: "2026-01-02T03:04:05Z" };
    const updatedAt = "2026-01-02T03:00:00Z";
    expect(parse(account, base).ok).toBe(true);
    expect(parse(account, { ...base, usage: null }).ok).toBe(true);
    expect(parse(account, { ...base, usage: { windows: [window, { ...window, id: "secondary", resetsAt: null }], updatedAt } }).ok).toBe(true);
    expect(parse(account, { kind: "api-key", id: "k", label: "K", status: "ok", skipUntil: null, error: null, provider: "openai", baseUrl: null, usage: null }).ok).toBe(true);
    expect(parse(account, { kind: "subscription", id: "s", label: "S", status: "signed-in", skipUntil: null, error: null, engine: "claude", usage: { windows: [window], updatedAt } }).ok).toBe(true);
    expect(parse(account, { kind: "subscription", id: "s", label: "S", status: "signed-in", skipUntil: null, error: null, engine: "claude", identity: "person@example.com" }).ok).toBe(true);
    expect(parse(account, { kind: "subscription", id: "s", label: "S", status: "signed-in", skipUntil: null, error: null, engine: "claude", identity: "ab" }).ok).toBe(false);
    expect(parse(account, { kind: "subscription", id: "s", label: "S", status: "signed-in", skipUntil: null, error: null, engine: "claude", identity: "x".repeat(201) }).ok).toBe(false);
  });

  it("refuses usage with no window, too many windows, a percent out of range, or a bad reset time", () => {
    const base = { kind: "chatgpt", id: "a", label: "A", status: "signed-in", skipUntil: null, error: null, clientId: "oaiapp_example" };
    const window = { id: "primary", label: "5-hour limit", usedPercent: 42, resetsAt: null };
    const updatedAt = "2026-01-02T03:00:00Z";
    const many = Array.from({ length: MAX_USAGE_WINDOWS + 1 }, (_unused, index) => ({ ...window, id: `w-${String(index)}` }));
    expect(parse(account, { ...base, usage: { windows: [], updatedAt } }).ok).toBe(false);
    expect(parse(account, { ...base, usage: { windows: many, updatedAt } }).ok).toBe(false);
    expect(parse(account, { ...base, usage: { windows: [{ ...window, usedPercent: 101 }], updatedAt } }).ok).toBe(false);
    expect(parse(account, { ...base, usage: { windows: [{ ...window, usedPercent: -1 }], updatedAt } }).ok).toBe(false);
    expect(parse(account, { ...base, usage: { windows: [{ ...window, resetsAt: "soon" }], updatedAt } }).ok).toBe(false);
    expect(parse(account, { ...base, usage: { windows: [{ ...window, id: "Five Hour" }], updatedAt } }).ok).toBe(false);
    expect(parse(account, { ...base, usage: { windows: [window] } }).ok).toBe(false);
  });
});

describe("POST /pair", () => {
  it("accepts a code, a base64url public key, and a name", () => {
    expect(parse(pairRequest, { code: "ABC-123", publicKey: "MCowBQYDK2VwAyEA", name: "test-box" }).ok).toBe(true);
    expect(parse(pairResponse, { device: "dev-1" }).ok).toBe(true);
    expect(parse(pairRequest, { code: "ABC-123", publicKey: "MCowBQYDK2VwAyEA", name: "test-box", kind: "joined" }).ok).toBe(true);
    expect(parse(pairRequest, { code: "ABC-123", publicKey: "MCowBQYDK2VwAyEA", name: "test-box", kind: "primary" }).ok).toBe(false);
  });

  it("refuses a padded key, a short code, and an unknown field", () => {
    expect(parse(pairRequest, { code: "ABC-123", publicKey: "abc=", name: "n" }).ok).toBe(false);
    expect(parse(pairRequest, { code: "1", publicKey: "abc", name: "n" }).ok).toBe(false);
    expect(parse(pairRequest, { code: "ABC-123", publicKey: "abc", name: "n", secret: "x" }).ok).toBe(false);
    expect(parse(pairResponse, { device: "dev-1", token: "x" }).ok).toBe(false);
  });
});

describe("Antigravity sign-in account targeting", () => {
  it("takes an optional account on sign-in, code, and cancel while keeping old calls valid", () => {
    const signIn = METHODS["account.signIn"].params;
    expect(parse(signIn, { id: "dev-primary", engine: "antigravity" }).ok).toBe(true);
    expect(parse(signIn, { id: "dev-primary", engine: "antigravity", account: "engine:antigravity" }).ok).toBe(true);
    expect(parse(signIn, { id: "dev-primary", engine: "antigravity", account: "antigravity-2" }).ok).toBe(true);
    expect(parse(signIn, { id: "dev-primary", engine: "antigravity", account: "bad account" }).ok).toBe(false);

    const code = METHODS["account.signIn.code"].params;
    expect(parse(code, { id: "dev-primary", engine: "antigravity", code: "4/0Atest-code" }).ok).toBe(true);
    expect(parse(code, { id: "dev-primary", engine: "antigravity", account: "antigravity-2", code: "4/0Atest-code" }).ok).toBe(true);
    expect(parse(code, { id: "dev-primary", engine: "antigravity", account: 2, code: "4/0Atest-code" }).ok).toBe(false);

    const cancel = METHODS["account.signIn.cancel"].params;
    expect(parse(cancel, { id: "dev-primary", engine: "antigravity" }).ok).toBe(true);
    expect(parse(cancel, { id: "dev-primary", engine: "antigravity", account: "antigravity-2" }).ok).toBe(true);
    expect(parse(cancel, { id: "dev-primary", engine: "antigravity", account: "bad/account" }).ok).toBe(false);
  });
});
