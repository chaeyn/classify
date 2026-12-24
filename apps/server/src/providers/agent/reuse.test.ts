import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeSdk, success } from "../../engines/claude-sdk-fake.test-util.js";
import { BotEndedTurn, type AgentAccount, type CacheTtl, type ModelContent, type ModelEvent, type ModelTool, type Provider, type ProviderCallOptions } from "../types.js";
import { closeAgentConversations, closeAgentProcesses, createAgentProvider, setAgentLog } from "./index.js";
import { liveAgentProcesses } from "./pool.js";
import { NEW_MESSAGE_MARKER } from "../handoff.js";
import { streamSdk, type SdkTurnAccount } from "./sdk.js";
import { forgetSdkSessions } from "./sdk-sessions.js";

const FAKE = fileURLToPath(new URL("./fake-agent.ts", import.meta.url));
const ACCOUNT: AgentAccount = { id: "acct-reuse", provider: "claude", wire: "agent" };
const SYSTEM = "You are a test bot.";
const TOOLS: readonly ModelTool[] = [{ name: "shell", description: "run a command", parameters: { type: "object" } }];
const dirs: string[] = [];
const logged: { event: string; fields: Readonly<Record<string, string | number>> }[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  setAgentLog(null);
  logged.length = 0;
  await closeAgentProcesses();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("one Claude Code process per conversation", () => {
  it("reuses the process for the next turn and sends only the new message", async () => {
    const fixture = setup({});
    const first = await turn(fixture.provider, "conv-1", [user("hello")]);
    expect(first.text).toBe("ok");
    const second = await turn(fixture.provider, "conv-1", [user("hello"), assistant("ok"), user("again")]);
    expect(second.text).toBe("ok");
    expect(opened(fixture.fakeDir)).toHaveLength(1);
    const prompts = promptsOf(fixture.fakeDir);
    expect(prompts).toHaveLength(2);
    expect(prompts[0]?.texts).toEqual([SYSTEM, "hello"]);
    expect(prompts[1]?.texts).toEqual(["again"]);
    expect(prompts[1]?.sessionId).toBe(prompts[0]?.sessionId);
    expect(events()).toEqual(["claude process start", "claude process reuse"]);
    expect(logged[0]?.fields).toMatchObject({ conversation: "conv-1", reason: "first turn" });
    expect(typeof logged[1]?.fields["savedMs"]).toBe("number");
  });

  it("stops an idle process and loads its session for the next turn", async () => {
    const fixture = setup({ liveIdleMs: 100 });
    await turn(fixture.provider, "conv-1", [user("hello")]);
    const [firstSession] = opened(fixture.fakeDir);
    await waitFor(() => closed(fixture.fakeDir).length === 1);
    await waitFor(() => !processAlive(firstSession?.pid ?? 0));
    await turn(fixture.provider, "conv-1", [user("hello"), assistant("ok"), user("again")]);
    expect(opened(fixture.fakeDir)).toHaveLength(1);
    expect(loaded(fixture.fakeDir).map((item) => item.sessionId)).toEqual([firstSession?.sessionId]);
    expect(promptsOf(fixture.fakeDir)[1]?.texts).toEqual(["again"]);
    expect(logged.find((line) => line.event === "claude process stop")?.fields).toMatchObject({ reason: "idle" });
    expect(logged.at(-1)?.fields).toMatchObject({ reason: "resume after idle" });
  });

  it("does not stop the process while a tool call of the turn is still running", async () => {
    const fixture = setup({ liveIdleMs: 50 });
    await turn(fixture.provider, "conv-1", [user("hello")]);
    const slow = await turn(fixture.provider, "conv-1", [user("hello"), assistant("ok"), user("CLASSIFY_FAKE_SHELL true")], {
      runTool: async () => {
        await delay(300);
        return { text: "ran", isError: false };
      },
    });
    expect(slow.text).toBe("workingdone");
    expect(closed(fixture.fakeDir)).toHaveLength(0);
    expect(opened(fixture.fakeDir)).toHaveLength(1);
  });

  it("restarts the process when the tool list changes", async () => {
    const fixture = setup({});
    await turn(fixture.provider, "conv-1", [user("hello")]);
    await turn(fixture.provider, "conv-1", [user("hello"), assistant("ok"), user("again")], {}, []);
    expect(opened(fixture.fakeDir)).toHaveLength(2);
    expect(closed(fixture.fakeDir)).toHaveLength(1);
    expect(logged.find((line) => line.event === "claude process stop")?.fields).toMatchObject({ reason: "tool list changed" });
    expect(promptsOf(fixture.fakeDir)[1]?.texts).toEqual([SYSTEM, "hello", "ok", NEW_MESSAGE_MARKER, "again"]);
  });

  it("restarts the process when the history changes", async () => {
    const fixture = setup({});
    await turn(fixture.provider, "conv-1", [user("hello")]);
    await turn(fixture.provider, "conv-1", [user("edited"), assistant("ok"), user("again")]);
    expect(opened(fixture.fakeDir)).toHaveLength(2);
    expect(closed(fixture.fakeDir)).toHaveLength(1);
    expect(logged.find((line) => line.event === "claude process stop")?.fields).toMatchObject({ reason: "history changed" });
  });

  it("restarts the process when the history changes and says which message changed", async () => {
    const fixture = setup({});
    await turn(fixture.provider, "conv-1", [user("hello")]);
    await turn(fixture.provider, "conv-1", [user("edited"), assistant("ok"), user("again")]);
    const start = logged.filter((line) => line.event === "claude process start").at(-1);
    expect(start?.fields).toMatchObject({ reason: "history changed", changedAt: 0, of: 1, role: "user" });
    expect(JSON.stringify(start?.fields)).not.toContain("hello");
    expect(JSON.stringify(start?.fields)).not.toContain("edited");
  });

  it("moves the live idle timer with the test clock offset", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "classify-clock-")), "clock");
    dirs.push(file.slice(0, file.lastIndexOf("/")));
    writeFileSync(file, "0");
    vi.stubEnv("CLASSIFY_TEST_CLOCK_FILE", file);
    const fixture = setup({ liveIdleMs: 30_000 });
    await turn(fixture.provider, "conv-1", [user("hello")]);
    writeFileSync(file, String(30_001));
    await waitFor(() => closed(fixture.fakeDir).length === 1);
    await turn(fixture.provider, "conv-1", [user("hello"), assistant("ok"), user("again")]);
    expect(opened(fixture.fakeDir)).toHaveLength(1);
    expect(loaded(fixture.fakeDir)).toHaveLength(1);
    expect(logged.find((line) => line.event === "claude process stop")?.fields).toMatchObject({ reason: "idle" });
    expect(logged.filter((line) => line.event === "claude process start").at(-1)?.fields).toMatchObject({ reason: "resume after idle" });
  });

  it("keeps a session opened for an hour live 30 minutes later", async () => {
    const clock = testClock();
    const fixture = setup({ liveIdleMs: null, idleMs: 2 * 60 * 60_000 });
    await turn(fixture.provider, "conv-1", [user("hello")], { cacheTtl: "1h" });
    clock.advance(30 * 60_000);
    await turn(fixture.provider, "conv-1", [user("hello"), assistant("ok"), user("again")], { cacheTtl: "1h" });
    expect(opened(fixture.fakeDir)).toHaveLength(1);
    expect(closed(fixture.fakeDir)).toHaveLength(0);
    expect(loaded(fixture.fakeDir)).toHaveLength(0);
    expect(promptsOf(fixture.fakeDir).at(-1)?.texts).toEqual(["again"]);
  });

  it("loads a session closed for idle inside its cache lifetime instead of creating one", async () => {
    const clock = testClock();
    const fixture = setup({ liveIdleMs: 30_000 });
    await turn(fixture.provider, "conv-1", [user("hello")], { cacheTtl: "1h" });
    const [first] = opened(fixture.fakeDir);
    clock.advance(30_001);
    await waitFor(() => closed(fixture.fakeDir).length === 1);
    await turn(fixture.provider, "conv-1", [user("hello"), assistant("ok"), user("again")], { cacheTtl: "1h" });
    expect(opened(fixture.fakeDir)).toHaveLength(1);
    expect(loaded(fixture.fakeDir).map((item) => item.sessionId)).toEqual([first?.sessionId]);
    expect(promptsOf(fixture.fakeDir).at(-1)?.texts).toEqual(["again"]);
    expect(logged.filter((line) => line.event === "claude process start").at(-1)?.fields).toMatchObject({ reason: "resume after idle" });
    expect(logged.some((line) => line.event.includes("resume failed"))).toBe(false);
  });

  it("starts a new session when the adapter does not offer loadSession", async () => {
    const clock = testClock();
    const fixture = setup({ liveIdleMs: 30_000, env: { CLASSIFY_FAKE_NO_LOAD: "1" } });
    await turn(fixture.provider, "conv-1", [user("hello")], { cacheTtl: "1h" });
    clock.advance(30_001);
    await waitFor(() => closed(fixture.fakeDir).length === 1);
    await turn(fixture.provider, "conv-1", [user("hello"), assistant("ok"), user("again")], { cacheTtl: "1h" });
    expect(opened(fixture.fakeDir)).toHaveLength(2);
    expect(loaded(fixture.fakeDir)).toHaveLength(0);
    expect(lines(fixture.fakeDir, "methods.log")).not.toContain("session/load");
    expect(promptsOf(fixture.fakeDir).at(-1)?.texts).toEqual([SYSTEM, "hello", "ok", NEW_MESSAGE_MARKER, "again"]);
    expect(logged.some((line) => line.event.includes("resume failed"))).toBe(true);
  });

  it("starts a new session when loading a closed session fails", async () => {
    const clock = testClock();
    const fixture = setup({ liveIdleMs: 30_000, env: { CLASSIFY_FAKE_LOAD_FAIL: "1" } });
    await turn(fixture.provider, "conv-1", [user("hello")], { cacheTtl: "1h" });
    clock.advance(30_001);
    await waitFor(() => closed(fixture.fakeDir).length === 1);
    await turn(fixture.provider, "conv-1", [user("hello"), assistant("ok"), user("again")], { cacheTtl: "1h" });
    expect(opened(fixture.fakeDir)).toHaveLength(2);
    expect(loaded(fixture.fakeDir)).toHaveLength(0);
    expect(lines(fixture.fakeDir, "methods.log")).toContain("session/load");
    expect(promptsOf(fixture.fakeDir).at(-1)?.texts).toEqual([SYSTEM, "hello", "ok", NEW_MESSAGE_MARKER, "again"]);
    expect(logged.some((line) => line.event.includes("resume failed"))).toBe(true);
  });

  it("does not load a closed session after its cache lifetime", async () => {
    const clock = testClock();
    const fixture = setup({ liveIdleMs: 30_000 });
    await turn(fixture.provider, "conv-1", [user("hello")], { cacheTtl: "1h" });
    clock.advance(30_001);
    await waitFor(() => closed(fixture.fakeDir).length === 1);
    clock.advance(60 * 60_000 + 1);
    await turn(fixture.provider, "conv-1", [user("hello"), assistant("ok"), user("again")], { cacheTtl: "1h" });
    expect(opened(fixture.fakeDir)).toHaveLength(2);
    expect(loaded(fixture.fakeDir)).toHaveLength(0);
    expect(promptsOf(fixture.fakeDir).at(-1)?.texts).toEqual([SYSTEM, "hello", "ok", NEW_MESSAGE_MARKER, "again"]);
    expect(logged.filter((line) => line.event === "claude process start").at(-1)?.fields).toMatchObject({ reason: "restart after idle" });
  });

  it("loads a session closed at the process cap inside its cache lifetime", async () => {
    const fixture = setup({ maxLive: 1 });
    await turn(fixture.provider, "conv-1", [user("hello")], { cacheTtl: "1h" });
    const [first] = opened(fixture.fakeDir);
    await turn(fixture.provider, "conv-2", [user("other")], { cacheTtl: "1h" });
    expect(closed(fixture.fakeDir)).toHaveLength(1);
    await turn(fixture.provider, "conv-1", [user("hello"), assistant("ok"), user("again")], { cacheTtl: "1h" });
    expect(opened(fixture.fakeDir)).toHaveLength(2);
    expect(loaded(fixture.fakeDir).map((item) => item.sessionId)).toEqual([first?.sessionId]);
    expect(promptsOf(fixture.fakeDir).at(-1)?.texts).toEqual(["again"]);
  });

  it("loads a session closed by daemon stop inside its cache lifetime", async () => {
    const fixture = setup({});
    await turn(fixture.provider, "conv-1", [user("hello")], { cacheTtl: "1h" });
    const [first] = opened(fixture.fakeDir);
    await closeAgentProcesses("daemon stop");
    expect(liveAgentProcesses()).toBe(0);
    await turn(fixture.provider, "conv-1", [user("hello"), assistant("ok"), user("again")], { cacheTtl: "1h" });
    expect(opened(fixture.fakeDir)).toHaveLength(1);
    expect(loaded(fixture.fakeDir).map((item) => item.sessionId)).toEqual([first?.sessionId]);
    expect(promptsOf(fixture.fakeDir).at(-1)?.texts).toEqual(["again"]);
  });

  it("restarts the process when the model changes", async () => {
    const fixture = setup({});
    await turn(fixture.provider, "conv-1", [user("hello")]);
    await turn(fixture.provider, "conv-1", [user("hello"), assistant("ok"), user("again")], { model: "synthetic-other" });
    expect(opened(fixture.fakeDir)).toHaveLength(2);
    expect(closed(fixture.fakeDir)).toHaveLength(1);
    expect(logged.find((line) => line.event === "claude process stop")?.fields).toMatchObject({ reason: "model changed" });
  });

  it("keeps the process when the model changes to another id of the same model", async () => {
    const fixture = setup({});
    await turn(fixture.provider, "conv-1", [user("hello")], { model: "claude-sonnet-5-6" });
    await turn(fixture.provider, "conv-1", [user("hello"), assistant("ok"), user("again")], { model: "sonnet" });
    expect(opened(fixture.fakeDir)).toHaveLength(1);
    expect(closed(fixture.fakeDir)).toHaveLength(0);
    expect(promptsOf(fixture.fakeDir).at(-1)?.texts).toEqual(["again"]);
  });

  it("keeps the process when only the system prompt changes and sends the changed section as a note", async () => {
    const fixture = setup({});
    const first = `${SYSTEM}\n\n# Facts\n- The sky is blue.`;
    const next = `${SYSTEM}\n\n# Facts\n- The sky is green.`;
    await turn(fixture.provider, "conv-1", [user("hello")], {}, TOOLS, first);
    const second = await turn(
      fixture.provider,
      "conv-1",
      [user("hello"), assistant("ok"), user("again")],
      {},
      TOOLS,
      next,
      "Ongoing work: review.",
    );
    expect(second.text).toBe("ok");
    expect(opened(fixture.fakeDir)).toHaveLength(1);
    expect(closed(fixture.fakeDir)).toHaveLength(0);
    const prompts = promptsOf(fixture.fakeDir);
    expect(prompts).toHaveLength(2);
    expect(prompts[0]?.texts).toEqual([first, "hello"]);
    expect(prompts[1]?.texts).toHaveLength(2);
    expect(prompts[1]?.texts[0]).toContain("# Facts\n- The sky is green.");
    expect(prompts[1]?.texts[0]).not.toContain("The sky is blue.");
    expect(prompts[1]?.texts[0]).toContain("Ongoing work: review.");
    expect(prompts[1]?.texts[1]).toBe("again");
    await turn(fixture.provider, "conv-1", [user("hello"), assistant("ok"), user("again"), assistant("ok"), user("more")], {}, TOOLS, next);
    expect(opened(fixture.fakeDir)).toHaveLength(1);
    expect(promptsOf(fixture.fakeDir)[2]?.texts).toEqual(["more"]);
  });

  it("stops the least recently used idle process at the cap", async () => {
    const fixture = setup({ maxLive: 2 });
    await turn(fixture.provider, "conv-1", [user("one")]);
    await turn(fixture.provider, "conv-2", [user("two")]);
    await turn(fixture.provider, "conv-1", [user("one"), assistant("ok"), user("one again")]);
    await turn(fixture.provider, "conv-3", [user("three")]);
    expect(liveAgentProcesses()).toBe(2);
    const sessions = opened(fixture.fakeDir);
    expect(sessions).toHaveLength(3);
    expect(closed(fixture.fakeDir)).toEqual([sessions[1]?.sessionId]);
    expect(logged.find((line) => line.event === "claude process stop")?.fields).toMatchObject({ conversation: "conv-2", reason: "process cap" });
  });

  it("fails only the turn of a crashed process and starts a new one for the next turn", async () => {
    const fixture = setup({});
    await turn(fixture.provider, "conv-2", [user("other")]);
    await expect(turn(fixture.provider, "conv-1", [user("CLASSIFY_FAKE_CRASH")])).rejects.toThrow("Claude Code process exited");
    const next = await turn(fixture.provider, "conv-1", [user("CLASSIFY_FAKE_CRASH"), user("try again")]);
    expect(next.text).toBe("ok");
    const other = await turn(fixture.provider, "conv-2", [user("other"), assistant("ok"), user("still here")]);
    expect(other.text).toBe("ok");
    expect(opened(fixture.fakeDir)).toHaveLength(3);
    expect(promptsOf(fixture.fakeDir).at(-1)?.texts).toEqual(["still here"]);
  });

  it("keeps the process after the model fails a turn and resends only the failed message", async () => {
    const fixture = setup({});
    await turn(fixture.provider, "conv-1", [user("hello")]);
    const failing = [user("hello"), assistant("ok"), user("CLASSIFY_FAKE_OVERLOADED_ONCE")];
    await expect(turn(fixture.provider, "conv-1", failing)).rejects.toThrow("Overloaded");
    const retried = await turn(fixture.provider, "conv-1", failing);
    expect(retried.text).toBe("ok");
    expect(opened(fixture.fakeDir)).toHaveLength(1);
    expect(closed(fixture.fakeDir)).toHaveLength(0);
    expect(promptsOf(fixture.fakeDir).at(-1)?.texts).toEqual(["CLASSIFY_FAKE_OVERLOADED_ONCE"]);
    expect(logged.find((line) => line.event === "claude process keep")?.fields).toMatchObject({ conversation: "conv-1", reason: "turn failed" });
  });

  it("restarts the process when a kept session fails its next turn too", async () => {
    const fixture = setup({});
    await turn(fixture.provider, "conv-1", [user("hello")]);
    const failing = [user("hello"), assistant("ok"), user("CLASSIFY_FAKE_PLAN_OUT")];
    await expect(turn(fixture.provider, "conv-1", failing)).rejects.toThrow("limit");
    await expect(turn(fixture.provider, "conv-1", failing)).rejects.toThrow("limit");
    expect(closed(fixture.fakeDir)).toHaveLength(1);
    expect(logged.find((line) => line.event === "claude process stop")?.fields).toMatchObject({ reason: "turn failed twice" });
    await turn(fixture.provider, "conv-1", [...failing, user("go on")]).catch(() => undefined);
    expect(opened(fixture.fakeDir)).toHaveLength(2);
    expect(logged.filter((line) => line.event === "claude process start").at(-1)?.fields).toMatchObject({ reason: "restart after turn failed twice" });
  });

  it("stops the process when the turn is stopped and keeps other conversations", async () => {
    const fixture = setup({});
    await turn(fixture.provider, "conv-2", [user("other")]);
    const adapter = pidOf(fixture.fakeDir);
    const stop = new AbortController();
    const waiting = turn(fixture.provider, "conv-1", [user("CLASSIFY_FAKE_WAIT")], { signal: stop.signal });
    await waitFor(() => existsSync(join(fixture.fakeDir, "ready")));
    const session = opened(fixture.fakeDir)[1];
    stop.abort();
    await waiting;
    await waitFor(() => closed(fixture.fakeDir).includes(session?.sessionId ?? ""));
    await waitFor(() => !processAlive(session?.pid ?? 0));
    expect(pidOf(fixture.fakeDir)).toBe(adapter);
    expect(processAlive(adapter)).toBe(true);
    const next = await turn(fixture.provider, "conv-1", [user("CLASSIFY_FAKE_WAIT"), user("go on")]);
    expect(next.text).toBe("ok");
    const other = await turn(fixture.provider, "conv-2", [user("other"), assistant("ok"), user("more")]);
    expect(other.text).toBe("ok");
    expect(promptsOf(fixture.fakeDir).at(-1)?.texts).toEqual(["more"]);
  });

  it("runs the turns of two conversations on one account at the same time", async () => {
    const fixture = setup({});
    const stop = new AbortController();
    const waiting = turn(fixture.provider, "conv-1", [user("CLASSIFY_FAKE_WAIT")], { signal: stop.signal });
    await waitFor(() => existsSync(join(fixture.fakeDir, "ready")));
    const other = await Promise.race([
      turn(fixture.provider, "conv-2", [user("other")]),
      delay(3_000).then(() => null),
    ]);
    stop.abort();
    await waiting;
    expect(other?.text).toBe("ok");
  });

  it("keeps a running turn when another conversation on the account starts with a different command", async () => {
    const fixture = setup({});
    const other = createAgentProvider({
      command: [process.execPath, FAKE],
      env: { CLASSIFY_FAKE_DIR: fixture.fakeDir, CLASSIFY_FAKE_VARIANT: "other" },
      idleMs: 60_000,
      liveIdleMs: 60_000,
      maxLive: 6,
    });
    const stop = new AbortController();
    const waiting = turn(fixture.provider, "conv-1", [user("CLASSIFY_FAKE_WAIT")], { signal: stop.signal });
    await waitFor(() => existsSync(join(fixture.fakeDir, "ready")));
    const firstAdapter = pidOf(fixture.fakeDir);
    const reply = await turn(other, "conv-2", [user("hello")]);
    expect(reply.text).toBe("ok");
    expect(pidOf(fixture.fakeDir)).not.toBe(firstAdapter);
    expect(processAlive(firstAdapter)).toBe(true);
    expect(existsSync(join(fixture.fakeDir, "cancel"))).toBe(false);
    expect(logged.filter((line) => line.fields["reason"] === "agent command changed")).toEqual([]);
    stop.abort();
    await waiting;
    await waitFor(() => !processAlive(firstAdapter));
  });

  it("reuses a session when the next turn asks for another cache lifetime", async () => {
    const fixture = setup({});
    await turn(fixture.provider, "conv-1", [user("hello")], { cacheTtl: "1h" });
    const adapter = pidOf(fixture.fakeDir);
    await turn(fixture.provider, "conv-2", [user("wake")], { cacheTtl: "5m" });
    expect(pidOf(fixture.fakeDir)).toBe(adapter);
    expect(opened(fixture.fakeDir).map((session) => session.ttl)).toEqual(["1h", "5m"]);
    await turn(fixture.provider, "conv-1", [user("hello"), assistant("ok"), user("check in")], { cacheTtl: "5m" });
    expect(pidOf(fixture.fakeDir)).toBe(adapter);
    expect(opened(fixture.fakeDir).map((session) => session.ttl)).toEqual(["1h", "5m"]);
    expect(logged.filter((line) => line.event === "claude process stop")).toEqual([]);
  });

  it("finishes a 1h turn with a Maru tool call after a 5m turn in the same session", async () => {
    const fixture = setup({});
    await turn(fixture.provider, "conv-1", [user("wake")], { cacheTtl: "5m" });
    const second = await turn(fixture.provider, "conv-1", [user("wake"), assistant("ok"), user("CLASSIFY_FAKE_SHELL echo hi")], { cacheTtl: "1h" });
    expect(second.text).toBe("workingdone");
    expect(opened(fixture.fakeDir)).toHaveLength(1);
    const prompts = promptsOf(fixture.fakeDir);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]?.sessionId).toBe(prompts[0]?.sessionId);
    expect(prompts[1]?.texts).toEqual(["CLASSIFY_FAKE_SHELL echo hi"]);
  });

  it("keeps the process when the bot ends its own turn, so the next turn resumes", async () => {
    const fixture = setup({});
    await turn(fixture.provider, "conv-1", [user("hello")]);
    const end = new AbortController();
    const waiting = turn(fixture.provider, "conv-1", [user("hello"), assistant("ok"), user("CLASSIFY_FAKE_WAIT")], { signal: end.signal });
    await waitFor(() => existsSync(join(fixture.fakeDir, "ready")));
    end.abort(new BotEndedTurn());
    await waiting;
    const next = await turn(fixture.provider, "conv-1", [user("hello"), assistant("ok"), user("CLASSIFY_FAKE_WAIT"), assistant("sent quietly"), user("next")]);
    expect(next.text).toBe("ok");
    expect(opened(fixture.fakeDir)).toHaveLength(1);
    expect(closed(fixture.fakeDir)).toHaveLength(0);
    expect(promptsOf(fixture.fakeDir).at(-1)?.texts).toEqual(["next"]);
    expect(logged.filter((line) => line.event === "claude process stop")).toEqual([]);
  });

  it("reuses the process when only the turn note changes and sends the note before the new message", async () => {
    const fixture = setup({});
    await turn(fixture.provider, "conv-1", [user("hello")], {}, TOOLS, SYSTEM, "Ongoing work: draft.");
    await turn(fixture.provider, "conv-1", [user("hello"), assistant("ok"), user("again")], {}, TOOLS, SYSTEM, "Ongoing work: review.");
    expect(opened(fixture.fakeDir)).toHaveLength(1);
    const prompts = promptsOf(fixture.fakeDir);
    expect(prompts[0]?.texts).toEqual([SYSTEM, "Ongoing work: draft.", "hello"]);
    expect(prompts[1]?.texts).toEqual(["Ongoing work: review.", "again"]);
  });

  it("stops the processes of a bot when the bot changes", async () => {
    const fixture = setup({});
    await turn(fixture.provider, "conv-1", [user("hello")]);
    await closeAgentConversations({ bot: "bot-1" }, "bot changed");
    expect(closed(fixture.fakeDir)).toHaveLength(1);
    expect(liveAgentProcesses()).toBe(0);
    await turn(fixture.provider, "conv-1", [user("hello"), assistant("ok"), user("again")]);
    expect(promptsOf(fixture.fakeDir)[1]?.texts).toEqual([SYSTEM, "hello", "ok", NEW_MESSAGE_MARKER, "again"]);
  });

  it("runs the adapter and its mcp-stdio child with the smaller new space", async () => {
    const fixture = setup({});
    await turn(fixture.provider, "conv-1", [user("hello")]);
    const adapter = JSON.parse(readFileSync(join(fixture.fakeDir, "exec-argv.json"), "utf8")) as string[];
    expect(adapter).toEqual(["--max-semi-space-size=1"]);
    const mcp = JSON.parse(readFileSync(join(fixture.fakeDir, "mcp.json"), "utf8")) as { command: string; args: string[] };
    expect(mcp.command).toBe(process.execPath);
    expect(mcp.args[0]).toBe("--max-semi-space-size=1");
    expect(mcp.args[1]).toMatch(/mcp-stdio\.(ts|js)$/);
  });

  it("serves the maru MCP server over stdio even when the adapter offers MCP over ACP", async () => {
    const fixture = setup({ env: { CLASSIFY_FAKE_ACP_MCP: "1" } });
    const reply = await turn(fixture.provider, "conv-1", [user("hello")]);
    expect(reply.text).toBe("ok");
    const mcp = JSON.parse(readFileSync(join(fixture.fakeDir, "mcp.json"), "utf8")) as {
      command?: string;
      args?: string[];
      type?: string;
    };
    expect(mcp.type).toBeUndefined();
    expect(mcp.command).toBe(process.execPath);
    expect(existsSync(mcp.args?.[1] ?? "")).toBe(true);
  });

  it("retries once with a fresh process when the maru MCP server fails to start, then fails the turn", async () => {
    const fixture = setup({ env: { CLASSIFY_FAKE_MCP_FAIL: "1" } });
    await expect(turn(fixture.provider, "conv-1", [user("hello")])).rejects.toThrow(
      "Classify tools could not start: Its tools are unavailable in this session. Synthetic MCP error.",
    );
    const sessions = opened(fixture.fakeDir);
    expect(sessions).toHaveLength(2);
    expect(closed(fixture.fakeDir)).toEqual(sessions.map((session) => session.sessionId));
    const failure = logged.find((line) => line.event === "mcp server failed to start");
    expect(failure?.fields).toMatchObject({
      conversation: "conv-1",
      bot: "bot-1",
      server: "maru",
      reason: "Its tools are unavailable in this session. Synthetic MCP error.",
    });
    expect(String(failure?.fields["stderr"] ?? "")).toContain("synthetic start failure");
  });

  it("continues the turn when the maru MCP server starts on the retry process", async () => {
    const fixture = setup({ env: { CLASSIFY_FAKE_MCP_FAIL_ONCE: "1" } });
    const reply = await turn(fixture.provider, "conv-1", [user("hello")]);
    expect(reply.text).toBe("ok");
    const sessions = opened(fixture.fakeDir);
    expect(sessions).toHaveLength(2);
    expect(closed(fixture.fakeDir)).toEqual([sessions[0]?.sessionId]);
    expect(logged.filter((line) => line.event === "mcp server failed to start")).toHaveLength(1);
  });

  it("closes a one-off session after its turn", async () => {
    const fixture = setup({});
    const call: ProviderCallOptions = {};
    const reply = await collect(fixture.provider.stream({ model: "synthetic-claude", messages: [user("hello")] }, ACCOUNT, call));
    expect(reply.text).toBe("ok");
    expect(closed(fixture.fakeDir)).toHaveLength(1);
    expect(liveAgentProcesses()).toBe(0);
  });

  it("counts parked SDK processes against the subscription cap and closes the oldest first", async () => {
    const fixture = setup({ maxLive: 2 });
    await turn(fixture.provider, "conv-1", [user("hello")]);
    expect(liveAgentProcesses()).toBe(1);
    const sdk = new FakeSdk();
    sdk.onQuery = (query) => {
      query.push(success());
    };
    const key: SdkTurnAccount = { id: "key-1", provider: "claude", wire: "agent", sdk: { apiKey: "sk-ant-test" } };
    const sdkTurn = async (id: string): Promise<void> => {
      const request = { model: "claude-test", system: SYSTEM, messages: [user("hello")] };
      for await (const _event of streamSdk(request, key, { cwd: "/tmp/bot-1", conversation: { id, bot: "bot-1" } }, { sdk, env: {}, maxLive: 2 })) {
        void _event;
      }
    };
    try {
      await sdkTurn("sdk-1");
      expect(liveAgentProcesses()).toBe(1);
      await sdkTurn("sdk-2");
      expect(liveAgentProcesses()).toBe(0);
      expect(logged.find((line) => line.event === "claude process stop")?.fields).toMatchObject({ conversation: "conv-1", reason: "process cap" });
      expect(sdk.warms[0]?.closed).toBe(false);
      expect(sdk.warms[1]?.closed).toBe(false);
    } finally {
      await forgetSdkSessions({});
    }
  });
});

