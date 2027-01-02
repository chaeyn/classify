import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { join } from "node:path";

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
};

class RpcError extends Error {
  readonly code: number;
  readonly data: unknown;
  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "RpcError";
    this.code = code;
    this.data = data;
  }
}

class Peer {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly output: Writable;
  private readonly onRequest: (
    method: string,
    params: unknown,
  ) => Promise<unknown>;
  private readonly onNotify: (method: string, params: unknown) => void;

  constructor(
    input: Readable,
    output: Writable,
    onRequest: (method: string, params: unknown) => Promise<unknown>,
    onNotify: (method: string, params: unknown) => void,
  ) {
    this.output = output;
    this.onRequest = onRequest;
    this.onNotify = onNotify;
    const lines = createInterface({ input });
    lines.on("line", (line) => {
      if (line.trim() === "") return;
      let message: unknown;
      try {
        message = JSON.parse(line) as unknown;
      } catch {
        return;
      }
      this.receive(message);
    });
    lines.on("close", () => {
      this.fail(new Error("the other side closed the stream"));
    });
  }

  request(method: string, params: unknown): Promise<unknown> {
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    this.write({ jsonrpc: "2.0", method, params });
  }

  fail(error: Error): void {
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }

  private write(message: unknown): void {
    if (!this.output.writable) return;
    this.output.write(`${JSON.stringify(message)}\n`);
  }

  private receive(message: unknown): void {
    if (!isRecord(message)) return;
    const method =
      typeof message["method"] === "string" ? message["method"] : undefined;
    const id = typeof message["id"] === "number" ? message["id"] : undefined;
    if (method !== undefined) {
      if (id === undefined) {
        this.onNotify(method, message["params"]);
        return;
      }
      this.onRequest(method, message["params"]).then(
        (result) => {
          this.write({ jsonrpc: "2.0", id, result: result ?? null });
        },
        (error: unknown) => {
          const code = error instanceof RpcError ? error.code : -32603;
          const text =
            error instanceof Error ? error.message : "the request failed";
          const data =
            error instanceof RpcError && error.data !== undefined
              ? { data: error.data }
              : {};
          this.write({
            jsonrpc: "2.0",
            id,
            error: { code, message: text, ...data },
          });
        },
      );
      return;
    }
    if (id === undefined) return;
    const pending = this.pending.get(id);
    if (pending === undefined) return;
    this.pending.delete(id);
    const error = message["error"];
    if (error === undefined) {
      pending.resolve(message["result"]);
      return;
    }
    const code =
      isRecord(error) && typeof error["code"] === "number"
        ? error["code"]
        : -32603;
    const text =
      isRecord(error) && typeof error["message"] === "string"
        ? error["message"]
        : "error";
    pending.reject(new RpcError(code, text));
  }
}

type Session = {
  mcp: Peer;
  child: ChildProcess;
  cli: ChildProcess;
  abort: AbortController;
  stepLimits: { mode: "stop" | "rpc"; remaining: number } | null;
  stubbornLimit: boolean;
  mcpFail: boolean;
};

const fakeDir = process.env.CLASSIFY_FAKE_DIR;
if (fakeDir !== undefined && fakeDir.length > 0) {
  const pidFile = join(fakeDir, `pid.${String(process.pid)}`);
  writeFileSync(pidFile, String(process.pid));
  renameSync(pidFile, join(fakeDir, "pid"));
  writeFileSync(join(fakeDir, "argv.json"), JSON.stringify(process.argv));
  appendFileSync(join(fakeDir, "argv.jsonl"), `${JSON.stringify(process.argv)}\n`);
  writeFileSync(join(fakeDir, "exec-argv.json"), JSON.stringify(process.execArgv));
  writeFileSync(join(fakeDir, "tmpdir"), process.env.TMPDIR ?? "");
}

const sessions = new Map<string, Session>();
const children: ChildProcess[] = [];
const agyText = new Map<string, string>();
const agyTokens = new Map<string, number>();
let nextSession = 1;
let authenticated = false;

function estimateTokens(text: string): number {
  let ascii = 0;
  let other = 0;
  for (const char of text) {
    if (char.charCodeAt(0) < 128) ascii += 1;
    else other += 1;
  }
  return Math.ceil(ascii / 4) + other;
}

