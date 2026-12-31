import { describe, expect, it, vi } from "vitest";
import type { EventFrame, UsageLimit, UsageList, UsageReading } from "@chaeyn/classify-protocol";
import { applyAgentReport, connectAgent, disconnectAgent, listAgents } from "../agents/agents.js";
import type { SshScript } from "../agents/ssh.js";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listAccounts } from "../accounts/accounts.js";
import { ANTIGRAVITY_GEMINI_DIR_ENV, setAntigravityHomesRoot } from "../accounts/antigravity-homes.js";
import { setClaudeHomesRoot } from "../accounts/claude-homes.js";
import { appendEvent, migrate, openDatabase } from "../db/database.js";
import { readPrimary, registerPrimary } from "../devices/devices.js";
import { CLI_FALLBACK_MS, listUsage, READ_EVERY_MS, tickUsage, usageAccountsChanged, usageChanged, type UsageServices } from "./list.js";
import type { UsageDeps } from "./read.js";

const START = Date.parse("2026-03-10T09:00:00.000Z");

const OUTPUTS: Readonly<Record<string, string>> = {
  "/fake/claude -p /usage": "Current session: 46% used · resets 11pm (UTC)\nCurrent week (Fable): 96% used\n",
  "/fake/agy -p /quota": "Gemini Models\tWeekly Limit Remaining\t87%\t2026-03-16T06:52:52Z\n",
};

function setup(
  installed: readonly string[],
  outputs: Readonly<Record<string, string>> = OUTPUTS,
  errors: Readonly<Record<string, string>> = {},
  extra: Partial<Pick<UsageDeps, "claudeControl" | "grokBilling" | "codexRateLimits" | "antigravityQuota" | "exec">> = {},
) {
  const db = openDatabase(":memory:");
  migrate(db);
  registerPrimary(db, new Date(START).toISOString());
  let clock = START;
  const runs: string[] = [];
  const usage: UsageDeps = {
    now: () => new Date(clock),
    locate: (bin) => Promise.resolve(installed.includes(bin) ? `/fake/${bin}` : null),
    exec: (path, args) => {
      const command = [path, ...args].join(" ");
      runs.push(command);
      const message = errors[command];
      if (message !== undefined) return Promise.reject(new Error(message));
      const output = outputs[command];
      return output === undefined ? Promise.reject(new Error("failed")) : Promise.resolve(output);
    },
    codexRateLimits: () => {
      runs.push("codex app-server");
      return Promise.resolve({ rateLimits: { primary: { usedPercent: 12, windowDurationMins: 300 }, planType: "pro" } });
    },
    claudeControl: () => Promise.resolve(null),
    grokBilling: () => Promise.reject(new Error("not signed in")),
    antigravityQuota: () => Promise.reject(new Error("not signed in")),
    ...extra,
  };
  const frames: EventFrame[] = [];
  const services = { db, now: () => new Date(clock), runEnv: {}, usage, hub: { pass: (frame: EventFrame) => frames.push(frame) } };
  return { services, runs, frames, advance: (ms: number) => (clock += ms) };
}

async function settled(services: UsageServices): Promise<UsageList> {
  listUsage(services, { refresh: true });
  return vi.waitFor(() => {
    const list = listUsage(services, {});
    if (list.agents.some((agent) => agent.refreshing === true)) throw new Error("still reading");
    return list;
  });
}

function latest(frames: readonly EventFrame[]): UsageList {
  const frame = frames.findLast((entry) => entry.event === "usage");
  if (frame?.event !== "usage") throw new Error("no usage event");
  return frame.data;
}

function rowOf(list: UsageList, agent: string) {
  return list.agents.find((entry) => entry.agent === agent);
}

