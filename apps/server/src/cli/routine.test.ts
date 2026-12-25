import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "./client.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { parseArgs, run } from "./run.js";

const running: RunningDaemon[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

describe("classify routine", () => {
  it("parses --precheck and --no-precheck on add and edit", () => {
    const add = parseArgs(["routine", "add", "--bot", "b", "--name", "n", "--prompt", "p", "--every", "30", "--precheck", "test -s inbox"]);
    expect(add).toMatchObject({ command: "routine", routine: { action: "add", precheck: "test -s inbox" } });
    expect(parseArgs(["routine", "edit", "r1", "--no-precheck"])).toEqual({
      command: "routine",
      routine: { action: "edit", id: "r1", precheck: null },
    });
    expect(() => parseArgs(["routine", "edit", "r1", "--precheck", "x", "--no-precheck"])).toThrow(/cannot be combined/);
    expect(() => parseArgs(["routine", "edit", "r1", "--precheck", "x", "--precheck", "y"])).toThrow(/repeat/);
  });

  it("parses one schedule form and the list, edit, and remove shapes", () => {
    expect(parseArgs(["routine", "ls"])).toEqual({ command: "routine", routine: { action: "ls" } });
    expect(parseArgs(["routine", "ls", "--bot", "bot-1"])).toEqual({
      command: "routine",
      routine: { action: "ls", bot: "bot-1" },
    });
    expect(parseArgs([
      "routine",
      "add",
      "--bot",
      "bot-1",
      "--name",
      "Morning",
      "--prompt",
      "Check",
      "--days",
      "sun,mon",
      "--at",
      "09:00",
      "--at",
      "18:30",
      "--tz",
      "Asia/Seoul",
      "--id",
      "r1",
      "--enabled",
      "false",
    ])).toEqual({
      command: "routine",
      routine: {
        action: "add",
        id: "r1",
        bot: "bot-1",
        name: "Morning",
        prompt: "Check",
        enabled: false,
        schedule: {
          kind: "weekly",
          days: [0, 1],
          times: [
            { hour: 9, minute: 0 },
            { hour: 18, minute: 30 },
          ],
          tz: "Asia/Seoul",
        },
      },
    });
    expect(parseArgs(["routine", "add", "--bot", "bot-1", "--name", "Hourly", "--prompt", "Look", "--every", "30"])).toEqual({
      command: "routine",
      routine: {
        action: "add",
        bot: "bot-1",
        name: "Hourly",
        prompt: "Look",
        schedule: { kind: "every", minutes: 30 },
      },
    });
    expect(parseArgs(["routine", "add", "--bot", "bot-1", "--name", "Once", "--prompt", "Later", "--once", "2026-06-01T12:00:00.000Z"])).toEqual({
      command: "routine",
      routine: {
        action: "add",
        bot: "bot-1",
        name: "Once",
        prompt: "Later",
        schedule: { kind: "once", at: "2026-06-01T12:00:00.000Z" },
      },
    });
    expect(parseArgs(["routine", "edit", "r1", "--prompt", "Later"])).toEqual({
      command: "routine",
      routine: { action: "edit", id: "r1", prompt: "Later" },
    });
    expect(parseArgs(["routine", "rm", "r1"])).toEqual({ command: "routine", routine: { action: "rm", id: "r1" } });
    expect(parseArgs(["routine", "run", "r1"])).toEqual({ command: "routine", routine: { action: "run", id: "r1" } });
  });

  it("names the schedule flags when a routine add has no schedule or an unknown flag", () => {
    expect(() => parseArgs(["routine", "add", "--bot", "bot-1", "--name", "Morning", "--prompt", "Check"])).toThrow(
      "routine add needs --bot, --name, --prompt, and one schedule: --every <minutes>, --once <iso>, or --days <list> --at <HH:MM> --tz <zone>",
    );
    expect(() => parseArgs(["routine", "add", "--bot", "bot-1", "--name", "Morning", "--prompt", "Check", "--hourly", "30"])).toThrow(
      "unknown flag --hourly; schedule flags are --every, --once, --days, --at, and --tz",
    );
    expect(() => parseArgs(["routine", "edit", "r1", "--weekly"])).toThrow(
      "unknown flag --weekly; schedule flags are --every, --once, --days, --at, and --tz",
    );
  });

  it("rejects a second schedule form, a partial week, and a run without an id", async () => {
    expect(() => parseArgs(["routine", "run"])).toThrow("usage: classify routine run <id>");
    expect(() => parseArgs(["routine"])).toThrow("usage: classify routine ls | add | edit | rm | run");
    expect(() => parseArgs(["routine", "add", "--bot", "bot-1", "--name", "Morning", "--prompt", "Check", "--every", "30", "--once", "2026-06-01T12:00:00.000Z"])).toThrow(
      "pass one schedule: --every, --once, or --days --at --tz",
    );
    expect(() => parseArgs(["routine", "add", "--bot", "bot-1", "--name", "Morning", "--prompt", "Check", "--days", "mon", "--at", "09:00"])).toThrow(
      "a weekly schedule needs --days, --at, and --tz",
    );
    expect(() => parseArgs(["routine", "add", "--bot", "bot-1", "--name", "Morning", "--prompt", "Check", "--days", "7", "--at", "09:00", "--tz", "UTC"])).toThrow(
      /unknown day/,
    );
    expect(() => parseArgs(["routine", "add", "--bot", "bot-1", "--name", "Morning", "--prompt", "Check", "--days", "1-5", "--at", "09:00", "--tz", "UTC"])).toThrow(
      /unknown day/,
    );
    expect(() => parseArgs(["routine", "add", "--bot", "bot-1", "--name", "Morning", "--prompt", "Check", "--days", "sun,sun", "--at", "09:00", "--tz", "UTC"])).toThrow(
      "repeat day",
    );
    expect(() => parseArgs(["routine", "add", "--bot", "bot-1", "--name", "Morning", "--prompt", "Check", "--days", "mon", "--at", "09:00", "--at", "9:00", "--tz", "UTC"])).toThrow(
      "repeat time",
    );
    expect(() => parseArgs(["routine", "add", "--bot", "bot-1", "--name", "Morning", "--prompt", "Check", "--every", "0"])).toThrow(/1 to 10080/);
    expect(() => parseArgs(["routine", "add", "--bot", "bot-1", "--name", "Morning", "--prompt", "Check", "--every", "10081"])).toThrow(/1 to 10080/);
    expect(() => parseArgs(["routine", "add", "--bot", "bot-1", "--name", "Morning", "--prompt", "Check", "--once", "tomorrow"])).toThrow(/ISO 8601/);
    expect(() => parseArgs(["routine", "add", "--bot", "bot-1", "--name", "Morning", "--prompt", "Check", "--enabled", "maybe", "--every", "30"])).toThrow(
      "--enabled must be true or false",
    );
    expect(() => parseArgs(["routine", "edit", "r1", "--id", "other"])).toThrow("routine edit does not take --id");
    expect(() => parseArgs(["routine", "rm", "r1", "--bot", "bot-1"])).toThrow("usage: classify routine rm <id>");
    expect(() => parseArgs(["routine", "ls", "--name", "Morning"])).toThrow("routine ls takes only --bot");
    const help = await run(["--help"]);
    expect(help.exitCode).toBe(0);
    expect(help.stdout).toContain("routine ls");
    const usage = await run(["routine", "run"]);
    expect(usage.exitCode).toBe(2);
    expect(usage.stderr).toContain("usage: classify routine run <id>");
  });

  it("adds, lists, edits, and removes a routine through the socket", async () => {
    const { home, dataDir } = tempHome();
    const daemon = await startDaemon({ dataDir, port: 0, home, platform: "linux", stderr: () => undefined });
    running.push(daemon);
    const env = { MARU_HOME: dataDir };
    const cli = (argv: string[]) => run(argv, { env, home, platform: "linux" });
    await callMethod(daemon.socketPath, "bot.create", { id: "bot-1", name: "Bot" });

    const added = await cli([
      "routine",
      "add",
      "--bot",
      "bot-1",
      "--name",
      "Morning",
      "--prompt",
      "Check the inbox",
      "--every",
      "30",
      "--id",
      "routine-1",
    ]);
    expect(added.exitCode).toBe(0);
    expect(added.stdout).toBe("added routine-1\n");

    const listed = await cli(["routine", "ls"]);
    expect(listed.exitCode).toBe(0);
    expect(listed.stdout).toMatch(/^routine-1 {2}Morning {2}on {2}\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z {2}last -\n$/);

    const ran = await cli(["routine", "run", "routine-1"]);
    expect(ran.exitCode).toBe(0);
    expect(ran.stdout).toBe("ran routine-1\n");

    const edited = await cli(["routine", "edit", "routine-1", "--name", "Evening", "--enabled", "false"]);
    expect(edited.exitCode).toBe(0);
    expect(edited.stdout).toBe("updated routine-1\n");
    const after = await cli(["routine", "ls", "--bot", "bot-1"]);
    expect(after.stdout).toMatch(
      /^routine-1 {2}Evening {2}off {4}last failed \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\n$/,
    );

    const removed = await cli(["routine", "rm", "routine-1"]);
    expect(removed.exitCode).toBe(0);
    expect(removed.stdout).toBe("removed routine-1\n");
    expect((await cli(["routine", "ls"])).stdout).toBe("");
  });
});
