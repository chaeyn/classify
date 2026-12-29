import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FeatureMissingError, type TeamRouteLogRow } from "@chaeyn/classify-protocol";
import { describe, expect, it } from "vitest";
import { UsageError } from "../daemon/errors.js";
import { formatRouteLog, parseTeamArgs, runTeam } from "./team.js";

const ROW: TeamRouteLogRow = {
  id: "route-log-1",
  post: "p1",
  conversation: "team-1",
  createdAt: "2026-12-15T00:00:00.000Z",
  updatedAt: "2026-12-15T00:00:01.000Z",
  context: {
    post: "hello",
    leader: "lead",
    members: [{ id: "lead", name: "Lead", scope: "Role: lead." }],
    named: [],
    quotedAuthor: null,
    recent: [],
  },
  attempts: [
    {
      backend: "jev",
      model: "typesafe/jev-1.14.0",
      response: { answerer: { choice: "m0", probabilities: { m0: 0.9 } } },
      latencyMs: 12,
      outcome: "used",
      at: "2026-12-15T00:00:00.000Z",
    },
  ],
  backend: "jev",
  roles: [{ bot: "lead", role: "answer" }],
  corrections: [{ bot: "scout", at: "2026-12-15T00:00:01.000Z" }],
};

describe("classify team route-log", () => {
  it("parses since and the output formats", () => {
    expect(parseTeamArgs(["handoff", "Scout"])).toEqual({ action: "handoff", bot: "Scout" });
    expect(() => parseTeamArgs(["handoff"])).toThrow(UsageError);
    expect(() => parseTeamArgs(["handoff", "Scout", "extra"])).toThrow(UsageError);
    expect(parseTeamArgs(["plan", "cancel", "p1"])).toEqual({ action: "plan-cancel", post: "p1" });
    expect(() => parseTeamArgs(["plan"])).toThrow(UsageError);
    expect(() => parseTeamArgs(["plan", "cancel"])).toThrow(UsageError);
    expect(() => parseTeamArgs(["plan", "cancel", "p1", "extra"])).toThrow(UsageError);
    expect(parseTeamArgs(["route-log"])).toEqual({ action: "route-log", format: "text" });
    expect(parseTeamArgs(["route-log", "--json"])).toEqual({ action: "route-log", format: "json" });
    expect(parseTeamArgs(["route-log", "--jsonl"])).toEqual({ action: "route-log", format: "jsonl" });
    expect(parseTeamArgs(["route-log", "--since", "2026-12-15"])).toEqual({
      action: "route-log",
      since: new Date(2026, 11, 15).toISOString(),
      format: "text",
    });
    expect(parseTeamArgs(["route-log", "--since", "2026-12-15T01:02:03.000Z", "--json"])).toEqual({
      action: "route-log",
      since: "2026-12-15T01:02:03.000Z",
      format: "json",
    });
    expect(() => parseTeamArgs(["route-log", "--json", "--jsonl"])).toThrow(UsageError);
    expect(() => parseTeamArgs(["route-log", "--since", "nope"])).toThrow(UsageError);
    expect(() => parseTeamArgs(["route-log", "--since", "2026-02-31"])).toThrow(UsageError);
    expect(() => parseTeamArgs(["route-log", "--since"])).toThrow(UsageError);
    expect(() => parseTeamArgs(["route-log", "extra"])).toThrow(UsageError);
  });

  it("formats rows as text, JSON, and JSONL", () => {
    expect(formatRouteLog([ROW], "text")).toBe(
      "2026-12-15T00:00:00.000Z  p1  team-1  jev  lead:answer corrections=scout\n",
    );
    expect(
      formatRouteLog(
        [
          {
            ...ROW,
            corrections: [
              { bot: "scout", at: "2026-12-15T00:00:01.000Z", source: "handoff", from: ["lead"] },
              { bot: "ada", at: "2026-12-15T00:00:02.000Z", source: "re-mention", from: ["lead"], post: "p2" },
            ],
          },
        ],
        "text",
      ),
    ).toBe("2026-12-15T00:00:00.000Z  p1  team-1  jev  lead:answer corrections=handoff:scout,re-mention:ada\n");
    expect(JSON.parse(formatRouteLog([ROW], "json"))).toEqual([ROW]);
    expect(formatRouteLog([ROW], "jsonl")).toBe(`${JSON.stringify(ROW)}\n`);
    expect(formatRouteLog([], "jsonl")).toBe("");
  });

  it("says a newer Classify Server is needed when the server has no team.routeLog", async () => {
    const dir = mkdtempSync(join(tmpdir(), "classify-team-old-"));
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
        res.end(JSON.stringify({ id, ok: false, error: { code: "unknown_method", message: `unknown method ${method}` } }));
      });
    });
    await new Promise<void>((resolve) => {
      server.listen(socketPath, resolve);
    });
    try {
      const refused = runTeam({ action: "route-log", format: "text" }, socketPath);
      await expect(refused).rejects.toThrow(FeatureMissingError);
      await expect(refused).rejects.toThrow("This needs a newer Classify Server. Update Classify Server.");
      const handoff = runTeam({ action: "handoff", bot: "scout" }, socketPath);
      await expect(handoff).rejects.toThrow(FeatureMissingError);
      await expect(handoff).rejects.toThrow("This needs a newer Classify Server. Update Classify Server.");
      const cancel = runTeam({ action: "plan-cancel", post: "p1" }, socketPath);
      await expect(cancel).rejects.toThrow(FeatureMissingError);
      await expect(cancel).rejects.toThrow("This needs a newer Classify Server. Update Classify Server.");
      expect(methods).toEqual(["team.routeLog", "team.handoff", "team.plan.cancel"]);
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
