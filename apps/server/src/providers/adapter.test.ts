import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MODEL_TOOLS } from "../tools/catalog.js";
import { parseSse } from "./sse.js";
import { reduceWire, type FailureCase, type Wire } from "./reduce.js";
import { buildRequest } from "./request.js";
import { chatProvider } from "./chat.js";
import { messagesProvider } from "./messages.js";
import { responsesProvider } from "./responses.js";
import { classifyChatCompletions, classifyMessages, classifyResponses, safeMessage } from "./classify.js";
import { buildPlanRequest } from "./responses.js";
import { Cancelled, ProviderError, type FetchLike, type HttpAccount, type ModelEvent, type ModelRequest, type Provider } from "./types.js";

const CANARY = "sk-test-canary-7f3a9c2e1b84d0aa91";
const fixtures = path.join(import.meta.dirname, "../../proofs/wire/fixtures");
const read = (name: string): string => readFileSync(path.join(fixtures, name), "utf8");

const ACTION: Record<FailureCase, "retry" | "skip" | "compact" | "stop"> = {
  rate_limit: "retry",
  overload: "retry",
  auth: "skip",
  quota: "skip",
  model_not_found: "skip",
  context_too_long: "compact",
  refusal: "stop",
  invalid_request: "stop",
};

type ErrorFixture = {
  wire: Wire;
  case: FailureCase;
  status: number;
  headers: Record<string, string>;
  body: unknown;
  signal: { retryAfterSeconds?: number };
};

const recorded = JSON.parse(read("errors.json")) as ErrorFixture[];

function accountFor(wire: "messages" | "responses"): HttpAccount {
  return {
    id: "work",
    provider: wire === "messages" ? "anthropic" : "openai",
    wire,
    baseUrl: wire === "messages" ? "https://api.anthropic.com/v1" : "https://api.openai.com/v1",
    apiKey: CANARY,
  };
}

function providerFor(wire: "messages" | "responses"): Provider {
  return wire === "messages" ? messagesProvider : responsesProvider;
}

