import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
import { sessionTokensForTurn, TURN_TOKEN_ENV, tokenForTurn } from "../../approvals/token.js";
import { FakeSdk, success } from "../../engines/claude-sdk-fake.test-util.js";
import { setSdkLoader } from "../../engines/claude-sdk.js";
import { closeAgentProcesses, createAgentProvider, setAgentLog } from "./index.js";
import { nextStreamEvent, trackStreamDrain } from "../../loop/fallback.js";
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
] as const)("the %s engine's own shell", (engine, rowProvider) => {
  it("runs maru send during the turn and refuses the token after the turn ends", async () => {
    const world = await startWorld({
      account: { id: `acct-${engine}`, provider: engine, wire: "agent" },
      accountRow: { provider: rowProvider, kind: "agent", status: "signed-in" },
      providerFor: (_dataDir, fakeDir) =>
        createAgentProvider({
          command: [process.execPath, FAKE],
          env: { CLASSIFY_FAKE_DIR: fakeDir, CLASSIFY_FAKE_USAGE_UPDATE: "1" },
          idleMs: 60_000,
        }),
      model: "synthetic-claude",
    });
    const prompt = `CLASSIFY_FAKE_OWN_SHELL ${JSON.stringify({
      cmd: "maru send --progress during",
      out: "during.json",
      afterGate: "gate",
      afterOut: "after.json",
    })}`;
    const turnId = await send(world, prompt);
    expect(await waitTurn(world.db, turnId)).toBe("done");
    const during = (await waitJson(world.fakeDir, "during.json")) as ShellResult;
    writeFileSync(join(world.fakeDir, "gate"), "go\n");
    const after = (await waitJson(world.fakeDir, "after.json")) as ShellResult;
    expect(during.code).toBe(0);
    expect(typeof after.code).toBe("number");
    expect(after.code).not.toBe(0);
    expect(after.stderr).toContain("the turn token is not valid");
  });
});

describe("the claude engine, which has no shell of its own", () => {
  it("starts without a session token and binds none to the turn", async () => {
    const world = await startWorld({
      account: { id: "acct-claude", provider: "claude", wire: "agent" },
      accountRow: { provider: "claude", kind: "agent", status: "signed-in" },
      providerFor: (_dataDir, fakeDir) =>
        createAgentProvider({
          command: [process.execPath, FAKE],
          env: { CLASSIFY_FAKE_DIR: fakeDir, CLASSIFY_FAKE_USAGE_UPDATE: "1" },
          idleMs: 60_000,
        }),
      model: "synthetic-claude",
    });
    const prompt = `CLASSIFY_FAKE_OWN_SHELL ${JSON.stringify({
      cmd: "maru send --progress during",
      out: "during.json",
      ready: "ready",
      gate: "go",
    })}`;
    const turnId = await send(world, prompt);
    await waitForFile(world.fakeDir, "ready");
    expect(sessionTokensForTurn(turnId)).toEqual([]);
    writeFileSync(join(world.fakeDir, "go"), "go\n");
    const during = (await waitJson(world.fakeDir, "during.json")) as ShellResult;
    expect(await waitTurn(world.db, turnId)).toBe("done");
    expect(during.code).not.toBe(0);
    expect(during.stderr).toContain("classify MCP shell tool");
  });
});

