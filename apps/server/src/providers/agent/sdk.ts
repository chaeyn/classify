import { chmod, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { DIRECTORY_MODE } from "../../daemon/paths.js";
import { now, scheduleTimer } from "../../clock.js";
import { loadSdk, sdkConfigDir, sdkEffort, sdkRunEnv, type SdkApi, type SdkContentBlock, type SdkMcpServer, type SdkMcpToolResult, type SdkOptions, type SdkQuery, type SdkUserInput, type SdkWarmQuery } from "../../engines/claude-sdk.js";
import { costDelta } from "../../accounts/spend.js";
import { modelOf, outcomeOf, scrubSecrets, type SdkMessage, type SdkUsage } from "../../engines/claude-sdk-events.js";
import { CLAUDE_ENGINE, CLAUDE_SESSION_OPTIONS } from "../../engines/claude.js";
import { STEP_LIMIT_NOTE } from "../../loop/step-limit.js";
import { MODEL_TOOLS } from "../../tools/catalog.js";
import { CACHE_TTL_MS, Cancelled, endedByBot, type AgentAccount, type CacheTtl, type ContentBlock, type ModelEvent, type ModelRequest, type ProviderCallOptions, type Stop } from "../types.js";
import { API_STATUS } from "./api-status.js";
import { AgentError, STEP_LIMIT_FAILURE } from "./error.js";
import { field, text } from "./jsonrpc.js";
import { MAX_LIVE, agentLog, reserveAgentProcess, trackParkedAgentProcess } from "./pool.js";
import { promptBlocks } from "./prompt.js";
import { bindSessionToken, issueSessionToken, TURN_TOKEN_ENV } from "../../approvals/token.js";
import { claimSession, freshPlan, planSessionId, sdkTurn, settledWithin, settleSession, type SessionPlan, type SdkParked, type SdkParkedWork, type TurnEnd } from "./sdk-sessions.js";

const CALLS_AFTER_LIMIT = 2;
const MISSING_SESSION = "No conversation found with session ID";
const INTERRUPT_WAIT_MS = 2_000;
const FAST_FAIL_RETRY_ATTEMPTS = 3;
const FAST_FAIL_STATUSES: readonly number[] = [429, 529];

type SdkChatRuntime = { readonly sdk?: SdkApi; readonly env?: NodeJS.ProcessEnv; readonly maxLive?: number };

export type SdkTurnAccount = AgentAccount & { readonly sdk: { readonly apiKey: string; readonly baseUrl?: string; readonly bearer?: true } };

export function isSdkAccount(account: AgentAccount): account is SdkTurnAccount {
  return account.sdk !== undefined;
}

function sdkTurnEnv(
  account: SdkTurnAccount,
  base: NodeJS.ProcessEnv,
  ttl: CacheTtl = "5m",
  sessionToken?: string,
): Record<string, string> {
  const config = sdkConfigDir(account.id);
  const extra: Record<string, string> = { ...CLAUDE_ENGINE.env, CLAUDE_CODE_PROMPT_CACHE_TTL: ttl, ...(config === null ? {} : { CLAUDE_CONFIG_DIR: config }) };
  if (sessionToken !== undefined) extra[TURN_TOKEN_ENV] = sessionToken;
  if (account.sdk.baseUrl !== undefined) extra["ANTHROPIC_BASE_URL"] = account.sdk.baseUrl.replace(/\/v1\/?$/, "");
  const baseEnv: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(base)) {
    if (name !== TURN_TOKEN_ENV && value !== undefined) baseEnv[name] = value;
  }
  const env = sdkRunEnv(baseEnv, account.sdk, extra);
  if (account.sdk.baseUrl === undefined) delete env["ANTHROPIC_BASE_URL"];
  return env;
}

type Channel = {
  readonly server: SdkMcpServer;
  readonly bind: (work: SdkParkedWork | undefined) => void;
};