describe("background usage reads", () => {
  it("answers at once while a slow agent reads, and pushes each reading as it lands", async () => {
    let finish: (value: unknown) => void = () => undefined;
    const { services, frames } = setup(["claude", "codex"], OUTPUTS, {}, {
      claudeControl: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    });
    const first = listUsage(services, {});
    expect(rowOf(first, "claude")).toMatchObject({ limits: [], refreshing: true });
    expect(rowOf(first, "codex")).toMatchObject({ limits: [], refreshing: true });
    await vi.waitFor(() => {
      expect(rowOf(latest(frames), "codex")).toMatchObject({ plan: "Pro", limits: [{ usedPercent: 12 }] });
    });
    expect(rowOf(latest(frames), "claude")).toMatchObject({ limits: [], refreshing: true });
    finish(claudeControl(40));
    await vi.waitFor(() => {
      expect(rowOf(latest(frames), "claude")).toMatchObject({ limits: [{ usedPercent: 40 }] });
    });
    expect(rowOf(latest(frames), "claude")?.refreshing).toBeUndefined();
  });

  it("reads each agent again every minute and keeps the last value while it reads", async () => {
    let calls = 0;
    let release: () => void = () => undefined;
    const { services, frames, advance } = setup(["claude"], OUTPUTS, {}, {
      claudeControl: () => {
        calls += 1;
        if (calls === 1) return Promise.resolve(claudeControl(20));
        return new Promise((resolve) => {
          release = () => {
            resolve(claudeControl(30));
          };
        });
      },
    });
    await settled(services);
    advance(READ_EVERY_MS - 1);
    tickUsage(services);
    expect(rowOf(listUsage(services, {}), "claude")?.refreshing).toBeUndefined();
    advance(1);
    tickUsage(services);
    expect(rowOf(listUsage(services, {}), "claude")).toMatchObject({ refreshing: true, limits: [{ usedPercent: 20 }] });
    await vi.waitFor(() => {
      expect(calls).toBe(2);
    });
    release();
    await vi.waitFor(() => {
      expect(rowOf(latest(frames), "claude")).toMatchObject({ limits: [{ usedPercent: 30 }] });
    });
  });

  it("ignores ended Worker transcript draft turns when deciding to refresh", async () => {
    const { services, advance } = setup(["claude"]);
    const db = services.db;
    await settled(services);
    const base = { attempts: "[]", queued: 0 };
    advance(10_000);
    const draftAt = new Date(START + 10_000).toISOString();
    db.prepare("INSERT INTO bots (id, name, created_at) VALUES ('bot-1', 'Bot', ?)").run(draftAt);
    db.prepare("INSERT INTO conversations (id, bot_id, kind, title, created_at) VALUES ('conv-worker', 'bot-1', 'worker', 'Fix', ?)").run(draftAt);
    db.prepare(
      "INSERT INTO turns (id, conversation_id, trigger, status, started_at, ended_at, attempts, queued) VALUES ('turn-draft', 'conv-worker', 'worker-stream', 'done', ?, ?, ?, ?)",
    ).run(draftAt, draftAt, base.attempts, base.queued);
    appendEvent(db, { type: "turn", ref: "turn-draft", createdAt: draftAt });
    tickUsage(services);
    advance(2_000);
    tickUsage(services);
    expect(rowOf(listUsage(services, {}), "claude")?.refreshing).toBeUndefined();

    const userAt = new Date(START + 12_000).toISOString();
    db.prepare(
      "INSERT INTO turns (id, conversation_id, trigger, status, started_at, ended_at, attempts, queued) VALUES ('turn-user', 'conv-worker', 'user', 'done', ?, ?, ?, ?)",
    ).run(userAt, userAt, base.attempts, base.queued);
    appendEvent(db, { type: "turn", ref: "turn-user", createdAt: userAt });
    tickUsage(services);
    advance(2_000);
    tickUsage(services);
    expect(rowOf(listUsage(services, {}), "claude")?.refreshing).toBe(true);
  });

  it("drops an agent as soon as it is disconnected", async () => {
    const { services, frames } = setup(["grok"], {}, {}, { grokBilling: () => Promise.resolve(GROK_BILLING) });
    const primary = requirePrimary(services.db);
    report(services.db, primary, "grok", true);
    expect(rowOf(await settled(services), "grok")).toMatchObject({ limits: [{ usedPercent: 34 }] });
    disconnectAgent(services.db, { device: primary, name: "grok", key: "key-1" }, new Date(START).toISOString());
    usageChanged(services);
    expect(rowOf(latest(frames), "grok")).toBeUndefined();
    expect(rowOf(listUsage(services, {}), "grok")).toBeUndefined();
  });

  it("forgets a reading when the account behind it changes", async () => {
    const { services } = setup(["grok"], {}, {}, { grokBilling: () => Promise.resolve(GROK_BILLING) });
    const primary = requirePrimary(services.db);
    report(services.db, primary, "grok", true, "first@example.com");
    expect(rowOf(await settled(services), "grok")).toMatchObject({ account: "first@example.com", limits: [{ usedPercent: 34 }] });
    report(services.db, primary, "grok", true, "second@example.com");
    expect(rowOf(listUsage(services, {}), "grok")).toMatchObject({ account: "second@example.com", limits: [], refreshing: true });
  });

  it("reads Antigravity over HTTP, and spawns agy at most every five minutes when HTTP fails", async () => {
    const summary = {
      groups: [
        {
          displayName: "Gemini Models",
          buckets: [
            { window: "5h", remainingFraction: 0.87, resetTime: "2026-03-10T12:00:00Z" },
            { window: "weekly", remainingFraction: 0.5, resetTime: "2026-03-16T00:00:00Z" },
          ],
        },
        { displayName: "Claude and GPT models", buckets: [{ window: "weekly", remainingFraction: 1 }] },
      ],
    };
    const http = setup(["agy"], OUTPUTS, {}, { antigravityQuota: () => Promise.resolve(summary) });
    expect(rowOf(await settled(http.services), "antigravity")?.limits).toEqual([
      { name: "Gemini", usedPercent: 13, resetsAt: "2026-03-10T12:00:00.000Z", window: 300 },
      { name: "Gemini", usedPercent: 50, resetsAt: "2026-03-16T00:00:00.000Z", window: 10_080 },
      { name: "Claude and GPT", usedPercent: 0, resetsAt: null, window: 10_080 },
    ]);
    expect(http.runs).not.toContain("/fake/agy -p /quota");

    const cli = setup(["agy"], OUTPUTS, {}, { antigravityQuota: () => Promise.reject(new Error("the usage request failed")) });
    expect(rowOf(await settled(cli.services), "antigravity")).toMatchObject({ limits: [{ name: "Gemini", usedPercent: 13, window: 10_080 }] });
    expect(cli.runs.filter((run) => run === "/fake/agy -p /quota")).toHaveLength(1);
    cli.advance(READ_EVERY_MS);
    tickUsage(cli.services);
    expect(rowOf(listUsage(cli.services, {}), "antigravity")?.refreshing).toBeUndefined();
    cli.advance(CLI_FALLBACK_MS - READ_EVERY_MS);
    tickUsage(cli.services);
    expect(rowOf(listUsage(cli.services, {}), "antigravity")?.refreshing).toBe(true);
  });
});

