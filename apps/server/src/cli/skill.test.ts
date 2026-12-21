import { afterEach, describe, expect, it } from "vitest";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { parseArgs, run } from "./run.js";

const running: RunningDaemon[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

describe("classify skill", () => {
  it("parses ls, evidence, reflect, proposal, and loop", () => {
    expect(parseArgs(["skill", "ls"])).toEqual({ command: "skill", skill: { action: "ls" } });
    expect(parseArgs(["skill", "evidence", "--conversation", "conv-1", "--limit", "5"])).toEqual({
      command: "skill",
      skill: { action: "evidence", conversation: "conv-1", limit: 5 },
    });
    expect(parseArgs(["skill", "reflect", "--bot", "bot-1"])).toEqual({ command: "skill", skill: { action: "reflect", bot: "bot-1" } });
    expect(parseArgs(["skill", "proposal", "ls", "--status", "waiting"])).toEqual({
      command: "skill",
      skill: { action: "proposal-ls", status: "waiting" },
    });
    expect(parseArgs(["skill", "proposal", "approve", "prop-1"])).toEqual({
      command: "skill",
      skill: { action: "proposal-approve", id: "prop-1" },
    });
    expect(parseArgs(["skill", "loop", "on", "--judge", "50", "--bot", "none"])).toEqual({
      command: "skill",
      skill: { action: "loop", enabled: true, judge: 50, bot: null },
    });
    expect(() => parseArgs(["skill", "loop", "maybe"])).toThrow("skill loop takes on or off");
    expect(() => parseArgs(["skill", "loop", "--judge", "101"])).toThrow("--judge must be a whole number from 0 to 100");
    expect(() => parseArgs(["skill", "proposal", "ls", "--status", "done"])).toThrow("--status must be one of");
  });

  it("shows and changes the loop setting through the daemon", async () => {
    const { home, dataDir } = tempHome();
    const daemon = await startDaemon({ dataDir, home, port: 0, platform: "linux", stderr: () => undefined });
    running.push(daemon);
    const env = { MARU_HOME: dataDir };
    const shown = await run(["skill", "loop"], { env, home });
    expect(shown.exitCode).toBe(0);
    expect(shown.stdout).toContain("loop: on");
    expect(shown.stdout).not.toContain("next run: none");
    const off = await run(["skill", "loop", "off"], { env, home });
    expect(off.stdout).toContain("loop: off");
    expect(off.stdout).toContain("next run: none");
    expect((await run(["skill", "loop"], { env, home })).stdout).toContain("loop: off");
    const on = await run(["skill", "loop", "on", "--judge", "40"], { env, home });
    expect(on.stdout).toContain("loop: on");
    expect(on.stdout).toContain("judge: 40%");
    expect(on.stdout).not.toContain("next run: none");
    const proposals = await run(["skill", "proposal", "ls"], { env, home });
    expect(proposals.stdout).toBe("no proposals\n");
    const listed = await run(["skill", "ls"], { env, home });
    expect(listed.stdout).toContain("classify  [shipped]");
  });
});