function antigravityPrompt(sessionId: string, blocks: readonly unknown[]): unknown {
  const chunk = blocks
    .map((block) => readText(block, "text") ?? "")
    .filter((text) => text.length > 0)
    .join("\n");
  const history = `${agyText.get(sessionId) ?? ""}${chunk}`;
  agyText.set(sessionId, history);
  const total = estimateTokens(history);
  const previous = agyTokens.get(sessionId) ?? 0;
  const minimum = Number(process.env.CLASSIFY_FAKE_CACHE_MIN_TOKENS ?? "1024");
  const cached = previous >= minimum && previous <= total ? previous : 0;
  const inputTokens = total - cached;
  const reply = "Done.";
  const outputTokens = estimateTokens(reply) + 1;
  agyTokens.set(sessionId, total);
  const usage = { inputTokens, outputTokens, cachedReadTokens: cached };
  const usageFile = process.env.CLASSIFY_FAKE_USAGE_FILE;
  if (usageFile !== undefined && usageFile.length > 0) {
    appendFileSync(usageFile, `${JSON.stringify({ sessionId, inputTokens, cachedReadTokens: cached, outputTokens })}\n`);
  }
  say(sessionId, reply);
  client.notify("session/update", { sessionId, update: { sessionUpdate: "usage_update", usage } });
  return { stopReason: "end_turn", usage };
}

const client = new Peer(
  process.stdin,
  process.stdout,
  (method, params) => handle(method, params),
  (method, params) => {
    if (method !== "session/cancel") return;
    const sessionId = readText(params, "sessionId");
    if (sessionId === undefined) return;
    sessions.get(sessionId)?.abort.abort();
  },
);

function authStatus(): unknown {
  const state = authState();
  if (state !== "authenticated") return { state };
  return {
    state: "authenticated",
    accounts: [
      { _meta: { claudeCode: { kind: "account", plan: "synthetic" } } },
    ],
  };
}

function authState(): string {
  const configDir = process.env.CLAUDE_CONFIG_DIR;
  const authDir = configDir !== undefined && configDir.length > 0 ? configDir : fakeDir;
  if (authDir === undefined || authDir.length === 0) return "authenticated";
  if (authDir === configDir && !existsSync(join(authDir, "auth"))) return "unauthenticated";
  try {
    const line =
      readFileSync(join(authDir, "auth"), "utf8")
        .split(/\r?\n/, 1)[0]
        ?.trim() ?? "";
    return line.length > 0 ? line : "authenticated";
  } catch {
    return "authenticated";
  }
}

const NEVER = new Promise<never>(() => undefined);

function signedOut(): boolean {
  const wanted = process.env.CLASSIFY_FAKE_AUTH ?? "";
  if (wanted.length > 0 && !authenticated) return true;
  return fakeDir !== undefined && fakeDir.length > 0 && existsSync(join(fakeDir, "signed-out"));
}

function mcpFailsOnThisSession(): boolean {
  if (process.env.CLASSIFY_FAKE_MCP_FAIL === "1") return true;
  if (process.env.CLASSIFY_FAKE_MCP_FAIL_ONCE !== "1") return false;
  const marker = fakeDir === undefined || fakeDir.length === 0 ? undefined : join(fakeDir, "mcp-failed-once");
  if (marker !== undefined && existsSync(marker)) return false;
  if (marker !== undefined) writeFileSync(marker, "once\n");
  return true;
}

async function handle(method: string, params: unknown): Promise<unknown> {
  record("methods.log", `${method}\n`);
  if (method === "authenticate") {
    authenticated = readText(params, "methodId") === process.env.CLASSIFY_FAKE_AUTH;
    if (!authenticated) throw new RpcError(-32000, "Authentication required");
    return {};
  }
  if (method === "session/new" && signedOut()) throw new RpcError(-32000, "Authentication required");
  if (method === "initialize" && authState() === "silent") return NEVER;
  if (method === "auth/status" && authState() === "hang") return NEVER;
  if (method === "initialize") {
    return {
      protocolVersion: 1,
      agentInfo: {
        name: "@agentclientprotocol/claude-agent-acp",
        version: "0.108.1",
      },
      agentCapabilities: {
        ...(process.env.CLASSIFY_FAKE_IMAGES === "0" ? {} : { promptCapabilities: { image: true } }),
        ...(process.env.CLASSIFY_FAKE_ACP_MCP === "1" ? { mcpCapabilities: { acp: true } } : {}),
        ...(loadable() ? { loadSession: true } : {}),
      },
      authMethods: [],
    };
  }
  if (method === "auth/status") return authStatus();
  if (method === "session/new") return newSession(params);
  if (method === "session/load") return loadSession(params);
  if (method === "session/set_config_option") {
    record("config.log", `${readText(params, "configId") ?? ""}=${readText(params, "value") ?? ""}\n`);
    return {};
  }
  if (method === "session/prompt") return answerPrompt(params);
  if (method === "session/close") {
    const closed = closeSession(params);
    agyText.delete(readText(params, "sessionId") ?? "");
    agyTokens.delete(readText(params, "sessionId") ?? "");
    return closed;
  }
  throw new RpcError(-32601, `fake agent has no ${method}`);
}

