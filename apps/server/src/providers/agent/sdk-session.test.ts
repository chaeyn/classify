import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeSdk, apiError, assistantText, callMcpServer, executionError, success, tick, type FakeQuery } from "../../engines/claude-sdk-fake.test-util.js";
import { TURN_TOKEN_ENV } from "../../approvals/token.js";
import { BotEndedTurn, type AgentToolCall, type ModelEvent, type ModelRequest, type ProviderCallOptions } from "../types.js";
import { setAdapterRoot } from "./adapter.js";
import { closeAgentConversations, closeAgentProcesses, setAgentLog } from "./index.js";
import { streamSdk, type SdkTurnAccount } from "./sdk.js";
import { forgetSdkSessions, removeStaleSdkSessions } from "./sdk-sessions.js";

const ACCOUNT: SdkTurnAccount = { id: "anthropic-key", provider: "claude", wire: "agent", sdk: { apiKey: "sk-ant-api03-SESSIONKEY-0123456789abcdef" } };
const OTHER: SdkTurnAccount = { ...ACCOUNT, id: "anthropic-other" };
const CALL: ProviderCallOptions = { cwd: "/tmp/bot-1", conversation: { id: "conv-1", bot: "bot-1" } };
const FIRST: ModelRequest = { model: "claude-test", system: "You are Maru.", messages: [{ role: "user", text: "first question" }] };
const SECOND: ModelRequest = { ...FIRST, messages: [...FIRST.messages, { role: "assistant", text: "first answer" }, { role: "user", text: "second question" }] };
const THIRD: ModelRequest = { ...FIRST, messages: [...SECOND.messages, { role: "assistant", text: "second answer" }, { role: "user", text: "third question" }] };
const MINUTE = 60_000;

let data = "";

beforeEach(() => {
  data = mkdtempSync(join(tmpdir(), "classify-sdk-session-"));
  setAdapterRoot(data);
});

afterEach(async () => {
  setAgentLog(null);
  vi.useRealTimers();
  await forgetSdkSessions({});
  setAdapterRoot(null);
  rmSync(data, { recursive: true, force: true });
});

function sessionFile(account: SdkTurnAccount, id: string): string {
  return join(data, "engines", "claude-sdk-home", account.id, "projects", "-tmp-bot-1", `${id}.jsonl`);
}

function engine(answer: (query: FakeQuery) => void = (query) => {
  query.push(success());
}): FakeSdk {
  const sdk = new FakeSdk();
  sdk.onQuery = (query) => {
    const id = query.options.sessionId;
    const config = query.options.env["CLAUDE_CONFIG_DIR"];
    if (id !== undefined && config !== undefined) {
      const folder = join(config, "projects", (query.options.cwd ?? "").replace(/[^A-Za-z0-9]/g, "-"));
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, `${id}.jsonl`), "{}\n");
    }
    answer(query);
  };
  return sdk;
}

async function turn(
  sdk: FakeSdk,
  request: ModelRequest,
  account: SdkTurnAccount = ACCOUNT,
  call: ProviderCallOptions = CALL,
  maxLive?: number,
): Promise<ModelEvent[]> {
  const events: ModelEvent[] = [];
  const runtime = maxLive === undefined ? { sdk, env: {} } : { sdk, env: {}, maxLive };
  for await (const event of streamSdk(request, account, call, runtime)) events.push(event);
  return events;
}


function costs(events: readonly ModelEvent[]): (number | undefined)[] {
  return events.flatMap((event) => (event.type === "usage" ? [event.costUsd] : []));
}

function query(sdk: FakeSdk, index: number): FakeQuery {
  const found = sdk.queries[index];
  if (found === undefined) throw new Error(`no query ${String(index)}`);
  return found;
}

