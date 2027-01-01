import { existsSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { PermissionMode } from "@chaeyn/classify-protocol";
import { claudeAdapterCommand, claudeAdapterDir } from "../providers/agent/adapter.js";
import type { AcpTurn, AcpWorker } from "./acp.js";
import type { AcpEndSignal } from "./acp-end.js";
import { modelOf, outcomeOf, scrubSecrets, sessionOf, SdkRows, toolSummary, type SdkMessage, type SdkUsage } from "./claude-sdk-events.js";
import { APPROVAL_EXPIRED } from "../approvals/constants.js";
import { CLAUDE_ADAPTER_VERSION } from "./claude.js";
import { engineGuardActive } from "./resolve.js";
import type { TranscriptRow } from "./transcript.js";

export const API_KEY_ENV = "ANTHROPIC_API_KEY";
export const AUTH_TOKEN_ENV = "ANTHROPIC_AUTH_TOKEN";
const SDK_PACKAGE = "@anthropic-ai/claude-agent-sdk";
const SDK_UNAVAILABLE = "The Claude Agent SDK is not installed on this device";
export const NO_APPROVER = "This Worker has no bot conversation to ask for approval, so this call is not allowed.";
export const WORKER_ENDED = "the worker's Claude session has ended";

const DETAIL_MAX = 2000;
const STOP_WAIT_MS = 5_000;
const CREDENTIAL_ENV: readonly string[] = [API_KEY_ENV, AUTH_TOKEN_ENV];
const STRIPPED_ENV: readonly string[] = [...CREDENTIAL_ENV, "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"];

export type SdkCredential = { readonly apiKey: string; readonly bearer?: true };

type SdkPermissionResult =
  | { readonly behavior: "allow"; readonly updatedInput?: Record<string, unknown> }
  | { readonly behavior: "deny"; readonly message: string };

type SdkCanUseTool = (
  tool: string,
  input: Record<string, unknown>,
  options: { readonly signal: AbortSignal },
) => Promise<SdkPermissionResult>;

export type SdkContentBlock =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image"; readonly source: { readonly type: "base64"; readonly media_type: string; readonly data: string } };

export type SdkUserInput = {
  readonly type: "user";
  readonly message: { readonly role: "user"; readonly content: string | readonly SdkContentBlock[] };
  readonly parent_tool_use_id: null;
};

export type SdkMcpToolResult = {
  readonly content: readonly unknown[];
  readonly isError?: boolean;
};

export type SdkMcpTool = {
  readonly name: string;
  readonly description: string;
  readonly parameters: unknown;
  readonly handler: (args: unknown, extra: unknown) => Promise<SdkMcpToolResult>;
};

export type SdkMcpServerOptions = {
  readonly name: string;
  readonly version?: string;
  readonly tools: readonly SdkMcpTool[];
};

export type SdkMcpServer = {
  readonly type: "sdk";
  readonly name: string;
  readonly instance: unknown;
};

export type SdkEffort = "low" | "medium" | "high" | "xhigh" | "max";

const SDK_EFFORTS: readonly string[] = ["low", "medium", "high", "xhigh", "max"];

export function sdkEffort(value: string | undefined): SdkEffort | undefined {
  return value !== undefined && SDK_EFFORTS.includes(value) ? (value as SdkEffort) : undefined;
}

export type SdkPluginConfig = {
  readonly type: "local";
  readonly path: string;
  readonly skipMcpDiscovery?: boolean;
};

export type SdkOptions = {
  readonly cwd?: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly model?: string;
  readonly effort?: SdkEffort;
  readonly permissionMode?: string;
  readonly allowDangerouslySkipPermissions?: boolean;
  readonly canUseTool?: SdkCanUseTool;
  readonly resume?: string;
  readonly sessionId?: string;
  readonly settingSources: readonly string[];
  readonly systemPrompt?: unknown;
  readonly tools?: readonly string[];
  readonly allowedTools?: readonly string[];
  readonly mcpServers?: Readonly<Record<string, SdkMcpServer>>;
  readonly plugins?: readonly SdkPluginConfig[];
  readonly pluginDelivery?: "argv" | "initialize";
  readonly strictMcpConfig?: boolean;
  readonly persistSession?: boolean;
  readonly includePartialMessages?: boolean;
  readonly abortController?: AbortController;
};

export interface SdkQuery extends AsyncIterable<SdkMessage> {
  interrupt(): Promise<unknown>;
  close(): void;
}

export type SdkStartupParams = {
  readonly options?: SdkOptions;
  readonly initializeTimeoutMs?: number;
};

export interface SdkWarmQuery {
  query(prompt: string | AsyncIterable<SdkUserInput>): SdkQuery;
  close(): void;
}

export interface SdkApi {
  query(params: { readonly prompt: string | AsyncIterable<SdkUserInput>; readonly options: SdkOptions }): SdkQuery;
  startup?(params?: SdkStartupParams): Promise<SdkWarmQuery>;
  createSdkMcpServer(options: SdkMcpServerOptions): SdkMcpServer;
}

export class SdkUnavailable extends Error {
  constructor(detail: string) {
    super(`${SDK_UNAVAILABLE}: ${detail}`);
    this.name = "SdkUnavailable";
  }
}

let loader: (() => Promise<SdkApi>) | null = null;

export function setSdkLoader(next: (() => Promise<SdkApi>) | null): void {
  loader = next;
}

function sdkEntry(): string | null {
  const dir = claudeAdapterDir();
  if (dir === null) return null;
  const entry = join(dir, "node_modules", ...SDK_PACKAGE.split("/"), "sdk.mjs");
  return existsSync(entry) ? entry : null;
}

export function sdkHomeRoot(): string | null {
  const adapters = claudeAdapterDir();
  return adapters === null ? null : join(dirname(adapters), "claude-sdk-home");
}

export function sdkConfigDir(accountId: string): string | null {
  const root = sdkHomeRoot();
  if (root === null) return null;
  const dir = join(root, accountId.replace(/[^A-Za-z0-9._-]/g, "_"));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export async function loadSdk(): Promise<SdkApi> {
  if (loader !== null) return loader();
  if (engineGuardActive()) throw new SdkUnavailable("server tests never load the installed SDK");
  let entry = sdkEntry();
  if (entry === null && claudeAdapterDir() !== null) {
    await claudeAdapterCommand().catch(() => undefined);
    entry = sdkEntry();
  }
  if (entry === null) throw new SdkUnavailable(`${SDK_PACKAGE} comes with claude-agent-acp ${CLAUDE_ADAPTER_VERSION}, which is not installed yet`);
  let loaded: unknown;
  try {
    loaded = await import(pathToFileURL(entry).href);
  } catch (error) {
    throw new SdkUnavailable(error instanceof Error ? error.message : "it did not load");
  }
  const query = (loaded as { readonly query?: unknown }).query;
  if (typeof query !== "function") throw new SdkUnavailable("it has no query()");
  const startup = (loaded as { readonly startup?: unknown }).startup;
  const create = (loaded as { readonly createSdkMcpServer?: unknown }).createSdkMcpServer;
  if (typeof create !== "function") throw new SdkUnavailable("it has no createSdkMcpServer()");
  let zod: ZodModule;
  try {
    const resolved = createRequire(entry).resolve("zod");
    const module: unknown = await import(pathToFileURL(resolved).href);
    const found = asZodModule(module) ?? asZodModule((module as { readonly default?: unknown }).default);
    if (found === null) throw new Error("zod did not load");
    zod = found;
  } catch (error) {
    throw new SdkUnavailable(error instanceof Error ? error.message : "zod did not load");
  }
  const createServer = create as (params: unknown) => { readonly instance?: unknown };
  const api: SdkApi = {
    query: (params) => (query as SdkApi["query"])(params),
    createSdkMcpServer: (options) => {
      const created = createServer({
        name: options.name,
        version: options.version ?? "1.0.0",
        tools: options.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: zodSchemaOf(zod, tool.parameters),
          handler: tool.handler,
        })),
      });
      return { type: "sdk", name: options.name, instance: created.instance };
    },
  };
  if (typeof startup === "function") {
    const warm = startup as (params?: SdkStartupParams) => Promise<SdkWarmQuery>;
    api.startup = (params) => warm(params);
  }
  return api;
}

