import { resolve } from "node:path";
import type { Client } from "@modelcontextprotocol/client";
import type { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
let clientModule: Promise<typeof import("@modelcontextprotocol/client")> | undefined;
let clientStdioModule: Promise<typeof import("@modelcontextprotocol/client/stdio")> | undefined;

function mcpClient(): Promise<typeof import("@modelcontextprotocol/client")> {
  clientModule ??= import("@modelcontextprotocol/client");
  return clientModule;
}

function mcpClientStdio(): Promise<typeof import("@modelcontextprotocol/client/stdio")> {
  clientStdioModule ??= import("@modelcontextprotocol/client/stdio");
  return clientStdioModule;
}
import type { ConnectorTarget } from "@chaeyn/classify-protocol";
import type { CallToolOutcome, McpClient, McpToolList } from "./connectors.js";
import type { DeclaredIcon } from "./icon.js";

export const STDIO_START_ERROR = "the local server failed to start";

const IDLE_MS = 600_000;
const BACKOFF_START_MS = 30_000;
const BACKOFF_CAP_MS = 600_000;

export interface McpClock {
  now(): number;
  after(ms: number, run: () => void): () => void;
}

interface LiveChild {
  readonly client: Client;
  readonly transport: StdioClientTransport;
}

interface Slot {
  child: LiveChild | null;
  inflight: LiveChild | null;
  starting: Promise<LiveChild> | null;
  backoffMs: number;
  retryAt: number | null;
  cancelIdle: (() => void) | null;
}

interface Attempt {
  readonly target: ConnectorTarget;
  readonly headers: Readonly<Record<string, string>>;
  readonly env: Readonly<Record<string, string>>;
  readonly session?: string;
  readonly onAttempt?: () => void;
}

type FailureKind = "auth" | "permission" | "error" | "call";

class DeferredStart extends Error {
  constructor() {
    super(STDIO_START_ERROR);
  }
}

const systemClock: McpClock = {
  now: () => Date.now(),
  after(ms, run) {
    const timer = setTimeout(run, ms);
    return () => {
      clearTimeout(timer);
    };
  },
};

function childEnv(
  daemon: NodeJS.ProcessEnv,
  connectionEnv: Readonly<Record<string, string>>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of Object.keys(daemon)) {
    if (key === "NODE_OPTIONS" || key.startsWith("LD_") || key.startsWith("DYLD_")) continue;
    const value = daemon[key];
    if (typeof value !== "string") continue;
    out[key] = value;
  }
  for (const key of Object.keys(connectionEnv)) {
    const value = connectionEnv[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
}

export function createMcpClient(options?: {
  env?: NodeJS.ProcessEnv;
  dataDir?: string;
  clock?: McpClock;
  fetch?: typeof fetch;
  onToolsChanged?: (session: string, tools: readonly McpToolList[]) => void;
  negotiation?: "auto" | "legacy";
}): McpClient {
  const daemonEnv = options?.env ?? process.env;
  const dataDir = options?.dataDir ?? process.cwd();
  const clock = options?.clock ?? systemClock;
  const fetchImpl = options?.fetch;
  const onToolsChanged = options?.onToolsChanged;
  const negotiation = options?.negotiation ?? "auto";
  const slots = new Map<string, Slot>();
  const closing: Promise<void>[] = [];
  let closed = false;

  function deferred(session: string): boolean {
    const slot = slots.get(session);
    if (slot === undefined || slot.retryAt === null) return false;
    return clock.now() < slot.retryAt;
  }

  function stop(session: string): void {
    const slot = slots.get(session);
    if (slot === undefined) return;
    slots.delete(session);
    slot.cancelIdle?.();
    slot.cancelIdle = null;
    const live = slot.child ?? slot.inflight;
    slot.child = null;
    slot.inflight = null;
    if (live !== null) closing.push(shutdown(live));
  }

  async function close(): Promise<void> {
    if (closed) return;
    closed = true;
    for (const session of [...slots.keys()]) stop(session);
    await Promise.all(closing.splice(0));
  }

  async function listTools(input: Parameters<McpClient["listTools"]>[0]): ReturnType<McpClient["listTools"]> {
    try {
      return await withTarget(input, async (client) => {
        const listed = await client.listTools();
        return listedOk(
          listed.tools.map((tool) => toToolList(tool)),
          client.getServerVersion()?.icons ?? [],
        );
      });
    } catch (error) {
      return await listFailure(error);
    }
  }

  async function callTool(input: Parameters<NonNullable<McpClient["callTool"]>>[0]): Promise<CallToolOutcome> {
    try {
      return await withTarget(input, async (client) => {
        const result = await client.callTool({
          name: input.name,
          arguments: input.arguments,
          ...(input.meta === undefined ? {} : { _meta: { ...input.meta } }),
        });
        return calledOk(result);
      });
    } catch (error) {
      return await failure(error);
    }
  }

  async function withTarget<T>(input: Attempt, run: (client: Client) => Promise<T>): Promise<T> {
    if (input.target.transport === "stdio" && input.session !== undefined && deferred(input.session)) {
      throw new DeferredStart();
    }
    input.onAttempt?.();
    if (input.target.transport === "http") return withHttp(input.target.url, input.headers, run);
    if (input.session === undefined) return withOneShot(input.target, input.env, run);
    return withSession(input.session, input.target, input.env, run);
  }

  async function withHttp<T>(
    url: string,
    headers: Readonly<Record<string, string>>,
    run: (client: Client) => Promise<T>,
  ): Promise<T> {
    const { Client, StreamableHTTPClientTransport } = await mcpClient();
    const client = buildClient(Client, undefined);
    const transport = new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { ...headers } },
      onInsufficientScope: "throw",
      ...(fetchImpl === undefined ? {} : { fetch: fetchImpl }),
    });
    try {
      await client.connect(transport);
      return await run(client);
    } finally {
      await client.close().catch(() => undefined);
    }
  }

  async function withOneShot<T>(
    target: Extract<ConnectorTarget, { transport: "stdio" }>,
    env: Readonly<Record<string, string>>,
    run: (client: Client) => Promise<T>,
  ): Promise<T> {
    const live = await connectChild(undefined, target, env);
    try {
      return await run(live.client);
    } finally {
      await shutdown(live);
    }
  }

  async function withSession<T>(
    session: string,
    target: Extract<ConnectorTarget, { transport: "stdio" }>,
    env: Readonly<Record<string, string>>,
    run: (client: Client) => Promise<T>,
  ): Promise<T> {
    const live = await acquire(session, target, env);
    try {
      const result = await run(live.client);
      armIdle(session);
      return result;
    } catch (error) {
      if (processAlive(live.transport.pid)) armIdle(session);
      else dropChild(session);
      if (error instanceof Error) throw error;
      throw new Error("the MCP client failed", { cause: error });
    }
  }

  function acquire(
    session: string,
    target: Extract<ConnectorTarget, { transport: "stdio" }>,
    env: Readonly<Record<string, string>>,
  ): Promise<LiveChild> {
    let slot = slots.get(session);
    if (slot === undefined) {
      slot = freshSlot();
      slots.set(session, slot);
    }
    if (slot.retryAt !== null && clock.now() < slot.retryAt) throw new DeferredStart();
    if (slot.child !== null && processAlive(slot.child.transport.pid)) return Promise.resolve(slot.child);
    if (slot.child !== null) slot.child = null;
    if (slot.starting !== null) return slot.starting;
    const current = slot;
    const starting = connectChild(session, target, env).then(
      (live) => {
        current.starting = null;
        if (slots.get(session) !== current) {
          closing.push(shutdown(live));
          throw new Error(STDIO_START_ERROR);
        }
        current.child = live;
        current.backoffMs = BACKOFF_START_MS;
        current.retryAt = null;
        return live;
      },
      (error: unknown) => {
        current.starting = null;
        current.child = null;
        armBackoff(session, current);
        throw error instanceof Error ? error : new Error("the MCP client failed");
      },
    );
    current.starting = starting;
    return starting;
  }

  async function connectChild(
    session: string | undefined,
    target: Extract<ConnectorTarget, { transport: "stdio" }>,
    env: Readonly<Record<string, string>>,
  ): Promise<LiveChild> {
    const slot = session === undefined ? undefined : slots.get(session);
    const [{ Client }, { StdioClientTransport }] = await Promise.all([mcpClient(), mcpClientStdio()]);
    const client = buildClient(Client, session);
    const transport = new StdioClientTransport({
      command: target.command,
      args: [...target.args],
      env: childEnv(daemonEnv, env),
      stderr: "pipe",
      ...(target.cwd === null ? {} : { cwd: resolve(dataDir, target.cwd) }),
    });
    discardStderr(transport);
    const live = { client, transport };
    if (slot !== undefined) slot.inflight = live;
    try {
      await client.connect(transport);
      if (slot !== undefined) slot.child = live;
      return live;
    } catch (error) {
      await shutdown(live);
      if (error instanceof Error) throw error;
      throw new Error("the MCP client failed", { cause: error });
    } finally {
      if (slot?.inflight === live) slot.inflight = null;
    }
  }

  function armBackoff(session: string, slot: Slot): void {
    if (slots.get(session) !== slot) return;
    const delay = slot.backoffMs;
    slot.retryAt = clock.now() + delay;
    slot.backoffMs = Math.min(delay * 2, BACKOFF_CAP_MS);
  }

  function dropChild(session: string): void {
    const slot = slots.get(session);
    if (slot === undefined) return;
    const child = slot.child;
    slot.child = null;
    slot.cancelIdle?.();
    slot.cancelIdle = null;
    if (child !== null) closing.push(shutdown(child));
    armBackoff(session, slot);
  }

  function armIdle(session: string): void {
    const slot = slots.get(session);
    if (slot === undefined || slot.child === null) return;
    slot.cancelIdle?.();
    slot.cancelIdle = clock.after(IDLE_MS, () => {
      stop(session);
    });
  }

  function buildClient(ClientClass: typeof import("@modelcontextprotocol/client").Client, session: string | undefined): Client {
    const notify = session !== undefined ? onToolsChanged : undefined;
    return new ClientClass(
      { name: "classify", version: "0.0.0" },
      {
        versionNegotiation: { mode: negotiation },
        inputRequired: { autoFulfill: false },
        ...(notify === undefined || session === undefined
          ? {}
          : {
              listChanged: {
                tools: {
                  debounceMs: 0,
                  onChanged(error, tools) {
                    if (error !== null || tools === null) return;
                    notify(session, tools.map((tool) => toToolList(tool)));
                  },
                },
              },
            }),
      },
    );
  }

  return { listTools, callTool, deferred, stop, close };
}

