import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { parseAgentArgs } from "../cli/agent.js";
import { eventsAfter, migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { readPrimary, registerPrimary } from "../devices/devices.js";
import { listAccounts, syncDefaultClaudeSignIn } from "../accounts/accounts.js";
import { createClaudeHome, setClaudeHomesRoot } from "../accounts/claude-homes.js";
import { ANTIGRAVITY_AUTH_ARGS } from "../accounts/antigravity-auth.js";
import { antigravityHomePath, createAntigravityHome, setAntigravityHomesRoot } from "../accounts/antigravity-homes.js";
import { engineRunner, type Runner } from "../engines/worker.js";
import { MethodError } from "../protocol/errors.js";
import { renderEvent } from "../protocol/events.js";
import { agentProblem, applyAgentReport, connectAgent, disconnectAgent, listAgents, listAgentsFor } from "./agents.js";
import { agentsReady, detectAgents, refreshOwnAgents } from "./detect.js";
import { systemPath } from "../test/system-path.test-util.js";

const NOW = "2026-01-02T03:04:05.000Z";
const LATER = "2026-01-02T04:04:05.000Z";
const CLAUDE = { name: "claude", version: "2.0.0", signedIn: true };
const CODEX = { name: "codex", version: "0.9.0", signedIn: false };
const dbs: DatabaseSync[] = [];
const boxes: string[] = [];

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const box of boxes.splice(0)) rmSync(box, { recursive: true, force: true });
  removeTempDirs();
});

function open(): { db: DatabaseSync; primary: string } {
  const db = openDatabase(tempDatabaseFile());
  dbs.push(db);
  migrate(db);
  registerPrimary(db, NOW);
  for (const [id, kind, sshAlias, revokedAt] of [
    ["test-box", "joined", null, null],
    ["test-ssh", "ssh", "test-host", null],
    ["test-gone", "joined", null, NOW],
  ] as const) {
    db.prepare("INSERT INTO devices (id, name, kind, ssh_alias, paired_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?)").run(
      id,
      id,
      kind,
      sshAlias,
      NOW,
      revokedAt,
    );
  }
  const primary = readPrimary(db);
  if (primary === null) throw new Error("missing primary");
  return { db, primary };
}

function agentEvents(db: DatabaseSync): number {
  return eventsAfter(db, 0).filter((event) => event.type === "agent").length;
}

function codeOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof MethodError) return error.code;
    throw error;
  }
  return "none";
}

function dummyBin(scripts: Readonly<Record<string, string>>): NodeJS.ProcessEnv {
  const bin = mkdtempSync(join(tmpdir(), "test-box-bin-"));
  boxes.push(bin);
  for (const [name, body] of Object.entries(scripts)) writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return { PATH: `${bin}${delimiter}${systemPath()}` };
}

const DUMMIES = {
  claude: 'case "$1" in --version) echo "2.0.0 (Dummy Claude)";; auth) exit 0;; esac',
  codex: 'case "$1" in --version) echo "dummy-codex 0.9.0";; login) exit 1;; esac',
};