type ZodSchema = {
  describe(text: string): ZodSchema;
  optional(): ZodSchema;
};

type ZodModule = {
  object(shape: Record<string, ZodSchema>): ZodSchema;
  strictObject(shape: Record<string, ZodSchema>): ZodSchema;
  looseObject(shape: Record<string, ZodSchema>): ZodSchema;
  string(): ZodSchema;
  number(): ZodSchema;
  boolean(): ZodSchema;
  enum(values: readonly string[]): ZodSchema;
  array(items: ZodSchema): ZodSchema;
  unknown(): ZodSchema;
};

function asZodModule(value: unknown): ZodModule | null {
  if (typeof value !== "object" || value === null) return null;
  const module = value as Partial<ZodModule>;
  if (typeof module.object !== "function" || typeof module.string !== "function") return null;
  if (typeof module.strictObject !== "function" || typeof module.looseObject !== "function") return null;
  if (typeof module.enum !== "function" || typeof module.array !== "function") return null;
  return module as ZodModule;
}

function zodSchemaOf(zod: ZodModule, schema: unknown): ZodSchema {
  if (typeof schema !== "object" || schema === null) return zod.unknown();
  const raw = schema as Record<string, unknown>;
  let result = zodBaseOf(zod, raw);
  const description = raw["description"];
  if (typeof description === "string" && description.length > 0) result = result.describe(description);
  return result;
}