describe("listUsage", () => {
  it("reports every agent, and says why when an agent has no figures", async () => {
    const { services } = setup(["claude", "codex", "agy"]);
    const { agents, checkedAt } = await settled(services);
    expect(checkedAt).toBe("2026-03-10T09:00:00.000Z");
    expect(agents.map((agent) => [agent.agent, agent.plan, agent.limits.length, agent.unknown])).toEqual([
      ["claude", null, 2, null],
      ["codex", "Pro", 1, null],
      ["grok", null, 0, "Not installed"],
      ["antigravity", null, 1, null],
    ]);
    expect(agents[0]?.limits[0]).toEqual({ name: "All models", usedPercent: 46, resetsAt: "2026-03-10T23:00:00.000Z", window: 300 });
    expect(agents[3]?.limits[0]).toMatchObject({ name: "Gemini", usedPercent: 13 });
  });

  it("names a CLI that fails, prints nothing usable, or has no usage command as unknown", async () => {
    const { services } = setup(["claude", "agy", "grok"], { "/fake/agy -p /quota": "Signed out\n" });
    const { agents } = await settled(services);
    const unknown = Object.fromEntries(agents.map((agent) => [agent.agent, agent.unknown]));
    expect(unknown).toMatchObject({
      claude: "Couldn't read Claude usage: failed",
      antigravity: "No usage reported",
      grok: "Couldn't read Grok usage: failed",
    });
    expect(agents.every((agent) => agent.unknown === null || agent.limits.length === 0)).toBe(true);
  });

  it("reports a team-managed grok plan as unknown, with no limits", async () => {
    const { services, runs } = setup(["grok"], { "/fake/grok usage --json": "Usage limits are managed by your team.\n" });
    const { agents } = await settled(services);
    expect(agents.find((agent) => agent.agent === "grok")).toMatchObject({
      limits: [],
      unknown: "Usage limits are managed by your team",
    });
    expect(runs).toContain("/fake/grok usage --json");
  });

  it("names the grok shell route as unable to report usage", async () => {
    const phrase = "Error: `grok usage` can't show your plan's usage here yet.";
    const { services } = setup(["grok"], {}, { "/fake/grok usage --json": phrase });
    const { agents } = await settled(services);
    expect(agents.find((agent) => agent.agent === "grok")?.unknown).toBe(
      "Couldn't read Grok usage: Grok cannot report usage here",
    );
  });

  it("keeps a CLI's file path out of the failure phrase", async () => {
    const message = "Command failed: /tmp/secret/claude -p /usage\nbad token at /tmp/secret/claude";
    const { services } = setup(["claude"], {}, { "/fake/claude -p /usage": message });
    const { agents } = await settled(services);
    const unknown = agents.find((agent) => agent.agent === "claude")?.unknown ?? "";
    expect(unknown.startsWith("Couldn't read Claude usage:")).toBe(true);
    expect(unknown).not.toMatch(/[/\\]/);
    expect(unknown.length).toBeLessThanOrEqual(200);
  });

  it("uses Claude get_usage when the control request answers", async () => {
    const control = {
      subscription_type: "pro",
      rate_limits_available: true,
      rate_limits: { five_hour: { utilization: 11, resets_at: "2026-03-10T12:00:00Z" } },
    };
    const { services, runs } = setup(["claude"], {}, {}, { claudeControl: () => Promise.resolve(control) });
    const { agents } = await settled(services);
    expect(agents.find((agent) => agent.agent === "claude")).toMatchObject({
      plan: "Pro",
      unknown: null,
      limits: [{ name: "All models", usedPercent: 11, window: 300 }],
    });
    expect(runs).not.toContain("/fake/claude -p /usage");
  });

  it("reads Grok figures from its session call", async () => {
    const { services, runs } = setup(
      ["grok"],
      OUTPUTS,
      {},
      {
        grokBilling: () =>
          Promise.resolve({
            config: {
              creditUsagePercent: 34,
              currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY", start: "2026-11-24T00:00:00Z", end: "2026-12-01T00:00:00Z" },
            },
          }),
      },
    );
    const { agents } = await settled(services);
    expect(agents.find((agent) => agent.agent === "grok")).toMatchObject({
      unknown: null,
      limits: [{ name: "Weekly", usedPercent: 34, window: 10_080 }],
    });
    expect(runs).not.toContain("/fake/grok usage --json");
  });

  it("names Grok privacy mode and does not fall through to the CLI", async () => {
    const { services, runs } = setup(["grok"], {}, {}, { grokBilling: () => Promise.reject(new Error("privacy mode")) });
    const { agents } = await settled(services);
    expect(agents.find((agent) => agent.agent === "grok")?.unknown).toBe(
      "Switch your xAI account to Privacy Mode to show Grok usage limits.",
    );
    expect(runs).not.toContain("/fake/grok usage --json");
  });

  it("reads Grok on the gpu device when that is where it is signed in", async () => {
    const { services } = setup([]);
    const primary = requirePrimary(services.db);
    addSsh(services.db);
    report(services.db, "dev-gpu", "grok", true);
    const calls: string[] = [];
    const { agents } = await settled({ ...services, ssh: grokHost(calls) });
    expect(agents.find((agent) => agent.agent === "grok")).toMatchObject({
      device: "gpu",
      unknown: null,
      limits: [{ name: "Weekly", usedPercent: 34, window: 10_080 }],
    });
    expect(agents.find((agent) => agent.agent === "claude")).toMatchObject({ device: "primary", unknown: "Not installed" });
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((call) => call.startsWith("test-box\n"))).toBe(true);
    expect(primary).not.toBe("dev-gpu");
  });

  it("reads an ssh device when sign-in there is unknown", async () => {
    const { services } = setup([]);
    addSsh(services.db);
    report(services.db, "dev-gpu", "grok", null);
    const { agents } = await settled({ ...services, ssh: grokHost([]) });
    expect(agents.find((agent) => agent.agent === "grok")).toMatchObject({
      device: "gpu",
      limits: [{ name: "Weekly", usedPercent: 34 }],
    });
  });

  it("reads Grok on both the primary and the gpu device when it is signed in on each", async () => {
    const { services } = setup(
      ["grok"],
      {},
      {},
      {
        grokBilling: () =>
          Promise.resolve({
            config: {
              creditUsagePercent: 10,
              currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY", start: "2026-11-24T00:00:00Z", end: "2026-12-01T00:00:00Z" },
            },
          }),
      },
    );
    addSsh(services.db);
    const primary = requirePrimary(services.db);
    report(services.db, primary, "grok", true);
    report(services.db, "dev-gpu", "grok", true);
    const { agents } = await settled({ ...services, ssh: grokHost([]) });
    expect(agents.filter((agent) => agent.agent === "grok")).toMatchObject([
      { device: "primary", limits: [{ usedPercent: 10 }] },
      { device: "gpu", limits: [{ usedPercent: 34 }] },
    ]);
  });

  it("keeps a real Grok failure on the primary beside the gpu reading", async () => {
    const { services } = setup(["grok"]);
    addSsh(services.db);
    const primary = requirePrimary(services.db);
    report(services.db, primary, "grok", true);
    report(services.db, "dev-gpu", "grok", true);
    const { agents } = await settled({ ...services, ssh: grokHost([]) });
    expect(agents.filter((agent) => agent.agent === "grok")).toMatchObject([
      { device: "primary", unknown: "Couldn't read Grok usage: failed" },
      { device: "gpu", unknown: null },
    ]);
  });

  it("drops a seat that turns out not to be installed when another seat has the agent", async () => {
    const { services } = setup([]);
    addSsh(services.db);
    report(services.db, requirePrimary(services.db), "grok", true);
    report(services.db, "dev-gpu", "grok", true);
    const { agents } = await settled({ ...services, ssh: grokHost([]) });
    expect(agents.filter((agent) => agent.agent === "grok")).toMatchObject([{ device: "gpu", unknown: null }]);
  });

  it("says Grok is not installed when detection ran and no device has it", async () => {
    const { services, runs } = setup(["grok"]);
    report(services.db, requirePrimary(services.db), "claude", true);
    const { agents } = await settled(services);
    expect(agents.find((agent) => agent.agent === "grok")).toMatchObject({ unknown: "Not installed", limits: [] });
    expect(runs.some((run) => run.includes("grok"))).toBe(false);
  });

  it("says not signed in when every Grok install is signed out", async () => {
    const { services, runs } = setup(["grok"]);
    report(services.db, requirePrimary(services.db), "grok", false);
    const { agents } = await settled(services);
    expect(agents.find((agent) => agent.agent === "grok")).toMatchObject({ device: "primary", unknown: "Not signed in" });
    expect(runs.some((run) => run.includes("grok"))).toBe(false);
  });

  it("ignores a client device's reported agent", async () => {
    const { services, runs } = setup(["grok"]);
    addDevice(services.db, "dev-client", "other", "client");
    report(services.db, "dev-client", "grok", true);
    const { agents } = await settled(services);
    expect(agents.find((agent) => agent.agent === "grok")).toMatchObject({
      device: "primary",
      unknown: "Not installed",
    });
    expect(runs.some((run) => run.includes("grok"))).toBe(false);
  });

  it("shows three Claude seats on the primary, an ssh device, and a joined device, each with its own account", async () => {
    const { services } = setup(["claude"], {}, {}, { claudeControl: () => Promise.resolve(claudeControl(11)) });
    const primary = requirePrimary(services.db);
    addSsh(services.db);
    addDevice(services.db, "dev-mac", "mac", "joined");
    report(services.db, primary, "claude", true, "home@example.com");
    report(services.db, "dev-gpu", "claude", true, "gpu@example.com");
    report(services.db, "dev-mac", "claude", true, "mac@example.com");
    const asks = fakeAsks({ "dev-mac": { plan: "Pro", limits: [limit(55)], unknown: null } });
    const { agents } = await settled({ ...services, ssh: claudeHost(33), asks });
    expect(agents.filter((agent) => agent.agent === "claude")).toEqual([
      expect.objectContaining({ device: "primary", account: "home@example.com", plan: "Max", limits: [expect.objectContaining({ usedPercent: 11 })] }),
      expect.objectContaining({ device: "gpu", account: "gpu@example.com", plan: null, limits: [expect.objectContaining({ usedPercent: 33 })] }),
      expect.objectContaining({ device: "mac", account: "mac@example.com", plan: "Pro", limits: [expect.objectContaining({ usedPercent: 55 })] }),
    ]);
    expect(asks.calls).toEqual([["dev-mac", "usage.read", { agent: "claude" }]]);
    expect(agents.some((agent) => agent.devices !== undefined || agent.offline !== undefined)).toBe(false);
  });

  it("merges two devices signed in to the same Claude account into one row that names both", async () => {
    const { services } = setup(["claude"], {}, {}, { claudeControl: () => Promise.resolve(claudeControl(11)) });
    const primary = requirePrimary(services.db);
    addDevice(services.db, "dev-mac", "mac", "joined");
    report(services.db, primary, "claude", true, "Person@Example.com");
    report(services.db, "dev-mac", "claude", true, "person@example.com");
    const asks = fakeAsks({ "dev-mac": { plan: "Max", limits: [limit(12)], unknown: null } });
    const { agents } = await settled({ ...services, asks });
    const claude = agents.filter((agent) => agent.agent === "claude");
    expect(claude).toHaveLength(1);
    expect(claude[0]).toMatchObject({ device: "primary", devices: ["primary", "mac"], account: "Person@Example.com" });
  });

  describe("one row per Models account", () => {
    function accountSetup(emails: Readonly<Record<string, string>>, used: Readonly<Record<string, number>>) {
      const dir = mkdtempSync(join(tmpdir(), "classify-usage-"));
      setClaudeHomesRoot(dir);
      const base = setup(["claude"], {}, {}, { claudeControl: () => Promise.resolve(claudeControl(5)) });
      for (const [id, email] of Object.entries(emails)) {
        mkdirSync(join(dir, "claude-accounts", id), { recursive: true });
        base.services.db
          .prepare("INSERT INTO accounts (id, provider, kind, label, status, model_list_state) VALUES (?, 'claude', 'agent', ?, 'signed-in', 'fresh')")
          .run(id, email);
      }
      const accountUsage = (env: NodeJS.ProcessEnv): UsageDeps => {
        const id = String(env["CLAUDE_CONFIG_DIR"]).split("/").pop() ?? "";
        return {
          ...base.services.usage,
          exec: (_path, args) => Promise.resolve(args[0] === "auth" ? JSON.stringify({ loggedIn: true, email: emails[id] }) : ""),
          claudeControl: () => Promise.resolve(claudeControl(used[id] ?? 0)),
        };
      };
      return { ...base, services: { ...base.services, accountUsage } };
    }

    it("shows all three Claude accounts, each once, named by its Models name", async () => {
      const { services } = accountSetup(
        { a: "one@example.com", b: "two@example.com", c: "three@example.com" },
        { a: 10, b: 20, c: 30 },
      );
      const { agents } = await settled(services);
      const claude = agents.filter((agent) => agent.agent === "claude");
      expect(claude.map((agent) => agent.name)).toEqual(["one@example.com", "three@example.com", "two@example.com"]);
      expect(claude.map((agent) => agent.limits[0]?.usedPercent)).toEqual([10, 30, 20]);
      expect(claude.some((agent) => agent.unlisted === true)).toBe(false);
    });

    it("lists one account signed in on two devices once, with both devices", async () => {
      const { services } = accountSetup({ a: "one@example.com" }, { a: 40 });
      addDevice(services.db, "dev-mac", "mac", "joined");
      report(services.db, "dev-mac", "claude", true, "One@Example.com");
      const asks = fakeAsks({ "dev-mac": { plan: "Max", limits: [limit(99)], unknown: null } });
      const { agents } = await settled({ ...services, asks });
      const claude = agents.filter((agent) => agent.agent === "claude");
      expect(claude).toHaveLength(1);
      expect(claude[0]).toMatchObject({ name: "one@example.com" });
      expect([...(claude[0]?.devices ?? [])].sort()).toEqual(["mac", "primary"]);
      expect(claude[0]?.limits[0]?.usedPercent).toBe(40);
    });

    it("shows a device login that matches no Models account as its own row marked not in Models", async () => {
      const { services } = accountSetup({ a: "one@example.com" }, { a: 40 });
      addDevice(services.db, "dev-mac", "mac", "joined");
      report(services.db, "dev-mac", "claude", true, "other@example.com");
      const asks = fakeAsks({ "dev-mac": { plan: "Pro", limits: [limit(7)], unknown: null } });
      const { agents } = await settled({ ...services, asks });
      const claude = agents.filter((agent) => agent.agent === "claude");
      expect(claude).toHaveLength(2);
      expect(claude[0]).toMatchObject({ name: "one@example.com" });
      expect(claude[0]?.unlisted).toBeUndefined();
      expect(claude[1]).toMatchObject({ account: "other@example.com", device: "mac", unlisted: true });
    });

    it("lists the default Claude account without a folder, merges its email across devices, and ignores a leftover folder with no row", async () => {
      const dir = mkdtempSync(join(tmpdir(), "classify-usage-"));
      setClaudeHomesRoot(dir);
      const readDirs: string[] = [];
      const base = setup(
        ["claude"],
        { "/fake/claude auth status": JSON.stringify({ loggedIn: true, email: "default@example.com" }) },
        {},
        { claudeControl: () => Promise.resolve(claudeControl(15)) },
      );
      const primary = requirePrimary(base.services.db);
      report(base.services.db, primary, "claude", true, "default@example.com");
      addDevice(base.services.db, "dev-mac", "mac", "joined");
      report(base.services.db, "dev-mac", "claude", true, "Default@Example.com");

      mkdirSync(join(dir, "claude-accounts", "claude-old"), { recursive: true });
      mkdirSync(join(dir, "claude-accounts", "claude-2"), { recursive: true });
      mkdirSync(join(dir, "claude-accounts", "claude-3"), { recursive: true });
      for (const [id, label] of [
        ["claude", "Claude"],
        ["claude-2", "Claude 2"],
        ["claude-3", "Claude 3"],
      ] as const) {
        base.services.db
          .prepare("INSERT INTO accounts (id, provider, kind, label, status, model_list_state) VALUES (?, 'claude', 'agent', ?, 'signed-in', 'fresh')")
          .run(id, label);
      }
      const folderEmails: Readonly<Record<string, string>> = {
        "claude-2": "two@example.com",
        "claude-3": "three@example.com",
      };
      const folderUsed: Readonly<Record<string, number>> = {
        "claude-2": 25,
        "claude-3": 35,
      };
      const accountUsage = (env: NodeJS.ProcessEnv): UsageDeps => {
        const id = (env["CLAUDE_CONFIG_DIR"] ?? "").split("/").pop() ?? "";
        readDirs.push(id);
        return {
          ...base.services.usage,
          exec: (_path, args) => Promise.resolve(args[0] === "auth" ? JSON.stringify({ loggedIn: true, email: folderEmails[id] }) : ""),
          claudeControl: () => Promise.resolve(claudeControl(folderUsed[id] ?? 0)),
        };
      };
      const asks = fakeAsks({ "dev-mac": { plan: "Max", limits: [limit(15)], unknown: null } });
      const services = { ...base.services, accountUsage, asks };

      const { agents } = await settled(services);
      const claude = agents.filter((agent) => agent.agent === "claude");
      expect(claude.map((agent) => agent.name)).toEqual(["Claude", "Claude 2", "Claude 3"]);
      expect(claude.map((agent) => agent.account)).toEqual(["default@example.com", "two@example.com", "three@example.com"]);
      expect(claude.map((agent) => agent.limits[0]?.usedPercent)).toEqual([15, 25, 35]);
      expect(claude.some((agent) => agent.unlisted === true)).toBe(false);
      expect([...(claude[0]?.devices ?? [])].sort()).toEqual(["mac", "primary"]);
      expect(readDirs).not.toContain("claude-old");

      base.services.db.prepare("DELETE FROM accounts WHERE id = 'claude-3'").run();
      usageAccountsChanged(base.services.db);
      const after = listUsage(services, {}).agents.filter((agent) => agent.agent === "claude");
      expect(after.map((agent) => agent.name)).toEqual(["Claude", "Claude 2"]);
    });
  });

  it("shows an offline joined device's last reading with its time, or says the device is offline", async () => {
    const { services, advance } = setup([]);
    addDevice(services.db, "dev-mac", "mac", "joined");
    report(services.db, "dev-mac", "claude", true, "mac@example.com");
    const asks = fakeAsks({ "dev-mac": { plan: "Pro", limits: [limit(55)], unknown: null } });
    const first = await settled({ ...services, asks });
    expect(first.agents.find((agent) => agent.agent === "claude")).toMatchObject({ device: "mac", limits: [{ usedPercent: 55 }] });
    asks.online = () => false;
    report(services.db, "dev-mac", "codex", true);
    advance(60_000);
    const later = await settled({ ...services, asks });
    expect(later.agents.find((agent) => agent.agent === "claude")).toMatchObject({
      device: "mac",
      offline: true,
      limits: [{ usedPercent: 55 }],
      checkedAt: first.checkedAt,
    });
    expect(later.agents.find((agent) => agent.agent === "codex")).toMatchObject({ device: "mac", offline: true, unknown: "Device offline", limits: [] });
    expect(later.checkedAt).not.toBe(first.checkedAt);
  });
});

