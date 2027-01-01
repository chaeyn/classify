import { afterEach, describe, expect, it } from "vitest";
import { UsageError } from "../daemon/errors.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { parseMcpArgs } from "./mcp.js";
import { parseArgs, run, USAGE } from "./run.js";

const running: RunningDaemon[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

describe("classify mcp", () => {
  it("parses the stdio server and the token commands", () => {
    expect(parseArgs(["mcp"])).toEqual({ command: "mcp", mcp: { action: "serve" } });
    expect(parseMcpArgs(["token", "ls"])).toEqual({ action: "ls" });
    expect(parseMcpArgs(["token", "add", "agent"])).toEqual({ action: "add", name: "agent", readOnly: false });
    expect(parseMcpArgs(["token", "add", "--read-only", "agent"])).toEqual({ action: "add", name: "agent", readOnly: true });
    expect(parseMcpArgs(["token", "rm", "mcp1"])).toEqual({ action: "rm", id: "mcp1" });
    expect(() => parseMcpArgs(["token"])).toThrow(UsageError);
    expect(() => parseMcpArgs(["token", "add"])).toThrow(UsageError);
    expect(() => parseMcpArgs(["serve"])).toThrow(UsageError);
    expect(USAGE).toContain("mcp token add <name> [--read-only]");
    expect(USAGE).toContain("mcp token rm <id>");
  });

  it("lists, creates, and revokes tokens against a daemon", async () => {
    const now = "2026-03-10T09:00:00.000Z";
    const { home, dataDir } = tempHome();
    const daemon = await startDaemon({
      dataDir,
      port: 0,
      home,
      platform: "linux",
      stderr: () => undefined,
      now: () => new Date(now),
    });
    running.push(daemon);
    const env = { MARU_HOME: dataDir };
    const empty = await run(["mcp", "token", "ls"], { env, home });
    expect(empty).toMatchObject({ exitCode: 0, stdout: "no tokens\n" });

    const added = await run(["mcp", "token", "add", "agent"], { env, home });
    expect(added.exitCode).toBe(0);
    const token = /^token: (classify_mcp_[A-Za-z0-9_-]{43})\n/m.exec(added.stdout)?.[1];
    const id = /^id: (\S+)\n/m.exec(added.stdout)?.[1];
    if (token === undefined || id === undefined) throw new Error("token add did not print the token");
    expect(added.stdout).toContain("name: agent\nscope: write\n");
    expect(added.stdout.indexOf(token)).toBe(added.stdout.lastIndexOf(token));

    const reader = await run(["mcp", "token", "add", "reader", "--read-only"], { env, home });
    expect(reader.exitCode).toBe(0);
    expect(reader.stdout).toContain("scope: read\n");

    const listed = await run(["mcp", "token", "ls"], { env, home });
    expect(listed.exitCode).toBe(0);
    expect(listed.stdout).toContain(id);
    expect(listed.stdout).toContain("agent");
    expect(listed.stdout).not.toContain(token);

    const removed = await run(["mcp", "token", "rm", id], { env, home });
    expect(removed).toMatchObject({ exitCode: 0, stdout: `revoked ${id}\n` });
    const after = await run(["mcp", "token", "ls"], { env, home });
    expect(after.stdout).toContain(`revoked ${now}\n`);
    expect(after.stdout).not.toContain(token);
  });
});
