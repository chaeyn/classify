import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FeatureMissingError } from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import type { Services } from "../protocol/dispatch.js";
import { callMethod } from "./client.js";
import { runDesigner } from "./designer.js";
import { parseArgs, run } from "./run.js";

const running: RunningDaemon[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

describe("classify designer", () => {
  it("parses ensure, sources, forget, and recommend", () => {
    expect(parseArgs(["designer", "ensure"])).toEqual({ command: "designer", designer: { action: "ensure" } });
    expect(parseArgs(["designer", "sources"])).toEqual({ command: "designer", designer: { action: "sources" } });
    expect(parseArgs(["designer", "forget", "--source", "codex", "--device", "dev-1"])).toEqual({
      command: "designer",
      designer: { action: "forget", source: "codex", device: "dev-1" },
    });
    expect(
      parseArgs([
        "designer",
        "recommend",
        "--origin",
        "import",
        "--pack",
        "claude-code/dev-1",
        "--answers",
        '{"help":"fix bugs"}',
      ]),
    ).toEqual({
      command: "designer",
      designer: {
        action: "recommend",
        origin: "import",
        packs: [{ source: "claude-code", device: "dev-1" }],
        answers: { help: "fix bugs" },
      },
    });
    expect(parseArgs(["designer", "apply", "msg-1", "--all"])).toEqual({
      command: "designer",
      designer: { action: "apply", message: "msg-1", all: true },
    });
    expect(parseArgs(["designer", "skip", "msg-1", "--proposal", "p1"])).toEqual({
      command: "designer",
      designer: { action: "skip", message: "msg-1", proposal: "p1" },
    });
    expect(parseArgs(["designer", "weekly"])).toEqual({
      command: "designer",
      designer: { action: "weekly", mode: "get" },
    });
    expect(parseArgs(["designer", "weekly", "on"])).toEqual({
      command: "designer",
      designer: { action: "weekly", mode: "on" },
    });
    expect(parseArgs(["designer", "weekly", "run"])).toEqual({
      command: "designer",
      designer: { action: "weekly", mode: "run" },
    });
  });

  it("lists packs and forgets them through the daemon", async () => {
    const { home, dataDir } = tempHome();
    const held: { services?: Services } = {};
    const daemon = await startDaemon({
      dataDir,
      home,
      port: 0,
      platform: "linux",
      stderr: () => undefined,
      ready: (services) => {
        held.services = services;
      },
    });
    running.push(daemon);
    if (held.services === undefined) throw new Error("daemon did not start");
    held.services.db
      .prepare("INSERT INTO import_signals (source, device, created_at, payload) VALUES (?, ?, ?, ?)")
      .run(
        "claude-code",
        "dev-1",
        "2026-01-02T03:04:05.000Z",
        JSON.stringify({
          source: "claude-code",
          device: "dev-1",
          skills: [],
          projects: [
            {
              key: "claude-code:demo",
              name: "demo",
              sessions: 3,
              firstAt: "2026-01-01T00:00:00.000Z",
              lastAt: "2026-01-02T00:00:00.000Z",
              activeWeeks: 1,
              taskKinds: { bugfix: 2, ui: 0, docs: 1, deploy: 0, research: 0 },
              tools: [],
              files: { agentFiles: [], memoryFiles: 0, skills: [] },
              schedule: null,
              attach: { sessions: [], memory: [], routines: [] },
            },
          ],
        }),
      );

    const sources = await run(["designer", "sources"], { env: { MARU_HOME: dataDir }, home });
    expect(sources.exitCode).toBe(0);
    expect(sources.stdout).toContain("claude-code/dev-1");
    expect(sources.stdout).toContain("demo");

    const forget = await run(["designer", "forget", "--source", "claude-code"], {
      env: { MARU_HOME: dataDir },
      home,
    });
    expect(forget.exitCode).toBe(0);
    expect(forget.stdout).toContain("removed 1");
    const empty = await run(["designer", "sources"], { env: { MARU_HOME: dataDir }, home });
    expect(empty.stdout).toContain("no signal packs");
  });

  it("ensures Designer and posts a proposal card through the daemon", async () => {
    const { home, dataDir } = tempHome();
    const daemon = await startDaemon({
      dataDir,
      home,
      port: 0,
      platform: "linux",
      stderr: () => undefined,
    });
    running.push(daemon);
    const env = { MARU_HOME: dataDir };
    const created = await run(["designer", "ensure"], { env, home });
    expect(created.exitCode).toBe(0);
    expect(created.stdout).toContain("created Designer (classify-designer)");
    const opened = await run(["designer", "ensure"], { env, home });
    expect(opened.stdout).toContain("opened Designer (classify-designer)");
    const card = await run(
      ["designer", "recommend", "--origin", "onboarding", "--answers", '{"help":"fix bugs and write docs"}'],
      { env, home },
    );
    expect(card.exitCode).toBe(0);
    expect(card.stdout).toContain("Coder");
    expect(card.stdout).toContain("Writer");
    const recommended = await callMethod(daemon.socketPath, "designer.recommend", {
      origin: "chat",
      key: "cli-apply-card",
      answers: { help: "fix bugs" },
    });
    const messageId = recommended.message?.id;
    if (messageId === undefined) throw new Error("no card message");
    const applied = await run(["designer", "apply", messageId], { env, home });
    expect(applied.exitCode).toBe(0);
    expect(applied.stdout).toContain("created");
    const skippedCard = await callMethod(daemon.socketPath, "designer.recommend", {
      origin: "chat",
      key: "cli-skip-card",
      answers: { help: "write docs" },
    });
    const skipId = skippedCard.message?.id;
    if (skipId === undefined) throw new Error("no skip card message");
    const skipped = await run(["designer", "skip", skipId], { env, home });
    expect(skipped.exitCode).toBe(0);
    expect(skipped.stdout).toContain("skipped");
  });

  it("says a newer Classify Server is needed when the server has no designer methods", async () => {
    const dir = mkdtempSync(join(tmpdir(), "classify-designer-old-"));
    const socketPath = join(dir, "daemon.sock");
    const methods: string[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk: Buffer) => {
        body += chunk.toString("utf8");
      });
      req.on("end", () => {
        const { id, method } = JSON.parse(body) as { id: number; method: string };
        methods.push(method);
        res.setHeader("content-type", "application/json");
        if (method === "designer.weekly.get") {
          res.end(
            JSON.stringify({
              id,
              ok: true,
              result: { enabled: false, lastRunAt: null, nextRunAt: null },
            }),
          );
          return;
        }
        res.end(JSON.stringify({ id, ok: false, error: { code: "unknown_method", message: `unknown method ${method}` } }));
      });
    });
    await new Promise<void>((resolve) => {
      server.listen(socketPath, resolve);
    });
    try {
      const sources = runDesigner({ action: "sources" }, socketPath, {});
      await expect(sources).rejects.toThrow(FeatureMissingError);
      await expect(sources).rejects.toThrow("This needs a newer Classify Server. Update Classify Server.");
      const forget = runDesigner({ action: "forget", source: "codex" }, socketPath, {});
      await expect(forget).rejects.toThrow(FeatureMissingError);
      const ensure = runDesigner({ action: "ensure" }, socketPath, {});
      await expect(ensure).rejects.toThrow(FeatureMissingError);
      const recommend = runDesigner({ action: "recommend", origin: "chat", packs: [] }, socketPath, {});
      await expect(recommend).rejects.toThrow(FeatureMissingError);
      const apply = runDesigner({ action: "apply", message: "msg-1" }, socketPath, {});
      await expect(apply).rejects.toThrow(FeatureMissingError);
      const skip = runDesigner({ action: "skip", message: "msg-1" }, socketPath, {});
      await expect(skip).rejects.toThrow(FeatureMissingError);
      const weekly = runDesigner({ action: "weekly", mode: "on" }, socketPath, {});
      await expect(weekly).rejects.toThrow(FeatureMissingError);
      expect(methods).toEqual([
        "designer.sources",
        "designer.forget",
        "designer.ensure",
        "designer.recommend",
        "designer.apply",
        "designer.dismiss",
        "designer.weekly.get",
        "designer.weekly.set",
      ]);
    } finally {
      await new Promise((resolve) => {
        server.close(resolve);
      });
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("turns the weekly check on and runs it through the daemon", async () => {
    const { home, dataDir } = tempHome();
    const daemon = await startDaemon({
      dataDir,
      home,
      port: 0,
      platform: "linux",
      stderr: () => undefined,
    });
    running.push(daemon);
    const off = await run(["designer", "weekly"], { env: { MARU_HOME: dataDir }, home });
    expect(off.exitCode).toBe(0);
    expect(off.stdout).toContain("weekly off");
    const on = await run(["designer", "weekly", "on"], { env: { MARU_HOME: dataDir }, home });
    expect(on.stdout).toContain("weekly on");
    const ran = await run(["designer", "weekly", "run"], { env: { MARU_HOME: dataDir }, home });
    expect(ran.exitCode).toBe(0);
    expect(ran.stdout).toContain("weekly on");
    expect(ran.stdout).toContain("run: quiet");
  });
});