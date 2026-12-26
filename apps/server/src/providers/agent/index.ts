import { chmod, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import type { ModelInfo } from "@chaeyn/classify-protocol";
import { CLAUDE_IDLE_MS } from "../../engines/index.js";
import { DIRECTORY_MODE } from "../../daemon/paths.js";
import { decorateModel } from "../../models/catalog.js";
import {
  Cancelled,
  type AgentAccount,
  type ModelCatalog,
  type ModelEvent,
  type ModelRequest,
  type Provider,
  type ProviderAccount,
  type ProviderCallOptions,
  type Stop,
} from "../types.js";
import { messagesProvider } from "../messages.js";
import { classifyAgent } from "./classify.js";
import { isSdkAccount, streamSdk } from "./sdk.js";
import { CHAT_ENGINES } from "./engines.js";
import { AgentError, STEP_LIMIT_FAILURE, fromEngine } from "./error.js";
import { MAX_LIVE, closeAgentConversations as closeLiveConversations, listAgentModels, readAgentSignIn, runAgentSession, type AgentCommand, type AgentSession } from "./pool.js";
import { forgetSdkSessions } from "./sdk-sessions.js";

;
export { CHAT_ENGINES, chatEngineName,  } from "./engines.js";
export { closeAgentProcess, closeAgentProcesses, permissionChoice, setAgentLog } from "./pool.js";
export { removeStaleSdkSessions } from "./sdk-sessions.js";

type AgentProviderOptions = {
  readonly command?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly idleMs?: number;
  readonly liveIdleMs?: number;
  readonly maxLive?: number;
};

type AgentRuntime = {
  readonly command: readonly string[] | undefined;
  readonly env: Readonly<Record<string, string>>;
  readonly idleMs: number;
  readonly liveIdleMs: number | undefined;
  readonly maxLive: number;
};

const ANTHROPIC_API_URL = "https://api.anthropic.com/v1";

const MAX_LIVE_ENV = "CLASSIFY_CLAUDE_MAX_PROCESSES";

function maxLiveFrom(env: NodeJS.ProcessEnv): number {
  const raw = env[MAX_LIVE_ENV];
  if (raw === undefined || !/^\d+$/.test(raw.trim())) return MAX_LIVE;
  const parsed = Number(raw.trim());
  return parsed >= 1 ? parsed : MAX_LIVE;
}

let runtimeOverride: AgentProviderOptions | null = null;

export function setAgentRuntime(next: AgentProviderOptions | null): void {
  runtimeOverride = next;
}

export function createAgentProvider(options: AgentProviderOptions = {}): Provider {
  return {
    wire: "agent",
    classify: classifyAgent,
    models(account: ProviderAccount): Promise<ModelCatalog> {
      const agent = requireAgent(account);
      if (isSdkAccount(agent)) {
        const http = { id: agent.id, provider: "anthropic", wire: "messages", baseUrl: agent.sdk.baseUrl ?? ANTHROPIC_API_URL, apiKey: agent.sdk.apiKey } as const;
        return messagesProvider.models(http);
      }
      return agentCommand(resolveRuntime(options), agent)
        .then((command) => listAgentModels(command))
        .then(
          (names) => ({ models: names.map((id) => modelInfo(id)), builtIn: false }),
          (error: unknown) => {
            throw fromEngine(error, agent.provider);
          },
        );
    },
    stream(request: ModelRequest, account: ProviderAccount, callOptions?: ProviderCallOptions): AsyncIterable<ModelEvent> {
      const agent = requireAgent(account);
      if (isSdkAccount(agent)) return streamSdk(request, agent, callOptions, { maxLive: resolveRuntime(options).maxLive });
      return streamAgent(request, agent, callOptions, resolveRuntime(options));
    },
  };
}

export async function subscriptionSignIn(account: AgentAccount): Promise<boolean> {
  return readAgentSignIn(await agentCommand(resolveRuntime({}), account));
}

function resolveRuntime(options: AgentProviderOptions): AgentRuntime {
  const picked = options.command !== undefined ? options : runtimeOverride ?? {};
  return {
    command: picked.command,
    env: picked.env ?? {},
    idleMs: picked.idleMs ?? CLAUDE_IDLE_MS,
    liveIdleMs: picked.liveIdleMs,
    maxLive: picked.maxLive ?? maxLiveFrom(process.env),
  };
}

async function agentCommand(runtime: AgentRuntime, account: AgentAccount): Promise<AgentCommand> {
  const engine = CHAT_ENGINES[account.provider];
  return {
    accountId: account.id,
    engine,
    ...(account.authMethod === undefined ? {} : { authMethod: account.authMethod }),
    command: [...(runtime.command ?? (await engine.command())), ...engine.accountArgs(account.id)],
    env: { ...engine.env, ...runtime.env, ...engine.accountEnv(account.id), ...account.env },
    cwd: tmpdir(),
    idleMs: runtime.idleMs,
  };
}

export async function closeAgentConversations(match: { readonly conversation?: string; readonly bot?: string }, reason: string): Promise<void> {
  await Promise.all([closeLiveConversations(match, reason), forgetSdkSessions(match)]);
}

export const agentProvider = createAgentProvider();

function requireAgent(account: ProviderAccount): AgentAccount {
  if (account.wire !== "agent") throw new AgentError("this account is not on the agent wire", null, null);
  return account;
}

function modelInfo(id: string): ModelInfo {
  return decorateModel({ id, label: id, efforts: [], contextWindow: null });
}

async function* streamAgent(
  request: ModelRequest,
  account: AgentAccount,
  callOptions: ProviderCallOptions | undefined,
  provider: AgentRuntime,
): AsyncGenerator<ModelEvent> {
  const cwd = callOptions?.cwd ?? tmpdir();
  if (callOptions?.cwd !== undefined) {
    await mkdir(callOptions.cwd, { recursive: true, mode: DIRECTORY_MODE });
    await chmod(callOptions.cwd, DIRECTORY_MODE);
  }
  const scratch = callOptions?.scratchDir;
  if (scratch !== undefined) {
    await mkdir(scratch, { recursive: true, mode: DIRECTORY_MODE });
    await chmod(scratch, DIRECTORY_MODE);
  }
  const queue: ModelEvent[] = [];
  let wake: (() => void) | undefined;
  let failure: unknown;
  let finished = false;
  const ended = (): boolean => finished;
  const signal = request.signal;
  const poke = (): void => {
    const resolve = wake;
    wake = undefined;
    if (resolve !== undefined) resolve();
  };
  const command = await agentCommand(provider, account);
  const task = runAgentSession({
    ...command,
    ...(scratch === undefined ? {} : { scratchDir: scratch }),
    cwd,
    ...(provider.liveIdleMs === undefined ? {} : { liveIdleMs: provider.liveIdleMs }),
    maxLive: provider.maxLive,
    request,
    ...(callOptions?.turnId === undefined ? {} : { turnId: callOptions.turnId }),
    ...(callOptions?.conversation === undefined ? {} : { conversation: callOptions.conversation }),
    ...(signal === undefined ? {} : { signal }),
    ...(callOptions?.runTool === undefined ? {} : { runTool: callOptions.runTool }),
    ...(callOptions?.permissionMode === undefined ? {} : { permissionMode: callOptions.permissionMode }),
    ...(callOptions?.approveOwnTool === undefined ? {} : { approveOwnTool: callOptions.approveOwnTool }),
    ...(callOptions?.onUsage === undefined ? {} : { onUsage: callOptions.onUsage }),
    onActivity: () => {
      queue.push({ type: "activity" });
      poke();
    },
    onText: (piece) => {
      queue.push({ type: "text", text: piece });
      poke();
    },
    onTextTaken: () => {
      queue.push({ type: "text_taken" });
      poke();
    },
  } satisfies AgentSession).then(
    (result) => {
      if (signal?.aborted === true) {
        finished = true;
        poke();
        return;
      }
      if (result.limited && (result.stopReason === "cancelled" || result.stopReason === "canceled")) {
        failure = fromEngine(new AgentError(STEP_LIMIT_FAILURE, null, null), account.provider);
        finished = true;
        poke();
        return;
      }
      if (result.stopReason === "cancelled" || result.stopReason === "canceled") {
        failure = new Cancelled();
        finished = true;
        poke();
        return;
      }
      if (result.usage !== null) queue.push({ type: "usage", ...result.usage });
      queue.push({
        type: "done",
        stop: stopOf(result.stopReason),
        rawStop: result.stopReason,
        refusal: result.stopReason === "refusal" ? result.text : "",
        output: [],
        error: undefined,
      });
      finished = true;
      poke();
    },
    (error: unknown) => {
      failure = fromEngine(error, account.provider);
      finished = true;
      poke();
    },
  );
  try {
    for (;;) {
      if (queue.length === 0) {
        if (ended()) break;
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        continue;
      }
      const event = queue.shift();
      if (event !== undefined) yield event;
    }
  } finally {
    await task;
  }
  if (signal?.aborted === true) return;
  if (failure instanceof Error) throw failure;
  if (failure !== undefined) throw new AgentError("the agent request failed", null, null);
}

function stopOf(reason: string): Stop {
  if (reason === "end_turn" || reason === "end" || reason === "stop") return "end";
  if (reason === "refusal") return "refusal";
  if (reason === "max_tokens" || reason === "max_output_tokens") return "max_tokens";
  return "end";
}
