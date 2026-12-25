import type { SdkApi, SdkMcpServer, SdkMcpServerOptions, SdkMcpTool, SdkOptions, SdkQuery, SdkStartupParams, SdkUserInput, SdkWarmQuery } from "./claude-sdk.js";
import type { SdkMessage } from "./claude-sdk-events.js";

export const SESSION = "11111111-1111-4111-8111-111111111111";

export function init(model = "claude-test"): SdkMessage {
  return { type: "system", subtype: "init", model, session_id: SESSION };
}

export function assistantText(text: string): SdkMessage {
  return { type: "assistant", session_id: SESSION, parent_tool_use_id: null, message: { content: [{ type: "text", text }] } };
}

export function streamEvent(event: Record<string, unknown>, parentToolUseId: string | null = null): SdkMessage {
  return { type: "stream_event", session_id: SESSION, parent_tool_use_id: parentToolUseId, event };
}

export function toolUse(id: string, name: string, input: Record<string, unknown>): SdkMessage {
  return { type: "assistant", session_id: SESSION, parent_tool_use_id: null, message: { content: [{ type: "tool_use", id, name, input }] } };
}

export function toolResult(id: string, isError: boolean): SdkMessage {
  return {
    type: "user",
    session_id: SESSION,
    parent_tool_use_id: null,
    message: { content: [{ type: "tool_result", tool_use_id: id, content: "x", is_error: isError }] },
  };
}

export function success(text = "done", usage: Record<string, number> = {}, cost = 0.01): SdkMessage {
  return {
    type: "result",
    subtype: "success",
    is_error: false,
    result: text,
    session_id: SESSION,
    total_cost_usd: cost,
    usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 2, cache_creation_input_tokens: 1, ...usage },
  };
}

export function apiError(text: string, status = 401): SdkMessage {
  return {
    type: "result",
    subtype: "success",
    is_error: true,
    result: text,
    api_error_status: status,
    session_id: SESSION,
    total_cost_usd: 0,
    usage: {},
  };
}

export function apiRetry(status: number, attempt: number, extra: Record<string, unknown> = {}): SdkMessage {
  return {
    type: "system",
    subtype: "api_retry",
    attempt,
    max_retries: 10,
    retry_delay_ms: 2_000,
    error_status: status,
    error: "temporary upstream failure",
    session_id: SESSION,
    ...extra,
  };
}

export function executionError(errors: string[]): SdkMessage {
  return { type: "result", subtype: "error_during_execution", is_error: true, errors, session_id: SESSION, total_cost_usd: 0, usage: {} };
}

export function aborted(): SdkMessage {
  return {
    type: "result",
    subtype: "error_during_execution",
    is_error: true,
    terminal_reason: "aborted_streaming",
    errors: [],
    session_id: SESSION,
    total_cost_usd: 0,
    usage: {},
  };
}

export class FakeQuery implements SdkQuery {
  readonly inputs: string[] = [];
  interrupts = 0;
  closed = false;
  private readonly queue: SdkMessage[] = [];
  private wake: (() => void) | null = null;
  private done = false;
  private crashed: Error | null = null;

  readonly options: SdkOptions;

  constructor(options: SdkOptions, prompt: string | AsyncIterable<SdkUserInput>) {
    this.options = options;
    if (typeof prompt === "string") this.inputs.push(prompt);
    else void this.read(prompt);
  }

  push(...messages: SdkMessage[]): void {
    this.queue.push(...messages);
    this.poke();
  }

  end(): void {
    this.done = true;
    this.poke();
  }

  crash(error: Error): void {
    this.crashed = error;
    this.poke();
  }

  interrupt(): Promise<unknown> {
    this.interrupts += 1;
    this.push(aborted());
    return Promise.resolve(undefined);
  }

  close(): void {
    this.closed = true;
    this.end();
  }

  [Symbol.asyncIterator](): AsyncIterator<SdkMessage> {
    return {
      next: async (): Promise<IteratorResult<SdkMessage>> => {
        for (;;) {
          const item = this.queue.shift();
          if (item !== undefined) return { value: item, done: false };
          if (this.crashed !== null) throw this.crashed;
          if (this.done) return { value: undefined, done: true };
          await new Promise<void>((resolve) => {
            this.wake = resolve;
          });
        }
      },
    };
  }

