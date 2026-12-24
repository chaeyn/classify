import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { ConnectorTarget } from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it } from "vitest";
import type { McpClient } from "../connectors/connectors.js";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { callDesktop } from "./call.js";
import { listDesktops, removeDesktop, stopDesktop, stopIdleDesktops } from "./lifecycle.js";
import { startMacDesktop } from "./mac-lifecycle.js";
import { CUA_DRIVER_INSTALL } from "./mac-pin.js";
import { writeBackend } from "./mac-setting.js";
import type { CommandResult, CommandRunner } from "./runner.js";
import { readSessions, type DesktopContext } from "./session.js";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const directories: string[] = [];
const databases: DatabaseSync[] = [];

afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
  for (const db of databases.splice(0)) db.close();
  removeTempDirs();
});

describe("mac computer use", () => {
  it("starts a host session and does not call Docker to stop it", async () => {
    const clock = { t: Date.parse("2026-01-02T00:00:00.000Z") };
    const { ctx, calls } = context({ clock });
    const started = await startMacDesktop(ctx, { bot: "bot-1", idleMinutes: 30 });
    expect(started.state).toBe("running");
    expect(started.viewPort).toBe(0);
    expect(started.container.startsWith("mac-desktop-")).toBe(true);
    expect((await readSessions(ctx.dataDir))[0]?.backend).toBe("mac");
    expect(calls).toEqual([]);
    clock.t += 31 * 60_000;
    expect(await stopIdleDesktops(ctx)).toBe(1);
    expect(calls.some((call) => call.command === "docker")).toBe(false);
    await startMacDesktop(ctx, { bot: "bot-1" });
    const stopped = await stopDesktop(ctx, "bot-1");
    expect(stopped.state).toBe("stopped");
    await startMacDesktop(ctx, { bot: "bot-1" });
    await removeDesktop(ctx, "bot-1");
    expect((await listDesktops(ctx)).sessions).toEqual([]);
    expect(calls.some((call) => call.command === "docker")).toBe(false);
  });

  it("drives Finder through cua-driver and keeps Hangul off argv", async () => {
    const { ctx, calls } = context();
    await startMacDesktop(ctx, { bot: "bot-1" });
    const shot = await callDesktop(ctx, { kind: "local" }, { bot: "bot-1", name: "snapshot", arguments: { app: "Finder" } });
    expect(shot.ok).toBe(true);
    expect(shot.text).toBe("Finder row");
    expect(shot.text).not.toContain("secret-phrase");
    expect(shot.viewPath).toBeNull();
    const typed = await callDesktop(ctx, { kind: "local" }, {
      bot: "bot-1",
      name: "act",
      arguments: { action: "type", ref: "e3", text: "한글" },
    });
    expect(typed.ok).toBe(true);
    const typeCall = calls.find((call) => call.stdin?.includes("한글"));
    expect(typeCall?.command).toBe("cua-driver");
    expect(typeCall?.args).toEqual(["call", "type_text"]);
    expect(typeCall?.args.join(" ")).not.toContain("한글");
    expect(calls.filter((call) => call.args[0] === "call").map((call) => call.args[1])).toEqual([
      "list_apps",
      "list_windows",
      "get_window_state",
      "type_text",
    ]);
    expect(calls.some((call) => call.command === "aside")).toBe(false);
  });

  it("refuses a mismatched release before the action", async () => {
    const { ctx, calls } = context({ version: "9.9.9" });
    await startMacDesktop(ctx, { bot: "bot-1" });
    const shot = await callDesktop(ctx, { kind: "local" }, { bot: "bot-1", name: "snapshot", arguments: { app: "Finder" } });
    expect(shot.ok).toBe(false);
    expect(shot.text).toContain(CUA_DRIVER_INSTALL);
    expect(calls.some((call) => call.args[0] === "call")).toBe(false);
  });

  it("refuses shell and file copy without spawning", async () => {
    const { ctx, calls, mcpCalls } = context();
    await startMacDesktop(ctx, { bot: "bot-1" });
    const shell = await callDesktop(ctx, { kind: "local" }, { bot: "bot-1", name: "shell", arguments: { command: "ls" } });
    const copied = await callDesktop(ctx, { kind: "local" }, { bot: "bot-1", name: "file_put", arguments: { hostPath: "a", containerPath: "b" } });
    expect(shell.ok).toBe(false);
    expect(shell.text).toContain("not on this Mac");
    expect(copied.ok).toBe(false);
    expect(calls).toEqual([]);
    expect(mcpCalls).toEqual([]);
  });

  it("stops a bot before pay and stores a screenshot without its bytes", async () => {
    const { ctx, calls } = context();
    const db = openDatabase(tempDatabaseFile());
    databases.push(db);
    migrate(db);
    const withDb: DesktopContext = { ...ctx, db };
    await startMacDesktop(withDb, { bot: "bot-1" });
    await expect(
      callDesktop(
        withDb,
        { kind: "bot", botId: "bot-1", conversationId: "conv-1", turnId: "turn-1", orchestrator: false },
        { bot: "bot-1", name: "type", arguments: { text: "please pay" } },
      ),
    ).rejects.toMatchObject({ code: "confirmation_required" });
    expect(calls).toEqual([]);
    const shot = await callDesktop(withDb, { kind: "local" }, { bot: "bot-1", name: "screenshot" });
    expect(shot.text).toContain("scale 2");
    expect(shot.text).not.toContain(PNG);
    expect(shot.media).toMatch(/^[0-9a-f]{64}$/);
  });

  it("routes Finder and a click through Aside MCP when that backend is selected", async () => {
    const { ctx, calls, mcpCalls } = context();
    await startMacDesktop(ctx, { bot: "bot-1" });
    await writeBackend(ctx.dataDir, "aside");
    const page = await callDesktop(ctx, { kind: "local" }, { bot: "bot-1", name: "snapshot", arguments: { app: "Finder" } });
    expect(page.ok).toBe(true);
    expect(page.text).toBe("Finder row");
    const click = await callDesktop(ctx, { kind: "local" }, { bot: "bot-1", name: "click", arguments: { x: 3, y: 4 } });
    expect(click.ok).toBe(true);
    expect(calls.every((call) => call.command === "aside" && call.args[0] === "--version")).toBe(true);
    expect(calls.some((call) => call.command === "cua-driver")).toBe(false);
    const tools = mcpCalls.filter((call) => call.name !== "list");
    expect(tools.map((call) => call.name)).toEqual(["snapshot", "click"]);
    expect(tools[0]?.arguments).toEqual({ app: "Finder", incognito: true });
    expect(tools[1]?.arguments).toEqual({ x: 3, y: 4, incognito: true });
    expect(tools.every((call) => JSON.stringify(call.target) === JSON.stringify(asideTarget()))).toBe(true);
    expect(JSON.stringify(tools[0]?.target)).not.toContain("--computer-use");
    expect(JSON.stringify(tools[0]?.target)).not.toContain("save-sessions");
    expect(tools[0]?.session).toBe("mac-aside-bot-1");
  });

  it("restores cua-driver after switching the backend back", async () => {
    const { ctx, calls, mcpCalls } = context();
    await startMacDesktop(ctx, { bot: "bot-1" });
    await writeBackend(ctx.dataDir, "aside");
    await callDesktop(ctx, { kind: "local" }, { bot: "bot-1", name: "snapshot", arguments: { app: "Finder" } });
    const before = mcpCalls.length;
    const saved = await callDesktop(ctx, { kind: "local" }, { bot: "local", name: "mac_setting", arguments: { backend: "cua-driver" } });
    expect(saved.text).toBe('{"backend":"cua-driver"}');
    const shot = await callDesktop(ctx, { kind: "local" }, { bot: "bot-1", name: "snapshot", arguments: { app: "Finder" } });
    expect(shot.text).toBe("Finder row");
    expect(mcpCalls.length).toBe(before);
    expect(calls.some((call) => call.command === "cua-driver" && call.args[1] === "get_window_state")).toBe(true);
  });

  it("reports permissions without private status text and stores the backend choice", async () => {
    const { ctx } = context();
    const hidden = await callDesktop({ ...ctx, platform: "linux" }, { kind: "local" }, { bot: "local", name: "mac_status" });
    expect(hidden.ok).toBe(false);
    const status = await callDesktop(ctx, { kind: "local" }, { bot: "local", name: "mac_status" });
    expect(status.text).not.toContain("secret-phrase");
    expect(status.text).toContain("cua-driver permissions grant");
    expect(status.text).toContain('"pinned":true');
    expect(status.text).toContain('"backend":"cua-driver"');
    const saved = await callDesktop(ctx, { kind: "local" }, { bot: "local", name: "mac_setting", arguments: { aside: "true" } });
    expect(saved.text).toBe('{"backend":"aside"}');
    const guide = await callDesktop(ctx, { kind: "local" }, { bot: "local", name: "mac_guide" });
    expect(guide.text).toBe("permissions guide started");
    expect(guide.text).not.toContain("secret-phrase");
  });

  it("explains a missing cua-driver without leading with the grant command", async () => {
    const { ctx } = context({ missing: true });
    const status = await callDesktop(ctx, { kind: "local" }, { bot: "local", name: "mac_status" });
    const line = status.text.split("\n")[0] ?? "";
    const parsed: unknown = JSON.parse(line);
    const row = objectOf(parsed);
    expect(row?.["install"]).toBe(CUA_DRIVER_INSTALL);
    expect(row?.["cuaDriver"]).toMatchObject({ installed: false, pinned: false });
    expect(status.text).not.toContain("permissions grant");
    expect(status.text).not.toContain("secret-phrase");
  });
});

