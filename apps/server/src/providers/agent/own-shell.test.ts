import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Provider, ProviderAccount } from "../index.js";
import { callMethod } from "../../cli/client.js";
import { DATABASE_FILENAME } from "../../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../../daemon/serve.js";
import { removeTempHomes, tempHome } from "../../daemon/temp-home.test-util.js";
import { openDatabase } from "../../db/database.js";
import { text } from "../../db/rows.js";
import { TURN_TOKEN_ENV, tokenForTurn } from "../../approvals/token.js";
import { FakeSdk, success } from "../../engines/claude-sdk-fake.test-util.js";
import { setSdkLoader } from "../../engines/claude-sdk.js";
import { closeAgentProcesses, createAgentProvider, setAgentLog } from "./index.js";
import { forgetSdkSessions } from "./sdk-sessions.js";

const FAKE = fileURLToPath(new URL("./fake-agent.ts", import.meta.url));
const ROOT = repoRoot();
const BUN = join(ROOT, "node_modules", ".bin", "bun");
const CLI = join(ROOT, "apps", "server", "src", "cli", "bin.ts");

const daemons: RunningDaemon[] = [];
const databases: DatabaseSync[] = [];
const dirs: string[] = [];
const logged: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  setSdkLoader(null);
  setAgentLog(null);
  logged.length = 0;
  await forgetSdkSessions({});
  await closeAgentProcesses();
  for (const daemon of daemons.splice(0)) await daemon.close();
  for (const db of databases.splice(0)) db.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  removeTempHomes();
});

describe.each([
  ["antigravity", "antigravity"],
  ["grok", "grok"],
  ["claude", "claude"],
] as const)("the %s engine's own shell", (engine, rowProvider) => {
  it("runs maru send during the turn and refuses the token after the turn ends", async () => {
    const world = await startWorld({
      account: { id: `acct-${engine}`, provider: engine, wire: "agent" },
      accountRow: { provider: rowProvider, kind: "agent", status: "signed-in" },
      providerFor: (_dataDir, fakeDir) =>
        createAgentProvider({
          command: [process.execPath, FAKE],
          env: { MARU_FAKE_DIR: fakeDir, MARU_FAKE_USAGE_UPDATE: "1" },
          idleMs: 60_000,
        }),
      model: "synthetic-claude",
    });
    const prompt = `MARU_FAKE_OWN_SHELL ${JSON.stringify({
      cmd: "maru send --progress during",
      out: "during.json",
      afterGate: "gate",
      afterOut: "after.json",
    })}`;
    const turnId = await send(world, prompt);
    expect(await waitTurn(world.db, turnId)).toBe("done");
    const during = await waitJson(world.fakeDir, "during.json");
    writeFileSync(join(world.fakeDir, "gate"), "go\n");
    const after = await waitJson(world.fakeDir, "after.json");
    expect(during).toMatchObject({ code: 0 });
    expect(after).toMatchObject({ code: expect.any(Number) });
    expect((after as { code: number }).code).not.toBe(0);
    expect((after as { stderr: string }).stderr).toContain("the turn token is not valid");
  });
});

describe("the Claude Agent SDK engine's own shell", () => {
  it("runs maru send from the query environment and refuses a stale token on later turns", async () => {
    const sdk = new FakeSdk();
    const environments: NodeJS.ProcessEnv[] = [];
    const results: { code: number; stderr: string }[] = [];
    sdk.onQuery = (query) => {
      const env = { ...(query.options.env as NodeJS.ProcessEnv) };
      environments.push(env);
      void (async () => {
        const result = await runMaru(["send", "--progress", "sdk"], env);
        results.push(result);
        query.push(success("ok"));
      })();
    };
    setSdkLoader(() => Promise.resolve(sdk));
    const world = await startWorld({
      account: { id: "acct-sdk", provider: "claude", wire: "agent", sdk: { apiKey: "sk-ant-test" } },
      accountRow: { provider: "anthropic", kind: "api-key", status: "ok" },
      providerFor: () => createAgentProvider(),
      model: "synthetic-claude",
    });
    const first = await send(world, "first");
    expect(await waitTurn(world.db, first)).toBe("done");
    expect(results[0]).toMatchObject({ code: 0 });
    const firstEnv = environments[0];
    if (firstEnv === undefined) throw new Error("the first query recorded no environment");
    const stale = await runMaru(["send", "--progress", "stale"], firstEnv);
    expect(stale.code).not.toBe(0);
    expect(stale.stderr).toContain("the turn token is not valid");

    const second = await send(world, "second");
    expect(await waitTurn(world.db, second)).toBe("done");
    expect(results[1]).toMatchObject({ code: 0 });
    const staleAgain = await runMaru(["send", "--progress", "stale again"], firstEnv);
    expect(staleAgain.code).not.toBe(0);
    expect(staleAgain.stderr).toContain("the turn token is not valid");
  });
});

