import { describe, expect, it } from "vitest";
import { finish } from "../team-route.js";
import { CASES, TEAMS, type RouteTag } from "./cases.test-util.js";
import { inputOf, report, runCase, totals, type CaseResult } from "./run.test-util.js";

const KEY = process.env["TYPESAFE_API_KEY"] ?? "";
const RUNS = Number(process.env["TEAM_ROUTE_EVAL_RUNS"] ?? "1");
const REQUIRED: readonly RouteTag[] = ["small-talk", "follow-up", "reply-to", "touches-work", "mention", "korean", "multi-topic"];

describe("team route test set", () => {
  it("covers every kind of post with members of its own team", () => {
    expect(CASES.length).toBeGreaterThanOrEqual(24);
    expect(new Set(CASES.map((item) => item.id)).size).toBe(CASES.length);
    for (const tag of REQUIRED) expect(CASES.filter((item) => item.tags.includes(tag)).length, tag).toBeGreaterThanOrEqual(2);
    for (const item of CASES) {
      const ids: readonly string[] = TEAMS[item.team].members.map((member) => member.id);
      const used = [...item.answer, ...(item.orAnswer ?? []), ...item.readers, ...(item.attention ?? []), ...item.workers, ...(item.quoted === undefined ? [] : [item.quoted])];
      expect(used.filter((bot) => !ids.includes(bot)), item.id).toEqual([]);
      expect((item.attention ?? []).filter((bot) => !item.readers.includes(bot)), item.id).toEqual([]);
      expect(item.readers.length, item.id).toBeLessThanOrEqual(2);
      if (item.tags.includes("small-talk")) expect(item.readers, item.id).toEqual([]);
    }
  });

  it("routes every explicit-mention case to only the named members even when a router picks the leader", () => {
    const mentioned = CASES.filter((item) => inputOf(item).named.length > 0);
    expect(mentioned.length).toBeGreaterThanOrEqual(10);
    for (const item of mentioned) {
      const input = inputOf(item);
      const roles = finish({ answer: input.leader, work: [], read: item.readers, alert: item.attention ?? [] }, input);
      expect(roles, item.id).not.toBeNull();
      const answers = (roles ?? []).filter((entry) => entry.role === "answer").map((entry) => entry.bot);
      expect([...answers].sort(), item.id).toEqual([...item.answer].sort());
      if (!input.named.includes(input.leader)) {
        expect(answers, item.id).not.toContain(input.leader);
        const withLeaderRead = finish({ answer: input.leader, work: [], read: [input.leader] }, input);
        expect(withLeaderRead, item.id).toContainEqual({ bot: input.leader, role: "read", turn: false });
      }
    }
  });

  it("reports readers and router tokens per post", () => {
    const item = CASES[0];
    if (item === undefined) throw new Error("no cases");
    const result: CaseResult = {
      item,
      backend: "jev",
      roles: [
        { bot: "jarvis", role: "answer" },
        { bot: "pm", role: "read", turn: false },
      ],
      ms: 1,
      calls: 1,
      answers: null,
      usage: { input: 100, output: 20 },
    };
    const line = totals([result]).line;
    expect(line).toContain("readers/post 1.00");
    expect(line).toContain("router tokens/post 120");
    expect(line).toContain("read tokens/post");
  });

  it.skipIf(KEY.length === 0)(
    "routes the set through Jev with few readers and one call per post",
    async () => {
      const results: CaseResult[] = [];
      for (let run = 0; run < RUNS; run += 1) for (const item of CASES) results.push(await runCase(item, KEY));
      process.stdout.write(`\n${report(results)}\n`);
      const all = totals(results);
      expect(results.every((result) => result.calls === 1)).toBe(true);
      expect(all.maxReaders).toBeLessThanOrEqual(2);
      expect(all.smallTalkReaders).toBe(0);
    },
    300_000,
  );
});