function setup(options: {
  readonly liveIdleMs?: number | null;
  readonly idleMs?: number;
  readonly maxLive?: number;
  readonly env?: Readonly<Record<string, string>>;
}): { readonly provider: Provider; readonly fakeDir: string } {
  const fakeDir = mkdtempSync(join(tmpdir(), "classify-fake-"));
  dirs.push(fakeDir);
  setAgentLog((_level, event, fields) => {
    logged.push({ event, fields });
  });
  const provider = createAgentProvider({
    command: [process.execPath, FAKE],
    env: { CLASSIFY_FAKE_DIR: fakeDir, ...options.env },
    idleMs: options.idleMs ?? 60_000,
    ...(options.liveIdleMs === null ? {} : { liveIdleMs: options.liveIdleMs ?? 60_000 }),
    maxLive: options.maxLive ?? 6,
  });
  return { provider, fakeDir };
}

function testClock(): { readonly advance: (ms: number) => void } {
  const dir = mkdtempSync(join(tmpdir(), "classify-clock-"));
  dirs.push(dir);
  const file = join(dir, "clock");
  writeFileSync(file, "0");
  vi.stubEnv("CLASSIFY_TEST_CLOCK_FILE", file);
  let offset = 0;
  return {
    advance: (ms) => {
      offset += ms;
      writeFileSync(file, String(offset));
    },
  };
}