describe("Maru's own loop shell tool", () => {
  it("runs maru send during the turn and refuses the turn token after the turn ends", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const provider: Provider = {
      wire: "messages",
      models: () => Promise.resolve({ models: [], builtIn: false }),
      classify: (error) => ({
        failure: "invalid_request",
        action: "stop",
        retryAfterSeconds: null,
        message: error instanceof Error ? error.message : "failed",
      }),
      async *stream() {
        calls += 1;
        if (calls === 1) {
          await gate;
          yield {
            type: "tool_call",
            call: { id: "call-1", name: "shell", arguments: JSON.stringify({ command: "maru send --progress own-loop" }) },
          };
          yield { type: "done", stop: "tool_use", rawStop: "tool_use", refusal: "", output: [], error: undefined };
          return;
        }
        yield { type: "text", text: "done" };
        yield { type: "done", stop: "end", rawStop: "end_turn", refusal: "", output: [], error: undefined };
      },
    };
    const world = await startWorld({
      account: {
        id: "acct-http",
        provider: "openai",
        wire: "messages",
        baseUrl: "https://example.test/v1",
        apiKey: "test-key",
      },
      accountRow: { provider: "openai", kind: "api-key", status: "ok" },
      providerFor: () => provider,
      model: "test-model",
    });
    const turnId = await send(world, "go");
    const token = await waitForValue(() => tokenForTurn(turnId));
    release();
    expect(await waitTurn(world.db, turnId)).toBe("done");
    const step = world.db
      .prepare("SELECT data FROM messages WHERE conversation_id = ? AND kind = 'step'")
      .get(world.conversation);
    if (step === undefined) throw new Error("no shell step");
    expect(JSON.parse(text(step, "data"))).toMatchObject({ status: "done" });
    const stale = await runMaru(["send", "--progress", "stale"], {
      ...process.env,
      MARU_HOME: world.dataDir,
      [TURN_TOKEN_ENV]: token,
    });
    expect(stale.code).not.toBe(0);
    expect(stale.stderr).toContain("the turn token is not valid");
  });
});

interface World {
  readonly daemon: RunningDaemon;
  readonly db: DatabaseSync;
  readonly dataDir: string;
  readonly fakeDir: string;
  readonly conversation: string;
}

interface StartOptions {
  readonly account: ProviderAccount;
  readonly accountRow: { readonly provider: string; readonly kind: string; readonly status: string };
  readonly providerFor: (dataDir: string, fakeDir: string) => Provider;
  readonly model: string;
}

async function startWorld(options: StartOptions): Promise<World> {
  const { home, dataDir } = tempHome();
  const fakeDir = mkdtempSync(join(tmpdir(), "maru-own-shell-"));
  dirs.push(fakeDir);
  const binDir = mkdtempSync(join(tmpdir(), "maru-own-bin-"));
  dirs.push(binDir);
  const shim = join(binDir, "maru");
  writeFileSync(shim, `#!/bin/sh\nexec ${quote(BUN)} ${quote(CLI)} "$@"\n`);
  chmodSync(shim, 0o755);
  vi.stubEnv("PATH", `${binDir}:${process.env["PATH"] ?? ""}`);
  vi.stubEnv("MARU_HOME", dataDir);
  setAgentLog((_level, event, fields) => {
    logged.push(JSON.stringify({ event, fields }));
  });
  const provider = options.providerFor(dataDir, fakeDir);
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    stderr: () => undefined,
    fetch: () => Promise.reject(new TypeError("offline")),
    loadProvider: (_db, _secrets, accountId) => {
      if (accountId !== options.account.id) return Promise.reject(new Error(`no account ${accountId}`));
      return Promise.resolve({ provider, account: options.account });
    },
  });
  daemons.push(daemon);
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  databases.push(db);
  db.prepare(
    `INSERT INTO accounts (
      id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
    ) VALUES (?, ?, ?, ?, NULL, ?, NULL, 'stale', NULL, NULL)`,
  ).run(options.account.id, options.accountRow.provider, options.accountRow.kind, "Test", options.accountRow.status);
  await callMethod(daemon.socketPath, "bot.create", {
    id: "bot-1",
    name: "Bot",
    chain: [{ account: options.account.id, model: options.model }],
  });
  const listed = await callMethod(daemon.socketPath, "bot.list", {});
  const conversation = listed.conversations.find((item) => item.bot === "bot-1" && item.kind === "main")?.id;
  if (conversation === undefined) throw new Error("no main conversation");
  return { daemon, db, dataDir, fakeDir, conversation };
}

async function send(world: World, body: string): Promise<string> {
  const sent = await callMethod(world.daemon.socketPath, "conversation.send", {
    conversation: world.conversation,
    id: `msg-${String(Math.random()).slice(2)}`,
    text: body,
  });
  return sent.turn;
}

async function waitTurn(db: DatabaseSync, turnId: string): Promise<string> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const row = db.prepare("SELECT status FROM turns WHERE id = ?").get(turnId);
    if (row !== undefined) {
      const status = text(row, "status");
      if (status !== "running" && status !== "queued") return status;
    }
    await sleep(10);
  }
  throw new Error(`turn ${turnId} did not finish`);
}

async function waitJson(fakeDir: string, name: string): Promise<unknown> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const path = join(fakeDir, name);
    if (existsSync(path)) {
      try {
        return JSON.parse(readFileSync(path, "utf8")) as unknown;
      } catch {
        void 0;
      }
    }
    await sleep(20);
  }
  throw new Error(`${name} was not written`);
}

async function waitForValue<T>(read: () => T | null | undefined): Promise<T> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const value = read();
    if (value !== null && value !== undefined) return value;
    await sleep(10);
  }
  throw new Error("the value was not ready");
}

function runMaru(args: readonly string[], env: NodeJS.ProcessEnv): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn("maru", [...args], { env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.once("error", (error) => {
      resolve({ code: 1, stdout, stderr: `${stderr}${error.message}` });
    });
    child.once("close", (code) => {
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function repoRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 8; depth += 1) {
    if (existsSync(join(dir, "apps", "server", "src", "cli", "bin.ts"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error("the workspace root is missing");
}

function quote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}