describe("agent reports", () => {
  it("keeps a cursor agent an older device reports as the one Grok Build agent", () => {
    const { db } = open();
    const cursor = { name: "cursor", version: "2026.11.17", signedIn: true };
    expect(applyAgentReport(db, "test-box", [cursor], NOW).map((agent) => [agent.name, agent.version])).toEqual([["grok", "2026.11.17"]]);
    const grok = { name: "grok", version: "1.0.100", signedIn: true };
    expect(applyAgentReport(db, "test-box", [grok, cursor], NOW).map((agent) => [agent.name, agent.version])).toEqual([["grok", "1.0.100"]]);
    expect(connectAgent(db, { device: "test-box", name: "cursor", key: "k-old" }, NOW)).toMatchObject({ name: "grok", connected: true });
  });

  it("starts reported agents connected on primary, joined, and ssh devices", () => {
    const { db, primary } = open();
    expect(applyAgentReport(db, primary, [CLAUDE, CODEX], NOW)).toEqual([
      { device: primary, ...CLAUDE, connected: true, checkedAt: NOW },
      { device: primary, ...CODEX, connected: true, checkedAt: NOW },
    ]);
    expect(applyAgentReport(db, "test-box", [CLAUDE, CODEX], NOW)).toEqual([
      { device: "test-box", ...CLAUDE, connected: true, checkedAt: NOW },
      { device: "test-box", ...CODEX, connected: true, checkedAt: NOW },
    ]);
    expect(applyAgentReport(db, "test-ssh", [CLAUDE], NOW)).toEqual([
      { device: "test-ssh", ...CLAUDE, connected: true, checkedAt: NOW },
    ]);
    expect(listAgents(db)).toHaveLength(5);
    expect(listAgentsFor(db, { device: "test-box" }).map((agent) => agent.name)).toEqual(["claude", "codex"]);
    expect(codeOf(() => listAgentsFor(db, { device: "test-nowhere" }))).toBe("not_found");
    expect(codeOf(() => applyAgentReport(db, "test-nowhere", [CLAUDE], NOW))).toBe("not_found");
  });

  it("keeps an explicitly disconnected agent off across reports, even after disappearing and returning", () => {
    const { db } = open();
    applyAgentReport(db, "test-box", [CLAUDE, CODEX], NOW);
    disconnectAgent(db, { device: "test-box", name: "claude", key: "k-off" }, NOW);
    expect(applyAgentReport(db, "test-box", [CLAUDE, CODEX], LATER).map((agent) => [agent.name, agent.connected])).toEqual([
      ["claude", false],
      ["codex", true],
    ]);
    applyAgentReport(db, "test-box", [CODEX], LATER);
    expect(applyAgentReport(db, "test-box", [CLAUDE, CODEX], LATER).map((agent) => [agent.name, agent.connected])).toEqual([
      ["claude", false],
      ["codex", true],
    ]);
    connectAgent(db, { device: "test-box", name: "claude", key: "k-on" }, LATER);
    applyAgentReport(db, "test-box", [CODEX], LATER);
    expect(applyAgentReport(db, "test-box", [CLAUDE, CODEX], LATER).map((agent) => [agent.name, agent.connected])).toEqual([
      ["claude", true],
      ["codex", true],
    ]);
  });

  it("sends the event for a change only and keeps the connected flag", () => {
    const { db, primary } = open();
    applyAgentReport(db, primary, [CLAUDE, CODEX], NOW);
    expect(agentEvents(db)).toBe(1);
    disconnectAgent(db, { device: primary, name: "codex", key: "k1" }, NOW);
    expect(agentEvents(db)).toBe(2);
    expect(applyAgentReport(db, primary, [CLAUDE, CODEX], LATER).map((agent) => [agent.connected, agent.checkedAt])).toEqual([
      [true, LATER],
      [false, LATER],
    ]);
    expect(agentEvents(db)).toBe(2);
    applyAgentReport(db, primary, [{ ...CLAUDE, version: "2.1.0" }, { ...CODEX, signedIn: null }], LATER);
    expect(agentEvents(db)).toBe(3);
    expect(applyAgentReport(db, primary, [{ ...CLAUDE, version: "2.1.0" }], LATER).map((agent) => agent.name)).toEqual(["claude"]);
    expect(agentEvents(db)).toBe(4);
    const last = eventsAfter(db, 0)
      .filter((event) => event.type === "agent")
      .map((event) => renderEvent(db, event))
      .at(-1);
    expect(last).toMatchObject({
      event: "agent",
      data: { agents: [{ device: primary, name: "claude", version: "2.1.0", signedIn: true, connected: true, checkedAt: LATER }] },
    });
  });

  it("keeps an agent whose CLI did not answer, and keeps every agent on an empty report", () => {
    const { db } = open();
    applyAgentReport(db, "test-box", [CLAUDE, CODEX], NOW);
    const events = agentEvents(db);
    expect(applyAgentReport(db, "test-box", [CODEX], LATER, ["claude"]).map((agent) => [agent.name, agent.checkedAt])).toEqual([
      ["claude", NOW],
      ["codex", LATER],
    ]);
    expect(applyAgentReport(db, "test-box", [], LATER).map((agent) => agent.name)).toEqual(["claude", "codex"]);
    expect(agentEvents(db)).toBe(events);
  });
});