async function collect(stream: AsyncIterable<ModelEvent>): Promise<ModelEvent[]> {
  const events: ModelEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

function sseResponse(text: string, status = 200, headers?: Record<string, string>): Response {
  return new Response(text, headers === undefined ? { status } : { status, headers });
}

function httpUrl(input: Parameters<FetchLike>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function bodyText(body: unknown): string {
  return typeof body === "string" ? body : "";
}

function asFetch(respond: (url: string, init?: RequestInit) => Response): FetchLike {
  return (input, init) => Promise.resolve(respond(httpUrl(input), init));
}

describe("fixture streams", () => {
  it.each([
    ["messages", "anthropic-tool-turn"],
    ["messages", "anthropic-overloaded-midstream"],
    ["messages", "anthropic-refusal"],
    ["messages", "anthropic-context-window"],
    ["responses", "openai-tool-turn"],
    ["responses", "openai-failed-midstream"],
    ["responses", "openai-refusal"],
    ["responses", "openai-incomplete"],
  ] as const)("%s %s matches the shared reducer and ends with one done", async (wire, name) => {
    const text = read(`${wire}/${name}.sse`);
    const expected = reduceWire(wire, parseSse(text)).events;
    const events = await collect(providerFor(wire).stream({ model: "test-model", messages: [{ role: "user", text: "Hi" }] }, accountFor(wire), { fetch: asFetch(() => sseResponse(text)) }));
    expect(events).toEqual(expected);
    const dones = events.filter((event) => event.type === "done");
    expect(dones).toHaveLength(1);
    expect(events.at(-1)?.type).toBe("done");
    expect(JSON.stringify(events)).not.toContain(CANARY);
  });

  it("a stream that ends before the turn stops yields no done", async () => {
    const text = 'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Check"}}\n\n';
    const events = await collect(
      messagesProvider.stream(
        { model: "test-model", messages: [{ role: "user", text: "Hi" }] },
        accountFor("messages"),
        { fetch: asFetch(() => sseResponse(text)) },
      ),
    );
    expect(events).toEqual([{ type: "text", text: "Check" }]);
  });
});

describe("classify from recorded errors", () => {
  it.each(recorded.map((fixture) => [`${fixture.wire} ${fixture.case} ${String(fixture.status)}`, fixture] as const))(
    "%s",
    (_name, fixture) => {
      const classify =
        fixture.wire === "messages" ? classifyMessages : fixture.wire === "responses" ? classifyResponses : classifyChatCompletions;
      const failure = classify({ status: fixture.status, headers: fixture.headers, body: fixture.body });
      const header = fixture.headers["retry-after"];
      const retryAfter = fixture.signal.retryAfterSeconds ?? (header !== undefined && /^\d+$/.test(header) ? Number(header) : null);
      expect(failure.failure).toBe(fixture.case);
      expect(failure.action).toBe(ACTION[fixture.case]);
      expect(failure.retryAfterSeconds).toBe(retryAfter);
      expect(failure.message).not.toContain(CANARY);
      expect(failure.message).not.toMatch(/\n/);
    },
  );

  it("keeps an error code from a mid-stream failure when its type is also set", () => {
    const frames = parseSse(
      'data: {"type":"response.failed","response":{"status":"failed","error":{"code":"subscription_sharing_usage_limit_exceeded","type":"usage_limit_reached","message":"usage limit"}}}\n\n',
    );
    const done = reduceWire("responses", frames).events.at(-1);
    expect(done).toMatchObject({ type: "done", stop: "error" });
    expect(classifyResponses(done)).toMatchObject({ failure: "quota", action: "skip", skip: "ten-minutes" });
    const errorEvent = reduceWire("responses", parseSse('data: {"type":"error","code":"subscription_sharing_usage_limit_exceeded","message":"usage limit"}\n\n')).events.at(-1);
    expect(classifyResponses(errorEvent)).toMatchObject({ failure: "quota", action: "skip", skip: "ten-minutes" });
    const context = reduceWire(
      "responses",
      parseSse('data: {"type":"response.failed","response":{"status":"failed","error":{"code":"context_length_exceeded","type":"invalid_request_error","message":"too long"}}}\n\n'),
    ).events.at(-1);
    expect(classifyResponses(context)).toMatchObject({ failure: "context_too_long", action: "compact" });
  });

  it("classifies a refusal or a context-window stop, and refuses a normal stop", () => {
    expect(classifyMessages({ stop: "refusal", message: "no" })).toMatchObject({ failure: "refusal", action: "stop" });
    expect(classifyResponses({ stop: "content_filter" })).toMatchObject({ failure: "refusal", action: "stop" });
    expect(classifyMessages({ stop: "context_window" })).toMatchObject({ failure: "context_too_long", action: "compact" });
    expect(classifyResponses(new Cancelled())).toMatchObject({ failure: "cancelled", action: "stop" });
    const aborted = new Error("aborted");
    aborted.name = "AbortError";
    expect(classifyMessages(aborted)).toMatchObject({ failure: "cancelled", action: "stop" });
    expect(() => classifyMessages({ stop: "end" })).toThrow(/does not apply/);
    expect(() => classifyResponses({ stop: "tool_use" })).toThrow(/does not apply/);
    expect(() => classifyMessages({ stop: "max_tokens" })).toThrow(/does not apply/);
  });

  it("classifies the mid-stream done events from the fixtures", () => {
    const overloaded = reduceWire("messages", parseSse(read("messages/anthropic-overloaded-midstream.sse"))).events.at(-1);
    const failed = reduceWire("responses", parseSse(read("responses/openai-failed-midstream.sse"))).events.at(-1);
    const refusal = reduceWire("messages", parseSse(read("messages/anthropic-refusal.sse"))).events.at(-1);
    expect(classifyMessages(overloaded)).toMatchObject({ failure: "overload", action: "retry" });
    expect(classifyResponses(failed)).toMatchObject({ failure: "overload", action: "retry" });
    expect(classifyMessages(refusal)).toMatchObject({ failure: "refusal", action: "stop" });
    const tool = reduceWire("messages", parseSse(read("messages/anthropic-tool-turn.sse"))).events.at(-1);
    expect(() => classifyMessages(tool)).toThrow(/does not apply/);
  });

  const sharing = [
    ["subscription_sharing_usage_limit_exceeded", 429, "quota", "skip", "ten-minutes"],
    ["subscription_sharing_workplace_individual_usage_limit_exceeded", 429, "quota", "skip", "ten-minutes"],
    ["subscription_sharing_user_not_eligible", 403, "quota", "skip", "until-fixed"],
    ["subscription_sharing_invalid_user", 401, "auth", "skip", "until-fixed"],
    ["chatpass_v2_scope_not_authorized", 403, "auth", "skip", "until-fixed"],
    ["chatpass_v2_invalid_authorization_context", 403, "auth", "skip", "until-fixed"],
    ["subscription_sharing_unsupported_capability", 400, "invalid_request", "skip", "none"],
    ["subscription_sharing_route_not_supported", 403, "invalid_request", "skip", "none"],
    ["subscription_sharing_usage_unavailable", 503, "overload", "retry", undefined],
    ["subscription_sharing_user_unavailable", 503, "overload", "retry", undefined],
  ] as const;

  it.each(sharing)("%s is %s/%s", (code, status, failure, action, skip) => {
    const classified = classifyResponses({
      status,
      headers: { "retry-after": "30" },
      body: { error: { code, message: "limit reached", param: "temperature" } },
    });
    expect(classified.failure).toBe(failure);
    expect(classified.action).toBe(action);
    expect(classified.retryAfterSeconds).toBeNull();
    expect(classified.skip).toBe(skip);
    if (code === "subscription_sharing_unsupported_capability" || code === "subscription_sharing_route_not_supported") {
      expect(classified.message).toContain("temperature");
    }
  });

  it("classifies a sharing code on a failed response and on a provider error", () => {
    const failed = classifyResponses({
      type: "response.failed",
      response: { error: { code: "subscription_sharing_usage_limit_exceeded", message: "limit" } },
    });
    expect(failed).toMatchObject({ failure: "quota", action: "skip", skip: "ten-minutes", retryAfterSeconds: null });
    const providerError = new ProviderError("responses", "limit", 429, { "retry-after": "30" }, {
      error: { code: "subscription_sharing_usage_limit_exceeded", message: "limit" },
    });
    expect(classifyResponses(providerError)).toMatchObject({ failure: "quota", action: "skip", retryAfterSeconds: null });
    expect(classifyResponses({ error: { code: "subscription_sharing_user_unavailable" } })).toMatchObject({
      failure: "overload",
      action: "retry",
    });
    expect(classifyResponses({ status: 401, body: { error: { message: "no" } } }).failure).toBe("auth");
    expect(classifyResponses({ status: 403, body: { error: { message: "no" } } }).failure).toBe("auth");
    expect(classifyResponses({ status: 503, body: { error: { message: "down" } } }).failure).toBe("overload");
  });

  it("redacts a jwt and a refresh token field", () => {
    const jwt = "aaaaaaaaaa.bbbbbbbbbb.cccccccccc";
    expect(safeMessage(`token ${jwt}`)).not.toContain(jwt);
    expect(safeMessage("keep 1.2.3")).toContain("1.2.3");
    const refresh = "test-refresh-token-canary-bbbbbbbbbbbbbbbb";
    expect(safeMessage(`{"refresh_token":"${refresh}"}`)).not.toContain(refresh);
    expect(safeMessage(`{"refresh_token":"${refresh}"}`)).toContain("[redacted]");
  });
});

describe("request bodies", () => {
  const tools = [
    {
      name: "get_weather",
      description: "Look up the weather",
      parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"], additionalProperties: false },
    },
    {
      name: "get_time",
      description: "Look up the time",
      parameters: { type: "object", properties: {} },
    },
  ] as const;

  const request: ModelRequest = {
    model: "test-model",
    system: "",
    messages: [
      { role: "user", text: "Weather?" },
      {
        role: "assistant",
        text: "Checking.",
        toolCalls: [{ id: "toolu_01synthetic000000000001", name: "get_weather", arguments: "{\"city\":\"Testville\"}" }],
      },
      { role: "tool", callId: "toolu_01synthetic000000000001", text: "clear" },
    ],
    tools,
  };

  it("builds a messages body without sampling parameters", () => {
    const built = buildRequest("messages", request);
    expect(built.path).toBe("/messages");
    expect(built.body).toMatchObject({ model: "test-model", max_tokens: 4096, stream: true });
    expect(built.body).not.toHaveProperty("system");
    expect(built.body).not.toHaveProperty("temperature");
    const messages = built.body.messages as { role: string; content: unknown }[];
    expect(messages[2]).toEqual({
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "toolu_01synthetic000000000001", content: "clear" }],
    });
    const assistant = messages[1]?.content as { type: string; id?: string; input?: unknown }[];
    expect(assistant.find((block) => block.type === "tool_use")).toMatchObject({
      id: "toolu_01synthetic000000000001",
      input: { city: "Testville" },
    });
    expect(JSON.stringify(built.body.tools)).not.toContain("strict");
    expect(JSON.stringify(built.body)).not.toContain(CANARY);
  });

  it("builds a responses body that stores nothing and echoes output items", () => {
    const echoed: ModelRequest = {
      ...request,
      system: "be brief",
      messages: [
        { role: "user", text: "Weather?" },
        {
          role: "assistant",
          text: "Checking.",
          toolCalls: [{ id: "call_synthetic0000000001", name: "get_weather", arguments: "" }],
          output: [{ type: "function_call", call_id: "call_synthetic0000000001", name: "get_weather", arguments: "{}" }],
        },
        { role: "tool", callId: "call_synthetic0000000001", text: "clear" },
      ],
    };
    const built = buildRequest("responses", echoed);
    expect(built.body).toMatchObject({
      store: false,
      include: ["reasoning.encrypted_content"],
      max_output_tokens: 4096,
      instructions: "be brief",
    });
    expect(built.body).not.toHaveProperty("temperature");
    const input = built.body.input as { type?: string; call_id?: string }[];
    expect(input.some((item) => item.type === "function_call" && item.call_id === "call_synthetic0000000001")).toBe(true);
    expect(input.filter((item) => item.type === "function_call")).toHaveLength(1);
    expect(input.at(-1)).toEqual({ type: "function_call_output", call_id: "call_synthetic0000000001", output: "clear" });
    const sent = built.body.tools as { name: string; strict?: boolean }[];
    expect(sent.map((tool) => tool.strict)).toEqual([false, false]);
  });

  it("preserves optional tool parameters in Responses requests", () => {
    const withTools = { ...request, tools: MODEL_TOOLS };
    for (const { body } of [buildPlanRequest(withTools), buildRequest("responses", withTools)]) {
      const sent = body.tools as { name: string; strict: boolean; parameters: { required?: string[] } }[];
      expect(Object.fromEntries(sent.map(({ name, strict }) => [name, strict]))).toMatchObject({
        read: false,
        search: false,
        write: false,
        edit: false,
        shell: false,
      });
      expect(sent.map((tool) => tool.name).sort()).toEqual(["edit", "read", "search", "shell", "write"]);
      expect(sent.find((tool) => tool.name === "read")?.parameters.required).toEqual(["path"]);
    }
  });

  it("omits the plan preview fields and still sends max_output_tokens for an API key", async () => {
    const omitted = [
      "background",
      "conversation",
      "max_output_tokens",
      "max_tool_calls",
      "metadata",
      "moderation",
      "multi_agent",
      "prompt",
      "prompt_cache_retention",
      "safety_identifier",
      "temperature",
      "top_logprobs",
      "top_p",
      "truncation",
      "user",
      "previous_response_id",
    ];
    const planRequest: ModelRequest = { ...request, system: "be brief" };
    const built = buildPlanRequest(planRequest);
    for (const field of omitted) expect(built.body).not.toHaveProperty(field);
    expect(built.body).toMatchObject({
      model: "test-model",
      store: false,
      stream: true,
      instructions: "be brief",
      include: ["reasoning.encrypted_content"],
    });
    expect(JSON.stringify(built.body.input)).not.toContain('"role":"system"');
    expect(JSON.stringify(built.body.tools)).toContain("get_weather");
    expect(buildRequest("responses", planRequest).body).toHaveProperty("max_output_tokens");
    let seen = "";
    await collect(
      responsesProvider.stream(planRequest, { ...accountFor("responses"), plan: true }, {
        fetch: asFetch((_url, init) => {
          seen = bodyText(init?.body);
          return sseResponse('data: {"type":"ping"}\n\n');
        }),
      }),
    );
    const sentBody = JSON.parse(seen) as Record<string, unknown>;
    for (const field of omitted) expect(sentBody).not.toHaveProperty(field);
    expect(sentBody.store).toBe(false);
  });

  it("sends a subscription turn without explicit cache controls on the first attempt", async () => {
    const turn = { ...request, model: "gpt-6.3-astra", historyLength: request.messages.length, cacheKey: "k".repeat(32) };
    const bodies: string[] = [];
    await collect(responsesProvider.stream(turn, { ...accountFor("responses"), plan: true }, {
      fetch: asFetch((_url, init) => {
        bodies.push(bodyText(init?.body));
        return sseResponse('data: {"type":"ping"}\n\n');
      }),
    }));
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).not.toContain("prompt_cache_options");
    expect(bodies[0]).not.toContain("prompt_cache_breakpoint");
    expect(JSON.parse(bodies[0] ?? "{}")).toMatchObject({ prompt_cache_key: turn.cacheKey });
  });

  it("uses the conversation cache key as the session header only for ChatGPT plan turns", async () => {
    const api = accountFor("responses");
    const plan = { ...api, plan: true as const };
    const key = "0123456789abcdef0123456789abcdef";
    const other = "0".repeat(32);
    const keyed = { ...request, model: "gpt-6.3-astra", cacheKey: key };
    const turn = { ...keyed, historyLength: request.messages.length };
    const seen: (string | null)[] = [];
    const send = async (req: ModelRequest, account: HttpAccount) => {
      await collect(responsesProvider.stream(req, account, {
        fetch: asFetch((_url, init) => {
          const session = new Headers(init?.headers).get("session-id");
          seen.push(session);
          if (session !== null) expect(JSON.parse(bodyText(init?.body))).toMatchObject({ prompt_cache_key: session });
          return sseResponse('data: {"type":"ping"}\n\n');
        }),
      }));
    };
    await send(turn, plan);
    await send({ ...turn, messages: [...turn.messages, { role: "user", text: "Next" }] }, plan);
    await send({ ...turn, cacheKey: other }, plan);
    await send(turn, api);
    await send(keyed, plan);
    await send({ ...request, historyLength: 1 }, plan);
    await send({ ...turn, cacheKey: "not a conversation key" }, plan);
    expect(seen).toEqual([key, key, other, null, null, null, null]);
  });

  it("keeps the cached prefix and prompt_cache_key of the API key request in a plan request", () => {
    const keyed: ModelRequest = { ...request, system: "be brief", cacheKey: "0123456789abcdef0123456789abcdef" };
    const plan = buildPlanRequest(keyed).body;
    const api = buildRequest("responses", keyed).body;
    expect(plan.prompt_cache_key).toBe("0123456789abcdef0123456789abcdef");
    for (const field of ["prompt_cache_key", "instructions", "tools", "input", "model"]) expect(plan[field]).toEqual(api[field]);
  });

  it("sends that body and refuses tool arguments that are not JSON", async () => {
    let seen: { url: string; authorization: string | null; apiKey: string | null; body: string } | undefined;
    const fetchImpl = asFetch((url, init) => {
      const headers = new Headers(init?.headers);
      seen = {
        url,
        authorization: headers.get("authorization"),
        apiKey: headers.get("x-api-key"),
        body: bodyText(init?.body),
      };
      return sseResponse('data: {"type":"ping"}\n\n');
    });
    await collect(responsesProvider.stream(request, accountFor("responses"), { fetch: fetchImpl }));
    expect(seen?.url).toBe("https://api.openai.com/v1/responses");
    expect(seen?.authorization).toBe(`Bearer ${CANARY}`);
    expect(seen?.body).toContain('"store":false');
    expect(seen?.body).toContain("reasoning.encrypted_content");
    expect(seen?.body).not.toContain("temperature");

    const bad: ModelRequest = {
      model: "test-model",
      messages: [{ role: "assistant", text: "", toolCalls: [{ id: "toolu_01synthetic000000000001", name: "get_weather", arguments: "not-json" }] }],
    };
    let called = false;
    const failing = asFetch(() => {
      called = true;
      return sseResponse("");
    });
    await expect(collect(messagesProvider.stream(bad, accountFor("messages"), { fetch: failing }))).rejects.toBeInstanceOf(ProviderError);
    expect(called).toBe(false);
  });
});