function turn(
  provider: Provider,
  conversation: string,
  messages: readonly ModelContent[],
  extra: { readonly signal?: AbortSignal; readonly runTool?: ProviderCallOptions["runTool"]; readonly cacheTtl?: CacheTtl; readonly model?: string } = {},
  tools: readonly ModelTool[] = TOOLS,
  system = SYSTEM,
  note?: string,
): Promise<{ readonly text: string }> {
  const call: ProviderCallOptions = {
    conversation: { id: conversation, bot: "bot-1" },
    runTool: extra.runTool ?? (() => Promise.resolve({ text: "ran", isError: false })),
  };
  return collect(
    provider.stream(
      {
        model: extra.model ?? "synthetic-claude",
        system,
        messages,
        ...(tools.length === 0 ? {} : { tools }),
        ...(extra.signal === undefined ? {} : { signal: extra.signal }),
        ...(note === undefined ? {} : { note }),
        ...(extra.cacheTtl === undefined ? {} : { cacheTtl: extra.cacheTtl }),
      },
      ACCOUNT,
      call,
    ),
  );
}

async function collect(stream: AsyncIterable<ModelEvent>): Promise<{ readonly text: string }> {
  let text = "";
  for await (const event of stream) {
    if (event.type === "text") text += event.text;
  }
  return { text };
}