describe("agent.connect and agent.disconnect", () => {
  it("connects on one device only, once, and allows a signed-out agent", () => {
    const { db, primary } = open();
    applyAgentReport(db, primary, [CLAUDE], NOW);
    applyAgentReport(db, "test-box", [CLAUDE, CODEX], NOW);
    disconnectAgent(db, { device: primary, name: "claude", key: "k1" }, NOW);
    disconnectAgent(db, { device: "test-box", name: "claude", key: "k1b" }, NOW);
    disconnectAgent(db, { device: "test-box", name: "codex", key: "k1c" }, NOW);
    const events = agentEvents(db);
    expect(connectAgent(db, { device: "test-box", name: "codex", key: "k2" }, NOW)).toMatchObject({ signedIn: false, connected: true });
    expect(connectAgent(db, { device: "test-box", name: "codex", key: "k3" }, NOW).connected).toBe(true);
    expect(agentEvents(db)).toBe(events + 1);
    expect(listAgents(db, primary).map((agent) => [agent.name, agent.connected])).toEqual([["claude", false]]);
    expect(listAgents(db, "test-box").map((agent) => [agent.name, agent.connected])).toEqual([
      ["claude", false],
      ["codex", true],
    ]);
    expect(disconnectAgent(db, { device: "test-box", name: "codex", key: "k4" }, NOW).connected).toBe(false);
    expect(disconnectAgent(db, { device: "test-box", name: "codex", key: "k5" }, NOW).connected).toBe(false);
    expect(agentEvents(db)).toBe(events + 2);
  });

  it("checks the named Claude account instead of the default login on the main device", async () => {
    const { db, primary } = open();
    const dir = mkdtempSync(join(tmpdir(), "classify-homes-"));
    boxes.push(dir);
    setClaudeHomesRoot(dir);
    try {
      await createClaudeHome("claude-2");
      for (const [id, status] of [["claude-2", "signed-in"], ["claude-3", "signed-out"]] as const) {
        db.prepare(
          "INSERT INTO accounts (id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error) VALUES (?, 'claude', 'agent', ?, NULL, ?, NULL, 'stale', NULL, NULL)",
        ).run(id, `Test ${id}`, status);
      }
      await createClaudeHome("claude-3");
      applyAgentReport(db, primary, [{ ...CLAUDE, signedIn: false }], NOW);
      const device = { id: primary, name: "primary", kind: "primary", pairedAt: NOW, lastSeenAt: null, revoked: false } as const;
      expect(agentProblem(db, device, "claude")).toBe("the agent claude is not signed in on the device primary");
      expect(agentProblem(db, device, "claude", "claude-2")).toBeNull();
      expect(agentProblem(db, device, "claude", "claude-3")).toBe(
        "the Claude account Test claude-3 (claude-3) is not signed in on the device primary; run classify account signin claude-3",
      );
    } finally {
      setClaudeHomesRoot(null);
    }
  });

  it("follows the default Claude login in the account list for an account without its own folder", () => {
    const { db } = open();
    db.prepare(
      "INSERT INTO accounts (id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error) VALUES ('claude', 'claude', 'agent', 'Claude', NULL, 'signed-in', NULL, 'stale', NULL, NULL)",
    ).run();
    syncDefaultClaudeSignIn(db, false, NOW);
    expect(listAccounts(db).accounts.find((account) => account.id === "claude")?.status).toBe("signed-out");
    syncDefaultClaudeSignIn(db, true, LATER);
    expect(listAccounts(db).accounts.find((account) => account.id === "claude")?.status).toBe("signed-in");
  });

  it("refuses an unknown device, an agent the device did not report, and a revoked device", () => {
    const { db, primary } = open();
    applyAgentReport(db, primary, [CLAUDE], NOW);
    expect(codeOf(() => connectAgent(db, { device: "test-nowhere", name: "claude", key: "k1" }, NOW))).toBe("not_found");
    expect(codeOf(() => disconnectAgent(db, { device: "test-nowhere", name: "claude", key: "k2" }, NOW))).toBe("not_found");
    expect(codeOf(() => connectAgent(db, { device: primary, name: "codex", key: "k3" }, NOW))).toBe("not_found");
    expect(codeOf(() => connectAgent(db, { device: "test-box", name: "claude", key: "k4" }, NOW))).toBe("not_found");
    expect(codeOf(() => connectAgent(db, { device: "test-gone", name: "claude", key: "k5" }, NOW))).toBe("conflict");
    expect(agentEvents(db)).toBe(1);
  });

  it("names the problem for an engine that is not installed, not connected, or not signed in on a device", () => {
    const { db, primary } = open();
    applyAgentReport(db, primary, [CLAUDE], NOW);
    const device = { id: primary, name: "primary", kind: "primary", pairedAt: NOW, lastSeenAt: null, revoked: false } as const;
    const joined = { ...device, id: "test-box", name: "test-box", kind: "joined" } as const;
    expect(agentProblem(db, device, "claude")).toBeNull();
    expect(agentProblem(db, device, "claude-code")).toBeNull();
    expect(agentProblem(db, device, "codex")).toBe("the agent codex is not installed on the device primary");
    expect(agentProblem(db, joined, "claude")).toBe("the agent claude is not installed on the device test-box");
    expect(agentProblem(db, joined, "grok")).toBe("the agent grok is not installed on the device test-box");
    applyAgentReport(db, "test-box", [CLAUDE, CODEX, { name: "grok", version: "1.0.0", signedIn: null }], NOW);
    expect(agentProblem(db, joined, "claude")).toBeNull();
    expect(agentProblem(db, joined, "grok")).toBeNull();
    expect(agentProblem(db, joined, "codex")).toBe("the agent codex is not signed in on the device test-box");
    disconnectAgent(db, { device: "test-box", name: "claude", key: "k-off" }, NOW);
    expect(agentProblem(db, joined, "claude")).toBe("the agent claude is not connected on the device test-box");
    expect(agentProblem(db, { ...device, id: "test-ssh", kind: "ssh", sshAlias: "test-box" }, "codex")).toBeNull();
    expect(agentProblem(db, device, "nope")).toBeNull();
  });
});

