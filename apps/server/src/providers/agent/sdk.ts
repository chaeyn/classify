import { chmod, mkdtemp, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSdk, sdkConfigDir, sdkRunEnv, type SdkApi, type SdkContentBlock, type SdkQuery, type SdkUserInput } from "../../engines/claude-sdk.js";
import { costDelta } from "../../accounts/spend.js";
import { outcomeOf, scrubSecrets, type SdkMessage, type SdkUsage } from "../../engines/claude-sdk-events.js";
import { CLAUDE_ENGINE, CLAUDE_SESSION_OPTIONS } from "../../engines/claude.js";
import { STEP_LIMIT_NOTE } from "../../loop/step-limit.js";
import { MODEL_TOOLS } from "../../tools/catalog.js";
import { Cancelled, endedByBot, type AgentAccount, type AgentToolCall, type AgentToolResult, type CacheTtl, type ContentBlock, type ModelEvent, type ModelRequest, type ProviderCallOptions, type Stop } from "../types.js";
import { API_STATUS } from "./api-status.js";
import { AgentError, STEP_LIMIT_FAILURE } from "./error.js";
import { field, Peer, RpcError, text } from "./jsonrpc.js";
import { agentLog, closeServer, listen, scriptPath } from "./pool.js";
import { promptBlocks } from "./prompt.js";
import { claimSession, freshPlan, planSessionId, sdkTurn, settledWithin, settleSession, type SessionPlan, type TurnEnd } from "./sdk-sessions.js";

const SOCKET_MODE = 0o600;
const DIR_MODE = 0o700;
const CALLS_AFTER_LIMIT = 2;
const MISSING_SESSION = "No conversation found with session ID";
const INTERRUPT_WAIT_MS = 2_000;

type SdkChatRuntime = { readonly sdk?: SdkApi; readonly env?: NodeJS.ProcessEnv };

export type SdkTurnAccount = AgentAccount & { readonly sdk: { readonly apiKey: string; readonly baseUrl?: string; readonly bearer?: true } };

export function isSdkAccount(account: AgentAccount): account is SdkTurnAccount {
  return account.sdk !== undefined;
}

function sdkTurnEnv(account: SdkTurnAccount, base: NodeJS.ProcessEnv, ttl: CacheTtl = "5m"): Record<string, string> {
  const config = sdkConfigDir(account.id);
  const extra: Record<string, string> = { ...CLAUDE_ENGINE.env, CLAUDE_CODE_PROMPT_CACHE_TTL: ttl, ...(config === null ? {} : { CLAUDE_CONFIG_DIR: config }) };
  if (account.sdk.baseUrl !== undefined) extra["ANTHROPIC_BASE_URL"] = account.sdk.baseUrl.replace(/\/v1\/?$/, "");
  const env = sdkRunEnv(base, account.sdk, extra);
  if (account.sdk.baseUrl === undefined) delete env["ANTHROPIC_BASE_URL"];
  return env;
}