describe("one seat per machine", () => {
  const MAC_A = "a".repeat(64);
  const MAC_B = "b".repeat(64);
  const at = (offset: number): string => new Date(START + offset).toISOString();

  it("collapses repeated joined records into the latest online reading for null-identity agents", async () => {
    const { services } = setup([]);
    addDevice(services.db, "dev-old", "prolite", "joined", { machine: MAC_A, state: "offline", pairedAt: at(0), lastSeenAt: at(1_000) });
    addDevice(services.db, "dev-new", "prolite", "joined", { machine: MAC_A, state: "online", pairedAt: at(2_000), lastSeenAt: at(3_000) });
    report(services.db, "dev-old", "codex", true);
    report(services.db, "dev-new", "codex", true);
    const asks = fakeAsks({
      "dev-old": { plan: "Plus", limits: [limit(88)], unknown: null },
      "dev-new": { plan: "Pro", limits: [limit(12)], unknown: null },
    });
    const { agents } = await settled({ ...services, asks });
    const codex = agents.filter((agent) => agent.agent === "codex");
    expect(codex).toHaveLength(1);
    expect(codex[0]).toMatchObject({ device: "prolite", plan: "Pro", limits: [{ usedPercent: 12 }] });
    expect(codex[0]?.account).toBeUndefined();
    expect(codex[0]?.offline).toBeUndefined();
    expect(codex[0]?.devices).toBeUndefined();
    expect(asks.calls).toEqual([["dev-new", "usage.read", { agent: "codex" }]]);
  });

  it("prefers an online record over a newer offline record on the same machine", async () => {
    const { services } = setup([]);
    addDevice(services.db, "dev-online", "prolite", "joined", { machine: MAC_A, state: "online", pairedAt: at(0), lastSeenAt: at(1_000) });
    addDevice(services.db, "dev-offline", "newer", "joined", { machine: MAC_A, state: "offline", pairedAt: at(2_000), lastSeenAt: at(3_000) });
    report(services.db, "dev-online", "codex", true);
    report(services.db, "dev-offline", "codex", true);
    const asks = fakeAsks({
      "dev-online": { plan: "Pro", limits: [limit(14)], unknown: null },
      "dev-offline": { plan: "Max", limits: [limit(99)], unknown: null },
    });
    const { agents } = await settled({ ...services, asks });
    const codex = agents.filter((agent) => agent.agent === "codex");
    expect(codex).toHaveLength(1);
    expect(codex[0]).toMatchObject({ device: "prolite", plan: "Pro", limits: [{ usedPercent: 14 }] });
    expect(asks.calls).toEqual([["dev-online", "usage.read", { agent: "codex" }]]);
  });

  it("uses an offline representative's own state instead of a stale sibling's identity or usage", async () => {
    const { services } = setup([]);
    addDevice(services.db, "dev-old", "prolite", "joined", { machine: MAC_A, state: "online", pairedAt: at(0), lastSeenAt: at(1_000) });
    report(services.db, "dev-old", "codex", true, "stale@example.com");
    const asks = fakeAsks({
      "dev-old": { plan: "Plus", limits: [limit(88)], unknown: null },
    });
    const first = await settled({ ...services, asks });
    expect(first.agents.find((agent) => agent.agent === "codex")).toMatchObject({
      device: "prolite",
      account: "stale@example.com",
      limits: [{ usedPercent: 88 }],
    });

    services.db.prepare("UPDATE devices SET capacity = ? WHERE id = ?").run(JSON.stringify({ state: "offline" }), "dev-old");
    addDevice(services.db, "dev-new", "prolite", "joined", { machine: MAC_A, state: "offline", pairedAt: at(2_000), lastSeenAt: at(3_000) });
    report(services.db, "dev-new", "codex", true);
    const calls = asks.calls.length;
    const later = await settled({ ...services, asks });
    const codex = later.agents.filter((agent) => agent.agent === "codex");
    expect(codex).toHaveLength(1);
    expect(codex[0]).toMatchObject({ device: "prolite", offline: true, unknown: "Device offline", limits: [] });
    expect(codex[0]?.account).toBeUndefined();
    expect(asks.calls).toHaveLength(calls);
  });

  it("keeps distinct machines apart, honors device-id fallback, and ignores a coexisting client", async () => {
    const { services } = setup([]);
    addDevice(services.db, "dev-mac", "prolite", "joined", { machine: MAC_A, state: "online", pairedAt: at(0), lastSeenAt: at(1_000) });
    addDevice(services.db, "dev-app", "prolite app", "client", { machine: MAC_A, state: "online", pairedAt: at(10_000), lastSeenAt: at(11_000) });
    addDevice(services.db, "dev-pc", "pc", "joined", { machine: MAC_B, state: "online", pairedAt: at(20_000), lastSeenAt: at(21_000) });
    addDevice(services.db, "dev-free", "free", "joined", { state: "online", pairedAt: at(30_000), lastSeenAt: at(31_000) });
    for (const device of ["dev-mac", "dev-app", "dev-pc", "dev-free"]) report(services.db, device, "codex", true);
    const asks = fakeAsks({
      "dev-app": { plan: "Max", limits: [limit(99)], unknown: null },
      "dev-free": { plan: "Plus", limits: [limit(56)], unknown: null },
      "dev-mac": { plan: "Pro", limits: [limit(12)], unknown: null },
      "dev-pc": { plan: "Plus", limits: [limit(34)], unknown: null },
    });
    const { agents } = await settled({ ...services, asks });
    const codex = agents.filter((agent) => agent.agent === "codex");
    expect(codex).toMatchObject([
      { device: "prolite", plan: "Pro", limits: [{ usedPercent: 12 }] },
      { device: "pc", plan: "Plus", limits: [{ usedPercent: 34 }] },
      { device: "free", plan: "Plus", limits: [{ usedPercent: 56 }] },
    ]);
    expect(codex).toHaveLength(3);
    expect(codex.every((agent) => agent.account === undefined && agent.devices === undefined && agent.offline === undefined)).toBe(true);
    const called = asks.calls.map((call) => String(call[0])).sort((left, right) => left.localeCompare(right));
    expect(called).toEqual(["dev-free", "dev-mac", "dev-pc"]);
  });

  it("leaves revoked records out of machine grouping and seats", async () => {
    const { services } = setup([]);
    addDevice(services.db, "dev-live", "prolite", "joined", { machine: MAC_A, state: "online", pairedAt: at(0), lastSeenAt: at(1_000) });
    addDevice(services.db, "dev-revoked", "prolite", "joined", { machine: MAC_A, state: "online", pairedAt: at(2_000), lastSeenAt: at(3_000) });
    addDevice(services.db, "dev-gone", "gone", "joined", { machine: MAC_B, state: "online", pairedAt: at(4_000), lastSeenAt: at(5_000) });
    for (const device of ["dev-live", "dev-revoked", "dev-gone"]) report(services.db, device, "codex", true);
    services.db
      .prepare("UPDATE devices SET revoked_at = ? WHERE id IN ('dev-revoked', 'dev-gone')")
      .run(at(6_000));
    const asks = fakeAsks({
      "dev-gone": { plan: "Plus", limits: [limit(77)], unknown: null },
      "dev-live": { plan: "Pro", limits: [limit(21)], unknown: null },
      "dev-revoked": { plan: "Max", limits: [limit(99)], unknown: null },
    });
    const { agents } = await settled({ ...services, asks });
    const codex = agents.filter((agent) => agent.agent === "codex");
    expect(codex).toHaveLength(1);
    expect(codex[0]).toMatchObject({ device: "prolite", plan: "Pro", limits: [{ usedPercent: 21 }] });
    expect(asks.calls).toEqual([["dev-live", "usage.read", { agent: "codex" }]]);
  });
});

