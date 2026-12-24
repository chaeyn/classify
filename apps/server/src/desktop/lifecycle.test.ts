import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { callDesktop } from "./call.js";
import { listDesktops, removeDesktop, startDesktop, stopIdleDesktops } from "./lifecycle.js";
import type { CommandResult, CommandRunner } from "./runner.js";
import type { DesktopContext } from "./session.js";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const directories: string[] = [];
const databases: DatabaseSync[] = [];

afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
  for (const db of databases.splice(0)) db.close();
  removeTempDirs();
});

describe("desktop lifecycle", () => {
  it("starts, counts a coordinate fallback, and keeps the volume on remove", async () => {
    const { ctx, calls } = context();
    const started = await startDesktop(ctx, { bot: "bot-1", network: "restricted" });
    expect(started.state).toBe("running");
    expect(started.viewHost).toBe("127.0.0.1");
    expect(started.viewPort).toBe(6080);
    expect(started.network).toBe("restricted");
    const typed = await callDesktop(ctx, { kind: "local" }, { bot: "bot-1", name: "type", arguments: { text: "한글", app: "writer" } });
    expect(typed.ok).toBe(true);
    const exec = calls.find((call) => call.args[0] === "exec");
    expect(exec?.args.join(" ")).not.toContain("한글");
    expect(exec?.stdin).toContain("한글");
    const counts = await callDesktop(ctx, { kind: "local" }, { bot: "bot-1", name: "fallback" });
    expect(counts.text).toContain("writer");
    await removeDesktop(ctx, "bot-1");
    expect(calls.some((call) => call.args[0] === "volume" && call.args[1] === "rm")).toBe(false);
    expect((await listDesktops(ctx)).sessions).toEqual([]);
  });

  it("stops an idle desktop and leaves a taken-over desktop running", async () => {
    const clock = { t: Date.parse("2026-01-02T00:00:00.000Z") };
    const { ctx } = context(clock);
    await startDesktop(ctx, { bot: "bot-1", idleMinutes: 30 });
    clock.t += 31 * 60_000;
    expect(await stopIdleDesktops(ctx)).toBe(1);

    const second = context(clock);
    await startDesktop(second.ctx, { bot: "bot-2", idleMinutes: 30 });
    await callDesktop(second.ctx, { kind: "local" }, { bot: "bot-2", name: "takeover" });
    clock.t += 31 * 60_000;
    expect(await stopIdleDesktops(second.ctx)).toBe(0);
    const act = await callDesktop(second.ctx, { kind: "local" }, { bot: "bot-2", name: "act", arguments: { action: "click", ref: "e1" } });
    expect(act.paused).toBe(true);
    expect(act.ok).toBe(false);
  });

  it("refuses an outbound action from a bot and stores a screenshot as media", async () => {
    const { ctx, calls } = context();
    const db = openDatabase(tempDatabaseFile());
    databases.push(db);
    migrate(db);
    const withDb: DesktopContext = { ...ctx, db };
    await startDesktop(withDb, { bot: "bot-1" });
    await expect(
      callDesktop(
        withDb,
        { kind: "bot", botId: "bot-1", conversationId: "conv-1", turnId: "turn-1", orchestrator: false },
        { bot: "bot-1", name: "type", arguments: { text: "please pay" } },
      ),
    ).rejects.toMatchObject({ code: "confirmation_required" });
    expect(calls.some((call) => call.stdin?.includes("please pay"))).toBe(false);
    const shot = await callDesktop(withDb, { kind: "local" }, { bot: "bot-1", name: "screenshot", arguments: { app: "draw" } });
    expect(shot.text).toContain("scale 0.5");
    expect(shot.media).toMatch(/^[0-9a-f]{64}$/);
    const recorded = await callDesktop(withDb, { kind: "local" }, {
      bot: "bot-1",
      name: "record",
      arguments: { task: "libreoffice_writer_save", success: true, costUsd: 0.1 },
    });
    expect(recorded.text).toContain("measured 1");
  });
});

function context(clock: { t: number } = { t: Date.parse("2026-01-02T03:04:05.000Z") }): {
  ctx: DesktopContext;
  calls: { args: readonly string[]; stdin?: string }[];
} {
  const dataDir = mkdtempSync(join(tmpdir(), "classify-desktop-"));
  directories.push(dataDir);
  const calls: { command: string; args: readonly string[]; stdin?: string }[] = [];
  const run: CommandRunner = (command, args, stdin) => {
    calls.push(stdin === undefined ? { command, args } : { command, args, stdin });
    return Promise.resolve(reply(args, stdin));
  };
  return { ctx: { dataDir, now: () => new Date(clock.t), run }, calls };
}

function reply(args: readonly string[], stdin?: string): CommandResult {
  if (args[0] === "port") return { code: 0, stdout: "127.0.0.1:6080\n", stderr: "" };
  if (args[0] === "exec") {
    const body = JSON.parse(stdin ?? "{}") as { name?: string };
    if (body.name === "screenshot") {
      return { code: 0, stdout: JSON.stringify({ ok: true, text: "png", imageBase64: PNG, scale: 0.5 }), stderr: "" };
    }
    return { code: 0, stdout: JSON.stringify({ ok: true, text: "ok" }), stderr: "" };
  }
  return { code: 0, stdout: "", stderr: "" };
}