function context(options: { clock?: { t: number }; version?: string; missing?: boolean } = {}): {
  ctx: DesktopContext;
  calls: { command: string; args: readonly string[]; stdin?: string }[];
  mcpCalls: { session?: string; name: string; arguments: Record<string, unknown>; target: ConnectorTarget }[];
} {
  const clock = options.clock ?? { t: Date.parse("2026-01-02T03:04:05.000Z") };
  const dataDir = mkdtempSync(join(tmpdir(), "classify-mac-desktop-"));
  directories.push(dataDir);
  const calls: { command: string; args: readonly string[]; stdin?: string }[] = [];
  const mcpCalls: { session?: string; name: string; arguments: Record<string, unknown>; target: ConnectorTarget }[] = [];
  const run: CommandRunner = (command, args, stdin) => {
    calls.push(stdin === undefined ? { command, args } : { command, args, stdin });
    return Promise.resolve(reply(command, args, options));
  };
  const mcp: McpClient = {
    listTools(input) {
      mcpCalls.push(hit(input.session, "list", {}, input.target));
      return Promise.resolve({
        ok: true,
        tools: ["snapshot", "click", "type", "key", "scroll", "drag", "act", "screenshot"].map((name) => ({
          name,
          title: name,
          description: name,
          inputSchema: { type: "object", properties: { incognito: { type: "boolean" } } },
        })),
      });
    },
    callTool(input) {
      mcpCalls.push(hit(input.session, input.name, input.arguments, input.target));
      return Promise.resolve({
        ok: true,
        result: { content: [{ type: "text", text: JSON.stringify({ history: "incognito", ok: true, tree: "Finder row" }) }] },
      });
    },
  };
  return { ctx: { dataDir, now: () => new Date(clock.t), run, platform: "darwin", mcp }, calls, mcpCalls };
}