function zodBaseOf(zod: ZodModule, raw: Record<string, unknown>): ZodSchema {
  const type = raw["type"];
  if (type === "string") {
    const values = raw["enum"];
    if (Array.isArray(values) && values.length > 0 && values.every((value): value is string => typeof value === "string")) return zod.enum(values);
    return zod.string();
  }
  if (type === "number" || type === "integer") return zod.number();
  if (type === "boolean") return zod.boolean();
  if (type === "array") return zod.array(zodSchemaOf(zod, raw["items"]));
  if (type === "object") {
    const properties = raw["properties"];
    const required = raw["required"];
    const requiredNames = new Set(Array.isArray(required) ? required.filter((name): name is string => typeof name === "string") : []);
    if (typeof properties === "object" && properties !== null && !Array.isArray(properties)) {
      const shape: Record<string, ZodSchema> = {};
      for (const [name, value] of Object.entries(properties as Record<string, unknown>)) {
        const field = zodSchemaOf(zod, value);
        shape[name] = requiredNames.has(name) ? field : field.optional();
      }
      return raw["additionalProperties"] === false ? zod.strictObject(shape) : zod.object(shape);
    }
    return zod.looseObject({});
  }
  return zod.unknown();
}

export function sdkRunEnv(
  base: NodeJS.ProcessEnv,
  credential: SdkCredential,
  extra: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(base)) {
    if (value !== undefined && !STRIPPED_ENV.includes(name)) env[name] = value;
  }
  for (const [name, value] of Object.entries(extra)) {
    if (!CREDENTIAL_ENV.includes(name)) env[name] = value;
  }
  env[credential.bearer === true ? AUTH_TOKEN_ENV : API_KEY_ENV] = credential.apiKey;
  return env;
}

export function sdkPermission(mode: PermissionMode): Pick<SdkOptions, "permissionMode" | "allowDangerouslySkipPermissions"> {
  if (mode === "read-only") return { permissionMode: "plan" };
  if (mode === "guarded") return { permissionMode: "default" };
  if (mode === "workspace") return { permissionMode: "acceptEdits" };
  return { permissionMode: "bypassPermissions", allowDangerouslySkipPermissions: true };
}

export type AskTool = (request: {
  readonly tool: string;
  readonly summary: string;
  readonly detail: string;
  readonly signal: AbortSignal;
}) => Promise<"allow" | "deny" | "expire">;

function approvalGate(ask: AskTool | undefined, secrets: readonly string[]): SdkCanUseTool {
  return async (tool, input, options) => {
    if (ask === undefined) return { behavior: "deny", message: NO_APPROVER };
    const detail = scrubSecrets(JSON.stringify(input), secrets).slice(0, DETAIL_MAX);
    const answer = await ask({ tool, summary: toolSummary(tool, input, secrets), detail, signal: options.signal });
    if (answer === "allow") return { behavior: "allow", updatedInput: input };
    return { behavior: "deny", message: answer === "expire" ? APPROVAL_EXPIRED : "This call is not allowed." };
  };
}

interface SdkWorkerOptions {
  readonly folder: string;
  readonly prompt: string;
  readonly mode: PermissionMode;
  readonly env: Readonly<Record<string, string>>;
  readonly sessionId: string;
  readonly model?: string;
  readonly resume?: string;
  readonly ask?: AskTool;
  readonly sdk?: SdkApi;
  readonly plugins?: readonly SdkPluginConfig[];
  readonly onUsage?: (usage: SdkUsage, model: string | null) => void;
}

type SdkWorker = AcpWorker & { readonly session: () => string };

class InputQueue implements AsyncIterable<SdkUserInput> {
  private readonly items: SdkUserInput[] = [];
  private wake: (() => void) | null = null;
  private done = false;

  push(text: string): void {
    this.items.push({ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null });
    this.poke();
  }

  end(): void {
    this.done = true;
    this.poke();
  }

  [Symbol.asyncIterator](): AsyncIterator<SdkUserInput> {
    return {
      next: async (): Promise<IteratorResult<SdkUserInput>> => {
        for (;;) {
          const item = this.items.shift();
          if (item !== undefined) return { value: item, done: false };
          if (this.done) return { value: undefined, done: true };
          await new Promise<void>((resolve) => {
            this.wake = resolve;
          });
        }
      },
      return: (): Promise<IteratorResult<SdkUserInput>> => {
        this.done = true;
        return Promise.resolve({ value: undefined, done: true });
      },
    };
  }

  private poke(): void {
    const wake = this.wake;
    this.wake = null;
    if (wake !== null) wake();
  }
}