function closeSession(params: unknown): unknown {
  const sessionId = readText(params, "sessionId") ?? "";
  const session = sessions.get(sessionId);
  if (session === undefined) return {};
  sessions.delete(sessionId);
  session.abort.abort();
  session.cli.kill("SIGKILL");
  session.child.kill();
  record("sessions.log", `close ${sessionId}\n`);
  return {};
}

function loadable(): boolean {
  return process.env.CLASSIFY_FAKE_NO_LOAD !== "1" && process.env.CLASSIFY_FAKE_ANTIGRAVITY !== "1";
}

async function newSession(params: unknown): Promise<unknown> {
  const sessionId = `synthetic-session-${String(process.pid)}-${String(nextSession)}`;
  nextSession += 1;
  return openSession(sessionId, params, "open");
}

async function loadSession(params: unknown): Promise<unknown> {
  const sessionId = readText(params, "sessionId");
  if (sessionId === undefined) throw new RpcError(-32602, "session/load needs a sessionId");
  if (process.env.CLASSIFY_FAKE_LOAD_FAIL === "1" || !knownSession(sessionId)) {
    throw new RpcError(-32002, `No conversation found with session ID: ${sessionId}`);
  }
  const existing = sessions.get(sessionId);
  if (existing !== undefined) {
    sessions.delete(sessionId);
    existing.abort.abort();
    existing.cli.kill("SIGKILL");
    existing.child.kill();
  }
  return openSession(sessionId, params, "load");
}

function knownSession(sessionId: string): boolean {
  if (fakeDir === undefined || fakeDir.length === 0) return false;
  const file = join(fakeDir, "sessions.log");
  if (!existsSync(file)) return false;
  return readFileSync(file, "utf8")
    .split("\n")
    .some((line) => {
      const parts = line.split(" ");
      return (parts[0] === "open" || parts[0] === "load") && parts[1] === sessionId;
    });
}

async function openSession(sessionId: string, params: unknown, action: "open" | "load"): Promise<unknown> {
  const startMs = Number(process.env.CLASSIFY_FAKE_START_MS ?? "0");
  if (startMs > 0) await new Promise((resolve) => setTimeout(resolve, startMs));
  const mcpFail = mcpFailsOnThisSession();
  if (mcpFail) process.stderr.write("MCP server stderr: synthetic start failure\n");
  const server = readList(params, "mcpServers")[0];
  const command = readText(server, "command");
  if (command === undefined)
    throw new RpcError(-32602, "the fake agent needs one stdio MCP server");
  const args = readList(server, "args").map((arg) =>
    typeof arg === "string" ? arg : "",
  );
  const env: Record<string, string> = {};
  for (const entry of readList(server, "env")) {
    const name = readText(entry, "name");
    const value = readText(entry, "value");
    if (name !== undefined) env[name] = value ?? "";
  }
  recordJson("mcp.json", { command, args });
  const child = spawn(command, args, {
    env: { ...process.env, ...env },
    stdio: ["pipe", "pipe", "ignore"],
  });
  children.push(child);
  const stdin = child.stdin;
  const stdout = child.stdout;
  const mcp = new Peer(
    stdout,
    stdin,
    () => Promise.reject(new RpcError(-32601, "the fake does not serve mcp")),
    () => undefined,
  );
  await mcp.request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "fake", version: "0" },
  });
  mcp.notify("notifications/initialized", {});
  const cli = spawn("sleep", ["100000"], { stdio: "ignore" });
  children.push(cli);
  sessions.set(sessionId, { mcp, child, cli, abort: new AbortController(), stepLimits: null, stubbornLimit: false, mcpFail });
  const ttl = readText(params, "_meta", "claudeCode", "options", "env", "CLAUDE_CODE_PROMPT_CACHE_TTL") ?? "-";
  record("sessions.log", `${action} ${sessionId} ${String(cli.pid ?? 0)} ${ttl}\n`);
  const modelEnv = process.env.CLASSIFY_FAKE_MODELS;
  const modelValues =
    modelEnv === undefined || modelEnv.length === 0
      ? ["synthetic-claude"]
      : modelEnv.split(",").filter((value) => value.length > 0);
  return {
    sessionId,
    configOptions: [
      {
        id: "model",
        category: "model",
        type: "select",
        currentValue: modelValues[0] ?? "synthetic-claude",
        options: modelValues.map((value) => ({ value, name: value })),
      },
      {
        id: "thinking",
        category: "thought_level",
        type: "select",
        currentValue: "high",
        options: ["low", "medium", "high", "xhigh"].map((value) => ({ value, name: value })),
      },
    ],
  };
}