function reply(command: string, args: readonly string[], options: { version?: string; missing?: boolean }): CommandResult {
  if (options.missing === true && command === "cua-driver") return { code: 1, stdout: "", stderr: "" };
  if (command === "cua-driver" && args[0] === "--version") {
    return { code: 0, stdout: `cua-driver ${options.version ?? "0.62.1"}\n`, stderr: "" };
  }
  if (command === "cua-driver" && args[0] === "permissions" && args[1] === "status") {
    return {
      code: 0,
      stdout: JSON.stringify({ accessibility: "granted", screen_recording: "denied", clipboard: "secret-phrase" }),
      stderr: "",
    };
  }
  if (command === "cua-driver" && args[0] === "permissions" && args[1] === "grant") {
    return { code: 0, stdout: JSON.stringify({ guide: "started", clipboard: "secret-phrase" }), stderr: "" };
  }
  if (command === "cua-driver" && args[1] === "list_apps") {
    return { code: 0, stdout: JSON.stringify({ apps: [{ name: "Finder", pid: 42 }] }), stderr: "" };
  }
  if (command === "cua-driver" && args[1] === "list_windows") {
    return { code: 0, stdout: JSON.stringify({ windows: [{ window_id: 7, pid: 42 }] }), stderr: "" };
  }
  if (command === "cua-driver" && args[1] === "get_window_state") {
    return { code: 0, stdout: JSON.stringify({ tree_markdown: "Finder row", clipboard: "secret-phrase" }), stderr: "" };
  }
  if (command === "cua-driver" && args[1] === "get_desktop_state") {
    return { code: 0, stdout: JSON.stringify({ scale_factor: 2, screenshot_base64: PNG, clipboard: "secret-phrase" }), stderr: "" };
  }
  if (command === "cua-driver" && args[0] === "call") {
    return { code: 0, stdout: JSON.stringify({ ok: true, effect: "confirmed" }), stderr: "" };
  }
  if (command === "aside" && args[0] === "--version") return { code: 0, stdout: "aside 1.2.3\n", stderr: "" };
  return { code: 1, stdout: "", stderr: "" };
}

function hit(
  session: string | undefined,
  name: string,
  arguments_: Record<string, unknown>,
  target: ConnectorTarget,
): { session?: string; name: string; arguments: Record<string, unknown>; target: ConnectorTarget } {
  const row = { name, arguments: arguments_, target };
  return session === undefined ? row : { ...row, session };
}

function asideTarget(): ConnectorTarget {
  return { transport: "stdio", command: "aside", args: ["mcp"], cwd: null };
}

function objectOf(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}
