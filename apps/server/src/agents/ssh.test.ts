import { execFileSync } from "node:child_process";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import type { SshScriptResult } from "../devices/ssh.js";
import { ENGINES, readSignInDetail } from "../engines/worker.js";
import { agentProblem, listAgents } from "./agents.js";
import { agentCheckScript, parseAgentCheck, refreshSshAgents, sshEngineRunner, type SshAgentsHost } from "./ssh.js";
import { readDevice } from "../devices/devices.js";

const NOW = "2026-01-02T03:04:05.000Z";
const dbs: DatabaseSync[] = [];

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  removeTempDirs();
});

describe("agentCheckScript", () => {
  it("looks where a Worker over ssh looks and reports the exit code on the last line", () => {
    const script = agentCheckScript("claude", ["--version"]);
    expect(script).toContain("$HOME/.local/bin");
    expect(script).toContain("$HOME/.grok/bin");
    expect(script).toContain('"$HOME"/.nvm/versions/node/*/bin');
    expect(script).toContain("command -v claude >/dev/null");
    expect(script).toContain("out=$(claude --version 2>/dev/null </dev/null)");
    expect(script).toContain('echo "classify-agent $code"');
  });

  it("never starts Qwen Code over ssh to read its sign-in, so the state stays unknown", async () => {
    const run = sshEngineRunner("test-box", (_host, script) => {
      expect(script).not.toMatch(/\bqwen\b/);
      return Promise.resolve({ ok: true as const, stdout: execFileSync("sh", ["-c", script], { encoding: "utf8" }), stderr: "" });
    });
    expect(await readSignInDetail(ENGINES.qwen, run)).toEqual({ state: "unknown", identity: null });
  });

  it("quotes a value so the remote shell cannot run it", () => {
    const script = agentCheckScript("claude", ["$(touch ran)", "a; touch ran"]);
    expect(script).toContain("claude '$(touch ran)' 'a; touch ran' 2>/dev/null");
  });
});

describe("parseAgentCheck", () => {
  it("reads the output and the exit code", () => {
    expect(parseAgentCheck("2.1.0 (Test CLI)\nclassify-agent 0\n", "claude")).toEqual({ code: 0, stdout: "2.1.0 (Test CLI)" });
    expect(parseAgentCheck("\nclassify-agent 1\n", "codex")).toEqual({ code: 1, stdout: "" });
  });

  it("reads a CLI that is not there as not installed", () => {
    expect(parseAgentCheck("classify-agent 127\n", "codex")).toEqual({ code: null, stdout: "", checked: ["codex on the ssh host"] });
  });

  it("refuses an answer without the last line", () => {
    expect(parseAgentCheck("Welcome to test-box\n", "claude")).toBeNull();
    expect(parseAgentCheck("", "claude")).toBeNull();
  });
});

describe("sshEngineRunner", () => {
  it("runs one command at a time and stops asking a host that did not answer", async () => {
    let open = 0;
    let most = 0;
    let calls = 0;
    const run = sshEngineRunner("test-box", async () => {
      calls += 1;
      open += 1;
      most = Math.max(most, open);
      await new Promise((resolve) => setTimeout(resolve, 5));
      open -= 1;
      return { ok: false, problem: "timeout: test-box did not answer" };
    });
    const results = await Promise.allSettled([run(ENGINES.claude, ["--version"]), run(ENGINES.codex, ["--version"])]);
    expect(results.map((result) => result.status)).toEqual(["rejected", "rejected"]);
    expect(most).toBe(1);
    expect(calls).toBe(1);
  });
});