export async function* streamSdk(
  request: ModelRequest,
  account: SdkTurnAccount,
  callOptions: ProviderCallOptions | undefined,
  runtime: SdkChatRuntime = {},
): AsyncGenerator<ModelEvent> {
  const secrets = [account.sdk.apiKey];
  const signal = request.signal;
  const aborted = (): boolean => signal?.aborted === true;
  if (aborted()) throw new Cancelled();
  const sdk = runtime.sdk ?? (await loadSdk().catch((error: unknown) => {
    throw new AgentError(error instanceof Error ? error.message : "the Claude Agent SDK did not load", null, null, undefined, "claude");
  }));
  const queue: ModelEvent[] = [];
  let wake: (() => void) | undefined;
  const done = { finished: false };
  let failure: unknown;
  const poke = (): void => {
    const resolve = wake;
    wake = undefined;
    if (resolve !== undefined) resolve();
  };
  const dir = await mkdtemp(join(tmpdir(), "maru-sdk-"));
  await chmod(dir, DIR_MODE);
  const socket = join(dir, "mcp.sock");
  const state = { pending: "", limited: false, callsAfterLimit: 0, query: undefined as SdkQuery | undefined };
  const open = new Set<Socket>();
  const bridge = createServer((connection) => {
    open.add(connection);
    connection.on("error", () => {
      connection.destroy();
    });
    const peer = new Peer(connection, connection, {
      request: (method, params) =>
        mcpRequest(method, params, {
          run: callOptions?.runTool,
          take: () => {
            const narration = state.pending;
            state.pending = "";
            if (narration.length > 0) queue.push({ type: "text_taken" });
            poke();
            return narration;
          },
          active: () => {
            queue.push({ type: "activity" });
            poke();
          },
          limit: state,
          stop: () => {
            void state.query?.interrupt().catch(() => undefined);
          },
        }),
    });
    connection.on("close", () => {
      open.delete(connection);
      peer.fail(new Error("the mcp socket closed"));
    });
  });
  await listen(bridge, socket);
  await chmod(socket, SOCKET_MODE);
  const cwd = callOptions?.cwd ?? tmpdir();
  const conversation = callOptions?.conversation;
  const turn = conversation === undefined ? null : sdkTurn(conversation, account.id, cwd, request);
  let plan = turn === null ? null : await claimSession(turn, Date.now());
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const start = (current: SessionPlan | null): SdkQuery => {
    if (conversation !== undefined && current !== null) {
      agentLog("info", "claude sdk session", {
        conversation: conversation.id,
        bot: conversation.bot,
        session: planSessionId(current),
        ...(current.kind === "resume" ? { resumeFrom: current.from } : { fresh: current.reason }),
      });
    }
    return sdk.query({
      prompt: promptInput(request, released, current?.kind === "resume" ? current.from : 0),
      options: {
        cwd,
        env: sdkTurnEnv(account, runtime.env ?? process.env, request.cacheTtl),
        ...(request.model.length === 0 ? {} : { model: request.model }),
        permissionMode: "default",
        mcpServers: {
          [CLAUDE_ENGINE.mcpServerName]: { type: "stdio", command: process.execPath, args: [scriptPath("mcp-stdio")], env: { MARU_MCP_SOCKET: socket } },
        },
        tools: CLAUDE_SESSION_OPTIONS.tools,
        allowedTools: CLAUDE_SESSION_OPTIONS.allowedTools,
        settingSources: CLAUDE_SESSION_OPTIONS.settingSources,
        strictMcpConfig: CLAUDE_SESSION_OPTIONS.strictMcpConfig,
        ...sessionOptions(current),
        includePartialMessages: false,
        ...(request.system === undefined || request.system.length === 0 ? {} : { systemPrompt: request.system }),
      },
    });
  };
  state.query = start(plan);
  let interrupted: Promise<void> = Promise.resolve();
  const onAbort = (): void => {
    interrupted = state.query?.interrupt().then(
      () => undefined,
      () => undefined,
    ) ?? Promise.resolve();
    release();
    if (!endedByBot(signal)) state.query?.close();
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  if (aborted()) onAbort();
  const run = { answered: false, apiFailed: false, compacted: false, cost: plan?.kind === "resume" ? plan.session.cost : 0 };
  const spent = (usage: SdkUsage): number => {
    run.cost = usage.costUsd;
    return costDelta(plan?.kind === "resume" ? plan.session.cost : null, usage.costUsd);
  };
  const task = (async (): Promise<void> => {
    try {
      for (;;) {
        const query = state.query;
        if (query === undefined) break;
        let missing = false;
        for await (const message of query) {
          if (plan?.kind === "resume" && isMissingSession(message)) {
            missing = true;
            query.close();
            break;
          }
          if (message.type === "system" && field(message, "subtype") === "compact_boundary") run.compacted = true;
          const handled = handle(message, state, queue, secrets, spent);
          if (handled !== null) {
            if (handled.kind === "error") {
              failure = handled.error;
              run.apiFailed = handled.api;
            } else {
              run.answered = true;
              queue.push(handled.done);
            }
            query.close();
          }
          poke();
        }
        if (!missing || aborted()) break;
        plan = freshPlan("session file missing");
        state.query = start(plan);
      }
    } catch (error) {
      failure = new AgentError(scrubSecrets(error instanceof Error ? error.message : "the Claude Agent SDK stopped", secrets), null, null, undefined, "claude");
    } finally {
      done.finished = true;
      poke();
    }
  })();
  try {
    for (;;) {
      if (queue.length === 0) {
        if (done.finished) break;
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        continue;
      }
      const event = queue.shift();
      if (event !== undefined) yield event;
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    release();
    if (endedByBot(signal)) await settledWithin(interrupted, INTERRUPT_WAIT_MS);
    state.query.close();
    await task;
    if (turn !== null && plan !== null) await settleSession(turn, plan, turnEnd(run, signal), run.cost, Date.now());
    for (const connection of open) connection.destroy();
    await closeServer(bridge);
    await rm(dir, { recursive: true, force: true });
  }
  if (aborted()) return;
  if (failure instanceof Error) throw failure;
}

type Handled = { readonly kind: "done"; readonly done: ModelEvent } | { readonly kind: "error"; readonly error: Error; readonly api: boolean };

function turnEnd(run: { readonly answered: boolean; readonly apiFailed: boolean; readonly compacted: boolean }, signal: AbortSignal | undefined): TurnEnd {
  if (run.compacted) return "broken";
  if (endedByBot(signal)) return "answered";
  if (signal?.aborted === true) return "broken";
  if (run.answered) return "answered";
  return run.apiFailed ? "failed" : "broken";
}

function handle(
  message: SdkMessage,
  state: { pending: string; limited: boolean },
  queue: ModelEvent[],
  secrets: readonly string[],
  spent: (usage: SdkUsage) => number,
): Handled | null {
  if (message.type === "assistant" && field(message, "parent_tool_use_id") == null) {
    const content = field(message, "message", "content");
    for (const block of Array.isArray(content) ? (content as unknown[]) : []) {
      const piece = field(block, "type") === "text" ? text(field(block, "text")) : undefined;
      if (piece === undefined || piece.length === 0) continue;
      const clean = scrubSecrets(piece, secrets);
      state.pending += clean;
      queue.push({ type: "text", text: clean });
    }
    return null;
  }
  const outcome = outcomeOf(message, secrets);
  if (outcome === null) return null;
  const costUsd = spent(outcome.usage);
  const { cacheRead, cacheWrite, output } = outcome.usage;
  const input = outcome.usage.input + cacheRead + cacheWrite;
  if (input + output > 0 || costUsd > 0) queue.push({ type: "usage", input, output, cacheRead, cacheWrite, costUsd });
  if (outcome.kind === "done") {
    return { kind: "done", done: { type: "done", stop: stopOf(message), rawStop: "end_turn", refusal: "", output: [], error: undefined } };
  }
  if (outcome.kind === "interrupted") {
    return { kind: "error", error: state.limited ? new AgentError(STEP_LIMIT_FAILURE, null, null) : new Cancelled(), api: false };
  }
  const status = field(message, "api_error_status");
  return {
    kind: "error",
    error: new AgentError(outcome.error, null, null, typeof status === "number" ? { [API_STATUS]: status } : undefined, "claude"),
    api: typeof status === "number",
  };
}

function stopOf(message: SdkMessage): Stop {
  const reason = field(message, "stop_reason");
  if (reason === "refusal") return "refusal";
  if (reason === "max_tokens") return "max_tokens";
  return "end";
}

function sessionOptions(plan: SessionPlan | null): { readonly persistSession: boolean; readonly resume?: string; readonly sessionId?: string } {
  if (plan === null) return { persistSession: CLAUDE_SESSION_OPTIONS.persistSession };
  if (plan.kind === "resume") return { persistSession: true, resume: plan.session.id };
  return { persistSession: true, sessionId: plan.id };
}

function isMissingSession(message: SdkMessage): boolean {
  if (message.type !== "result") return false;
  const errors = field(message, "errors");
  return Array.isArray(errors) && errors.some((error) => typeof error === "string" && error.startsWith(MISSING_SESSION));
}

function promptInput(request: ModelRequest, hold: Promise<void>, from: number): string | AsyncIterable<SdkUserInput> {
  const { system: _system, ...bare } = request;
  void _system;
  const blocks = promptBlocks(bare, true, from);
  if (!blocks.some((block) => block.type === "image")) {
    return blocks.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n\n");
  }
  const content: SdkContentBlock[] = blocks.map((block) =>
    block.type === "text"
      ? { type: "text" as const, text: block.text }
      : { type: "image" as const, source: { type: "base64", media_type: block.mimeType, data: block.data } },
  );
  return (async function* (): AsyncGenerator<SdkUserInput> {
    yield { type: "user", message: { role: "user", content }, parent_tool_use_id: null };
    await hold;
  })();
}

type McpWork = {
  readonly run: ((call: AgentToolCall) => Promise<AgentToolResult>) | undefined;
  readonly take: () => string;
  readonly active: () => void;
  readonly limit: { limited: boolean; callsAfterLimit: number };
  readonly stop: () => void;
};

function mcpRequest(method: string, params: unknown, work: McpWork): Promise<unknown> {
  if (method === "initialize") {
    return Promise.resolve({
      protocolVersion: text(field(params, "protocolVersion")) ?? "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "maru", version: "0.0.0" },
    });
  }
  if (method === "tools/list") {
    return Promise.resolve({ tools: MODEL_TOOLS.map((tool) => ({ name: tool.name, description: tool.description, inputSchema: tool.parameters })) });
  }
  if (method === "ping") return Promise.resolve({});
  if (method === "tools/call") return callTool(params, work);
  return Promise.reject(new RpcError(-32601, `no handler for ${method}`));
}

async function callTool(params: unknown, work: McpWork): Promise<unknown> {
  const name = text(field(params, "name")) ?? "";
  const narration = work.take();
  if (work.limit.limited) {
    work.limit.callsAfterLimit += 1;
    if (work.limit.callsAfterLimit > CALLS_AFTER_LIMIT) work.stop();
    return content(STEP_LIMIT_NOTE, true);
  }
  work.active();
  if (work.run === undefined) return content("tools are not available", true);
  try {
    const result = await work.run({ name, arguments: field(params, "arguments") ?? {}, callId: text(field(params, "callId")) ?? "", narration });
    if (result.isError && result.text === STEP_LIMIT_NOTE) work.limit.limited = true;
    return content(result.text, result.isError, result.content);
  } catch (error) {
    return content(error instanceof Error && error.message.length > 0 ? error.message : "the tool failed", true);
  }
}

function content(body: string, isError: boolean, extra: readonly ContentBlock[] = []): { readonly content: readonly ContentBlock[]; readonly isError: boolean } {
  return { content: [{ type: "text", text: body }, ...extra], isError };
}
