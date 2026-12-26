import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { PermissionMode } from "@chaeyn/classify-protocol";
import type { AgentAccount, AgentToolResult, ChatEngineName, ModelContent, OwnToolApproval, Provider, ProviderCallOptions, Usage } from "../types.js";
import { STEP_LIMIT_NOTE } from "../../loop/step-limit.js";
import { antigravityHomePath, createAntigravityHome, setAntigravityHomesRoot } from "../../accounts/antigravity-homes.js";
import { closeAgentProcesses, createAgentProvider } from "./index.js";
import { STEP_LIMIT_CONTINUES } from "./pool.js";

const FAKE = fileURLToPath(new URL("./fake-agent.ts", import.meta.url));
const CLASSIFY_TOOL_TITLES: Readonly<Record<Exclude<ChatEngineName, "claude">, string>> = {
  antigravity: "Run mcp_maru_read",
  grok: "maru__read",
};
const dirs: string[] = [];

afterEach(async () => {
  await closeAgentProcesses();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe.each(["antigravity", "grok"] as const)("%s as a chat engine", (engine) => {
  const account: AgentAccount = { id: `engine:${engine}`, provider: engine, wire: "agent" };

  it("answers, runs a Maru tool over MCP, and keeps the session for the next turn", async () => {
    const fixture = setup();
    const calls: string[] = [];
    const runTool = (call: { readonly name: string }): Promise<AgentToolResult> => {
      calls.push(call.name);
      return Promise.resolve({ text: "pineapple", isError: false });
    };
    const asked = user(`CLASSIFY_FAKE_ASK ${CLASSIFY_TOOL_TITLES[engine]}`);
    const first = await turn(fixture.provider, account, [asked], runTool);
    expect(first.text).toBe("done");
    expect(calls).toEqual(["read"]);
    expect(toolAnswers(fixture.fakeDir)).toEqual([{ content: [{ type: "text", text: "pineapple" }], isError: false }]);
    const second = await turn(fixture.provider, account, [asked, assistant("done"), user("again")], runTool);
    expect(second.text).toBe("ok");
    const methods = lines(fixture.fakeDir, "methods.log");
    expect(methods.filter((method) => method === "session/new")).toHaveLength(1);
    expect(methods).not.toContain("auth/status");
  });

  it.skipIf(engine === "antigravity")("refuses a tool of the engine's own", async () => {
    const fixture = setup();
    const calls: string[] = [];
    const reply = await turn(fixture.provider, account, [user("CLASSIFY_FAKE_ASK run_terminal_command")], (call) => {
      calls.push(call.name);
      return Promise.resolve({ text: "ran", isError: false });
    });
    expect(reply.text).toBe("done");
    expect(calls).toEqual([]);
  });
});

describe("Antigravity tool permissions", () => {
  const account: AgentAccount = { id: "engine:antigravity", provider: "antigravity", wire: "agent" };

  it("allows a tool of the engine's own in Full Access instead of ending the turn silently", async () => {
    const fixture = setup();
    const reply = await turn(fixture.provider, account, [user("CLASSIFY_FAKE_AGY_OWN ls -la")], () =>
      Promise.resolve({ text: "ran", isError: false }),
    );
    expect(reply.text).toBe("done");
  });

  it("refuses its own tools with a visible reason in Guarded mode", async () => {
    const fixture = setup();
    await expect(
      turn(
        fixture.provider,
        account,
        [user("CLASSIFY_FAKE_AGY_OWN ls -la")],
        () => Promise.resolve({ text: "ran", isError: false }),
        { model: "" },
        { permissionMode: "guarded" },
      ),
    ).rejects.toThrow('Antigravity asked to use its own tool "ls -la", but this bot is in Guarded mode.');
  });

  it("asks Maru's approval in Guarded mode and allows the tool when approved", async () => {
    const fixture = setup();
    const asked: string[] = [];
    const reply = await turn(
      fixture.provider,
      account,
      [user("CLASSIFY_FAKE_AGY_OWN ls -la")],
      () => Promise.resolve({ text: "ran", isError: false }),
      { model: "" },
      {
        permissionMode: "guarded",
        approveOwnTool: (request) => {
          asked.push(request.title);
          return Promise.resolve(true);
        },
      },
    );
    expect(reply.text).toBe("done");
    expect(asked).toEqual(["ls -la"]);
  });

  it("refuses with a visible reason when the Guarded approval is denied", async () => {
    const fixture = setup();
    await expect(
      turn(
        fixture.provider,
        account,
        [user("CLASSIFY_FAKE_AGY_OWN ls -la")],
        () => Promise.resolve({ text: "ran", isError: false }),
        { model: "" },
        { permissionMode: "guarded", approveOwnTool: () => Promise.resolve(false) },
      ),
    ).rejects.toThrow("was not approved");
  });

  it.each(["read-only", "workspace"] as const)("refuses its own tools in %s mode", async (permissionMode) => {
    const fixture = setup();
    await expect(
      turn(
        fixture.provider,
        account,
        [user("CLASSIFY_FAKE_AGY_OWN ls -la")],
        () => Promise.resolve({ text: "ran", isError: false }),
        { model: "" },
        { permissionMode },
      ),
    ).rejects.toThrow("Only Full access lets Antigravity use its own tools.");
  });

  it("allows a Maru MCP tool titled the way agy titles it", async () => {
    const fixture = setup();
    const calls: string[] = [];
    const reply = await turn(fixture.provider, account, [user("CLASSIFY_FAKE_AGY_MCP read")], (call) => {
      calls.push(call.name);
      return Promise.resolve({ text: "pineapple", isError: false });
    });
    expect(reply.text).toBe("done");
    expect(calls).toEqual(["read"]);
    expect(toolAnswers(fixture.fakeDir)).toEqual([{ content: [{ type: "text", text: "pineapple" }], isError: false }]);
  });
});

describe("Antigravity prompt budget", () => {
  it("sends older history trimmed and the full latest user message last", async () => {
    const fixture = setup();
    const account: AgentAccount = { id: "engine:antigravity", provider: "antigravity", wire: "agent" };
    const history: ModelContent[] = [];
    for (let index = 0; index < 10; index += 1) {
      history.push(user(`old-${String(index)} ${"h".repeat(20_000)}`));
      history.push(assistant(`reply-${String(index)} ${"r".repeat(20_000)}`));
    }
    const latest = "the latest user message";
    const reply = await turn(fixture.provider, account, [...history, user(latest)], () =>
      Promise.resolve({ text: "ran", isError: false }),
    );
    expect(reply.text).toBe("ok");
    const prompt = JSON.parse(readFileSync(join(fixture.fakeDir, "prompt.json"), "utf8")) as unknown;
    if (!Array.isArray(prompt)) throw new Error("expected a prompt list");
    const texts = prompt.map((block: unknown) => {
      if (typeof block !== "object" || block === null || !("text" in block)) return "";
      return typeof block.text === "string" ? block.text : "";
    });
    const bytes = texts.reduce((total, text) => total + Buffer.byteLength(text, "utf8"), 0);
    expect(bytes).toBeLessThanOrEqual(180_000);
    expect(texts.at(-1)).toBe(latest);
    expect(texts.join("\n")).not.toContain("old-0 ");
    expect(texts.join("\n")).not.toContain("reply-0 ");
    expect(texts.join("\n")).toContain("old-9 ");
  });
});

describe("Antigravity after its prompt reply", () => {
  it("keeps the text it sends after the reply and counts its cached reads", async () => {
    const fixture = setup();
    const account: AgentAccount = { id: "engine:antigravity", provider: "antigravity", wire: "agent" };
    const reply = await turn(fixture.provider, account, [user("CLASSIFY_FAKE_LATE")], () => Promise.resolve({ text: "ran", isError: false }));
    expect(reply.text).toBe("working late");
    expect(reply.usage).toEqual({ input: 12, output: 5, cacheRead: 3, cacheWrite: null });
  });
});

describe("Antigravity account folders", () => {
  it("passes --gemini-dir to managed account chat and model listing processes but not the shared account", async () => {
    const root = mkdtempSync(join(tmpdir(), "classify-agy-engine-"));
    dirs.push(root);
    setAntigravityHomesRoot(root);
    try {
      await createAntigravityHome("antigravity-2");
      const fixture = setup();
      const shared: AgentAccount = { id: "engine:antigravity", provider: "antigravity", wire: "agent" };
      await turn(fixture.provider, shared, [user("hello")], () => Promise.resolve({ text: "ran", isError: false }));
      const sharedArgv = JSON.parse(readFileSync(join(fixture.fakeDir, "argv.json"), "utf8")) as string[];
      expect(sharedArgv).not.toContain("--gemini-dir");

      const managed: AgentAccount = { id: "antigravity-2", provider: "antigravity", wire: "agent" };
      await turn(fixture.provider, managed, [user("hello")], () => Promise.resolve({ text: "ran", isError: false }));
      const managedArgv = JSON.parse(readFileSync(join(fixture.fakeDir, "argv.json"), "utf8")) as string[];
      expect(managedArgv).toEqual(expect.arrayContaining(["--gemini-dir", antigravityHomePath("antigravity-2")]));

      await createAntigravityHome("antigravity-3");
      const third: AgentAccount = { id: "antigravity-3", provider: "antigravity", wire: "agent" };
      await fixture.provider.models(third);
      const listedArgv = JSON.parse(readFileSync(join(fixture.fakeDir, "argv.json"), "utf8")) as string[];
      expect(listedArgv).toEqual(expect.arrayContaining(["--gemini-dir", antigravityHomePath("antigravity-3")]));
    } finally {
      setAntigravityHomesRoot(null);
    }
  });
});

describe("Antigravity thinking level", () => {
  it("sets the thinking level closest to the turn's effort after the model", async () => {
    const fixture = setup();
    const account: AgentAccount = { id: "engine:antigravity", provider: "antigravity", wire: "agent" };
    await turn(fixture.provider, account, [user("hello")], () => Promise.resolve({ text: "ran", isError: false }), { model: "synthetic-claude", effort: "max" });
    expect(lines(fixture.fakeDir, "config.log")).toEqual(["model=synthetic-claude", "thinking=xhigh"]);
  });

  it("leaves the thinking level alone when it already matches", async () => {
    const fixture = setup();
    const account: AgentAccount = { id: "engine:antigravity", provider: "antigravity", wire: "agent" };
    await turn(fixture.provider, account, [user("hello")], () => Promise.resolve({ text: "ran", isError: false }), { model: "synthetic-claude", effort: "high" });
    expect(lines(fixture.fakeDir, "config.log")).toEqual(["model=synthetic-claude"]);
  });
});

describe("Antigravity step limit", () => {
  const account: AgentAccount = { id: "engine:antigravity", provider: "antigravity", wire: "agent" };

  it("continues on the same session when agy stops with max_turn_requests and keeps the session for the next turn", async () => {
    const fixture = setup();
    const calls: string[] = [];
    const runTool = (call: { readonly name: string }): Promise<AgentToolResult> => {
      calls.push(call.name);
      return Promise.resolve({ text: "worker state", isError: false });
    };
    const asked = user("CLASSIFY_FAKE_STEP_LIMIT 1 CLASSIFY_FAKE_STEP_TOOL");
    const first = await turn(fixture.provider, account, [asked], runTool);
    expect(first.text).toBe("continued answer");
    expect(first.usage).toEqual({ input: 32, output: 7, cacheRead: 10, cacheWrite: null });
    expect(calls).toEqual(["read"]);
    const methods = lines(fixture.fakeDir, "methods.log");
    expect(methods.filter((method) => method === "session/new")).toHaveLength(1);
    expect(methods.filter((method) => method === "session/prompt")).toHaveLength(2);
    const second = await turn(fixture.provider, account, [asked, assistant("continued answer"), user("next")], runTool);
    expect(second.text).toBe("ok");
    expect(lines(fixture.fakeDir, "methods.log").filter((method) => method === "session/new")).toHaveLength(1);
  });

  it("continues on the same session when agy rejects a prompt with a step-limit RPC error", async () => {
    const fixture = setup();
    const reply = await turn(fixture.provider, account, [user("CLASSIFY_FAKE_STEP_LIMIT_RPC 2")], () => Promise.resolve({ text: "ran", isError: false }));
    expect(reply.text).toBe("continued after rpc");
    const methods = lines(fixture.fakeDir, "methods.log");
    expect(methods.filter((method) => method === "session/new")).toHaveLength(1);
    expect(methods.filter((method) => method === "session/prompt")).toHaveLength(3);
  });

  it("fails with a plain-English error after repeated step-limit stops", async () => {
    const fixture = setup();
    await expect(
      turn(fixture.provider, account, [user(`CLASSIFY_FAKE_STEP_LIMIT ${String(STEP_LIMIT_CONTINUES + 2)}`)], () => Promise.resolve({ text: "ran", isError: false })),
    ).rejects.toThrow("Antigravity stopped after too many steps in one turn");
    const methods = lines(fixture.fakeDir, "methods.log");
    expect(methods.filter((method) => method === "session/new")).toHaveLength(1);
    expect(methods.filter((method) => method === "session/prompt")).toHaveLength(STEP_LIMIT_CONTINUES + 1);
  });

  it("wraps up on the same session when Maru's own tool limit cancels an Antigravity prompt", async () => {
    const fixture = setup();
    let calls = 0;
    const reply = await turn(fixture.provider, account, [user("CLASSIFY_FAKE_LIMIT")], () => {
      calls += 1;
      if (calls >= 3) return Promise.resolve({ text: STEP_LIMIT_NOTE, isError: true });
      return Promise.resolve({ text: "ran", isError: false });
    });
    expect(reply.text).toBe("wrapped up after limit");
    const methods = lines(fixture.fakeDir, "methods.log");
    expect(methods.filter((method) => method === "session/new")).toHaveLength(1);
    expect(methods.filter((method) => method === "session/prompt")).toHaveLength(2);
  });

  it("fails with the readable error when Antigravity still calls tools during the limit wrap-up", async () => {
    const fixture = setup();
    let calls = 0;
    await expect(
      turn(fixture.provider, account, [user("CLASSIFY_FAKE_LIMIT_STUBBORN")], () => {
        calls += 1;
        if (calls >= 3) return Promise.resolve({ text: STEP_LIMIT_NOTE, isError: true });
        return Promise.resolve({ text: "ran", isError: false });
      }),
    ).rejects.toThrow("Antigravity stopped after too many steps in one turn");
  });
});

describe("Grok Build usage", () => {
  it("reads the turn usage the engine puts in the reply's _meta", async () => {
    const fixture = setup();
    const account: AgentAccount = { id: "engine:grok", provider: "grok", wire: "agent" };
    const reply = await turn(fixture.provider, account, [user("CLASSIFY_FAKE_META_USAGE")], () => Promise.resolve({ text: "ran", isError: false }));
    expect(reply.text).toBe("ok");
    expect(reply.usage).toEqual({ input: 20, output: 3, cacheRead: 12, cacheWrite: null });
  });
});

describe("Claude Code usage", () => {
  const account: AgentAccount = { id: "acct-claude", provider: "claude", wire: "agent" };

  it("adds the cache reads and writes the adapter counts apart to the input", async () => {
    const fixture = setup();
    const reply = await turn(fixture.provider, account, [user("CLASSIFY_FAKE_CACHE_USAGE")], () => Promise.resolve({ text: "ran", isError: false }));
    expect(reply.text).toBe("ok");
    expect(reply.usage).toEqual({ input: 9256, output: 4, cacheRead: 9000, cacheWrite: 250 });
  });

  it("reports no cache counts when the adapter sends none", async () => {
    const fixture = setup();
    const reply = await turn(fixture.provider, account, [user("hello")], () => Promise.resolve({ text: "ran", isError: false }));
    expect(reply.usage).toEqual({ input: 4, output: 1, cacheRead: null, cacheWrite: null });
  });
});

function setup(): { readonly provider: Provider; readonly fakeDir: string } {
  const fakeDir = mkdtempSync(join(tmpdir(), "classify-fake-"));
  dirs.push(fakeDir);
  const provider = createAgentProvider({ command: [process.execPath, FAKE], env: { CLASSIFY_FAKE_DIR: fakeDir, CLASSIFY_FAKE_USAGE_UPDATE: "1" }, idleMs: 60_000, liveIdleMs: 60_000 });
  return { provider, fakeDir };
}

async function turn(
  provider: Provider,
  account: AgentAccount,
  messages: readonly ModelContent[],
  runTool: NonNullable<ProviderCallOptions["runTool"]>,
  pick: { readonly model: string; readonly effort?: string } = { model: "" },
  options: { readonly permissionMode?: PermissionMode; readonly approveOwnTool?: OwnToolApproval } = {},
): Promise<{ readonly text: string; readonly usage: Usage | null }> {
  let text = "";
  let usage: Usage | null = null;
  const stream = provider.stream({ ...pick, system: "You are a test bot.", messages }, account, {
    conversation: { id: "conv-1", bot: "bot-1" },
    runTool,
    ...(options.permissionMode === undefined ? {} : { permissionMode: options.permissionMode }),
    ...(options.approveOwnTool === undefined ? {} : { approveOwnTool: options.approveOwnTool }),
  });
  for await (const event of stream) {
    if (event.type === "text") text += event.text;
    if (event.type === "usage") {
      const { type: _type, ...counts } = event;
      usage = counts;
    }
  }
  return { text, usage };
}

function user(text: string): ModelContent {
  return { role: "user", text };
}

function assistant(text: string): ModelContent {
  return { role: "assistant", text };
}

function lines(fakeDir: string, name: string): string[] {
  const path = join(fakeDir, name);
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").filter((line) => line.length > 0);
}

function toolAnswers(fakeDir: string): unknown {
  return JSON.parse(readFileSync(join(fakeDir, "tools.json"), "utf8")) as unknown;
}