describe.each([
  ["antigravity", "antigravity"],
  ["grok", "grok"],
] as const)("concurrent turns on the %s engine", (engine, _rowProvider) => {
  it("finishes a second conversation without an idle timeout while the first runs longer than the idle timeout", async () => {
    const fakeDir = mkdtempSync(join(tmpdir(), "classify-own-shell-"));
    dirs.push(fakeDir);
    const provider = createAgentProvider({
      command: [process.execPath, FAKE],
      env: { CLASSIFY_FAKE_DIR: fakeDir, CLASSIFY_FAKE_USAGE_UPDATE: "1" },
      idleMs: 60_000,
      liveIdleMs: 60_000,
    });
    const account: ProviderAccount = { id: `acct-${engine}`, provider: engine, wire: "agent" };
    const held = collectHeld(
      provider,
      account,
      "conv-a",
      "turn-a",
      ownShellText({ cmd: "true", out: "a.json", ready: "a-ready", gate: "a-go" }),
    );
    await waitForFile(fakeDir, "a-ready");
    const readyAt = Date.now();
    const idleMs = 3_000;
    try {
      const other = await collectWithIdle(
        provider,
        account,
        "conv-b",
        "turn-b",
        ownShellText({ cmd: "true", out: "b.json" }),
        idleMs,
      );
      expect(other).toEqual({ kind: "done", text: "done" });
      expect(await waitJson(fakeDir, "b.json")).toMatchObject({ code: 0 });
      const remaining = idleMs + 100 - (Date.now() - readyAt);
      if (remaining > 0) await sleep(remaining);
      expect(Date.now() - readyAt).toBeGreaterThan(idleMs);
    } finally {
      writeFileSync(join(fakeDir, "a-go"), "go\n");
      expect(await held).toBe("done");
    }
  });

  it("binds one session token to each concurrent conversation", async () => {
    const fakeDir = mkdtempSync(join(tmpdir(), "classify-own-shell-"));
    dirs.push(fakeDir);
    const provider = createAgentProvider({
      command: [process.execPath, FAKE],
      env: { CLASSIFY_FAKE_DIR: fakeDir, CLASSIFY_FAKE_USAGE_UPDATE: "1" },
      idleMs: 60_000,
      liveIdleMs: 60_000,
    });
    const account: ProviderAccount = { id: `acct-${engine}`, provider: engine, wire: "agent" };
    const first = collectHeld(
      provider,
      account,
      "conv-a",
      "turn-a",
      ownShellText({ cmd: "true", out: "a.json", ready: "a-ready", gate: "a-go" }),
    );
    const second = collectHeld(
      provider,
      account,
      "conv-b",
      "turn-b",
      ownShellText({ cmd: "true", out: "b.json", ready: "b-ready", gate: "b-go" }),
    );
    try {
      await waitForFile(fakeDir, "a-ready");
      await waitForFile(fakeDir, "b-ready", 3_000);
      const tokensA = sessionTokensForTurn("turn-a");
      const tokensB = sessionTokensForTurn("turn-b");
      expect(tokensA).toHaveLength(1);
      expect(tokensB).toHaveLength(1);
      expect(tokensA).not.toEqual(tokensB);
    } finally {
      writeFileSync(join(fakeDir, "a-go"), "go\n");
      writeFileSync(join(fakeDir, "b-go"), "go\n");
      await Promise.all([first, second]);
    }
  });
});

describe("the engine session token", () => {
  it("is bound while the turn is live, refused after it, and absent from argv, files, logs, transcripts, and settings", async () => {
    const world = await startWorld({
      account: { id: "acct-antigravity", provider: "antigravity", wire: "agent" },
      accountRow: { provider: "antigravity", kind: "agent", status: "signed-in" },
      providerFor: (_dataDir, fakeDir) =>
        createAgentProvider({
          command: [process.execPath, FAKE],
          env: { CLASSIFY_FAKE_DIR: fakeDir, CLASSIFY_FAKE_USAGE_UPDATE: "1" },
          idleMs: 60_000,
        }),
      model: "synthetic-claude",
    });
    const prompt = `CLASSIFY_FAKE_OWN_SHELL ${JSON.stringify({
      cmd: "maru send --progress during",
      out: "during.json",
      ready: "ready",
      gate: "go",
    })}`;
    const turnId = await send(world, prompt);
    await waitForFile(world.fakeDir, "ready");
    const token = await waitForValue(() => sessionTokensForTurn(turnId)[0]);
    writeFileSync(join(world.fakeDir, "go"), "go\n");
    expect(await waitJson(world.fakeDir, "during.json")).toMatchObject({ code: 0 });
    expect(await waitTurn(world.db, turnId)).toBe("done");
    await waitForValue(() => (sessionTokensForTurn(turnId).length === 0 ? true : undefined));
    const stale = await runClassify(["send", "--progress", "stale"], {
      ...process.env,
      MARU_HOME: world.dataDir,
      [TURN_TOKEN_ENV]: token,
    });
    expect(stale.code).not.toBe(0);
    expect(stale.stderr).toContain("the turn token is not valid");
    expect(logged.join("\n")).not.toContain(token);
    const messages = world.db.prepare("SELECT text, data FROM messages").all();
    expect(JSON.stringify(messages)).not.toContain(token);
    const settings = world.db.prepare("SELECT key, value FROM settings").all();
    expect(JSON.stringify(settings)).not.toContain(token);
    expect(readFileSync(join(world.fakeDir, "argv.json"), "utf8")).not.toContain(token);
    expect(readFileSync(join(world.fakeDir, "exec-argv.json"), "utf8")).not.toContain(token);
    for (const file of filesUnder(world.fakeDir)) {
      expect(readFileSync(file).includes(Buffer.from(token)), file).toBe(false);
    }
    for (const file of filesUnder(world.dataDir)) {
      expect(readFileSync(file).includes(Buffer.from(token)), file).toBe(false);
    }
  });
});

