import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { UsageError } from "../daemon/errors.js";
import { run } from "./run.js";
import { parseTeamArgs } from "./team.js";

describe("classify team memory arguments", () => {
  it("parses ls, add, edit, and rm with --team", () => {
    expect(parseTeamArgs(["memory", "ls"])).toEqual({ action: "memory", memory: { action: "ls" } });
    expect(parseTeamArgs(["memory", "ls", "--team", "team-1"])).toEqual({
      action: "memory",
      memory: { action: "ls", team: "team-1" },
    });
    expect(parseTeamArgs(["memory", "add", "Commit once per step.", "--team", "team-1"])).toEqual({
      action: "memory",
      memory: { action: "add", team: "team-1", text: "Commit once per step." },
    });
    expect(parseTeamArgs(["memory", "edit", "--old", "once", "Commit once per finished step."])).toEqual({
      action: "memory",
      memory: { action: "edit", old: "once", text: "Commit once per finished step." },
    });
    expect(parseTeamArgs(["memory", "rm", "--old", "once", "--team", "team-1"])).toEqual({
      action: "memory",
      memory: { action: "rm", old: "once", team: "team-1" },
    });
  });

  it("refuses missing values and unknown options", () => {
    for (const argv of [
      ["memory"],
      ["memory", "nope"],
      ["memory", "add"],
      ["memory", "ls", "extra"],
      ["memory", "rm"],
      ["memory", "rm", "--old", "once", "extra"],
      ["memory", "edit", "--old", "once"],
      ["memory", "add", "rule", "--team"],
      ["memory", "add", "rule", "--old", "x"],
      ["memory", "add", "rule", "--nope"],
    ]) {
      expect(() => parseTeamArgs(["memory", ...argv.slice(1)]), argv.join(" ")).toThrow(UsageError);
    }
  });
});

describe("classify team memory on an old server", () => {
  it("prints the update message for ls, not a raw error", async () => {
    const dir = mkdtempSync(join(tmpdir(), "classify-team-memory-old-"));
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
      const result = await run(["team", "memory", "ls"], { env: { MARU_HOME: dir }, home: dir });
      expect(result.exitCode).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toBe("classify: This needs a newer Classify Server. Update Classify Server.\n");
      const changed = await run(["team", "memory", "add", "A test rule.", "--team", "team-1"], { env: { MARU_HOME: dir }, home: dir });
      expect(changed.exitCode).toBe(1);
      expect(changed.stderr).toBe("classify: This needs a newer Classify Server. Update Classify Server.\n");
      expect(methods).toEqual(["team.memory.read", "team.memory.change"]);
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