describe("refreshSshAgents", () => {
  it("stores the agent CLIs an ssh device has, connected", async () => {
    const host = hostOf();
    addSsh(host.db, "dev-ssh", "Test box", "test-box");
    await refreshSshAgents(host, undefined, scripted({ claude: "2.1.0 (Test CLI)" }));
    expect(listAgents(host.db, "dev-ssh").map((agent) => [agent.name, agent.version, agent.connected])).toEqual([
      ["claude", "2.1.0 (Test CLI)", true],
    ]);
  });

  it("keeps the agents of a host that does not answer", async () => {
    const host = hostOf();
    addSsh(host.db, "dev-ssh", "Test box", "test-box");
    await refreshSshAgents(host, undefined, scripted({ claude: "2.1.0 (Test CLI)" }));
    await refreshSshAgents(host, undefined, () => Promise.resolve({ ok: false, problem: "timeout: no answer" }));
    expect(listAgents(host.db, "dev-ssh").map((agent) => agent.name)).toEqual(["claude"]);
  });

  it("removes an agent that is gone, and looks only at the device that was named", async () => {
    const host = hostOf();
    addSsh(host.db, "dev-a", "A", "host-a");
    addSsh(host.db, "dev-b", "B", "host-b");
    await refreshSshAgents(host, undefined, scripted({ claude: "2.1.0 (Test CLI)", codex: "codex-cli 1.0.0" }));
    const asked: string[] = [];
    await refreshSshAgents(host, "dev-a", (alias, script) => {
      asked.push(alias);
      return scripted({ codex: "codex-cli 1.0.0" })(alias, script);
    });
    expect(new Set(asked)).toEqual(new Set(["host-a"]));
    expect(listAgents(host.db, "dev-a").map((agent) => agent.name)).toEqual(["codex"]);
    expect(listAgents(host.db, "dev-b").map((agent) => agent.name)).toEqual(["claude", "codex"]);
  });
});

describe("refreshSshAgents, first time only", () => {
  it("looks at a device once, and again only when asked without the option", async () => {
    const host = hostOf();
    addSsh(host.db, "dev-ssh", "Test box", "test-box");
    let calls = 0;
    const counted = (alias: string, script: string): Promise<SshScriptResult> => {
      calls += 1;
      return scripted({})(alias, script);
    };
    await refreshSshAgents(host, "dev-ssh", counted, { firstTimeOnly: true });
    const once = calls;
    await refreshSshAgents(host, "dev-ssh", counted, { firstTimeOnly: true });
    expect(calls).toBe(once);
    await refreshSshAgents(host, "dev-ssh", counted);
    expect(calls).toBeGreaterThan(once);
  });
});

describe("agentProblem on an ssh device", () => {
  it("lets a job start whether or not the agent was seen there", async () => {
    const host = hostOf();
    addSsh(host.db, "dev-ssh", "Test box", "test-box");
    const device = readDevice(host.db, "dev-ssh");
    if (device === null) throw new Error("no device");
    expect(agentProblem(host.db, device, "claude")).toBeNull();
    await refreshSshAgents(host, undefined, scripted({ claude: "2.1.0 (Test CLI)" }));
    expect(agentProblem(host.db, device, "codex")).toBeNull();
  });
});

function scripted(versions: Readonly<Record<string, string>>): (host: string, script: string) => Promise<SshScriptResult> {
  return (_host, script) => {
    const bin = /command -v (\S+)/.exec(script)?.[1] ?? "";
    const version = versions[bin];
    if (version === undefined) return Promise.resolve({ ok: true, stdout: "classify-agent 127\n", stderr: "" });
    const asksVersion = script.includes(" --version ");
    return Promise.resolve({ ok: true, stdout: asksVersion ? `${version}\nclassify-agent 0\n` : "\nclassify-agent 1\n", stderr: "" });
  };
}

function hostOf(): SshAgentsHost {
  const db = openDatabase(tempDatabaseFile());
  dbs.push(db);
  migrate(db);
  return { db, hub: { flush: () => undefined }, now: () => new Date(NOW), dataDir: "/unused", runEnv: {} };
}

function addSsh(db: DatabaseSync, id: string, name: string, alias: string): void {
  db.prepare("INSERT INTO devices (id, name, kind, public_key, ssh_alias, paired_at) VALUES (?, ?, 'ssh', NULL, ?, ?)").run(id, name, alias, NOW);
}