  private async read(prompt: AsyncIterable<SdkUserInput>): Promise<void> {
    for await (const item of prompt) {
      this.inputs.push(typeof item.message.content === "string" ? item.message.content : JSON.stringify(item.message.content));
      this.poke();
    }
  }

  private poke(): void {
    const wake = this.wake;
    this.wake = null;
    if (wake !== null) wake();
  }
}

class FakeWarmQuery implements SdkWarmQuery {
  readonly options: SdkOptions;
  queried = false;
  closed = false;
  failure: Error | null = null;
  private readonly sdk: FakeSdk;

  constructor(options: SdkOptions, sdk: FakeSdk) {
    this.options = options;
    this.sdk = sdk;
  }

  die(error = new Error("the parked process exited")): void {
    this.failure = error;
  }

  query(prompt: string | AsyncIterable<SdkUserInput>): SdkQuery {
    if (this.queried) throw new Error("WarmQuery.query() can only be called once");
    this.queried = true;
    if (this.closed) throw new Error("the parked process is closed");
    const query = new FakeQuery(this.options, prompt);
    this.sdk.queries.push(query);
    if (this.failure !== null) query.crash(this.failure);
    else this.sdk.onQuery?.(query);
    return query;
  }

  close(): void {
    this.closed = true;
  }
}

export class FakeSdk implements SdkApi {
  readonly queries: FakeQuery[] = [];
  readonly warms: FakeWarmQuery[] = [];
  onQuery: ((query: FakeQuery) => void) | null = null;
  failStartup: Error | null = null;

  query(params: { readonly prompt: string | AsyncIterable<SdkUserInput>; readonly options: SdkOptions }): SdkQuery {
    const query = new FakeQuery(params.options, params.prompt);
    this.queries.push(query);
    this.onQuery?.(query);
    return query;
  }

  startup(params?: SdkStartupParams): Promise<SdkWarmQuery> {
    if (this.failStartup !== null) return Promise.reject(this.failStartup);
    const options = params?.options;
    if (options === undefined) return Promise.reject(new Error("startup needs options"));
    const warm = new FakeWarmQuery(options, this);
    this.warms.push(warm);
    return Promise.resolve(warm);
  }

  createSdkMcpServer(options: SdkMcpServerOptions): SdkMcpServer {
    const tools = new Map(options.tools.map((tool) => [tool.name, tool]));
    return { type: "sdk", name: options.name, instance: { tools } };
  }

  get last(): FakeQuery {
    const query = this.queries.at(-1);
    if (query === undefined) throw new Error("no query was started");
    return query;
  }
}

export async function tick(times = 3): Promise<void> {
  for (let index = 0; index < times; index += 1) await new Promise<void>((resolve) => setImmediate(resolve));
}

export async function callMcpServer(server: unknown, calls: readonly { readonly method: string; readonly params: unknown }[]): Promise<unknown[]> {
  const config = server as { readonly type?: unknown; readonly name?: unknown; readonly instance?: unknown };
  const instance = config.instance as { readonly tools?: ReadonlyMap<string, SdkMcpTool> } | undefined;
  if (config.type !== "sdk" || instance?.tools === undefined) throw new Error("not an in-process MCP server");
  const tools = instance.tools;
  const replies: unknown[] = [];
  for (const call of calls) {
    if (call.method === "initialize") {
      replies.push({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: config.name, version: "0.0.0" } });
      continue;
    }
    if (call.method === "tools/list") {
      replies.push({ tools: [...tools.values()].map((tool) => ({ name: tool.name, description: tool.description, inputSchema: tool.parameters })) });
      continue;
    }
    if (call.method === "tools/call") {
      const params = call.params as { readonly name?: unknown; readonly arguments?: unknown } | undefined;
      const name = typeof params?.name === "string" ? params.name : "";
      const tool = tools.get(name);
      if (tool === undefined) {
        replies.push({ content: [{ type: "text", text: `no tool ${name}` }], isError: true });
        continue;
      }
      replies.push(await tool.handler(params?.arguments ?? {}, {}));
      continue;
    }
    replies.push(undefined);
  }
  return replies;
}