describe("the Claude Agent SDK engine's own shell", () => {
  it("runs maru send from the query environment and refuses a stale token on later turns", async () => {
    const sdk = new FakeSdk();
    const environments: NodeJS.ProcessEnv[] = [];
    const results: { code: number; stderr: string }[] = [];
    const staleDuringSecond: { code: number; stderr: string }[] = [];
    sdk.onQuery = (query) => {
      const env = { ...(query.options.env as NodeJS.ProcessEnv) };
      environments.push(env);
      void (async () => {
        const result = await runClassify(["send", "--progress", "sdk"], env);
        results.push(result);
        const earlier = environments[0];
        if (environments.length > 1 && earlier !== undefined) {
          staleDuringSecond.push(await runClassify(["send", "--progress", "old"], earlier));
        }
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
    const stale = await runClassify(["send", "--progress", "stale"], firstEnv);
    expect(stale.code).not.toBe(0);
    expect(stale.stderr).toContain("the turn token is not valid");

    const second = await send(world, "second");
    expect(await waitTurn(world.db, second)).toBe("done");
    expect(results[1]).toMatchObject({ code: 0 });
    expect(staleDuringSecond).toHaveLength(1);
    expect(staleDuringSecond[0]?.code).not.toBe(0);
    expect(staleDuringSecond[0]?.stderr).toContain("the turn token is not valid");
    const staleAgain = await runClassify(["send", "--progress", "stale again"], firstEnv);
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
    const stale = await runClassify(["send", "--progress", "stale"], {
      ...process.env,
      MARU_HOME: world.dataDir,
      [TURN_TOKEN_ENV]: token,
    });
    expect(stale.code).not.toBe(0);
    expect(stale.stderr).toContain("the turn token is not valid");
  });
});

interface ShellResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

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
  const fakeDir = mkdtempSync(join(tmpdir(), "classify-own-shell-"));
  dirs.push(fakeDir);
  const binDir = mkdtempSync(join(tmpdir(), "classify-own-bin-"));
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

async function waitForFile(fakeDir: string, name: string, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (existsSync(join(fakeDir, name))) return;
    await sleep(10);
  }
  throw new Error(`${name} was not written`);
}

function ownShellText(command: {
  readonly cmd: string;
  readonly out: string;
  readonly ready?: string;
  readonly gate?: string;
}): string {
  return `CLASSIFY_FAKE_OWN_SHELL ${JSON.stringify(command)}`;
}

async function collectHeld(
  provider: Provider,
  account: ProviderAccount,
  conversation: string,
  turnId: string,
  text: string,
): Promise<string> {
  const stream = provider.stream(
    { model: "synthetic-claude", messages: [{ role: "user", text }] },
    account,
    { conversation: { id: conversation, bot: "bot-1" }, turnId },
  );
  const iterator = stream[Symbol.asyncIterator]();
  let output = "";
  for (;;) {
    const next = await iterator.next();
    if (next.done === true) return output;
    const event = next.value;
    if (event.type === "text") output += event.text;
  }
}

async function collectWithIdle(
  provider: Provider,
  account: ProviderAccount,
  conversation: string,
  turnId: string,
  text: string,
  idleMs: number,
): Promise<{ readonly kind: "done"; readonly text: string } | { readonly kind: "idle"; readonly message: string }> {
  const attempt = new AbortController();
  const stream = provider.stream(
    { model: "synthetic-claude", messages: [{ role: "user", text }], signal: attempt.signal },
    account,
    { conversation: { id: conversation, bot: "bot-1" }, turnId },
  );
  const iterator = stream[Symbol.asyncIterator]();
  let output = "";
  for (;;) {
    const read = await nextStreamEvent(iterator, new AbortController().signal, attempt, idleMs, undefined, trackStreamDrain());
    if (read.kind === "idle") {
      void iterator.return?.().catch(() => undefined);
      return { kind: "idle", message: read.failure.message };
    }
    if (read.result.done === true) return { kind: "done", text: output };
    const event = read.result.value;
    if (event.type === "text") output += event.text;
  }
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

function runClassify(args: readonly string[], env: NodeJS.ProcessEnv): Promise<{ code: number; stdout: string; stderr: string }> {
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

function filesUnder(root: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) found.push(...filesUnder(path));
    else if (entry.isFile()) found.push(path);
  }
  return found;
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