describe("one Claude Agent SDK session per conversation", () => {
  it("resumes the session on the next turn and sends only the new message", async () => {
    const sdk = engine();
    await turn(sdk, FIRST);
    await turn(sdk, SECOND);
    await turn(sdk, THIRD);

    const [first, second, third] = [query(sdk, 0), query(sdk, 1), query(sdk, 2)];
    expect(first.options.persistSession).toBe(true);
    expect(first.options.resume).toBeUndefined();
    expect(first.options.sessionId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(first.inputs).toEqual(["first question"]);
    expect(second.options.resume).toBe(first.options.sessionId);
    expect(second.options.sessionId).toBeUndefined();
    expect(second.inputs).toEqual(["second question"]);
    expect(third.options.resume).toBe(first.options.sessionId);
    expect(third.inputs).toEqual(["third question"]);
  });

  it("claims the parked process for the next turn", async () => {
    const sdk = engine();
    await turn(sdk, FIRST);
    expect(sdk.warms).toHaveLength(1);
    const warm = sdk.warms[0];
    const first = query(sdk, 0);
    expect(warm?.queried).toBe(false);
    expect(warm?.closed).toBe(false);
    expect(warm?.options.cwd).toBe(first.options.cwd);
    expect(warm?.options.model).toBe(first.options.model);
    expect(warm?.options.systemPrompt).toBe(first.options.systemPrompt);
    expect(warm?.options.persistSession).toBe(true);
    expect(warm?.options.resume).toBe(first.options.sessionId);
    expect(warm?.options.sessionId).toBeUndefined();
    const warmEnv = Object.fromEntries(Object.entries(warm?.options.env ?? {}).filter(([name]) => name !== TURN_TOKEN_ENV));
    expect(warmEnv).toEqual(first.options.env);
    expect(typeof warm?.options.env[TURN_TOKEN_ENV]).toBe("string");
    const parkedServer = warm?.options.mcpServers?.["maru"];
    const firstServer = first.options.mcpServers?.["maru"];
    expect(parkedServer).toBeDefined();
    expect(firstServer).toBeDefined();
    expect(parkedServer).not.toBe(firstServer);
    expect(parkedServer?.type).toBe(firstServer?.type);

    await turn(sdk, SECOND);
    expect(warm?.queried).toBe(true);
    expect(warm?.closed).toBe(true);
    expect(sdk.queries).toHaveLength(2);
    expect(sdk.warms).toHaveLength(2);
    expect(sdk.warms[1]?.options.resume).toBe(first.options.sessionId);
    expect(query(sdk, 1).options).toBe(warm?.options);
  });

  it("logs which message changed when the history changes, without message text", async () => {
    const logged: { event: string; fields: Readonly<Record<string, string | number>> }[] = [];
    setAgentLog((_level, event, fields) => {
      logged.push({ event, fields });
    });
    const sdk = engine();
    await turn(sdk, FIRST);
    await turn(sdk, { ...SECOND, messages: [{ role: "user", text: "first question, edited" }, ...SECOND.messages.slice(1)] });
    const line = logged.filter((entry) => entry.event === "claude sdk session").at(-1);
    expect(line?.fields).toMatchObject({ fresh: "history changed", changedAt: 0, of: 1, role: "user" });
    expect(JSON.stringify(line?.fields)).not.toContain("first question");
    expect(JSON.stringify(line?.fields)).not.toContain("edited");
  });

  it("starts a fresh session saying why when the effort changes", async () => {
    const logged: { event: string; fields: Readonly<Record<string, string | number>> }[] = [];
    setAgentLog((_level, event, fields) => {
      logged.push({ event, fields });
    });
    try {
      const sdk = engine();
      await turn(sdk, FIRST);
      const first = query(sdk, 0).options.sessionId ?? "";
      await turn(sdk, { ...SECOND, effort: "high" });
      const second = query(sdk, 1);
      expect(second.options.effort).toBe("high");
      expect(second.options.resume).toBeUndefined();
      expect(second.options.sessionId).not.toBe(first);
      expect(second.inputs[0]).toContain("first answer");
      expect(existsSync(sessionFile(ACCOUNT, first))).toBe(false);
      const line = logged.filter((entry) => entry.event === "claude sdk session").at(-1);
      expect(line?.fields).toMatchObject({ fresh: "effort changed" });

      await turn(sdk, { ...THIRD, effort: "high" });
      expect(query(sdk, 2).options.resume).toBe(second.options.sessionId);
      expect(query(sdk, 2).inputs).toEqual(["third question"]);
    } finally {
      setAgentLog(null);
    }
  });

  it("closes the parked process and starts cold when the cache TTL changes", async () => {
    const sdk = engine();
    await turn(sdk, { ...FIRST, cacheTtl: "1h" });
    const warm = sdk.warms[0];
    const first = query(sdk, 0).options.sessionId;
    await turn(sdk, { ...SECOND, cacheTtl: "5m" });
    expect(warm?.closed).toBe(true);
    expect(warm?.queried).toBe(false);
    expect(sdk.queries).toHaveLength(2);
    expect(query(sdk, 1).options.resume).toBe(first);
    expect(query(sdk, 1).options.env["CLAUDE_CODE_PROMPT_CACHE_TTL"]).toBe("5m");
  });

  it.each([
    ["an edited message", { ...SECOND, messages: [{ role: "user", text: "first question, edited" }, ...SECOND.messages.slice(1)] }, ACCOUNT, CALL],
    ["another account", SECOND, OTHER, CALL],
    ["another folder", SECOND, ACCOUNT, { ...CALL, cwd: "/tmp/elsewhere" }],
    ["another model", { ...SECOND, model: "claude-other" }, ACCOUNT, CALL],
    ["a changed system prompt", { ...SECOND, system: "You are Maru. A fact changed." }, ACCOUNT, CALL],
  ] as const)("starts a new session from the whole history after %s and deletes the old file", async (_case, next, account, call) => {
    const sdk = engine();
    await turn(sdk, FIRST);
    const warm = sdk.warms[0];
    const first = query(sdk, 0).options.sessionId ?? "";
    expect(existsSync(sessionFile(ACCOUNT, first))).toBe(true);
    expect(warm?.closed).toBe(false);

    await turn(sdk, next, account, call);
    const second = query(sdk, 1);
    expect(warm?.closed).toBe(true);
    expect(warm?.queried).toBe(false);
    expect(second.options.resume).toBeUndefined();
    expect(second.options.sessionId).not.toBe(first);
    expect(second.inputs[0]).toContain("question");
    expect(second.inputs[0]).toContain("first answer");
    expect(existsSync(sessionFile(ACCOUNT, first))).toBe(false);
  });

  it("resumes the session when the model id changes to another id of the same model", async () => {
    const sdk = engine();
    await turn(sdk, { ...FIRST, model: "claude-sonnet-5-6" });
    await turn(sdk, { ...SECOND, model: "sonnet" });
    const [first, second] = [query(sdk, 0), query(sdk, 1)];
    expect(second.options.resume).toBe(first.options.sessionId);
    expect(second.inputs).toEqual(["second question"]);
  });

  it("resumes within 5 minutes of the last request and starts a new session after that", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-06T10:00:00.000Z"));
    const sdk = engine();
    await turn(sdk, FIRST);
    vi.setSystemTime(new Date(Date.parse("2026-12-06T10:00:00.000Z") + 5 * MINUTE));
    await turn(sdk, SECOND);
    vi.setSystemTime(new Date(Date.parse("2026-12-06T10:05:00.000Z") + 5 * MINUTE + 1_000));
    await turn(sdk, THIRD);

    expect(query(sdk, 1).options.resume).toBe(query(sdk, 0).options.sessionId);
    expect(query(sdk, 2).options.resume).toBeUndefined();
    expect(query(sdk, 2).inputs[0]).toContain("second answer");
    expect(existsSync(sessionFile(ACCOUNT, query(sdk, 0).options.sessionId ?? ""))).toBe(false);
  });

  it("keeps a chat session for 1 hour and a background session for 5 minutes, and tells the engine which", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-06T10:00:00.000Z"));
    const sdk = engine();
    const chat = (request: ModelRequest): ModelRequest => ({ ...request, cacheTtl: "1h" });
    const routine = (request: ModelRequest): ModelRequest => ({ ...request, cacheTtl: "5m" });
    await turn(sdk, chat(FIRST));
    vi.setSystemTime(new Date("2026-12-06T10:00:00.000Z").getTime() + 60 * MINUTE);
    await turn(sdk, chat(SECOND));
    vi.setSystemTime(new Date("2026-12-06T11:00:00.000Z").getTime() + 60 * MINUTE + 1_000);
    await turn(sdk, chat(THIRD));

    expect(query(sdk, 1).options.resume).toBe(query(sdk, 0).options.sessionId);
    expect(query(sdk, 2).options.resume).toBeUndefined();
    expect(query(sdk, 0).options.env["CLAUDE_CODE_PROMPT_CACHE_TTL"]).toBe("1h");

    await forgetSdkSessions({});
    vi.setSystemTime(new Date("2026-12-06T13:00:00.000Z"));
    await turn(sdk, routine(FIRST));
    vi.setSystemTime(new Date("2026-12-06T13:00:00.000Z").getTime() + 5 * MINUTE + 1_000);
    await turn(sdk, routine(SECOND));
    expect(query(sdk, 4).options.resume).toBeUndefined();
    expect(query(sdk, 3).options.env["CLAUDE_CODE_PROMPT_CACHE_TTL"]).toBe("5m");
  });

  it("keeps a session opened with a team wake's 1-hour lifetime live 30 minutes later", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-06T10:00:00.000Z"));
    const sdk = engine();
    await turn(sdk, { ...FIRST, cacheTtl: "1h" });
    vi.setSystemTime(new Date("2026-12-06T10:30:00.000Z"));
    await turn(sdk, { ...SECOND, cacheTtl: "1h" });
    expect(query(sdk, 1).options.resume).toBe(query(sdk, 0).options.sessionId);
    expect(query(sdk, 1).inputs).toEqual(["second question"]);
  });

  it("resumes the session after the agent processes stop instead of starting a new one", async () => {
    const sdk = engine();
    await turn(sdk, FIRST);
    const first = query(sdk, 0).options.sessionId;
    await closeAgentProcesses("daemon stop");
    await turn(sdk, SECOND);
    expect(query(sdk, 1).options.resume).toBe(first);
    expect(query(sdk, 1).inputs).toEqual(["second question"]);
  });

  it("forgets the session and deletes its file when the conversation is closed", async () => {
    const sdk = engine();
    await turn(sdk, FIRST);
    const warm = sdk.warms[0];
    const first = query(sdk, 0).options.sessionId ?? "";
    await closeAgentConversations({ conversation: "conv-1" }, "conversation deleted");
    expect(warm?.closed).toBe(true);
    expect(existsSync(sessionFile(ACCOUNT, first))).toBe(false);

    await turn(sdk, SECOND);
    expect(query(sdk, 1).options.resume).toBeUndefined();
  });

  it("closes a parked process when the agent processes stop", async () => {
    const sdk = engine();
    await turn(sdk, FIRST);
    const warm = sdk.warms[0];
    await closeAgentProcesses("daemon stop");
    expect(warm?.closed).toBe(true);
  });

  it("falls back to a cold start when the parked process died", async () => {
    const sdk = engine();
    await turn(sdk, FIRST);
    const warm = sdk.warms[0];
    const first = query(sdk, 0).options.sessionId;
    warm?.die(new Error("the parked process exited"));

    const events = await turn(sdk, SECOND);
    expect(events.map((event) => event.type)).toEqual(["usage", "done"]);
    expect(warm?.queried).toBe(true);
    expect(warm?.closed).toBe(true);
    expect(sdk.queries).toHaveLength(3);
    expect(query(sdk, 1).options.resume).toBe(first);
    const cold = query(sdk, 2);
    expect(cold.options.resume).toBe(first);
    expect(cold.inputs).toEqual(["second question"]);
  });

  it("starts cold on the next turn when parking fails", async () => {
    const sdk = engine();
    sdk.failStartup = new Error("startup failed");
    await turn(sdk, FIRST);
    expect(sdk.warms).toHaveLength(0);

    sdk.failStartup = null;
    await turn(sdk, SECOND);
    expect(query(sdk, 1).options.resume).toBe(query(sdk, 0).options.sessionId);
    expect(query(sdk, 1).inputs).toEqual(["second question"]);
  });

  it("interrupts the parked process when a claimed turn is stopped", async () => {
    const sdk = engine((query) => {
      if (query.options.resume === undefined) query.push(success());
      else query.push(assistantText("working"));
    });
    await turn(sdk, FIRST);
    const warm = sdk.warms[0];
    const controller = new AbortController();
    const stopped = turn(sdk, { ...SECOND, signal: controller.signal });
    await tick();
    const held = query(sdk, 1);
    expect(warm?.queried).toBe(true);
    expect(held.options.resume).toBe(query(sdk, 0).options.sessionId);
    controller.abort();
    await stopped;
    expect(held.interrupts).toBe(1);
  });

  it("sends a claimed turn's tool calls to that turn's runTool", async () => {
    const seen: unknown[] = [];
    const bound: { server: unknown } = { server: undefined };
    const sdk = engine((query) => {
      if (query.options.resume === undefined) {
        query.push(success());
        return;
      }
      void (async () => {
        await tick();
        const replies = await callMcpServer(bound.server, [
          { method: "initialize", params: { protocolVersion: "2025-06-18" } },
          { method: "tools/list", params: {} },
          { method: "tools/call", params: { name: "read", arguments: { path: "notes.md" } } },
        ]);
        seen.push(replies);
        query.push(success("done"));
      })();
    });
    await turn(sdk, FIRST);
    const warm = sdk.warms[0];
    if (warm === undefined) throw new Error("no parked process");
    bound.server = warm.options.mcpServers?.["maru"];
    const calls: AgentToolCall[] = [];
    const events = await turn(sdk, SECOND, ACCOUNT, {
      ...CALL,
      runTool: (call) => {
        calls.push(call);
        return Promise.resolve({ text: "file body", isError: false });
      },
    });
    expect(events.map((event) => event.type)).toEqual(["activity", "usage", "done"]);
    expect(calls).toMatchObject([{ name: "read", arguments: { path: "notes.md" }, narration: "" }]);
    const replies = seen[0] as { tools?: { name: string }[]; content?: { text: string }[] }[];
    expect(replies[1]?.tools?.map((tool) => tool.name)).toEqual(expect.arrayContaining(["read", "shell"]));
    expect(replies[2]).toMatchObject({ content: [{ type: "text", text: "file body" }], isError: false });
  });

  it("closes the parked process when it idles past its cache TTL", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(new Date("2026-12-06T10:00:00.000Z"));
    const sdk = engine();
    await turn(sdk, FIRST);
    const warm = sdk.warms[0];
    expect(warm?.closed).toBe(false);
    vi.advanceTimersByTime(5 * MINUTE - 1);
    expect(warm?.closed).toBe(false);
    vi.advanceTimersByTime(1);
    expect(warm?.closed).toBe(true);
  });

  it("closes the oldest parked process at the process cap", async () => {
    const sdk = engine();
    const call = (id: string): ProviderCallOptions => ({ cwd: "/tmp/bot-1", conversation: { id, bot: "bot-1" } });
    await turn(sdk, FIRST, ACCOUNT, call("conv-1"), 2);
    await turn(sdk, FIRST, ACCOUNT, call("conv-2"), 2);
    expect(sdk.warms[0]?.closed).toBe(false);
    expect(sdk.warms[1]?.closed).toBe(false);
    await turn(sdk, FIRST, ACCOUNT, call("conv-3"), 2);
    expect(sdk.warms[0]?.closed).toBe(true);
    expect(sdk.warms[1]?.closed).toBe(false);
    expect(sdk.warms[2]?.closed).toBe(false);
  });

  it("starts a new session in the same call when the engine no longer has the session", async () => {
    const sdk = engine((query) => {
      const resume = query.options.resume;
      query.push(resume === undefined ? success("answered", {}, 0.5) : executionError([`No conversation found with session ID: ${resume}`]));
    });
    await turn(sdk, FIRST);
    const events = await turn(sdk, SECOND);

    expect(events.map((event) => event.type)).toEqual(["usage", "done"]);
    expect(sdk.queries).toHaveLength(3);
    const [first, gone, fresh] = [query(sdk, 0), query(sdk, 1), query(sdk, 2)];
    expect(gone.options.resume).toBe(first.options.sessionId);
    expect(fresh.options.resume).toBeUndefined();
    expect(fresh.inputs[0]).toContain("first answer");
    expect(costs(events)).toEqual([0.5]);

    await turn(sdk, THIRD);
    expect(query(sdk, 3).options.resume).toBe(fresh.options.sessionId);
  });

  it.each([
    [
      "fails inside the engine",
      (query: FakeQuery) => {
        query.push(executionError(["the session file is broken"]));
      },
    ],
    [
      "is compacted by the engine",
      (query: FakeQuery) => {
        query.push({ type: "system", subtype: "compact_boundary" }, success());
      },
    ],
  ])("drops the session and deletes its file when a resumed turn %s", async (_case, resumed) => {
    const sdk = engine((query) => {
      if (query.options.resume === undefined) query.push(success());
      else resumed(query);
    });
    await turn(sdk, FIRST);
    const first = query(sdk, 0).options.sessionId ?? "";
    await turn(sdk, SECOND).catch(() => undefined);
    expect(query(sdk, 1).options.resume).toBe(first);
    expect(existsSync(sessionFile(ACCOUNT, first))).toBe(false);

    await turn(sdk, THIRD);
    expect(query(sdk, 2).options.resume).toBeUndefined();
    expect(query(sdk, 2).inputs[0]).toContain("second answer");
  });

  it("keeps the session after the model API fails, so the retry resumes and resends only the failed message", async () => {
    const sdk = engine((query) => {
      if (query.options.resume !== undefined && sdk.queries.length === 2) query.push(apiError("API Error: 529 overloaded", 529));
      else query.push(success());
    });
    await turn(sdk, FIRST);
    const first = query(sdk, 0).options.sessionId ?? "";
    await expect(turn(sdk, SECOND)).rejects.toThrow(/overloaded/);
    expect(existsSync(sessionFile(ACCOUNT, first))).toBe(true);

    await turn(sdk, SECOND);
    expect(query(sdk, 2).options.resume).toBe(first);
    expect(query(sdk, 2).inputs).toEqual(["second question"]);
    await turn(sdk, THIRD);
    expect(query(sdk, 3).options.resume).toBe(first);
    expect(query(sdk, 3).inputs).toEqual(["third question"]);
  });

  it("drops a first-turn session when the model API fails, since it holds nothing to resume", async () => {
    const sdk = engine((query) => {
      if (sdk.queries.length === 1) query.push(apiError("API Error: 529 overloaded", 529));
      else query.push(success());
    });
    await expect(turn(sdk, FIRST)).rejects.toThrow(/overloaded/);
    const first = query(sdk, 0).options.sessionId ?? "";
    expect(existsSync(sessionFile(ACCOUNT, first))).toBe(false);
    await turn(sdk, FIRST);
    expect(query(sdk, 1).options.resume).toBeUndefined();
  });

  it("drops the session when a resumed turn is stopped", async () => {
    const sdk = engine((query) => {
      if (query.options.resume === undefined) query.push(success());
    });
    await turn(sdk, FIRST);
    const controller = new AbortController();
    const stopped = turn(sdk, { ...SECOND, signal: controller.signal });
    await tick();
    controller.abort();
    await stopped;

    await turn(sdk, THIRD);
    expect(query(sdk, 2).options.resume).toBeUndefined();
  });

  it("keeps the session when the bot ends its own turn, so the next turn resumes", async () => {
    const sdk = engine((query) => {
      if (query.options.resume === undefined) query.push(success());
    });
    await turn(sdk, FIRST);
    const first = query(sdk, 0).options.sessionId ?? "";
    const controller = new AbortController();
    const ended = turn(sdk, { ...SECOND, signal: controller.signal });
    await tick();
    controller.abort(new BotEndedTurn());
    await ended;
    expect(existsSync(sessionFile(ACCOUNT, first))).toBe(true);

    sdk.onQuery = (next) => {
      next.push(success());
    };
    await turn(sdk, THIRD);
    expect(query(sdk, 2).options.resume).toBe(first);
    expect(query(sdk, 2).inputs).toEqual(["third question"]);
  });

  it("resumes when only the turn note changed and sends the new note before the new message", async () => {
    const sdk = engine();
    await turn(sdk, { ...FIRST, note: "Ongoing work: draft the plan." });
    await turn(sdk, { ...SECOND, note: "Ongoing work: review the plan." });

    expect(query(sdk, 0).inputs).toEqual(["Ongoing work: draft the plan.\n\nfirst question"]);
    expect(query(sdk, 1).options.resume).toBe(query(sdk, 0).options.sessionId);
    expect(query(sdk, 1).inputs).toEqual(["Ongoing work: review the plan.\n\nsecond question"]);
    expect(query(sdk, 1).options.systemPrompt).toBe(query(sdk, 0).options.systemPrompt);
  });

  it("counts only the cost a resumed turn added", async () => {
    const totals = [0.25, 0.4];
    const sdk = engine((query) => {
      query.push(success("ok", {}, totals[sdk.queries.length - 1] ?? 0));
    });
    const spent = [...costs(await turn(sdk, FIRST)), ...costs(await turn(sdk, SECOND))];
    expect(spent[0]).toBe(0.25);
    expect(spent[1]).toBeCloseTo(0.15, 10);
  });

  it("runs the next turn of a conversation on the same session once the turn before it has ended", async () => {
    const held: FakeQuery[] = [];
    const sdk = engine((query) => {
      if (sdk.queries.length === 1) query.push(success());
      else held.push(query);
    });
    await turn(sdk, FIRST);
    const first = query(sdk, 0).options.sessionId ?? "";
    const second = turn(sdk, SECOND);
    while (held.length < 1) await tick();
    const third = turn(sdk, THIRD);
    for (let wait = 0; wait < 20; wait += 1) await tick();
    expect(held).toHaveLength(1);
    held[0]?.push(success());
    await second;
    while (held.length < 2) await tick();
    held[1]?.push(success());
    await third;

    expect(held.map((waiting) => waiting.options.resume)).toEqual([first, first]);
    expect(held[1]?.inputs).toEqual(["third question"]);
  });

  it("keeps no session for a call without a conversation", async () => {
    const sdk = engine();
    await turn(sdk, FIRST, ACCOUNT, { cwd: "/tmp/bot-1" });
    await turn(sdk, SECOND, ACCOUNT, { cwd: "/tmp/bot-1" });
    for (const made of sdk.queries) {
      expect(made.options.persistSession).toBe(false);
      expect(made.options.resume).toBeUndefined();
      expect(made.options.sessionId).toBeUndefined();
    }
  });

  it("deletes the files of turn sessions at daemon start and keeps a Worker's session", async () => {
    const sdk = engine();
    await turn(sdk, FIRST);
    const id = query(sdk, 0).options.sessionId ?? "";
    const results = join(sessionFile(ACCOUNT, id), "..", id, "tool-results");
    mkdirSync(results, { recursive: true });
    writeFileSync(join(results, "out.txt"), "big output\n");
    const worker = sessionFile(ACCOUNT, "2f1d3c4b-5a69-4788-9abc-def012345678");
    writeFileSync(worker, "{}\n");

    await removeStaleSdkSessions();
    expect(existsSync(sessionFile(ACCOUNT, id))).toBe(false);
    expect(existsSync(join(results, ".."))).toBe(false);
    expect(existsSync(worker)).toBe(true);
  });
});