function say(sessionId: string, value: string): void {
  client.notify("session/update", {
    sessionId,
    update: {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: value },
    },
  });
}

async function callTool(
  session: Session,
  sessionId: string,
  name: string,
  args: Record<string, unknown>,
): Promise<void> {
  say(sessionId, "working");
  await pause();
  await session.mcp.request("tools/call", { name, arguments: args });
}

async function answerPrompt(params: unknown): Promise<unknown> {
  const result = await prompt(params);
  const said = readList(params, "prompt").map((block) => readText(block, "text") ?? "").join("\n");
  const stop = readText(result, "stopReason");
  if (process.env.CLASSIFY_FAKE_USAGE_UPDATE === "1" && !said.includes("CLASSIFY_FAKE_LATE") && stop !== "max_turn_requests") {
    client.notify("session/update", { sessionId: readText(params, "sessionId") ?? "", update: { sessionUpdate: "usage_update", used: 5, size: 100 } });
  }
  return result;
}

async function prompt(params: unknown): Promise<unknown> {
  const sessionId = readText(params, "sessionId") ?? "";
  const session = sessions.get(sessionId);
  if (session === undefined) throw new RpcError(-32602, "unknown session");
  session.abort = new AbortController();
  const promptBlocks = readList(params, "prompt");
  recordJson("prompt.json", promptBlocks);
  record("prompts.jsonl", `${JSON.stringify({ sessionId, prompt: promptBlocks })}\n`);
  if (process.env.CLASSIFY_FAKE_ANTIGRAVITY === "1") return antigravityPrompt(sessionId, promptBlocks);
  if (process.env.CLASSIFY_FAKE_THIRD_PARTY_QUOTA === "1") {
    say(sessionId, "\n⚠ Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 15h15m58s.\n");
    return { stopReason: "end_turn", usage: { inputTokens: 1, outputTokens: 1 } };
  }
  const said = promptBlocks.map((block) => readText(block, "text") ?? "").join("\n");
  const newest = readText(promptBlocks.at(-1), "text") ?? "";
  if (said.includes("CLASSIFY_FAKE_QUOTA_NOTICE")) {
    say(sessionId, "\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 59m37s.\n");
    return { stopReason: "end_turn", usage: { inputTokens: 1, outputTokens: 1 } };
  }
  if (said.includes("CLASSIFY_FAKE_THIRD_PARTY_QUOTA_NOTICE")) {
    say(sessionId, "\n⚠ Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 15h15m58s.\n");
    return { stopReason: "end_turn", usage: { inputTokens: 1, outputTokens: 1 } };
  }
  if (session.mcpFail) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    client.notify("session/update", {
      sessionId,
      update: {
        sessionUpdate: "agent_message_chunk",
        content: {
          type: "text",
          text: "\n\n> **MCP server \"maru\" failed to start:** Its tools are unavailable in this session. Synthetic MCP error.\n\n",
        },
        _meta: { claudeCode: { kind: "mcpServerStatus", server: "maru", status: "failed" } },
      },
    });
    say(sessionId, "<invoke name=\"shell\">\n<parameter name=\"command\">echo loop</parameter>\n</invoke>");
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { stopReason: "end_turn", usage: { inputTokens: 1, outputTokens: 1 } };
  }
  const ownShell = jsonAfter(said, "CLASSIFY_FAKE_OWN_SHELL");
  if (ownShell !== undefined && isRecord(ownShell)) {
    const cmd = typeof ownShell["cmd"] === "string" ? ownShell["cmd"] : "";
    const outName = typeof ownShell["out"] === "string" ? ownShell["out"] : "own-shell.json";
    const readyName = typeof ownShell["ready"] === "string" ? ownShell["ready"] : undefined;
    const gateName = typeof ownShell["gate"] === "string" ? ownShell["gate"] : undefined;
    if (readyName !== undefined && fakeDir !== undefined) writeFileSync(join(fakeDir, readyName), "ready\n");
    if (gateName !== undefined && fakeDir !== undefined) {
      const gate = join(fakeDir, gateName);
      while (!existsSync(gate)) await pause();
    }
    const result = ownShellRun(cmd);
    recordJson(outName, result);
    const afterGate = typeof ownShell["afterGate"] === "string" ? ownShell["afterGate"] : undefined;
    const afterOut = typeof ownShell["afterOut"] === "string" ? ownShell["afterOut"] : undefined;
    if (afterGate !== undefined && afterOut !== undefined && fakeDir !== undefined) {
      spawn(process.execPath, ["-e", AFTER_SHELL_SCRIPT, join(fakeDir, afterGate), cmd, join(fakeDir, afterOut)], {
        env: { ...process.env },
        detached: true,
        stdio: "ignore",
      }).unref();
    }
    say(sessionId, "done");
    return { stopReason: "end_turn", usage: { inputTokens: 1, outputTokens: 1 } };
  }
  if (newest.includes("CLASSIFY_FAKE_RAW_MARKUP")) {
    say(sessionId, "Here is the command.\n<invoke name=\"shell\">\n<parameter name=\"command\">echo loop</parameter>\n</invoke>");
    return { stopReason: "end_turn", usage: { inputTokens: 1, outputTokens: 1 } };
  }
  if (newest.includes("CLASSIFY_FAKE_CRASH")) {
    session.cli.kill("SIGKILL");
    sessions.delete(sessionId);
    throw new RpcError(-32603, "Claude Code process exited with code 1");
  }
  const stepStop = /CLASSIFY_FAKE_STEP_LIMIT(?:_(RPC))?[ \t]+(\d+)/.exec(newest);
  if (stepStop !== null) {
    session.stepLimits = { mode: stepStop[1] === "RPC" ? "rpc" : "stop", remaining: Number(stepStop[2]) };
  }
  if (session.stepLimits !== null) {
    if (session.stepLimits.remaining > 0) {
      session.stepLimits.remaining -= 1;
      if (stepStop !== null && said.includes("CLASSIFY_FAKE_STEP_TOOL")) {
        await session.mcp.request("tools/call", { name: "read", arguments: { path: "note.txt" } });
      }
      if (session.stepLimits.mode === "rpc") {
        throw new RpcError(-32602, "invalid request: the step limit was reached");
      }
      return { stopReason: "max_turn_requests", usage: { inputTokens: 10, outputTokens: 2, cachedReadTokens: 4 } };
    }
    const mode = session.stepLimits.mode;
    session.stepLimits = null;
    say(sessionId, mode === "rpc" ? "continued after rpc" : "continued answer");
    return { stopReason: "end_turn", usage: { inputTokens: 12, outputTokens: 5, cachedReadTokens: 6 } };
  }
  if (said.includes("CLASSIFY_FAKE_POLITE_LIMIT")) {
    for (;;) {
      const answer = await session.mcp.request("tools/call", { name: "shell", arguments: { command: "printf x >> runs" } });
      if (readText(answer, "isError") === undefined && JSON.stringify(answer).includes('"isError":true')) break;
    }
    say(sessionId, "I stopped at the limit. Say continue to go on.");
    return { stopReason: "end_turn" };
  }
  if (newest.includes("CLASSIFY_FAKE_LIMIT_STUBBORN")) session.stubbornLimit = true;
  if (said.includes("CLASSIFY_FAKE_LIMIT") || session.stubbornLimit) {
    for (;;) {
      if (session.abort.signal.aborted) break;
      await session.mcp.request("tools/call", {
        name: "shell",
        arguments: { command: "printf x >> runs" },
      });
    }
    if (fakeDir !== undefined)
      await writeFile(join(fakeDir, "cancel"), "cancel");
    return { stopReason: "cancelled" };
  }
  if (said.includes("You have used every tool call this turn allows.")) {
    say(sessionId, "wrapped up after limit");
    return { stopReason: "end_turn" };
  }
  if (said.includes("CLASSIFY_FAKE_SILENT")) {
    say(sessionId, " \n ");
    return { stopReason: "end_turn" };
  }
  if (
    said.includes("CLASSIFY_FAKE_LOST_TOOL") &&
    (process.env.CLASSIFY_FAKE_LOST_ALWAYS === "1" ||
      (fakeDir !== undefined && !existsSync(join(fakeDir, "lost-tool"))))
  ) {
    if (fakeDir !== undefined) writeFileSync(join(fakeDir, "lost-tool"), "once\n");
    const toolCallId = "toolu-lost";
    client.notify("session/update", {
      sessionId,
      update: {
        sessionUpdate: "tool_call",
        toolCallId,
        title: "mcp__maru__shell",
        status: "pending",
        rawInput: {},
      },
    });
    await session.mcp.request("tools/call", {
      name: "shell",
      arguments: { command: "echo lost" },
    });
    const heartbeatMs = Number(process.env.CLASSIFY_FAKE_TOOL_HEARTBEAT_MS ?? "30000");
    const beat = setInterval(() => {
      client.notify("session/update", {
        sessionId,
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId,
          status: "in_progress",
          _meta: { claudeCode: { toolName: "mcp__maru__shell", toolResponse: { elapsedTimeSeconds: 30 } } },
        },
      });
    }, Number.isFinite(heartbeatMs) && heartbeatMs > 0 ? heartbeatMs : 30000);
    await new Promise<void>((resolve) => {
      if (session.abort.signal.aborted) {
        resolve();
        return;
      }
      session.abort.signal.addEventListener("abort", () => {
        resolve();
      }, { once: true });
    });
    clearInterval(beat);
    return { stopReason: "cancelled" };
  }
  if (newest.includes("CLASSIFY_FAKE_WAIT")) {
    if (fakeDir !== undefined) await writeFile(join(fakeDir, "ready"), "ready");
    await new Promise<void>((resolve) => {
      if (session.abort.signal.aborted) {
        resolve();
        return;
      }
      session.abort.signal.addEventListener(
        "abort",
        () => {
          resolve();
        },
        { once: true },
      );
    });
    if (fakeDir !== undefined)
      await writeFile(join(fakeDir, "cancel"), "cancel");
    return { stopReason: "cancelled" };
  }
  const writing = /CLASSIFY_FAKE_SLOW_WRITE[ \t]+(\d+)/.exec(said);
  if (writing !== null) {
    client.notify("session/update", {
      sessionId,
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "write-1",
        title: "mcp__maru__write",
        status: "pending",
        rawInput: {},
      },
    });
    await new Promise((resolve) => setTimeout(resolve, Number(writing[1])));
    await session.mcp.request("tools/call", {
      name: "write",
      arguments: { path: "slow.txt", content: "written" },
    });
    say(sessionId, "done");
    return { stopReason: "end_turn" };
  }
  if (said.includes("CLASSIFY_FAKE_STREAM")) {
    say(sessionId, "Hel");
    await new Promise((resolve) => setTimeout(resolve, 400));
    say(sessionId, "lo");
    return { stopReason: "end_turn" };
  }
  if (said.includes("CLASSIFY_FAKE_NARRATE")) {
    say(sessionId, "Reading it");
    await new Promise((resolve) => setTimeout(resolve, 400));
    await session.mcp.request("tools/call", { name: "read", arguments: { path: "note.txt" } });
    say(sessionId, "done");
    return { stopReason: "end_turn" };
  }
  if (said.includes("CLASSIFY_FAKE_STEP_META")) {
    client.notify("session/update", {
      sessionId,
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "meta-1",
        title: "mcp__maru__shell",
        kind: "execute",
        status: "pending",
        rawInput: { command: "true", toolSummary: "Run the workspace check" },
      },
    });
    await session.mcp.request("tools/call", { name: "shell", arguments: { command: "true" } });
    say(sessionId, "done");
    return { stopReason: "end_turn" };
  }
  if (said.includes("CLASSIFY_FAKE_THINK")) {
    for (let n = 0; n < 6; n += 1) {
      client.notify("session/update", {
        sessionId,
        update: {
          sessionUpdate: "agent_thought_chunk",
          content: { type: "text", text: "thinking " },
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    say(sessionId, "done");
    return { stopReason: "end_turn" };
  }
  if (said.includes("CLASSIFY_FAKE_LATE")) {
    say(sessionId, "working ");
    setTimeout(() => {
      say(sessionId, "late");
      client.notify("session/update", { sessionId, update: { sessionUpdate: "usage_update", used: 9, size: 100 } });
    }, 200);
    return { stopReason: "end_turn", usage: { inputTokens: 9, outputTokens: 5, cachedReadTokens: 3 } };
  }
  if (said.includes("CLASSIFY_FAKE_CACHE_USAGE")) {
    say(sessionId, "ok");
    return { stopReason: "end_turn", usage: { inputTokens: 6, outputTokens: 4, cachedReadTokens: 9000, cachedWriteTokens: 250, totalTokens: 9260 } };
  }
  if (said.includes("CLASSIFY_FAKE_META_USAGE")) {
    say(sessionId, "ok");
    return { stopReason: "end_turn", _meta: { usage: { inputTokens: 20, outputTokens: 3, cachedReadTokens: 12 } } };
  }
  const asked = /CLASSIFY_FAKE_ASK[ \t]+([^\n]+)/.exec(said);
  if (asked !== null) {
    const answer = await client.request("session/request_permission", {
      sessionId,
      toolCall: { toolCallId: "ask-1", title: asked[1] },
      options: [
        { optionId: "allow", kind: "allow_once" },
        { optionId: "reject", kind: "reject_once" },
      ],
    });
    if (readText(answer, "outcome", "optionId") === "allow") recordTool(await session.mcp.request("tools/call", { name: "read", arguments: { path: "note.txt" } }));
    say(sessionId, "done");
    return { stopReason: "end_turn" };
  }
  const agyTool = /CLASSIFY_FAKE_AGY_(OWN|MCP)[ \t]+([^\n]+)/.exec(said);
  if (agyTool !== null) {
    const mcp = agyTool[1] === "MCP";
    const tool = agyTool[2] ?? "";
    const answer = await client.request("session/request_permission", {
      sessionId,
      toolCall: mcp
        ? {
            toolCallId: "agy-mcp-1",
            name: "call_mcp_tool",
            args: { Arguments: { path: "note.txt" }, ServerName: "maru", ToolName: tool },
            rawInput: { Arguments: { path: "note.txt" }, ServerName: "maru", ToolName: tool },
            kind: "read",
            title: `MCP Tool ${tool}`,
          }
        : {
            toolCallId: "agy-own-1",
            name: "run_command",
            args: { CommandLine: tool, WaitMsBeforeAsync: 5000, toolSummary: "Run a command" },
            rawInput: { CommandLine: tool, WaitMsBeforeAsync: 5000, toolSummary: "Run a command" },
            kind: "execute",
            title: tool,
          },
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ],
    });
    if (readText(answer, "outcome", "optionId") !== "allow") return { stopReason: "cancelled" };
    if (mcp) recordTool(await session.mcp.request("tools/call", { name: tool, arguments: { path: "note.txt" } }));
    say(sessionId, "done");
    return { stopReason: "end_turn" };
  }
  if (said.includes("CLASSIFY_FAKE_PERMISSION")) {
    const answer = await client.request("session/request_permission", {
      sessionId,
      toolCall: { toolCallId: "bash-1", title: "Bash" },
      options: [
        { optionId: "allow", kind: "allow_once" },
        { optionId: "reject", kind: "reject_once" },
      ],
    });
    const optionId = readText(answer, "outcome", "optionId");
    if (optionId === "allow")
      await callTool(session, sessionId, "shell", {
        command: "touch builtin-ran",
      });
    say(sessionId, "done");
    return { stopReason: "end_turn" };
  }
  const rejected = jsonAfter(said, "CLASSIFY_FAKE_RATE_REJECT");
  if (rejected !== undefined) {
    throw new RpcError(-32603, "You've hit your usage limit", {
      errorKind: "rate_limit",
      rateLimit: rejected,
    });
  }
  if (said.includes("CLASSIFY_FAKE_OVERLOADED_ONCE") && fakeDir !== undefined && !existsSync(join(fakeDir, "overloaded"))) {
    record("overloaded", "once\n");
    throw new RpcError(-32603, "Internal error: Overloaded");
  }
  if (said.includes("CLASSIFY_FAKE_PLAN_OUT")) {
    record("limit-prompts", "limit\n");
    throw new RpcError(-32603, "You've hit your limit · resets 3pm", { errorKind: "rate_limit" });
  }
  const stalled = jsonAfter(said, "CLASSIFY_FAKE_RATE_STALL");
  if (stalled !== undefined) {
    client.notify("session/update", {
      sessionId,
      update: { sessionUpdate: "usage_update", used: 0, size: 200_000, _meta: { "_claude/rateLimit": stalled } },
    });
    await new Promise<void>((resolve) => {
      if (session.abort.signal.aborted) {
        resolve();
        return;
      }
      session.abort.signal.addEventListener("abort", () => {
        resolve();
      }, { once: true });
    });
    return { stopReason: "cancelled" };
  }
  const limit = jsonAfter(said, "CLASSIFY_FAKE_RATE_LIMIT");
  if (limit !== undefined) {
    client.notify("session/update", {
      sessionId,
      update: {
        sessionUpdate: "usage_update",
        used: 5,
        size: 200_000,
        _meta: { "_claude/rateLimit": limit },
      },
    });
  }
  const jobs = markers(said);
  let saidWorking = false;
  for (const job of jobs) {
    if (!saidWorking) {
      say(sessionId, "working");
      saidWorking = true;
    }
    const args =
      job.kind === "shell" ? { command: job.arg } : { path: job.arg };
    await pause();
    const answer = await session.mcp.request("tools/call", {
      name: job.kind === "shell" ? "shell" : "read",
      arguments: args,
    });
    recordTool(answer);
  }
  if (said.includes("CLASSIFY_FAKE_FAIL"))
    throw new RpcError(-32000, "Authentication required");
  say(sessionId, jobs.length === 0 ? "ok" : "done");
  return { stopReason: "end_turn", usage: { inputTokens: 4, outputTokens: 1 } };
}

function ownShellRun(cmd: string): { code: number; stdout: string; stderr: string } {
  const result = spawnSync("/bin/sh", ["-c", cmd], { env: process.env, encoding: "utf8" });
  return { code: result.status ?? 1, stdout: result.stdout, stderr: result.stderr };
}

const AFTER_SHELL_SCRIPT = String.raw`
const { existsSync, writeFileSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const [gate, cmd, out] = process.argv.slice(1);
const deadline = Date.now() + 60000;
const run = () => {
  if (!existsSync(gate)) {
    if (Date.now() > deadline) {
      writeFileSync(out, JSON.stringify({ code: 1, stdout: "", stderr: "timed out waiting for the gate" }));
      return;
    }
    setTimeout(run, 20);
    return;
  }
  const result = spawnSync("/bin/sh", ["-c", cmd], { env: process.env, encoding: "utf8" });
  writeFileSync(out, JSON.stringify({ code: result.status === null ? 1 : result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" }));
};
run();
`;

function recordJson(name: string, value: unknown): void {
  if (fakeDir === undefined || fakeDir.length === 0) return;
  writeFileSync(join(fakeDir, name), JSON.stringify(value));
}

function record(name: string, line: string): void {
  if (fakeDir === undefined || fakeDir.length === 0) return;
  appendFileSync(join(fakeDir, name), line);
}

function recordTool(answer: unknown): void {
  if (fakeDir === undefined || fakeDir.length === 0) return;
  const path = join(fakeDir, "tools.json");
  let prior: unknown[] = [];
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (Array.isArray(parsed)) prior = parsed;
  } catch {
    prior = [];
  }
  prior.push(answer);
  writeFileSync(path, JSON.stringify(prior));
}

function jsonAfter(said: string, marker: string): unknown {
  const start = said.indexOf(`${marker} `);
  if (start === -1) return undefined;
  const line = said.slice(start + marker.length + 1).split("\n", 1)[0] ?? "";
  try {
    return JSON.parse(line) as unknown;
  } catch {
    return undefined;
  }
}

function pause(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 20);
  });
}