function user(text: string): ModelContent {
  return { role: "user", text };
}

function assistant(text: string): ModelContent {
  return { role: "assistant", text };
}

function events(): string[] {
  return logged.map((line) => line.event);
}

function lines(fakeDir: string, name: string): string[] {
  const path = join(fakeDir, name);
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").filter((line) => line.length > 0);
}

function opened(fakeDir: string): { readonly sessionId: string; readonly pid: number; readonly ttl: string }[] {
  return lines(fakeDir, "sessions.log")
    .map((line) => line.split(" "))
    .filter((parts) => parts[0] === "open")
    .map((parts) => ({ sessionId: parts[1] ?? "", pid: Number(parts[2]), ttl: parts[3] ?? "" }));
}

function closed(fakeDir: string): string[] {
  return lines(fakeDir, "sessions.log")
    .map((line) => line.split(" "))
    .filter((parts) => parts[0] === "close")
    .map((parts) => parts[1] ?? "");
}

function loaded(fakeDir: string): { readonly sessionId: string; readonly pid: number; readonly ttl: string }[] {
  return lines(fakeDir, "sessions.log")
    .map((line) => line.split(" "))
    .filter((parts) => parts[0] === "load")
    .map((parts) => ({ sessionId: parts[1] ?? "", pid: Number(parts[2]), ttl: parts[3] ?? "" }));
}

function promptsOf(fakeDir: string): { readonly sessionId: string; readonly texts: readonly string[] }[] {
  return lines(fakeDir, "prompts.jsonl").map((line) => {
    const parsed: unknown = JSON.parse(line);
    const record = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
    const prompt = Array.isArray(record["prompt"]) ? record["prompt"] : [];
    return {
      sessionId: typeof record["sessionId"] === "string" ? record["sessionId"] : "",
      texts: prompt.map((block: unknown) =>
        typeof block === "object" && block !== null && "text" in block && typeof block.text === "string" ? block.text : "",
      ),
    };
  });
}

function pidOf(fakeDir: string): number {
  return Number(readFileSync(join(fakeDir, "pid"), "utf8"));
}

function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 4_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await delay(20);
  }
}