const GROK_BILLING = {
  config: {
    creditUsagePercent: 34,
    currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY", start: "2026-11-24T00:00:00Z", end: "2026-12-01T00:00:00Z" },
  },
};

function requirePrimary(db: ReturnType<typeof openDatabase>): string {
  const id = readPrimary(db);
  if (id === null) throw new Error("missing primary");
  return id;
}

function addSsh(db: ReturnType<typeof openDatabase>): void {
  db.prepare(
    "INSERT INTO devices (id, name, kind, public_key, ssh_alias, paired_at) VALUES ('dev-gpu', 'gpu', 'ssh', NULL, 'test-box', ?)",
  ).run(new Date(START).toISOString());
}

type DeviceOptions = {
  readonly machine?: string;
  readonly pairedAt?: string;
  readonly lastSeenAt?: string | null;
  readonly state?: "online" | "offline";
};

function addDevice(
  db: ReturnType<typeof openDatabase>,
  id: string,
  name: string,
  kind: "joined" | "client",
  options: DeviceOptions = {},
): void {
  const capacity = options.state === undefined ? null : JSON.stringify({ state: options.state });
  db.prepare(
    "INSERT INTO devices (id, name, kind, public_key, paired_at, last_seen_at, machine_id, capacity) VALUES (?, ?, ?, NULL, ?, ?, ?, ?)",
  ).run(
    id,
    name,
    kind,
    options.pairedAt ?? new Date(START).toISOString(),
    options.lastSeenAt ?? null,
    options.machine ?? null,
    capacity,
  );
}