describe("the API key stays out of errors", () => {
  it("redacts a key the provider echoes", async () => {
    const fetchImpl = asFetch(() =>
      sseResponse(JSON.stringify({ type: "error", error: { type: "authentication_error", message: `rejected ${CANARY}` } }), 401, {
        "content-type": "application/json",
        "x-api-key": CANARY,
        "set-cookie": CANARY,
      }),
    );
    try {
      await messagesProvider.models(accountFor("messages"), { fetch: fetchImpl });
      expect.fail("the list should have failed");
    } catch (error) {
      expect(error).toBeInstanceOf(ProviderError);
      const providerError = error instanceof ProviderError ? error : undefined;
      const rendered = JSON.stringify({
        message: providerError?.message,
        body: providerError?.body,
        headers: providerError?.headers,
      });
      expect(rendered).not.toContain(CANARY);
      expect(rendered).toContain("[redacted]");
    }
  });

  it("redacts a key inside a streamed error", async () => {
    const text = `data: {"type":"error","error":{"type":"overloaded_error","message":"overloaded ${CANARY}"}}\n\n`;
    const events = await collect(messagesProvider.stream({ model: "test-model", messages: [{ role: "user", text: "Hi" }] }, accountFor("messages"), { fetch: asFetch(() => sseResponse(text)) }));
    expect(JSON.stringify(events)).not.toContain(CANARY);
    expect(JSON.stringify(events)).toContain("[redacted]");
  });
});

