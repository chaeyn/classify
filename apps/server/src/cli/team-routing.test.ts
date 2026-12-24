import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { UsageError } from "../daemon/errors.js";
import { run } from "./run.js";
import { parseTeamArgs } from "./team.js";

describe("classify team routing arguments", () => {
  it("parses ls, add, edit, and rm with --team, --bot, and --old", () => {
    expect(parseTeamArgs(["routing", "ls"])).toEqual({ action: "routing", routing: { action: "ls" } });
    expect(parseTeamArgs(["routing", "ls", "--team", "team-1"])).toEqual({
      action: "routing",
      routing: { action: "ls", team: "team-1" },
    });
    expect(parseTeamArgs(["routing", "add", "--bot", "Ada", "upload", "a", "beta", "--team", "team-1"])).toEqual({
      action: "routing",
      routing: { action: "add", bot: "Ada", about: "upload a beta", team: "team-1" },
    });
    expect(parseTeamArgs(["routing", "add", "--bot", "Ada", "build,", "release,", "beta,", "stable"])).toEqual({
      action: "routing",
      routing: { action: "add", bot: "Ada", about: "build, release, beta, stable" },
    });
    expect(parseTeamArgs(["routing", "edit", "--old", "upload a beta", "--bot", "Lead"])).toEqual({
      action: "routing",
      routing: { action: "edit", old: "upload a beta", bot: "Lead" },
    });
    expect(parseTeamArgs(["routing", "edit", "--old", "upload a beta", "upload the beta build"])).toEqual({
      action: "routing",
      routing: { action: "edit", old: "upload a beta", about: "upload the beta build" },
    });
    expect(parseTeamArgs(["routing", "rm", "--old", "upload a beta", "--team", "team-1"])).toEqual({
      action: "routing",
      routing: { action: "rm", old: "upload a beta", team: "team-1" },
    });
  });

  it("refuses missing values and unknown options", () => {
    for (const argv of [
      ["routing"],
      ["routing", "nope"],
      ["routing", "ls", "extra"],
      ["routing", "ls", "--old", "x"],
      ["routing", "ls", "--bot", "Ada"],
      ["routing", "add", "upload a beta"],
      ["routing", "add", "--bot", "Ada"],
      ["routing", "add", "--bot", "Ada", "upload", "--old", "x"],
      ["routing", "edit", "--bot", "Ada"],
      ["routing", "edit", "--old", "upload a beta"],
      ["routing", "rm"],
      ["routing", "rm", "--old", "upload a beta", "extra"],
      ["routing", "add", "--bot", "Ada", "upload a beta", "--team"],
      ["routing", "add", "--bot", "Ada", "upload a beta", "--nope"],
    ]) {
      expect(() => parseTeamArgs(argv), argv.join(" ")).toThrow(UsageError);
    }
  });
});

describe("classify team routing on an old server", () => {
  it("prints the update message for ls and add, not a raw error", async () => {
    const dir = mkdtempSync(join(tmpdir(), "classify-team-routing-old-"));
    const socketPath = join(dir, "server.sock");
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
        res.end(JSON.stringify({ id, ok: false, error: { code: "unknown_method", message: `unknown method ${method}` } }));
      });
    });
    await new Promise<void>((resolve) => {
      server.listen(socketPath, resolve);
    });
    try {
      const listed = await run(["team", "routing", "ls"], { env: { MARU_HOME: dir }, home: dir });
      expect(listed.exitCode).toBe(1);
      expect(listed.stdout).toBe("");
      expect(listed.stderr).toBe("classify: This needs a newer Classify Server. Update Classify Server.\n");
      const added = await run(["team", "routing", "add", "--bot", "Ada", "upload a beta", "--team", "team-1"], {
        env: { MARU_HOME: dir },
        home: dir,
      });
      expect(added.exitCode).toBe(1);
      expect(added.stderr).toBe("classify: This needs a newer Classify Server. Update Classify Server.\n");
      expect(methods).toEqual(["team.routing.read", "team.routing.change"]);
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