describe("agent detection", () => {
  it("finds the dummy CLIs on PATH with their version and sign-in state", async () => {
    expect(await detectAgents(engineRunner(dummyBin(DUMMIES)))).toEqual({
      agents: [
        { name: "claude", version: "2.0.0 (Dummy Claude)", signedIn: true },
        { name: "codex", version: "dummy-codex 0.9.0", signedIn: false },
      ],
      unread: [],
    });
    expect(await detectAgents(engineRunner(dummyBin({})))).toEqual({ agents: [], unread: [] });
  });

  it("names a CLI that was found but did not answer in time as unread, not missing", async () => {
    const run: Runner = (engine, args) => {
      if (engine.bin === "claude") return Promise.resolve({ code: null, stdout: "" });
      if (engine.bin === "codex" && args[0] === "--version") return Promise.resolve({ code: 0, stdout: "dummy-codex 0.9.0\n" });
      if (engine.bin === "codex") return Promise.resolve({ code: 0, stdout: "" });
      return Promise.resolve({ code: null, stdout: "", checked: [engine.bin] });
    };
    expect(await detectAgents(run, "linux")).toEqual({
      agents: [{ name: "codex", version: "dummy-codex 0.9.0", signedIn: true }],
      unread: ["claude"],
    });
  });

  it("stores what the daemon's own machine has, once per change", async () => {
    const { db, primary } = open();
    let flushed = 0;
    const host = { db, hub: { flush: () => void (flushed += 1) }, now: () => new Date(NOW), runEnv: dummyBin(DUMMIES) };
    const first = refreshOwnAgents(host);
    expect(refreshOwnAgents(host)).toBe(first);
    await agentsReady(host);
    expect((await first).map((agent) => [agent.device, agent.name, agent.connected])).toEqual([
      [primary, "claude", true],
      [primary, "codex", true],
    ]);
    await refreshOwnAgents(host);
    expect(agentEvents(db)).toBe(1);
    expect(flushed).toBe(2);
    expect(await refreshOwnAgents({ ...host, runEnv: dummyBin({ claude: DUMMIES.claude }) })).toHaveLength(1);
    expect(agentEvents(db)).toBe(2);
  });
});

function antigravityRunner(state: () => string): Runner {
  return (engine, args) => {
    if (engine.bin !== "agy") return Promise.resolve({ code: 127, stdout: "" });
    if (args.join(" ") === ANTIGRAVITY_AUTH_ARGS.join(" ")) return Promise.resolve({ code: 0, stdout: `state ${state()}` });
    return Promise.resolve({ code: 0, stdout: "1.5.23" });
  };
}

