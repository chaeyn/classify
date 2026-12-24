import { describe, expect, it } from "vitest";
import { teamReadLine } from "../../loop/context.js";
import { estimateTokens } from "../../loop/tokens.js";
import { CASES, TEAMS, type RouteCase } from "./cases.test-util.js";
import {
  buildReport,
  countBroadcast,
  countPost,
  deliveryFor,
  labelledRouting,
  liveRouting,
  memberPollution,
  qualityOf,
  renderMarkdown,
  totalOf,
  type BenchReport,
} from "./bench.test-util.js";
import type { CaseResult } from "./run.test-util.js";
import { THREADS, threadCases } from "./threads.test-util.js";

const TEAM_MEMBERS = TEAMS.classify.members.map((member) => member.id);

function fakeCase(overrides: Partial<RouteCase>): RouteCase {
  return {
    id: "test",
    split: "tune",
    team: "classify",
    tags: [],
    recent: [],
    post: "hello",
    answer: ["jarvis"],
    readers: [],
    workers: [],
    ...overrides,
  };
}

function fakeResult(item: RouteCase, roles: CaseResult["roles"], backend = "jev"): CaseResult {
  return { item, backend, roles, ms: 10, calls: 1, answers: null, usage: { input: 100, output: 20 } };
}

describe("team route benchmark counting", () => {
  it("resolves labelled roles with answer over work over read", () => {
    const routing = labelledRouting(
      fakeCase({ answer: ["pm"], workers: ["pm", "qa"], readers: ["qa", "arch"], attention: ["arch"] }),
    );
    expect(routing.answer).toEqual(["pm"]);
    expect(routing.work).toEqual(["qa"]);
    expect(routing.readers).toEqual(["arch"]);
    expect(routing.readerTurns).toEqual(["arch"]);
    expect([...routing.relevant].sort()).toEqual(["arch", "pm", "qa"]);
  });

  it("delivers full text to answer, work, and reader turns, one line to readers, nothing to skips", () => {
    const routing = labelledRouting(fakeCase({ answer: ["pm"], workers: ["qa"], readers: ["arch"] }));
    expect(deliveryFor(routing, "pm")).toBe("full");
    expect(deliveryFor(routing, "qa")).toBe("full");
    expect(deliveryFor(routing, "arch")).toBe("gist");
    expect(deliveryFor(routing, "jarvis")).toBe("none");
    const alert = labelledRouting(fakeCase({ answer: ["pm"], readers: ["arch"], attention: ["arch"] }));
    expect(deliveryFor(alert, "arch")).toBe("full");
  });

  it("counts turns and carried tokens per post with the shared tokenizer", () => {
    const post = "x".repeat(400);
    const routing = labelledRouting(fakeCase({ post, answer: ["pm"], workers: ["qa"], readers: ["arch"] }));
    const count = countPost(routing, TEAM_MEMBERS);
    const full = estimateTokens(post);
    const gist = estimateTokens(teamReadLine("person", post));
    expect(count.turns).toBe(2);
    expect(count.fullTokens).toBe(2 * full);
    expect(count.gistTokens).toBe(gist);
    expect(count.carriedTokens).toBe(2 * full + gist);
    expect(count.irrelevantTokens).toBe(0);
    expect(count.routerTokens).toBeNull();
  });

  it("counts broadcast as every member in full with a turn", () => {
    const post = "x".repeat(400);
    const item = fakeCase({ post, answer: ["jarvis"] });
    const count = countBroadcast(item, TEAM_MEMBERS);
    const full = estimateTokens(post);
    expect(count.turns).toBe(TEAM_MEMBERS.length);
    expect(count.fullTokens).toBe(TEAM_MEMBERS.length * full);
    expect(count.gistTokens).toBe(0);
    expect(count.carriedTokens).toBe(TEAM_MEMBERS.length * full);
    expect(count.irrelevantTokens).toBe((TEAM_MEMBERS.length - 1) * full);
    expect(totalOf([count]).pollution).toBeCloseTo((TEAM_MEMBERS.length - 1) / TEAM_MEMBERS.length);
  });

  it("counts tokens delivered to the wrong member as pollution", () => {
    const item = fakeCase({ post: "x".repeat(400), answer: ["arch"] });
    const wrong = fakeResult(item, [{ bot: "pm", role: "answer" }]);
    const count = countPost(liveRouting(wrong), TEAM_MEMBERS);
    const full = estimateTokens(item.post);
    expect(count.turns).toBe(1);
    expect(count.carriedTokens).toBe(full);
    expect(count.irrelevantTokens).toBe(full);
    expect(totalOf([count]).pollution).toBe(1);
  });

  it("reports pollution per member", () => {
    const item = fakeCase({ post: "x".repeat(400), answer: ["jarvis"] });
    const perMember = memberPollution([countBroadcast(item, TEAM_MEMBERS)]);
    expect(perMember.find((entry) => entry.bot === "jarvis")?.pollution).toBe(0);
    expect(perMember.find((entry) => entry.bot === "pm")?.pollution).toBe(1);
    expect(perMember.find((entry) => entry.bot === "pm")?.delivered).toBe(estimateTokens(item.post));
  });

  it("sums per-post counts into thread totals", () => {
    const first = countPost(labelledRouting(fakeCase({ id: "a", post: "x".repeat(40), answer: ["pm"] })), TEAM_MEMBERS);
    const second = countPost(
      labelledRouting(fakeCase({ id: "b", post: "y".repeat(80), answer: ["qa"], readers: ["arch"] })),
      TEAM_MEMBERS,
    );
    const total = totalOf([first, second]);
    expect(total.posts).toBe(2);
    expect(total.turns).toBe(first.turns + second.turns);
    expect(total.carriedTokens).toBe(first.carriedTokens + second.carriedTokens);
    expect(total.fullTokens).toBe(first.fullTokens + second.fullTokens);
    expect(total.gistTokens).toBe(first.gistTokens + second.gistTokens);
    expect(total.routerTokens).toBeNull();
  });

  it("grades live answer accuracy and work recall against the labels", () => {
    const answered = fakeCase({ id: "a", answer: ["arch"] });
    const missed = fakeCase({ id: "b", answer: ["arch"] });
    const worked = fakeCase({ id: "c", answer: ["arch"], workers: ["pm"] });
    const skipped = fakeCase({ id: "d", answer: ["arch"], workers: ["pm"] });
    const quality = qualityOf([
      fakeResult(answered, [{ bot: "arch", role: "answer" }]),
      fakeResult(missed, [{ bot: "pm", role: "answer" }]),
      fakeResult(worked, [
        { bot: "arch", role: "answer" },
        { bot: "pm", role: "work" },
      ]),
      fakeResult(skipped, [{ bot: "arch", role: "answer" }]),
    ]);
    expect(quality.posts).toBe(4);
    expect(quality.answerOk).toBe(3);
    expect(quality.workNeeded).toBe(2);
    expect(quality.workHit).toBe(1);
    expect(quality.byJev).toBe(4);
  });

  it("grades the labelled set on its own posts, not the thread posts", () => {
    const labelled = fakeCase({ id: "labelled", answer: ["arch"] });
    const threadPost = fakeCase({ id: "thread", answer: ["arch"] });
    const markdown = renderMarkdown(
      buildReport({
        date: "2026-12-14",
        commit: "abc1234",
        evalItems: [labelled],
        threads: [{ id: "t", items: [threadPost] }],
        liveResults: new Map([
          [labelled.id, fakeResult(labelled, [{ bot: "arch", role: "answer" }])],
          [threadPost.id, fakeResult(threadPost, [{ bot: "pm", role: "answer" }], "leader")],
        ]),
      }),
    );
    const labelledSection = markdown.slice(markdown.indexOf("### Labelled set"), markdown.indexOf("### Synthetic threads"));
    expect(labelledSection).toContain("| Answer accuracy | n/a | n/a | 1/1 (100.0%) |");
    expect(labelledSection).toContain("| Routed by Jev | n/a | n/a | 1/1 |");
  });

  it("builds thread context from earlier posts only and keeps labels valid", () => {
    expect(THREADS.length).toBeGreaterThanOrEqual(3);
    for (const thread of THREADS) {
      const cases = threadCases(thread);
      expect(cases.length).toBe(thread.posts.length);
      const ids: readonly string[] = TEAMS[thread.team].members.map((member) => member.id);
      for (const [index, item] of cases.entries()) {
        expect(item.recent.length).toBeLessThanOrEqual(12);
        expect(item.recent.some((line) => line.text === item.post)).toBe(false);
        if (index === 0) expect(item.recent).toEqual([]);
        else expect(item.recent.at(-1)?.text).toBe(thread.posts[index - 1]?.replies.at(-1)?.text);
        const used = [...item.answer, ...(item.orAnswer ?? []), ...item.readers, ...(item.attention ?? []), ...item.workers];
        expect(used.filter((bot) => !ids.includes(bot))).toEqual([]);
        expect((item.attention ?? []).filter((bot) => !item.readers.includes(bot))).toEqual([]);
        expect(item.readers.length).toBeLessThanOrEqual(2);
        expect(item.workers.length).toBeLessThanOrEqual(3);
      }
    }
  });

  it("renders method, limits, set size, and live columns only when live results exist", () => {
    const item = CASES[0];
    if (item === undefined) throw new Error("no cases");
    const base = {
      date: "2026-12-14",
      commit: "abc1234",
      evalRows: [{ id: item.id, broadcast: countBroadcast(item, TEAM_MEMBERS), classify: countPost(labelledRouting(item), TEAM_MEMBERS) }],
      threadRows: [],
      set: { evalPosts: 1, threadPosts: 0, threads: 0 },
    };
    const offline: BenchReport = { ...base, live: null };
    const markdown = renderMarkdown(offline);
    expect(markdown).toContain("# Team routing benchmark");
    expect(markdown).toContain("2026-12-14");
    expect(markdown).toContain("abc1234");
    expect(markdown).toContain("## Method");
    expect(markdown).toContain("## Limits");
    expect(markdown).toContain("Broadcast (computed)");
    expect(markdown).toContain("Classify (computed)");
    expect(markdown).not.toContain("Classify (Jev live)");
    const live: BenchReport = {
      ...base,
      live: {
        evalRows: [{ id: item.id, count: countPost(labelledRouting(item), TEAM_MEMBERS), result: fakeResult(item, [{ bot: "jarvis", role: "answer" }]) }],
        threadRows: [],
      },
    };
    const liveMarkdown = renderMarkdown(live);
    expect(liveMarkdown).toContain("Classify (Jev live)");
    expect(liveMarkdown).toContain("Answer accuracy");
  });
});