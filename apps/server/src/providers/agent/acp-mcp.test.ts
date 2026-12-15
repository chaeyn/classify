import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentAccount, AgentToolResult, ModelContent, ModelTool, Provider } from "../types.js";
import { closeAgentConversations, closeAgentProcesses, createAgentProvider } from "./index.js";

const FAKE = fileURLToPath(new URL("./fake-agent.ts", import.meta.url));
const ACCOUNT: AgentAccount = { id: "acct-acp-mcp", provider: "claude", wire: "agent" };
const TOOLS: readonly ModelTool[] = [{ name: "read", description: "read a file", parameters: { type: "object" } }];
const dirs: string[] = [];

afterEach(async () => {
  await closeAgentProcesses();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup(): { readonly provider: Provider; readonly fakeDir: string } {
  const fakeDir = mkdtempSync(join(tmpdir(), "maru-fake-acp-"));
  dirs.push(fakeDir);
  const provider = createAgentProvider({
    command: [process.execPath, FAKE],
    env: { MARU_FAKE_DIR: fakeDir, MARU_FAKE_ACP_MCP: "1" },
    idleMs: 60_000,
    liveIdleMs: 60_000,
    maxLive: 6,
  });
  return { provider, fakeDir };
}

function user(text: string): ModelContent {
  return { role: "user", text };
}

async function turn(
  provider: Provider,
  conversation: string,
  messages: readonly ModelContent[],
  runTool: (call: { readonly name: string }) => Promise<AgentToolResult> = () => Promise.resolve({ text: "ran", isError: false }),
): Promise<string> {
  let text = "";
  const stream = provider.stream(
    { model: "synthetic-claude", system: "You are a test bot.", messages, tools: TOOLS },
    ACCOUNT,
    { conversation: { id: conversation, bot: "bot-1" }, runTool },
  );
  for await (const event of stream) {
    if (event.type === "text") text += event.text;
  }
  return text;
}

function serverIds(fakeDir: string): string[] {
  return readFileSync(join(fakeDir, "mcp-acp.jsonl"), "utf8")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => (JSON.parse(line) as { readonly serverId: string }).serverId);
}

async function raw(provider: Provider, fakeDir: string, conversation: string, payload: Record<string, unknown>, history: readonly ModelContent[] = []): Promise<unknown> {
  const prompt = `MARU_FAKE_MCP_RAW ${JSON.stringify(payload)}`;
  await turn(provider, conversation, [...history, user(prompt)]);
  return JSON.parse(readFileSync(join(fakeDir, "mcp-raw.json"), "utf8")) as unknown;
}

describe("Claude MCP over the ACP connection", () => {
  it("declares an acp server and routes a tool call through mcp/message to the live session", async () => {
    const { provider, fakeDir } = setup();
    const calls: string[] = [];
    const text = await turn(provider, "conv-1", [user("MARU_FAKE_ASK mcp__maru__read")], (call) => {
      calls.push(call.name);
      return Promise.resolve({ text: "live-answer", isError: false });
    });
    expect(text).toBe("done");
    expect(calls).toEqual(["read"]);
    const declared = JSON.parse(readFileSync(join(fakeDir, "mcp.json"), "utf8")) as { type: string; serverId: string };
    expect(declared.type).toBe("acp");
    expect(declared.serverId).toBe(serverIds(fakeDir)[0]);
  });

  it("answers server/discover and tools/list with complete modern results", async () => {
    const { provider, fakeDir } = setup();
    await turn(provider, "conv-discover", [user("hello")]);
    const discoverId = serverIds(fakeDir).at(-1) ?? "";
    const discovered = (await raw(provider, fakeDir, "conv-discover", { serverId: discoverId, method: "server/discover", params: {} }, [
      user("hello"),
      { role: "assistant", text: "ok" },
    ])) as { result: { resultType: string; supportedVersions: string[]; capabilities: { tools: unknown } } };
    expect(discovered.result.resultType).toBe("complete");
    expect(discovered.result.supportedVersions).toContain("2026-07-28");
    expect(discovered.result.capabilities.tools).toBeDefined();
    await turn(provider, "conv-list", [user("hello")]);
    const listId = serverIds(fakeDir).at(-1) ?? "";
    const listed = (await raw(provider, fakeDir, "conv-list", { serverId: listId, method: "tools/list", params: {} }, [
      user("hello"),
      { role: "assistant", text: "ok" },
    ])) as { result: { resultType: string; ttlMs: number; cacheScope: string; tools: { name: string }[] } };
    expect(listed.result.resultType).toBe("complete");
    expect(listed.result.ttlMs).toBe(0);
    expect(listed.result.cacheScope).toBe("private");
    expect(listed.result.tools.map((tool) => tool.name)).toContain("read");
  });

  it("does not cross two live sessions on one adapter", async () => {
    const { provider, fakeDir } = setup();
    await turn(provider, "conv-1", [user("hello")]);
    await turn(provider, "conv-2", [user("hello")]);
    expect(serverIds(fakeDir)).toHaveLength(2);
    const callsA: string[] = [];
    const callsB: string[] = [];
    await turn(provider, "conv-1", [user("hello"), { role: "assistant", text: "ok" }, user("MARU_FAKE_ASK mcp__maru__read")], (call) => {
      callsA.push(call.name);
      return Promise.resolve({ text: "a", isError: false });
    });
    await turn(provider, "conv-2", [user("hello"), { role: "assistant", text: "ok" }, user("MARU_FAKE_ASK mcp__maru__read")], (call) => {
      callsB.push(call.name);
      return Promise.resolve({ text: "b", isError: false });
    });
    expect(callsA).toEqual(["read"]);
    expect(callsB).toEqual(["read"]);
  });

  it("returns an MCP error for an unknown serverId", async () => {
    const { provider, fakeDir } = setup();
    await turn(provider, "conv-1", [user("hello")]);
    const outcome = (await raw(provider, fakeDir, "conv-1", { serverId: "no-such-server", method: "tools/list", params: {} }, [
      user("hello"),
      { role: "assistant", text: "ok" },
    ])) as { error?: { code: number; message: string } };
    expect(outcome.error?.code).toBe(-32602);
    expect(outcome.error?.message).toBe("unknown MCP server");
  });

  it("fails requests that name a closed session's server", async () => {
    const { provider, fakeDir } = setup();
    await turn(provider, "conv-1", [user("hello")]);
    await turn(provider, "conv-2", [user("hello")]);
    const [closedId] = serverIds(fakeDir);
    await closeAgentConversations({ conversation: "conv-1", bot: "bot-1" }, "closed");
    const outcome = (await raw(provider, fakeDir, "conv-2", { serverId: closedId, method: "tools/list", params: {} }, [
      user("hello"),
      { role: "assistant", text: "ok" },
    ])) as { error?: { code: number; message: string } };
    expect(outcome.error).toBeDefined();
    expect(outcome.error?.code).toBe(-32602);
  });
});