describe("chat accounts from detection", () => {
  it("adds the Antigravity chat account when the primary's CLI is already signed in", async () => {
    const { db } = open();
    let state = "signed-out";
    const host = { db, hub: { flush: () => undefined }, now: () => new Date(NOW), runEnv: {} };
    const run = antigravityRunner(() => state);
    await refreshOwnAgents(host, run);
    expect(listAccounts(db).accounts.map((account) => account.id)).not.toContain("engine:antigravity");

    state = "signed-in";
    await refreshOwnAgents(host, run);
    expect(listAccounts(db).accounts.find((account) => account.id === "engine:antigravity")).toMatchObject({
      kind: "subscription",
      engine: "antigravity",
      status: "signed-in",
    });
  });

  it("marks only the shared Antigravity account from the default login and refreshes a managed account from its own token", async () => {
    const { db } = open();
    const dir = mkdtempSync(join(tmpdir(), "classify-agy-homes-"));
    boxes.push(dir);
    setAntigravityHomesRoot(dir);
    try {
      await createAntigravityHome("antigravity-2");
      for (const [id, status] of [
        ["antigravity-1", "signed-out"],
        ["antigravity-2", "signed-out"],
      ] as const) {
        db.prepare(
          "INSERT INTO accounts (id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error) VALUES (?, 'antigravity', 'agent', ?, NULL, ?, NULL, 'stale', NULL, NULL)",
        ).run(id, `Antigravity ${id}`, status);
      }
      const host = { db, hub: { flush: () => undefined }, now: () => new Date(NOW), runEnv: {} };
      await refreshOwnAgents(host, antigravityRunner(() => "signed-in"));
      expect(listAccounts(db).accounts.map((account) => account.id)).toEqual(["antigravity-1", "antigravity-2"]);
      expect(listAccounts(db).accounts.find((account) => account.id === "antigravity-1")).toMatchObject({ status: "signed-in" });
      expect(listAccounts(db).accounts.find((account) => account.id === "antigravity-2")).toMatchObject({ status: "signed-out" });

      const tokenPath = join(antigravityHomePath("antigravity-2") ?? "", "antigravity-cli", "antigravity-oauth-token");
      mkdirSync(join(tokenPath, ".."), { recursive: true });
      writeFileSync(
        tokenPath,
        JSON.stringify({
          token: { access_token: "synthetic", refresh_token: "synthetic-refresh", expiry: "2099-01-01T00:00:00.000000000Z" },
          id_token_email: "second@example.com",
        }),
      );
      await refreshOwnAgents(host, antigravityRunner(() => "signed-out"));
      expect(listAccounts(db).accounts.find((account) => account.id === "antigravity-1")).toMatchObject({ status: "signed-out" });
      expect(listAccounts(db).accounts.find((account) => account.id === "antigravity-2")).toMatchObject({
        status: "signed-in",
        identity: "second@example.com",
      });
    } finally {
      setAntigravityHomesRoot(null);
    }
  });

  it("does not auto-create engine:antigravity once another Antigravity account exists", async () => {
    const { db } = open();
    db.prepare(
      "INSERT INTO accounts (id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error) VALUES ('antigravity-1', 'antigravity', 'agent', 'Antigravity 1', NULL, 'signed-out', NULL, 'stale', NULL, NULL)",
    ).run();
    const host = { db, hub: { flush: () => undefined }, now: () => new Date(NOW), runEnv: {} };
    await refreshOwnAgents(host, antigravityRunner(() => "signed-in"));
    expect(listAccounts(db).accounts.map((account) => account.id)).toEqual(["antigravity-1"]);
  });

  it("leaves the account out after the engine was signed out in Maru", async () => {
    const { db, primary } = open();
    const host = { db, hub: { flush: () => undefined }, now: () => new Date(NOW), runEnv: {} };
    const run = antigravityRunner(() => "signed-in");
    await refreshOwnAgents(host, run);
    disconnectAgent(db, { device: primary, name: "antigravity", key: "k-out" }, NOW);
    db.prepare("DELETE FROM accounts WHERE id = 'engine:antigravity'").run();
    await refreshOwnAgents(host, run);
    expect(listAccounts(db).accounts.map((account) => account.id)).not.toContain("engine:antigravity");
  });
});

describe("maru agent", () => {
  it("parses ls, report, connect, and disconnect", () => {
    expect(parseAgentArgs(["ls"])).toEqual({ action: "ls", refresh: false });
    expect(parseAgentArgs(["ls", "--refresh", "--device", "test-box"])).toEqual({ action: "ls", refresh: true, device: "test-box" });
    expect(parseAgentArgs(["report"])).toEqual({ action: "report" });
    expect(parseAgentArgs(["connect", "test-box", "claude"])).toEqual({ action: "connect", device: "test-box", name: "claude" });
    expect(parseAgentArgs(["disconnect", "test-box", "claude"])).toEqual({ action: "disconnect", device: "test-box", name: "claude" });
  });

  it("refuses a missing or extra argument", () => {
    expect(() => parseAgentArgs([])).toThrow("usage");
    expect(() => parseAgentArgs(["ls", "--device"])).toThrow("usage");
    expect(() => parseAgentArgs(["ls", "extra"])).toThrow("usage");
    expect(() => parseAgentArgs(["report", "extra"])).toThrow("usage");
    expect(() => parseAgentArgs(["connect", "test-box"])).toThrow("usage");
    expect(() => parseAgentArgs(["disconnect", "test-box", "claude", "extra"])).toThrow("usage");
  });
});