describe("model lists", () => {
  it("pages Anthropic and does not page OpenAI", async () => {
    const urls: string[] = [];
    const fetchImpl = asFetch((url) => {
      urls.push(url);
      if (urls.length === 1) {
        return sseResponse(JSON.stringify({ data: [{ id: "claude-synthetic", display_name: "Claude Synthetic" }], has_more: true, last_id: "claude-synthetic" }), 200, {
          "content-type": "application/json",
        });
      }
      return sseResponse(JSON.stringify({ data: [{ id: "claude-synthetic-2" }], has_more: false }), 200, {
        "content-type": "application/json",
      });
    });
    const models = (await messagesProvider.models(accountFor("messages"), { fetch: fetchImpl })).models;
    expect(models).toEqual([
      { id: "claude-synthetic", label: "Claude Synthetic", efforts: [], contextWindow: null, images: false },
      { id: "claude-synthetic-2", label: null, efforts: [], contextWindow: null, images: false },
    ]);
    expect(urls[0]).toContain("limit=100");
    expect(urls[0]).not.toContain("after_id");
    expect(urls[1]).toContain("after_id=claude-synthetic");

    const openaiUrls: string[] = [];
    const openai = asFetch((url) => {
      openaiUrls.push(url);
      return sseResponse(JSON.stringify({ data: [{ id: "gpt-synthetic" }], has_more: true, last_id: "gpt-synthetic" }), 200, {
        "content-type": "application/json",
      });
    });
    const listed = await responsesProvider.models(accountFor("responses"), { fetch: openai });
    expect(listed.builtIn).toBe(false);
    expect(listed.models.map((model) => model.id)).toEqual(["gpt-synthetic"]);
    expect(openaiUrls).toEqual(["https://api.openai.com/v1/models"]);
  });

  it("uses name when a gateway model list has no display_name", async () => {
    const fetchImpl = asFetch(() =>
      sseResponse(
        JSON.stringify({
          data: [
            {
              id: "deepseek/deepseek-v4.1-flash-eco",
              name: "DeepSeek V4.1 Flash Eco",
            },
          ],
        }),
        200,
        { "content-type": "application/json" },
      ),
    );
    const models = (
      await messagesProvider.models(accountFor("messages"), { fetch: fetchImpl })
    ).models;
    expect(models).toEqual([
      {
        id: "deepseek/deepseek-v4.1-flash-eco",
        label: "DeepSeek V4.1 Flash Eco",
        efforts: [],
        contextWindow: null,
        images: false,
      },
    ]);
  });

  it("keeps the reasoning levels each plan model lists", async () => {
    const plan = { ...accountFor("responses"), plan: true as const };
    const listed = await responsesProvider.models(plan, {
      fetch: asFetch(() =>
        sseResponse(
          JSON.stringify({
            models: [
              {
                slug: "gpt-6.2-astra",
                display_name: "GPT-6.2 Astra",
                visibility: "list",
                supported_reasoning_levels: [
                  { effort: "low", description: "Fast" },
                  { effort: "medium", description: "Balanced" },
                  { effort: "high", description: "Deep" },
                  { effort: "xhigh", description: "Deeper" },
                  { effort: "max", description: "Deepest" },
                  { effort: "", description: "Broken" },
                  { description: "Missing" },
                ],
              },
              { slug: "gpt-6.2-sol", display_name: "GPT-6.2 Sol", visibility: "list" },
            ],
          }),
          200,
          { "content-type": "application/json" },
        ),
      ),
    });
    expect(listed.models.map((model) => [model.id, model.efforts])).toEqual([
      ["gpt-6.2-astra", ["low", "medium", "high", "xhigh", "max"]],
      ["gpt-6.2-sol", []],
    ]);
  });

  it("keeps plan models with visibility list and falls back to the built-in ids", async () => {
    const plan = { ...accountFor("responses"), plan: true as const };
    const live = await responsesProvider.models(plan, {
      fetch: asFetch(() =>
        sseResponse(
          JSON.stringify({
            models: [
              { slug: "gpt-6.2-sol", display_name: "GPT 6.2", visibility: "list" },
              { slug: "gpt-hidden", display_name: "Hidden", visibility: "hidden" },
            ],
          }),
          200,
          { "content-type": "application/json" },
        ),
      ),
    });
    expect(live.builtIn).toBe(false);
    expect(live.models.map((model) => model.id)).toEqual(["gpt-6.2-sol"]);
    const failed = await responsesProvider.models(plan, {
      fetch: asFetch(() => {
        throw new Error("down");
      }),
    });
    expect(failed.builtIn).toBe(true);
    expect(failed.models.map((model) => model.id)).toEqual(["gpt-6.2-sol", "gpt-6.1-sol"]);
    const hidden = await responsesProvider.models(plan, {
      fetch: asFetch(() =>
        sseResponse(JSON.stringify({ models: [{ slug: "gpt-hidden", visibility: "hidden" }] }), 200, {
          "content-type": "application/json",
        }),
      ),
    });
    expect(hidden.builtIn).toBe(true);
    expect(hidden.models.map((model) => model.id)).toEqual(["gpt-6.2-sol", "gpt-6.1-sol"]);
    const dataShape = await responsesProvider.models(plan, {
      fetch: asFetch(() =>
        sseResponse(JSON.stringify({ object: "list", data: [{ id: "gpt-data-shape" }] }), 200, {
          "content-type": "application/json",
        }),
      ),
    });
    expect(dataShape.builtIn).toBe(false);
    expect(dataShape.models.map((model) => model.id)).toEqual(["gpt-data-shape"]);
  });

  it("lists chat-completions models from one page", async () => {
    const urls: string[] = [];
    const fetchImpl = asFetch((url) => {
      urls.push(url);
      return sseResponse(JSON.stringify({ data: [{ id: "gemini-synthetic" }] }), 200, { "content-type": "application/json" });
    });
    const listed = await chatProvider.models(chatAccount(), { fetch: fetchImpl });
    expect(listed.builtIn).toBe(false);
    expect(listed.models.map((model) => model.id)).toEqual(["gemini-synthetic"]);
    expect(urls).toEqual(["https://generativelanguage.googleapis.com/v1beta/openai/models"]);
  });
});

