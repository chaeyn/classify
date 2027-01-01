import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FakeSdk, apiError, apiRetry, assistantText, callMcpServer, init, streamEvent, success, tick } from "../../engines/claude-sdk-fake.test-util.js";
import { agentProvider, setAgentLog } from "./index.js";
import { streamSdk, type SdkTurnAccount } from "./sdk.js";
import { Cancelled, type ModelEvent, type ModelRequest } from "../types.js";
import { API_STATUS } from "./api-status.js";
import { AgentError } from "./error.js";

const KEY = "sk-ant-api03-MAINKEY-0123456789abcdef";
const ACCOUNT: SdkTurnAccount = { id: "anthropic-key", provider: "claude", wire: "agent", sdk: { apiKey: KEY } };
const REQUEST: ModelRequest = { model: "claude-sonnet-test", system: "You are Maru.", messages: [{ role: "user", text: "hello" }] };

async function collect(stream: AsyncIterable<ModelEvent>): Promise<ModelEvent[]> {
  const events: ModelEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

describe("the API-key main model on the Agent SDK", () => {
  it("streams the answer, usage, and a done event", async () => {
    const sdk = new FakeSdk();
    sdk.onQuery = (query) => {
      query.push(init(), assistantText("Hi there"), success("Hi there"));
    };
    const events = await collect(streamSdk(REQUEST, ACCOUNT, { cwd: "/tmp" }, { sdk, env: { PATH: "/bin" } }));
    expect(events.map((event) => event.type)).toEqual(["text", "usage", "done"]);
    expect(events[0]).toEqual({ type: "text", text: "Hi there" });
    expect(events[1]).toEqual({ type: "usage", input: 13, output: 5, cacheRead: 2, cacheWrite: 1, costUsd: 0.01 });
    expect(events[2]).toMatchObject({ type: "done", stop: "end" });
    expect(sdk.last.inputs).toEqual(["hello"]);
  });

  it("gives an SDK turn its scratch TMPDIR when the caller names one", async () => {
    const root = mkdtempSync(join(tmpdir(), "classify-sdk-scratch-"));
    try {
      const scratch = join(root, "tmp", "bots", "bot-1");
      const sdk = new FakeSdk();
      sdk.onQuery = (query) => {
        query.push(success("ok"));
      };
      await collect(streamSdk(REQUEST, ACCOUNT, { cwd: join(root, "bot"), scratchDir: scratch }, { sdk, env: {} }));
      expect(sdk.last.options.env["TMPDIR"]).toBe(scratch);
      expect(statSync(scratch).mode & 0o777).toBe(0o700);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("sends an attached image to the model as a picture", async () => {
    const sdk = new FakeSdk();
    sdk.onQuery = (query) => {
      query.push(success("seen"));
    };
    const request: ModelRequest = {
      ...REQUEST,
      messages: [{ role: "user", text: "what is this", images: [{ mediaType: "image/png", data: "aGVsbG8=", name: "a.png" }] }],
    };
    await collect(streamSdk(request, ACCOUNT, { cwd: "/tmp" }, { sdk, env: {} }));
    const sent = JSON.parse(sdk.last.inputs[0] ?? "[]") as { type: string; source?: { media_type: string; data: string } }[];
    const image = sent.find((block) => block.type === "image");
    expect(image?.source).toEqual({ type: "base64", media_type: "image/png", data: "aGVsbG8=" });
    expect(sdk.last.closed).toBe(true);
  });

  it("reports the cost of the turn on its usage event", async () => {
    const sdk = new FakeSdk();
    sdk.onQuery = (query) => {
      query.push(success("ok", {}, 0.25));
    };
    const events = await collect(streamSdk(REQUEST, ACCOUNT, { cwd: "/tmp" }, { sdk, env: {} }));
    expect(events.filter((event) => event.type === "usage")).toEqual([
      { type: "usage", input: 13, output: 5, cacheRead: 2, cacheWrite: 1, costUsd: 0.25 },
    ]);
  });

  it("runs tools, system prompt, and the key the way the contract says", async () => {
    const sdk = new FakeSdk();
    sdk.onQuery = (query) => {
      query.push(success());
    };
    await collect(streamSdk(REQUEST, ACCOUNT, { cwd: "/tmp" }, { sdk, env: { PATH: "/bin", CLAUDE_CODE_OAUTH_TOKEN: "subscription" } }));
    const options = sdk.last.options;
    expect(options.env["ANTHROPIC_API_KEY"]).toBe(KEY);
    expect(options.env["CLAUDE_CODE_OAUTH_TOKEN"]).toBeUndefined();
    expect(options.tools).toEqual([]);
    expect(options.allowedTools).toEqual(["mcp__maru"]);
    expect(options.settingSources).toEqual([]);
    expect(options.plugins).toBeUndefined();
    expect(options.pluginDelivery).toBeUndefined();
    expect(options.strictMcpConfig).toBe(true);
    expect(options.mcpServers?.["maru"]?.type).toBe("sdk");
    expect(options.persistSession).toBe(false);
    expect(options.systemPrompt).toBe("You are Maru.");
    expect(options.model).toBe("claude-sonnet-test");
    const { env, ...rest } = options;
    void env;
    expect(JSON.stringify(rest)).not.toContain(KEY);
  });

  it("serves Maru tools from the in-process MCP server and hands the narration to the tool call", async () => {
    const sdk = new FakeSdk();
    const seen: unknown[] = [];
    sdk.onQuery = (query) => {
      query.push(assistantText("Let me look."));
      void (async () => {
        await tick();
        const replies = await callMcpServer(query.options.mcpServers?.["maru"], [
          { method: "initialize", params: { protocolVersion: "2025-06-18" } },
          { method: "tools/list", params: {} },
          { method: "tools/call", params: { name: "read", arguments: { path: "notes.md" } } },
        ]);
        seen.push(replies);
        query.push(success("done"));
      })();
    };
    const events = await collect(
      streamSdk(REQUEST, ACCOUNT, {
        cwd: "/tmp",
        runTool: (call) => {
          seen.push(call);
          return Promise.resolve({ text: "file body", isError: false });
        },
      }, { sdk, env: {} }),
    );
    expect(events.map((event) => event.type)).toContain("text_taken");
    expect(seen[0]).toMatchObject({ name: "read", arguments: { path: "notes.md" }, narration: "Let me look." });
    const replies = seen[1] as { tools?: { name: string }[]; content?: { text: string }[] }[];
    expect(replies[1]?.tools?.map((tool) => tool.name)).toEqual(expect.arrayContaining(["read", "shell"]));
    expect(replies[2]).toMatchObject({ content: [{ type: "text", text: "file body" }], isError: false });
  });

  it("streams partial text chunks immediately and does not repeat the trailing assistant message", async () => {
    const sdk = new FakeSdk();
    sdk.onQuery = (query) => {
      query.push(
        streamEvent({ type: "message_start" }),
        streamEvent({ type: "content_block_delta", delta: { type: "text_delta", text: "Hel" } }),
      );
    };
    const iterator = streamSdk(REQUEST, ACCOUNT, { cwd: "/tmp" }, { sdk, env: {} })[Symbol.asyncIterator]();
    const first = await iterator.next();
    expect(first.value).toEqual({ type: "text", text: "Hel" });
    sdk.last.push(
      streamEvent({ type: "content_block_delta", delta: { type: "text_delta", text: "lo" } }),
      streamEvent({ type: "message_stop" }),
      assistantText("Hello"),
      success("Hello"),
    );
    const rest: ModelEvent[] = [];
    for (;;) {
      const step = await iterator.next();
      if (step.done === true) break;
      rest.push(step.value);
    }
    expect(rest.map((event) => event.type)).toEqual(["text", "usage", "done"]);
    expect(rest[0]).toEqual({ type: "text", text: "lo" });
    expect(rest[1]).toEqual({ type: "usage", input: 13, output: 5, cacheRead: 2, cacheWrite: 1, costUsd: 0.01 });
    expect(rest[2]).toMatchObject({ type: "done", stop: "end" });
  });

  it("emits activity for thinking and tool-input partial events and ignores subagent stream events", async () => {
    const sdk = new FakeSdk();
    sdk.onQuery = (query) => {
      query.push(
        streamEvent({ type: "message_start" }),
        streamEvent({ type: "content_block_delta", delta: { type: "thinking_delta", thinking: "thinking" } }),
        streamEvent({ type: "content_block_delta", delta: { type: "input_json_delta", partial_json: "{}" } }),
        streamEvent({ type: "content_block_delta", delta: { type: "text_delta", text: "hidden" } }, "toolu-1"),
        streamEvent({ type: "content_block_delta", delta: { type: "thinking_delta", thinking: "hidden" } }, "toolu-1"),
        success("done"),
      );
    };
    const events = await collect(streamSdk(REQUEST, ACCOUNT, { cwd: "/tmp" }, { sdk, env: {} }));
    expect(events.map((event) => event.type)).toEqual(["activity", "activity", "usage", "done"]);
  });

  it("streams narration that a tool call takes once without repeating the consolidated assistant message", async () => {
    const sdk = new FakeSdk();
    const seen: unknown[] = [];
    sdk.onQuery = (query) => {
      query.push(
        streamEvent({ type: "message_start" }),
        streamEvent({ type: "content_block_delta", delta: { type: "text_delta", text: "Let me look." } }),
        streamEvent({ type: "message_stop" }),
        assistantText("Let me look."),
      );
      void (async () => {
        await tick();
        const replies = await callMcpServer(query.options.mcpServers?.["maru"], [
          { method: "tools/call", params: { name: "read", arguments: { path: "notes.md" } } },
        ]);
        seen.push(replies);
        query.push(success("done"));
      })();
    };
    const events = await collect(
      streamSdk(REQUEST, ACCOUNT, {
        cwd: "/tmp",
        runTool: (call) => {
          seen.push(call);
          return Promise.resolve({ text: "file body", isError: false });
        },
      }, { sdk, env: {} }),
    );
    expect(events.filter((event) => event.type === "text")).toEqual([{ type: "text", text: "Let me look." }]);
    expect(events.map((event) => event.type)).toContain("text_taken");
    expect(seen[0]).toMatchObject({ name: "read", arguments: { path: "notes.md" }, narration: "Let me look." });
  });

  it("fails an API error with its HTTP status and classifies a rejected key as auth", async () => {
    const sdk = new FakeSdk();
    sdk.onQuery = (query) => {
      query.push(apiError(`API Error: 401 invalid x-api-key ${KEY}`, 401));
    };
    const error = await collect(streamSdk(REQUEST, ACCOUNT, { cwd: "/tmp" }, { sdk, env: {} })).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(AgentError);
    expect((error as Error).message).not.toContain(KEY);
    expect(agentProvider.classify(error)).toMatchObject({ failure: "auth", action: "skip", skip: "until-fixed" });
  });

  it.each([
    [429, "rate_limit", "retry"],
    [529, "overload", "retry"],
    [404, "model_not_found", "skip"],
  ])("classifies HTTP %i as %s", async (status, failure, action) => {
    const sdk = new FakeSdk();
    sdk.onQuery = (query) => {
      query.push(apiError(`API Error: ${String(status)} problem`, status));
    };
    const error = await collect(streamSdk(REQUEST, ACCOUNT, { cwd: "/tmp" }, { sdk, env: {} })).catch((caught: unknown) => caught);
    expect(agentProvider.classify(error)).toMatchObject({ failure, action });
  });

  it("stops quietly when the turn is cancelled", async () => {
    const sdk = new FakeSdk();
    const controller = new AbortController();
    sdk.onQuery = (query) => {
      query.push(assistantText("working"));
    };
    const stream = streamSdk({ ...REQUEST, signal: controller.signal }, ACCOUNT, { cwd: "/tmp" }, { sdk, env: {} });
    const done = collect(stream);
    await tick();
    controller.abort();
    await expect(done).resolves.toBeDefined();
    expect(sdk.last.interrupts).toBeGreaterThan(0);
  });

  it("reports an interrupt the user did not ask for as a cancelled turn", async () => {
    const sdk = new FakeSdk();
    sdk.onQuery = (query) => {
      void query.interrupt();
    };
    const error = await collect(streamSdk(REQUEST, ACCOUNT, { cwd: "/tmp" }, { sdk, env: {} })).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Cancelled);
  });

  it("forwards a valid effort to the SDK and omits invalid or empty effort", async () => {
    for (const [effort, expected] of [
      ["low", "low"],
      ["medium", "medium"],
      ["high", "high"],
      ["xhigh", "xhigh"],
      ["max", "max"],
      ["", undefined],
      ["urgent", undefined],
    ] as const) {
      const sdk = new FakeSdk();
      sdk.onQuery = (query) => {
        query.push(success("ok"));
      };
      await collect(streamSdk({ ...REQUEST, effort }, ACCOUNT, { cwd: "/tmp" }, { sdk, env: {} }));
      expect(sdk.last.options.effort).toBe(expected);
      if (expected === undefined) expect("effort" in sdk.last.options).toBe(false);
    }
  });

  it("logs a scrubbed warning for an SDK api_retry and recovers below the fast-fail attempt", async () => {
    const logged: { level: string; event: string; fields: Readonly<Record<string, string | number>> }[] = [];
    setAgentLog((level, event, fields) => {
      logged.push({ level, event, fields });
    });
    try {
      const sdk = new FakeSdk();
      sdk.onQuery = (query) => {
        query.push(apiRetry(429, 2, { error: `HTTP 429 rate limited ${KEY}` }), assistantText("Hi there"), success("Hi there"));
      };
      const events = await collect(
        streamSdk(REQUEST, ACCOUNT, { conversation: { id: "conv-1", bot: "bot-1" }, cwd: "/tmp" }, { sdk, env: {} }),
      );
      expect(events.map((event) => event.type)).toEqual(["text", "usage", "done"]);
      const warning = logged.find((entry) => entry.event === "claude sdk api_retry");
      expect(warning?.level).toBe("warn");
      expect(warning?.fields).toMatchObject({
        status: 429,
        attempt: 2,
        maxRetries: 10,
        retryDelayMs: 2_000,
        conversation: "conv-1",
        account: ACCOUNT.id,
        model: "claude-sonnet-test",
      });
      expect(String(warning?.fields.message)).toContain("[redacted]");
      expect(JSON.stringify(warning?.fields)).not.toContain(KEY);
    } finally {
      setAgentLog(null);
    }
  });

  it.each([
    [429, "rate_limit"],
    [529, "overload"],
  ] as const)("fast-fails HTTP %i api_retry at attempt 3 before output as %s", async (status, failure) => {
    const sdk = new FakeSdk();
    sdk.onQuery = (query) => {
      query.push(apiRetry(status, 3));
    };
    const error = await collect(streamSdk(REQUEST, ACCOUNT, { cwd: "/tmp" }, { sdk, env: {} })).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(AgentError);
    expect((error as AgentError).data).toEqual({ [API_STATUS]: status });
    expect(sdk.last.closed).toBe(true);
    expect(agentProvider.classify(error)).toMatchObject({ failure, action: "retry" });
  });

  it("does not fast-fail api_retry after text has started in the turn", async () => {
    const sdk = new FakeSdk();
    sdk.onQuery = (query) => {
      query.push(
        streamEvent({ type: "message_start" }),
        streamEvent({ type: "content_block_delta", delta: { type: "text_delta", text: "Partial" } }),
        apiRetry(429, 3),
        assistantText("Partial answer"),
        success("Partial answer"),
      );
    };
    const events = await collect(streamSdk(REQUEST, ACCOUNT, { cwd: "/tmp" }, { sdk, env: {} }));
    expect(events.filter((event) => event.type === "text")).toEqual([{ type: "text", text: "Partial" }]);
    expect(events.filter((event) => event.type === "done")).toHaveLength(1);
  });

  it("does not fast-fail api_retry after a tool call has started in the turn", async () => {
    const sdk = new FakeSdk();
    sdk.onQuery = (query) => {
      void (async () => {
        await tick();
        await callMcpServer(query.options.mcpServers?.["maru"], [
          { method: "tools/call", params: { name: "read", arguments: { path: "notes.md" } } },
        ]);
        query.push(apiRetry(529, 4), assistantText("After tool"), success("After tool"));
      })();
    };
    const events = await collect(
      streamSdk(REQUEST, ACCOUNT, {
        cwd: "/tmp",
        runTool: () => Promise.resolve({ text: "file body", isError: false }),
      }, { sdk, env: {} }),
    );
    expect(events.filter((event) => event.type === "text")).toEqual([{ type: "text", text: "After tool" }]);
    expect(events.filter((event) => event.type === "done")).toHaveLength(1);
  });

  it("logs a scrubbed warning for an SDK api_error and still finishes when it recovers", async () => {
    const logged: { level: string; event: string; fields: Readonly<Record<string, string | number>> }[] = [];
    setAgentLog((level, event, fields) => {
      logged.push({ level, event, fields });
    });
    try {
      const sdk = new FakeSdk();
      sdk.onQuery = (query) => {
        query.push(
          { type: "system", subtype: "api_error", error: `HTTP 429 rate limited ${KEY}`, status: 429, retryAttempt: 2, retryInMs: 1_500 },
          assistantText("Hi there"),
          success("Hi there"),
        );
      };
      const events = await collect(
        streamSdk(REQUEST, ACCOUNT, { conversation: { id: "conv-1", bot: "bot-1" }, cwd: "/tmp" }, { sdk, env: {} }),
      );
      expect(events.map((event) => event.type)).toEqual(["text", "usage", "done"]);
      const warning = logged.find((entry) => entry.event === "claude sdk api_error");
      expect(warning?.level).toBe("warn");
      expect(warning?.fields).toMatchObject({
        status: 429,
        retryAttempt: 2,
        retryInMs: 1_500,
        conversation: "conv-1",
        account: ACCOUNT.id,
        model: "claude-sonnet-test",
      });
      expect(String(warning?.fields.message)).toContain("[redacted]");
      expect(JSON.stringify(warning?.fields)).not.toContain(KEY);
    } finally {
      setAgentLog(null);
    }
  });
});
