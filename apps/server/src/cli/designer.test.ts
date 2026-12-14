import { afterEach, describe, expect, it } from "vitest";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import type { Services } from "../protocol/dispatch.js";
import { parseArgs, run } from "./run.js";

const running: RunningDaemon[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

describe("maru designer", () => {
  it("parses sources and forget", () => {
    expect(parseArgs(["designer", "sources"])).toEqual({ command: "designer", designer: { action: "sources" } });
    expect(parseArgs(["designer", "forget", "--source", "codex", "--device", "dev-1"])).toEqual({
      command: "designer",
      designer: { action: "forget", source: "codex", device: "dev-1" },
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
});