function openChannel(sdk: SdkApi): Channel {
  let bound: SdkParkedWork | undefined;
  const server = sdk.createSdkMcpServer({
    name: CLAUDE_ENGINE.mcpServerName,
    version: "0.0.0",
    tools: MODEL_TOOLS.map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      handler: (args: unknown, extra: unknown): Promise<SdkMcpToolResult> => {
        void extra;
        if (bound === undefined) return Promise.resolve(content("tools are not available", true));
        return callTool({ name: tool.name, arguments: args }, bound);
      },
    })),
  });
  return {
    server,
    bind: (work) => {
      bound = work;
    },
  };
}

type ParkInput = {
  readonly sdk: SdkApi;
  readonly accountId: string;
  readonly conversation: { readonly id: string; readonly bot: string };
  readonly sessionId: string;
  readonly ttl: CacheTtl;
  readonly maxLive: number;
  readonly options: (server: SdkMcpServer, token: string) => SdkOptions;
};

async function parkProcess(input: ParkInput): Promise<SdkParked | undefined> {
  const startup = input.sdk.startup?.bind(input.sdk);
  if (startup === undefined) return undefined;
  const channel = openChannel(input.sdk);
  let warm: SdkWarmQuery | undefined;
  let closed = false;
  let busy = false;
  let timer: ReturnType<typeof scheduleTimer> | undefined;
  let closing: Promise<void> | undefined;
  const dispose = (): Promise<void> => {
    if (closing !== undefined) return closing;
    closed = true;
    if (timer !== undefined) {
      timer.clear();
      timer = undefined;
    }
    try {
      warm?.close();
    } catch (error) {
      void error;
    }
    closing = Promise.resolve();
    return closing;
  };
  const token = issueSessionToken();
  try {
    await reserveAgentProcess(input.maxLive);
    warm = await startup({ options: input.options(channel.server, token) });
  } catch (error) {
    void error;
    return undefined;
  }
  const parkedWarm = warm;
  const registration = trackParkedAgentProcess({
    accountId: input.accountId,
    conversation: input.conversation,
    busy: () => busy,
    close: () => dispose(),
  });
  const close = (reason: string): Promise<void> => registration.close(reason);
  timer = scheduleTimer(() => {
    void close("idle").catch(() => undefined);
  }, CACHE_TTL_MS[input.ttl]);
  return {
    warm: parkedWarm,
    token,
    get closed() {
      return closed;
    },
    bind: (work) => {
      channel.bind(work);
    },
    setBusy: (next) => {
      busy = next;
    },
    close,
  };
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
  const state = { pending: "", limited: false, callsAfterLimit: 0, stopping: false, streamedText: false, hadProgress: false, query: undefined as SdkQuery | undefined };
  const work: SdkParkedWork = {
    run: callOptions?.runTool,
    take: () => {
      const narration = state.pending;
      state.pending = "";
      if (narration.length > 0) queue.push({ type: "text_taken" });
      poke();
      return narration;
    },
    active: () => {
      state.hadProgress = true;
      queue.push({ type: "activity" });
      poke();
    },
    limit: state,
    stop: () => {
      void state.query?.interrupt().catch(() => undefined);
    },
  };
  const cwd = callOptions?.cwd ?? tmpdir();
  const scratch = callOptions?.scratchDir;
  if (scratch !== undefined) {
    await mkdir(scratch, { recursive: true, mode: DIRECTORY_MODE });
    await chmod(scratch, DIRECTORY_MODE);
  }
  const conversation = callOptions?.conversation;
  const sessionTtl: CacheTtl = request.cacheTtl ?? "5m";
  const effort = sdkEffort(request.effort);
  let model = request.model;
  const turn = conversation === undefined ? null : sdkTurn(conversation, account.id, cwd, request);
  let plan = turn === null ? null : await claimSession(turn, now());
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let channel: Channel | undefined;
  let claimed: SdkParked | undefined;
  let queryParked = false;
  const maxLive = runtime.maxLive ?? MAX_LIVE;
  const baseOptions = (server: SdkMcpServer, sessionToken: string | undefined): SdkOptions => ({
    cwd,
    env: sdkTurnEnv(account, scratch === undefined ? (runtime.env ?? process.env) : { ...(runtime.env ?? process.env), TMPDIR: scratch }, request.cacheTtl, sessionToken),
    ...(request.model.length === 0 ? {} : { model: request.model }),
    ...(effort === undefined ? {} : { effort }),
    permissionMode: "default",
    mcpServers: { [CLAUDE_ENGINE.mcpServerName]: server },
    tools: CLAUDE_SESSION_OPTIONS.tools,
    allowedTools: CLAUDE_SESSION_OPTIONS.allowedTools,
    settingSources: CLAUDE_SESSION_OPTIONS.settingSources,
    strictMcpConfig: CLAUDE_SESSION_OPTIONS.strictMcpConfig,
    includePartialMessages: true,
    ...(request.system === undefined || request.system.length === 0 ? {} : { systemPrompt: request.system }),
  });
  const optionsFor = (current: SessionPlan | null, server: SdkMcpServer, sessionToken: string | undefined): SdkOptions => ({
    ...baseOptions(server, sessionToken),
    ...sessionOptions(current),
  });
  const logStart = (current: SessionPlan | null): void => {
    if (conversation === undefined || current === null) return;
    agentLog("info", "claude sdk session", {
      conversation: conversation.id,
      bot: conversation.bot,
      session: planSessionId(current),
      ...(current.kind === "resume"
        ? { resumeFrom: current.from }
        : {
            fresh: current.reason,
            ...(current.detail === undefined ? {} : { changedAt: current.detail.changedAt, of: current.detail.of, role: current.detail.role }),
          }),
    });
  };
  const openCold = (): SdkMcpServer => {
    const opened = openChannel(sdk);
    opened.bind(work);
    channel = opened;
    return opened.server;
  };
  const releaseTurns: (() => void)[] = [];
  const bindTurn = (token: string): () => void => {
    if (callOptions?.turnId === undefined || callOptions.conversation === undefined) return () => undefined;
    const release = bindSessionToken(token, {
      turnId: callOptions.turnId,
      botId: callOptions.conversation.bot,
      conversationId: callOptions.conversation.id,
    });
    releaseTurns.push(release);
    return release;
  };
  const start = (current: SessionPlan | null, server: SdkMcpServer): SdkQuery => {
    const sessionToken = callOptions?.turnId === undefined ? undefined : issueSessionToken();
    if (sessionToken !== undefined) bindTurn(sessionToken);
    logStart(current);
    return sdk.query({
      prompt: promptInput(request, released, current?.kind === "resume" ? current.from : 0),
      options: optionsFor(current, server, sessionToken),
    });
  };
  const releaseParked = async (reason: string): Promise<void> => {
    const parked = claimed;
    claimed = undefined;
    queryParked = false;
    if (parked === undefined) return;
    parked.bind(undefined);
    parked.setBusy(false);
    await parked.close(reason);
  };
  const parkNext = async (sessionId: string): Promise<SdkParked | undefined> => {
    if (conversation === undefined) return undefined;
    return parkProcess({
      sdk,
      accountId: account.id,
      conversation,
      sessionId,
      ttl: sessionTtl,
      maxLive,
      options: (server, token) => ({
        ...baseOptions(server, token),
        persistSession: true,
        resume: sessionId,
      }),
    });
  };
  let interrupted: Promise<void> = Promise.resolve();
  const onAbort = (): void => {
    interrupted = state.query?.interrupt().then(
      () => undefined,
      () => undefined,
    ) ?? Promise.resolve();
    release();
    if (!endedByBot(signal)) state.query?.close();
  };
  const run = { answered: false, apiFailed: false, compacted: false, cost: plan?.kind === "resume" ? plan.session.cost : 0 };
  const spent = (usage: SdkUsage): number => {
    run.cost = usage.costUsd;
    return costDelta(plan?.kind === "resume" ? plan.session.cost : null, usage.costUsd);
  };
  let task: Promise<void> | undefined;
  try {
    if (plan?.kind === "resume") {
      const parked = plan.session.parked;
      if (parked !== undefined) {
        if (parked.closed || plan.session.ttl !== sessionTtl) await parked.close("not reused");
        else claimed = parked;
      }
    }
    if (claimed !== undefined) {
      claimed.bind(work);
      claimed.setBusy(true);
      const releaseClaimed = bindTurn(claimed.token);
      logStart(plan);
      try {
        state.query = claimed.warm.query(promptInput(request, released, plan?.kind === "resume" ? plan.from : 0));
        queryParked = true;
      } catch (error) {
        void error;
        releaseClaimed();
        await releaseParked("parked process died");
        state.query = start(plan, openCold());
      }
    } else {
      state.query = start(plan, openCold());
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    if (aborted()) onAbort();
    task = (async (): Promise<void> => {
      try {
        for (;;) {
          const query = state.query;
          if (query === undefined) break;
          let missing = false;
          let died = false;
          try {
            for await (const message of query) {
              if (plan?.kind === "resume" && isMissingSession(message)) {
                missing = true;
                query.close();
                break;
              }
              if (message.type === "system") {
                const named = modelOf(message);
                if (named !== null) model = named;
                const subtype = field(message, "subtype");
                if (subtype === "compact_boundary") run.compacted = true;
                if (subtype === "api_error") logApiError(message, secrets, conversation, account.id, model);
                if (subtype === "api_retry") {
                  const retryFailure = apiRetryFailure(message, secrets, conversation, account.id, model, state.hadProgress);
                  if (retryFailure !== undefined) {
                    failure = retryFailure;
                    run.apiFailed = true;
                    query.close();
                    break;
                  }
                }
              }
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
          } catch (error) {
            if (queryParked && !aborted() && !state.stopping && failure === undefined && !run.answered) died = true;
            else throw error;
          }
          if (queryParked && !aborted() && !state.stopping && failure === undefined && !run.answered && !missing) died = true;
          if (died) {
            state.query?.close();
            await releaseParked("parked process died");
            state.streamedText = false;
            state.query = start(plan, openCold());
            continue;
          }
          if (!missing || aborted()) break;
          if (queryParked) {
            query.close();
            await releaseParked("session file missing");
            plan = freshPlan("session file missing");
            state.streamedText = false;
            state.query = start(plan, openCold());
            continue;
          }
          plan = freshPlan("session file missing");
          state.streamedText = false;
          state.query = start(plan, channel?.server ?? openCold());
        }
      } catch (error) {
        failure = new AgentError(scrubSecrets(error instanceof Error ? error.message : "the Claude Agent SDK stopped", secrets), null, null, undefined, "claude");
      } finally {
        done.finished = true;
        poke();
      }
    })();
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
    state.stopping = true;
    signal?.removeEventListener("abort", onAbort);
    release();
    if (endedByBot(signal)) await settledWithin(interrupted, INTERRUPT_WAIT_MS);
    state.query?.close();
    if (task !== undefined) await task;
    for (const releaseTurn of releaseTurns.splice(0)) releaseTurn();
    if (claimed !== undefined) {
      claimed.bind(undefined);
      claimed.setBusy(false);
      await claimed.close("turn ended");
      claimed = undefined;
    }
    if (turn !== null && plan !== null) await settleSession(turn, plan, turnEnd(run, signal), run.cost, now(), parkNext);
  }
  if (aborted()) return;
  if (failure instanceof Error) throw failure;
}

type Handled = { readonly kind: "done"; readonly done: ModelEvent } | { readonly kind: "error"; readonly error: Error; readonly api: boolean };

function numberValue(...values: readonly unknown[]): number | undefined {
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return undefined;
}

function errorDetail(message: SdkMessage, secrets: readonly string[], fallback: string): string {
  const error = field(message, "error");
  const raw =
    typeof error === "string"
      ? error
      : (text(field(error, "message")) ??
        text(field(message, "message")) ??
        (error === undefined ? undefined : JSON.stringify(error)));
  return scrubSecrets(raw !== undefined && raw.length > 0 ? raw : fallback, secrets).slice(0, 600);
}

function logApiError(
  message: SdkMessage,
  secrets: readonly string[],
  conversation: { readonly id: string } | undefined,
  account: string,
  model: string,
): void {
  const error = field(message, "error");
  const status = numberValue(field(message, "status"), field(message, "api_error_status"), field(message, "apiErrorStatus"), field(error, "status"));
  const retryAttempt = numberValue(field(message, "retryAttempt"), field(message, "retry_attempt"));
  const retryInMs = numberValue(field(message, "retryInMs"), field(message, "retry_in_ms"));
  agentLog("warn", "claude sdk api_error", {
    message: errorDetail(message, secrets, "the Claude Agent SDK reported an API error"),
    ...(status === undefined ? {} : { status }),
    ...(retryAttempt === undefined ? {} : { retryAttempt }),
    ...(retryInMs === undefined ? {} : { retryInMs }),
    ...(conversation === undefined ? {} : { conversation: conversation.id }),
    account,
    model,
  });
}

function apiRetryFailure(
  message: SdkMessage,
  secrets: readonly string[],
  conversation: { readonly id: string } | undefined,
  account: string,
  model: string,
  hadProgress: boolean,
): AgentError | undefined {
  const detail = errorDetail(message, secrets, "the Claude Agent SDK reported an API retry");
  const status = numberValue(field(message, "error_status"));
  const attempt = numberValue(field(message, "attempt"));
  const maxRetries = numberValue(field(message, "max_retries"));
  const retryDelayMs = numberValue(field(message, "retry_delay_ms"));
  agentLog("warn", "claude sdk api_retry", {
    message: detail,
    ...(status === undefined ? {} : { status }),
    ...(attempt === undefined ? {} : { attempt }),
    ...(maxRetries === undefined ? {} : { maxRetries }),
    ...(retryDelayMs === undefined ? {} : { retryDelayMs }),
    ...(conversation === undefined ? {} : { conversation: conversation.id }),
    account,
    model,
  });
  if (hadProgress || status === undefined || !FAST_FAIL_STATUSES.includes(status)) return undefined;
  if (attempt === undefined || attempt < FAST_FAIL_RETRY_ATTEMPTS) return undefined;
  return new AgentError(`API Error: ${String(status)} ${detail}`, null, null, { [API_STATUS]: status }, "claude");
}

function turnEnd(run: { readonly answered: boolean; readonly apiFailed: boolean; readonly compacted: boolean }, signal: AbortSignal | undefined): TurnEnd {
  if (run.compacted) return "broken";
  if (endedByBot(signal)) return "answered";
  if (signal?.aborted === true) return "broken";
  if (run.answered) return "answered";
  return run.apiFailed ? "failed" : "broken";
}

function handle(
  message: SdkMessage,
  state: { pending: string; limited: boolean; streamedText: boolean; hadProgress: boolean },
  queue: ModelEvent[],
  secrets: readonly string[],
  spent: (usage: SdkUsage) => number,
): Handled | null {
  if (message.type === "stream_event" && field(message, "parent_tool_use_id") == null) {
    const event = field(message, "event");
    const kind = text(field(event, "type"));
    if (kind === "message_start") {
      state.streamedText = false;
    } else if (kind === "content_block_delta") {
      const delta = field(event, "delta");
      const deltaType = text(field(delta, "type"));
      if (deltaType === "text_delta") {
        const piece = text(field(delta, "text"));
        if (piece !== undefined && piece.length > 0) {
          const clean = scrubSecrets(piece, secrets);
          state.pending += clean;
          state.streamedText = true;
          state.hadProgress = true;
          queue.push({ type: "text", text: clean });
        }
      } else if (deltaType === "thinking_delta" || deltaType === "input_json_delta") {
        queue.push({ type: "activity" });
      }
    }
    return null;
  }
  if (message.type === "assistant" && field(message, "parent_tool_use_id") == null) {
    if (!state.streamedText) {
      const content = field(message, "message", "content");
      for (const block of Array.isArray(content) ? (content as unknown[]) : []) {
        const piece = field(block, "type") === "text" ? text(field(block, "text")) : undefined;
        if (piece === undefined || piece.length === 0) continue;
        const clean = scrubSecrets(piece, secrets);
        state.pending += clean;
        state.hadProgress = true;
        queue.push({ type: "text", text: clean });
      }
    }
    state.streamedText = false;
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

async function callTool(params: unknown, work: SdkParkedWork): Promise<SdkMcpToolResult> {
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

function content(body: string, isError: boolean, extra: readonly ContentBlock[] = []): SdkMcpToolResult {
  return { content: [{ type: "text", text: body }, ...extra], isError };
}