async function shutdown(live: LiveChild): Promise<void> {
  const pid = live.transport.pid;
  signal(pid, "SIGTERM");
  await live.client.close().catch(() => undefined);
  if (processAlive(pid)) signal(pid, "SIGKILL");
}

function signal(pid: number | null, name: NodeJS.Signals): void {
  if (pid === null) return;
  try {
    process.kill(pid, name);
  } catch (error) {
    if (isGone(error)) return;
    throw error;
  }
}

function isGone(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ESRCH";
}

function processAlive(pid: number | null): boolean {
  if (pid === null) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function discardStderr(transport: StdioClientTransport): void {
  const stream = transport.stderr;
  if (stream === null) return;
  stream.on("data", () => undefined);
  stream.on("error", () => undefined);
}

function freshSlot(): Slot {
  return {
    child: null,
    inflight: null,
    starting: null,
    backoffMs: BACKOFF_START_MS,
    retryAt: null,
    cancelIdle: null,
  };
}

function listedOk(tools: McpToolList[], icons: readonly DeclaredIcon[]): { ok: true; tools: McpToolList[]; icons: readonly DeclaredIcon[] } {
  return { ok: true, tools, icons };
}

function calledOk(result: unknown): { ok: true; result: unknown } {
  return { ok: true, result };
}

async function failure(error: unknown): Promise<{
  ok: false;
  error: string;
  kind: FailureKind;
  deferred?: boolean;
  scope?: string;
}> {
  if (error instanceof DeferredStart) return { ok: false, error: STDIO_START_ERROR, kind: "error", deferred: true };
  const classified = await classify(error);
  return {
    ok: false,
    error: classified.message,
    kind: classified.kind,
    ...(classified.scope === undefined ? {} : { scope: classified.scope }),
  };
}

async function listFailure(error: unknown): Promise<Awaited<ReturnType<typeof failure>> & { kind: "auth" | "permission" | "error" }> {
  const failed = await failure(error);
  return failed.kind === "call" ? { ...failed, kind: "error" } : { ...failed, kind: failed.kind };
}

async function classify(error: unknown): Promise<{ kind: FailureKind; message: string; scope?: string }> {
  const { UnauthorizedError, InsufficientScopeError, UrlElicitationRequiredError, SdkHttpError, ProtocolError, INVALID_PARAMS, METHOD_NOT_FOUND } = await mcpClient();
  if (error instanceof UnauthorizedError) return { kind: "auth", message: error.message };
  if (error instanceof InsufficientScopeError) {
    const description = error.errorDescription;
    const message = description !== undefined && description.length > 0 ? description : error.message;
    const scope = error.requiredScope;
    return {
      kind: "permission",
      message,
      ...(scope === undefined || scope.length === 0 ? {} : { scope }),
    };
  }
  if (error instanceof UrlElicitationRequiredError) return { kind: "permission", message: error.message };
  if (error instanceof SdkHttpError && error.status === 401) return { kind: "auth", message: error.message };
  if (error instanceof ProtocolError && (error.code === INVALID_PARAMS || error.code === METHOD_NOT_FOUND)) {
    return { kind: "call", message: error.message };
  }
  if (error instanceof Error) return { kind: "error", message: error.message.length > 0 ? error.message : "the MCP client failed" };
  return { kind: "error", message: "the MCP client failed" };
}

function toToolList(tool: {
  name: string;
  title?: string | undefined;
  description?: string | undefined;
  inputSchema?: unknown;
  annotations?: {
    readOnlyHint?: boolean | undefined;
    destructiveHint?: boolean | undefined;
  } | undefined;
}): McpToolList {
  const readOnlyHint = tool.annotations?.readOnlyHint === true;
  const destructiveHint = tool.annotations?.destructiveHint === true;
  return {
    name: tool.name,
    title: tool.title ?? tool.name,
    description: tool.description ?? "",
    inputSchema: tool.inputSchema,
    ...(readOnlyHint ? { readOnlyHint: true } : {}),
    ...(destructiveHint ? { destructiveHint: true } : {}),
  };
}