function chatAccount(): HttpAccount {
  return {
    id: "work",
    provider: "google",
    wire: "chat-completions",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    apiKey: CANARY,
  };
}

describe("chat-completions fixtures", () => {
  it.each([
    "openai-tool-turn",
    "openrouter-tool-turn",
    "xai-tool-turn",
    "google-tool-turn",
    "openai-refusal",
    "openrouter-error-midstream",
    "openai-cut-stream",
  ])("%s matches the reducer", async (name) => {
    const text = read(`chat-completions/${name}.sse`);
    const expected = reduceWire("chat-completions", parseSse(text)).events;
    const events = await collect(
      chatProvider.stream({ model: "test-model", messages: [{ role: "user", text: "Hi" }] }, chatAccount(), {
        fetch: asFetch(() => sseResponse(text)),
      }),
    );
    expect(events).toEqual(expected);
    expect(JSON.stringify(events)).not.toContain(CANARY);
    const dones = events.filter((event) => event.type === "done");
    expect(dones).toHaveLength(name === "openai-cut-stream" ? 0 : 1);
  });

  it("keeps a tool call that arrives with no index", async () => {
    const frame = (value: unknown): string => `data: ${JSON.stringify(value)}\n\n`;
    const text = [
      frame({ choices: [{ delta: { tool_calls: [{ function: { name: "get_weather", arguments: '{"city":' } }] } }] }),
      frame({ choices: [{ delta: { tool_calls: [{ function: { arguments: '"Testville"}' } }] }, finish_reason: "stop" }] }),
    ].join("");
    const events = await collect(
      chatProvider.stream({ model: "test-model", messages: [{ role: "user", text: "Hi" }] }, chatAccount(), {
        fetch: asFetch(() => sseResponse(text)),
      }),
    );
    const calls = events.filter((event) => event.type === "tool_call");
    expect(calls).toEqual([
      { type: "tool_call", call: { id: "", name: "get_weather", arguments: '{"city":"Testville"}' } },
    ]);
    expect(events.at(-1)).toMatchObject({ type: "done", stop: "tool_use" });
  });

  it("sends unknown tool-call fields back and always sends tools", () => {
    const turn = reduceWire("chat-completions", parseSse(read("chat-completions/google-tool-turn.sse"))).turn;
    const call = turn.toolCalls[0];
    if (call === undefined) throw new Error("fixture has no tool call");
    const built = buildRequest("chat-completions", {
      model: "test-model",
      messages: [
        { role: "user", text: "Weather?", images: [{ mediaType: "image/png", data: "abc" }] },
        { role: "assistant", text: "", toolCalls: [call] },
        { role: "tool", callId: call.id, text: "clear" },
      ],
    });
    expect(built.path).toBe("/chat/completions");
    expect(built.body).toMatchObject({ stream: true, stream_options: { include_usage: true }, max_tokens: 4096, tools: [] });
    expect(JSON.stringify(built.body)).toContain('"thought_signature":"c3ludGhldGljLXNpZ25hdHVyZQ=="');
    expect(JSON.stringify(built.body)).toContain("data:image/png;base64,abc");
    expect(JSON.stringify(built.body)).not.toContain(CANARY);
    expect(built.body).not.toHaveProperty("temperature");
  });

  it("classifies recorded chat stops", () => {
    const refusal = reduceWire("chat-completions", parseSse(read("chat-completions/openai-refusal.sse"))).events.at(-1);
    const limited = reduceWire("chat-completions", parseSse(read("chat-completions/openrouter-error-midstream.sse"))).events.at(-1);
    const tool = reduceWire("chat-completions", parseSse(read("chat-completions/xai-tool-turn.sse"))).events.at(-1);
    expect(classifyChatCompletions(refusal)).toMatchObject({ failure: "refusal", action: "stop" });
    expect(classifyChatCompletions(limited)).toMatchObject({ failure: "rate_limit", action: "retry" });
    expect(() => classifyChatCompletions(tool)).toThrow(/does not apply/);
  });
});