function report(db: ReturnType<typeof openDatabase>, device: string, name: string, signedIn: boolean | null, identity?: string): void {
  const before = listAgents(db, device)
    .filter((agent) => agent.name !== name)
    .map((agent) => ({ name: agent.name, version: agent.version, signedIn: agent.signedIn, ...(agent.identity === undefined ? {} : { identity: agent.identity }) }));
  const entry = { name, version: "1", signedIn, ...(identity === undefined ? {} : { identity }) };
  const at = new Date(START).toISOString();
  applyAgentReport(db, device, [...before, entry], at);
  connectAgent(db, { device, name, key: `k-${device}-${name}` }, at);
}

function limit(usedPercent: number): UsageLimit {
  return { name: "All models", usedPercent, resetsAt: null, window: 300 };
}

function claudeControl(utilization: number): unknown {
  return { subscription_type: "max", rate_limits_available: true, rate_limits: { five_hour: { utilization } } };
}

type FakeAsks = NonNullable<UsageServices["asks"]> & {
  readonly calls: unknown[][];
  online: (device: string) => boolean;
};

function fakeAsks(readings: Readonly<Record<string, UsageReading>>): FakeAsks {
  const calls: unknown[][] = [];
  return {
    calls,
    online: (device) => readings[device] !== undefined,
    ask: ((device: string, name: string, params: unknown) => {
      calls.push([device, name, params]);
      const reading = readings[device];
      return reading === undefined ? Promise.reject(new Error("offline")) : Promise.resolve(reading);
    }) as FakeAsks["ask"],
  };
}