type Waiter = { readonly resolve: (turn: AcpTurn) => void; readonly reject: (error: Error) => void };

export async function startSdkWorker(options: SdkWorkerOptions): Promise<SdkWorker> {
  const sdk = options.sdk ?? (await loadSdk());
  const secrets = CREDENTIAL_ENV.flatMap((name) => options.env[name] ?? []);
  const input = new InputQueue();
  const rows = new SdkRows(secrets);
  const waiters: Waiter[] = [];
  const listeners = new Set<(rows: readonly TranscriptRow[]) => void>();
  const abort = new AbortController();
  let model: string | null = options.model ?? null;
  let session = options.resume ?? options.sessionId;
  const run: { failure: string | null; stopping: boolean; ended: boolean } = { failure: null, stopping: false, ended: false };
  let resolveExit: (code: number | null) => void = () => undefined;
  const exited = new Promise<number | null>((resolve) => {
    resolveExit = resolve;
  });

  const notify = (): void => {
    for (const listener of listeners) listener(rows.rows);
  };
  const turn = (): Promise<AcpTurn> =>
    new Promise<AcpTurn>((resolve, reject) => {
      if (run.ended) {
        reject(new Error(WORKER_ENDED));
        return;
      }
      waiters.push({ resolve, reject });
    });
  const settle = (error: Error | null, stopReason: string): void => {
    const waiter = waiters.shift();
    if (waiter === undefined) return;
    if (error === null) waiter.resolve({ stopReason, rows: rows.rows });
    else waiter.reject(error);
  };
  const rejectAll = (error: Error): void => {
    for (const waiter of waiters.splice(0)) waiter.reject(error);
  };

  rows.user(options.prompt);
  const first = turn();
  input.push(options.prompt);
  const query = sdk.query({
    prompt: input,
    options: {
      cwd: options.folder,
      env: options.env,
      ...(options.model === undefined ? {} : { model: options.model }),
      ...sdkPermission(options.mode),
      canUseTool: approvalGate(options.ask, secrets),
      ...(options.resume === undefined ? { sessionId: options.sessionId } : { resume: options.resume }),
      settingSources: [],
      systemPrompt: { type: "preset", preset: "claude_code" },
      ...(options.plugins === undefined || options.plugins.length === 0
        ? {}
        : { plugins: options.plugins, pluginDelivery: "argv" as const }),
      includePartialMessages: false,
      abortController: abort,
    },
  });

  const handle = (message: SdkMessage): void => {
    const id = sessionOf(message);
    if (id !== null) session = id;
    model = modelOf(message) ?? model;
    const changed = rows.apply(message);
    const outcome = outcomeOf(message, secrets);
    if (outcome === null) {
      if (changed) notify();
      return;
    }
    const closed = rows.closeOpenSteps(outcome.kind === "done" ? "done" : "error");
    if (changed || closed) notify();
    options.onUsage?.(outcome.usage, model);
    if (outcome.kind === "done") settle(null, "end_turn");
    else if (outcome.kind === "interrupted") {
      if (!run.stopping) run.failure ??= "The run was interrupted";
      settle(new Error(run.stopping ? "stopped" : "The run was interrupted"), "cancelled");
    } else {
      if (!run.stopping) run.failure ??= outcome.error;
      settle(new Error(outcome.error), "error");
    }
  };

  void (async (): Promise<void> => {
    try {
      for await (const message of query) handle(message);
    } catch (error) {
      if (!run.stopping) run.failure = scrubSecrets(error instanceof Error ? error.message : "the Claude Agent SDK stopped", secrets);
    }
    run.ended = true;
    input.end();
    rejectAll(new Error(run.stopping ? "stopped" : (run.failure ?? WORKER_ENDED)));
    resolveExit(run.failure === null ? 0 : null);
  })();

  first.catch(() => undefined);

  return {
    get sessionId(): string {
      return session;
    },
    get model(): string | null {
      return model;
    },
    get rows(): readonly TranscriptRow[] {
      return rows.rows;
    },
    first,
    exited,
    session: () => session,
    linkFailure: (): string | null => null,
    endSignal: (): AcpEndSignal | null => null,
    steer(prompt: string): Promise<AcpTurn> {
      if (run.ended || run.stopping) return Promise.reject(new Error(WORKER_ENDED));
      rows.user(prompt);
      notify();
      const next = turn();
      input.push(prompt);
      return next;
    },
    async stop(): Promise<void> {
      if (run.ended) return;
      run.stopping = true;
      input.end();
      await query.interrupt().catch(() => undefined);
      query.close();
      abort.abort();
      await Promise.race([exited, new Promise<void>((resolve) => setTimeout(resolve, STOP_WAIT_MS).unref())]);
    },
    onRows(listener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