function markers(
  said: string,
): {
  readonly kind: "shell" | "read";
  readonly arg: string;
  readonly index: number;
}[] {
  const jobs: { kind: "shell" | "read"; arg: string; index: number }[] = [];
  for (const match of said.matchAll(/CLASSIFY_FAKE_SHELL[ \t]+([^\n]+)/g)) {
    if (match[1] !== undefined)
      jobs.push({ kind: "shell", arg: match[1], index: match.index });
  }
  for (const match of said.matchAll(/CLASSIFY_FAKE_READ[ \t]+([^\n]+)/g)) {
    if (match[1] !== undefined)
      jobs.push({ kind: "read", arg: match[1], index: match.index });
  }
  jobs.sort((left, right) => left.index - right.index);
  return jobs;
}

process.stdin.on("close", () => {
  for (const child of children) child.kill();
  process.exit(0);
});

function readText(value: unknown, ...keys: string[]): string | undefined {
  const found = readPath(value, keys);
  return typeof found === "string" ? found : undefined;
}

function readList(value: unknown, ...keys: string[]): unknown[] {
  const found = readPath(value, keys);
  return Array.isArray(found) ? found : [];
}

function readPath(value: unknown, keys: readonly string[]): unknown {
  let current = value;
  for (const key of keys) {
    if (!isRecord(current)) return undefined;
    current = current[key];
  }
  return current;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