function claudeHost(used: number): SshScript {
  return (_host, script) => {
    if (script.includes("command -v")) return Promise.resolve({ ok: true, stdout: "/opt/claude\n", stderr: "" });
    if (script.includes("/usage")) return Promise.resolve({ ok: true, stdout: `Current session: ${String(used)}% used\n`, stderr: "" });
    return Promise.resolve({ ok: true, stdout: "", stderr: "" });
  };
}

function grokHost(calls: string[]): SshScript {
  return (host, script) => {
    calls.push(`${host}\n${script}`);
    if (script.includes("command -v")) return Promise.resolve({ ok: true, stdout: "/opt/grok\n", stderr: "" });
    if (script.includes("cli-chat-proxy.grok.com")) {
      return Promise.resolve({ ok: true, stdout: `classify-usage 0\n${JSON.stringify(GROK_BILLING)}`, stderr: "" });
    }
    return Promise.resolve({ ok: true, stdout: "", stderr: "" });
  };
}

describe("a plan reading releases a Claude usage limit that is not there", () => {
  const LATER = new Date(START + 3 * 60 * 60_000).toISOString();

  function limitSetup(windows: { readonly five?: number; readonly week?: number; readonly model?: number }) {
    const dir = mkdtempSync(join(tmpdir(), "classify-usage-"));
    setClaudeHomesRoot(dir);
    const control = {
      subscription_type: "team",
      rate_limits_available: true,
      rate_limits: {
        ...(windows.five === undefined ? {} : { five_hour: { utilization: windows.five } }),
        ...(windows.week === undefined ? {} : { seven_day: { utilization: windows.week } }),
        ...(windows.model === undefined ? {} : { model_scoped: [{ display_name: "Fable", utilization: windows.model }] }),
      },
    };
    const base = setup(["claude"], {}, {}, {
      claudeControl: () => Promise.resolve(control),
      exec: (_path: string, args: readonly string[]) =>
        Promise.resolve(args[0] === "auth" ? JSON.stringify({ loggedIn: true, email: "first@example.com" }) : ""),
    });
    const db = base.services.db;
    mkdirSync(join(dir, "claude-accounts", "second"), { recursive: true });
    for (const id of ["first", "second"]) {
      db.prepare(
        "INSERT INTO accounts (id, provider, kind, label, status, skip_until, error, model_list_state) VALUES (?, 'claude', 'agent', ?, 'usage-limit-reached', ?, ?, 'fresh')",
      ).run(id, `${id}@example.com`, LATER, `Claude usage limit reached, resets at ${LATER}`);
      db.prepare("INSERT INTO entry_skips (account_id, model_id, skip_until, error) VALUES (?, 'model-a', ?, ?)").run(
        id,
        LATER,
        `Claude usage limit reached, resets at ${LATER}`,
      );
    }
    const accountUsage = (): UsageDeps => ({
      ...base.services.usage,
      exec: (_path, args) => Promise.resolve(args[0] === "auth" ? JSON.stringify({ loggedIn: true, email: "second@example.com" }) : ""),
      claudeControl: () => Promise.resolve(control),
    });
    return { ...base, services: { ...base.services, accountUsage } };
  }

  function account(services: UsageServices, id: string) {
    return services.db.prepare("SELECT status, skip_until, error FROM accounts WHERE id = ?").get(id);
  }

  function skips(services: UsageServices, id: string): number {
    return services.db.prepare("SELECT model_id FROM entry_skips WHERE account_id = ?").all(id).length;
  }

  it("signs an account back in when its 5-hour and weekly windows are both under the limit", async () => {
    const { services, frames } = limitSetup({ five: 0.4, week: 11 });
    await settled(services);
    for (const id of ["first", "second"]) {
      expect(account(services, id)).toEqual({ status: "signed-in", skip_until: null, error: null });
      expect(skips(services, id)).toBe(0);
    }
    const listed = listAccounts(services.db, services.now()).accounts;
    expect(listed.find((entry) => entry.id === "first")).toMatchObject({
      identity: "first@example.com",
      usage: {
        windows: [
          { id: "five-hour", label: "5-hour limit", usedPercent: 0.4 },
          { id: "seven-day", label: "Weekly limit", usedPercent: 11 },
        ],
      },
    });
    expect(listed.find((entry) => entry.id === "second")).toMatchObject({
      identity: "second@example.com",
      usage: {
        windows: [
          { id: "five-hour", label: "5-hour limit", usedPercent: 0.4 },
          { id: "seven-day", label: "Weekly limit", usedPercent: 11 },
        ],
      },
    });
    expect(frames.length).toBeGreaterThan(0);
  });

  it("keeps the limit while a plan window is full", async () => {
    const { services } = limitSetup({ five: 100, week: 11 });
    await settled(services);
    expect(account(services, "second")).toMatchObject({ status: "usage-limit-reached", skip_until: LATER });
    expect(skips(services, "second")).toBe(1);
  });

  it("keeps the limit when the reading lacks the weekly window", async () => {
    const { services } = limitSetup({ five: 3 });
    await settled(services);
    expect(account(services, "second")).toMatchObject({ status: "usage-limit-reached" });
  });

  it("signs the account in but keeps the model skips while a model window is full", async () => {
    const { services } = limitSetup({ five: 3, week: 11, model: 100 });
    await settled(services);
    expect(account(services, "second")).toMatchObject({ status: "signed-in" });
    expect(skips(services, "second")).toBe(1);
  });

  it("keeps a limit that was marked after the reading started", async () => {
    const { services } = limitSetup({ five: 3, week: 11 });
    services.db
      .prepare("INSERT INTO events (type, ref, created_at) VALUES ('account', 'second', ?)")
      .run(new Date(START + 1).toISOString());
    await settled(services);
    expect(account(services, "second")).toMatchObject({ status: "usage-limit-reached" });
    expect(account(services, "first")).toMatchObject({ status: "signed-in" });
  });
});

describe("Antigravity account seats", () => {
  function antigravitySummary(usedPercent: number): unknown {
    return {
      groups: [
        {
          displayName: "Gemini",
          buckets: [{ remainingFraction: (100 - usedPercent) / 100, resetTime: "2096-01-01T00:00:00Z", window: "weekly" }],
        },
      ],
    };
  }

  function writeAntigravityToken(path: string, email: string): void {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(
      path,
      JSON.stringify({
        token: { access_token: "synthetic", refresh_token: "synthetic-refresh", expiry: "2099-01-01T00:00:00.000000000Z" },
        id_token_email: email,
      }),
    );
  }

  it("shows one seat per Antigravity account with its own email and quota windows", async () => {
    const dir = mkdtempSync(join(tmpdir(), "classify-usage-agy-"));
    const home = join(dir, "home");
    setAntigravityHomesRoot(dir);
    const base = setup(["agy"], {}, {}, { antigravityQuota: () => Promise.resolve(antigravitySummary(5)) });
    writeAntigravityToken(join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token"), "first@example.com");
    writeAntigravityToken(join(dir, "antigravity-accounts", "antigravity-2", "antigravity-cli", "antigravity-oauth-token"), "second@example.com");
    for (const [id, label] of [
      ["engine:antigravity", "Antigravity"],
      ["antigravity-2", "Antigravity 2"],
    ] as const) {
      base.services.db
        .prepare("INSERT INTO accounts (id, provider, kind, label, status, model_list_state) VALUES (?, 'antigravity', 'agent', ?, 'signed-in', 'fresh')")
        .run(id, label);
    }
    const accountUsage = (env: NodeJS.ProcessEnv): UsageDeps => {
      const managed = env[ANTIGRAVITY_GEMINI_DIR_ENV] !== undefined;
      return {
        ...base.services.usage,
        antigravityManaged: managed,
        antigravityQuota: () => Promise.resolve(antigravitySummary(managed ? 20 : 10)),
        exec: () => Promise.reject(new Error("agy fallback must not run for a managed account")),
      };
    };
    try {
      const services = { ...base.services, runEnv: { HOME: home }, accountUsage };
      const { agents } = await settled(services);
      const rows = agents.filter((agent) => agent.agent === "antigravity");
      expect(rows).toHaveLength(2);
      expect(rows).toEqual([
        expect.objectContaining({ agent: "antigravity", name: "Antigravity", account: "first@example.com", limits: [expect.objectContaining({ usedPercent: 10, window: 10_080 })] }),
        expect.objectContaining({ agent: "antigravity", name: "Antigravity 2", account: "second@example.com", limits: [expect.objectContaining({ usedPercent: 20, window: 10_080 })] }),
      ]);
    } finally {
      setAntigravityHomesRoot(null);
    }
  });
});
