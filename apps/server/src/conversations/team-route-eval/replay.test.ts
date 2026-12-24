import type { TeamRouteLogRow, TeamRouteRouting } from "@chaeyn/classify-protocol";
import { describe, expect, it } from "vitest";
import {
  answerersOf,
  buildReplayReport,
  contributionsOf,
  effectiveCorrection,
  factsFor,
  parseReplayJsonl,
  reMentionLabels,
  resolveReplayRows,
  routeInputFor,
  routingFor,
  teaches,
  timeOrder,
  type ReplayBackend,
  type ReplayOutcome,
  type ReplayRow,
} from "./replay.test-util.js";

const MEMBERS = [
  { id: "lead", name: "Lead", scope: "team lead" },
  { id: "ada", name: "Ada", scope: "builds releases" },
  { id: "scout", name: "Scout", scope: "research" },
];

let counter = 0;

function at(seconds: number): string {
  return new Date(Date.UTC(2026, 11, 17, 10, 0, 0) + seconds * 1000).toISOString();
}

function makeRow(
  overrides: {
    readonly post?: string;
    readonly conversation?: string;
    readonly createdAt?: string;
    readonly postText?: string;
    readonly named?: readonly string[];
    readonly quotedAuthor?: string | null;
    readonly quotedAuthorName?: string | null;
    readonly quotedText?: string | null;
    readonly roles?: TeamRouteLogRow["roles"];
    readonly corrections?: TeamRouteLogRow["corrections"];
    readonly routing?: TeamRouteRouting;
  } = {},
): TeamRouteLogRow {
  counter += 1;
  const createdAt = overrides.createdAt ?? at(0);
  return {
    id: `log-${String(counter)}`,
    post: overrides.post ?? `post-${String(counter)}`,
    conversation: overrides.conversation ?? "team-1",
    createdAt,
    updatedAt: createdAt,
    context: {
      post: overrides.postText ?? "upload a beta",
      leader: "lead",
      members: MEMBERS,
      named: overrides.named ?? [],
      quotedAuthor: overrides.quotedAuthor ?? null,
      ...(overrides.quotedAuthorName === undefined ? {} : { quotedAuthorName: overrides.quotedAuthorName }),
      ...(overrides.quotedText === undefined ? {} : { quotedText: overrides.quotedText }),
      recent: [],
      ...(overrides.routing === undefined ? {} : { routing: overrides.routing }),
    },
    attempts: [],
    backend: "rules",
    roles: overrides.roles ?? [{ bot: "lead", role: "answer" }],
    corrections: overrides.corrections ?? [],
  };
}

function outcome(
  backend: ReplayBackend,
  number: number,
  arms: {
    readonly A?: readonly string[];
    readonly B?: readonly string[];
    readonly C?: readonly string[];
    readonly D?: readonly string[];
    readonly A2?: readonly string[];
  },
): ReplayOutcome {
  return {
    backend,
    number,
    arms: {
      A: arms.A ?? [],
      B: arms.B ?? [],
      C: arms.C ?? [],
      D: arms.D ?? [],
      ...(arms.A2 === undefined ? {} : { A2: arms.A2 }),
    },
  };
}

describe("team route replay helpers", () => {
  it("parses JSONL rows and reports a failing line without post text", () => {
    const first = makeRow({ postText: "upload a beta" });
    const second = makeRow({ postText: "build the dashboard" });
    const parsed = parseReplayJsonl(`${JSON.stringify(first)}\n\n${JSON.stringify(second)}\n`);
    expect(parsed.map((row) => row.post)).toEqual([first.post, second.post]);

    const bad = {
      ...first,
      post: "post-bad",
      context: { ...first.context, post: "very private wording", leaders: "x" },
    };
    let message = "";
    try {
      parseReplayJsonl(`${JSON.stringify(first)}\n${JSON.stringify(bad)}\n`);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain("line 2");
    expect(message).not.toContain("very private wording");
  });

  it("sorts answerers and ignores dropped or reverted corrections", () => {
    expect(
      answerersOf([
        { bot: "scout", role: "answer" },
        { bot: "lead", role: "answer" },
        { bot: "ada", role: "read" },
      ]),
    ).toEqual(["lead", "scout"]);
    expect(effectiveCorrection(makeRow({ corrections: [{ bot: "ada", at: at(1), dropped: true }] }))).toBeNull();
    expect(effectiveCorrection(makeRow({ corrections: [{ bot: "lead", at: at(1) }] }))).toBeNull();
    expect(
      effectiveCorrection(
        makeRow({
          corrections: [
            { bot: "ada", at: at(1) },
            { bot: "scout", at: at(2) },
          ],
        }),
      ),
    ).toBe("scout");
  });

  it("picks labels in priority order: labels file, effective correction, re-mention", () => {
    const p1 = makeRow({ post: "post-1", postText: "upload a beta", createdAt: at(0) });
    const p2 = makeRow({
      post: "post-2",
      postText: "@Ada upload a beta",
      createdAt: at(10),
      named: ["ada"],
    });
    expect(reMentionLabels([p1, p2]).get("post-1")).toBe("ada");

    const p1Correction: TeamRouteLogRow = { ...p1, corrections: [{ bot: "scout", at: at(20) }] };

    expect(resolveReplayRows([p1, p2], {})[0]?.label).toEqual({ bot: "ada", source: "re-mention" });
    expect(resolveReplayRows([p1Correction, p2], {})[0]?.label).toEqual({ bot: "scout", source: "correction" });
    expect(resolveReplayRows([p1Correction, p2], { "post-1": "lead" })[0]?.label).toEqual({
      bot: "lead",
      source: "labels",
    });
    expect(resolveReplayRows([p1, p2], {})[1]?.label).toBeNull();
  });

  it("finds repeat and bare-name re-mentions within the time window", () => {
    const p1 = makeRow({ post: "p1", postText: "upload a beta", createdAt: at(0) });
    const reMentionOf = (p2: TeamRouteLogRow): string | undefined => reMentionLabels([p1, p2]).get("p1");

    expect(
      reMentionOf(
        makeRow({ post: "p2a", postText: "@Ada   UPLOAD A BETA", createdAt: at(10), named: ["ada"] }),
      ),
    ).toBe("ada");
    expect(
      reMentionOf(
        makeRow({
          post: "p2b",
          postText: "Ada, please upload a beta",
          createdAt: at(20),
          named: ["ada"],
        }),
      ),
    ).toBe("ada");
    expect(reMentionOf(makeRow({ post: "p2c", postText: "@Ada", createdAt: at(20), named: ["ada"] }))).toBe("ada");
    expect(
      reMentionOf(
        makeRow({
          post: "p2d",
          postText: "@Ada the sidebar flickers",
          createdAt: at(20),
          named: ["ada"],
        }),
      ),
    ).toBeUndefined();
    expect(
      reMentionOf(
        makeRow({ post: "p2e", postText: "@Ada upload a beta", createdAt: at(300), named: ["ada"] }),
      ),
    ).toBe("ada");
    expect(
      reMentionOf(
        makeRow({ post: "p2f", postText: "@Ada upload a beta", createdAt: at(301), named: ["ada"] }),
      ),
    ).toBeUndefined();
  });

  it("requires R2 and R3 for a re-mention", () => {
    const p2 = makeRow({ post: "p2", postText: "@Ada upload a beta", createdAt: at(10), named: ["ada"] });
    expect(
      reMentionLabels([makeRow({ post: "p1", postText: "@Lead upload a beta", named: ["lead"] }), p2]).get("p1"),
    ).toBeUndefined();
    expect(
      reMentionLabels([makeRow({ post: "p1", postText: "upload a beta", quotedAuthor: "lead" }), p2]).get("p1"),
    ).toBeUndefined();
    expect(
      reMentionLabels([
        makeRow({
          post: "p1",
          postText: "upload a beta",
          roles: [
            { bot: "lead", role: "answer" },
            { bot: "ada", role: "work" },
          ],
        }),
        p2,
      ]).get("p1"),
    ).toBeUndefined();
    expect(
      reMentionLabels([
        makeRow({
          post: "p1",
          postText: "upload a beta",
          corrections: [{ bot: "ada", at: at(5) }],
        }),
        p2,
      ]).get("p1"),
    ).toBeUndefined();
    const leadAgain = makeRow({
      post: "p3",
      postText: "@Lead upload a beta",
      createdAt: at(10),
      named: ["lead"],
    });
    expect(
      reMentionLabels([
        makeRow({
          post: "p1",
          postText: "upload a beta",
          corrections: [{ bot: "scout", at: at(5) }],
        }),
        leadAgain,
      ]).get("p1"),
    ).toBe("lead");
  });

  it("uses the previous row in stable time order as P1", () => {
    const p1 = makeRow({ post: "p1", postText: "upload a beta", createdAt: at(0) });
    const tie = makeRow({ post: "tie", postText: "something unrelated", createdAt: at(0) });
    const p2 = makeRow({ post: "p2", postText: "@Ada upload a beta", createdAt: at(10), named: ["ada"] });
    const labels = reMentionLabels([p1, tie, p2]);
    expect(labels.has("p1")).toBe(false);
    expect(labels.has("tie")).toBe(false);

    const between = makeRow({ post: "between", postText: "something else entirely", createdAt: at(1) });
    expect(reMentionLabels([p1, between, p2]).has("p1")).toBe(false);
    expect(reMentionLabels([p1, between, p2]).has("between")).toBe(false);
  });

  it("teaches only when the section 4.1 conditions available from the log hold", () => {
    const good = makeRow({ postText: "upload a beta" });
    expect(teaches(good, "ada")).toBe(true);
    expect(teaches(makeRow({ postText: "@Lead upload a beta", named: ["lead"] }), "ada")).toBe(false);
    expect(teaches(makeRow({ postText: "upload a beta", quotedAuthor: "lead" }), "ada")).toBe(false);
    expect(teaches(makeRow({ postText: "go on" }), "ada")).toBe(false);
    expect(teaches(makeRow({ postText: "upload a beta token=abc" }), "ada")).toBe(false);
    expect(teaches(good, "unknown")).toBe(false);
  });

  it("builds contributions only from labelled teaching rows", () => {
    const rows = resolveReplayRows(
      [
        makeRow({ post: "one", postText: "upload a beta", createdAt: at(0) }),
        makeRow({
          post: "two",
          postText: "@Lead upload a beta",
          createdAt: at(10),
          named: ["lead"],
        }),
        makeRow({
          post: "three",
          postText: "build the dashboard",
          createdAt: at(20),
          roles: [{ bot: "scout", role: "read" }],
        }),
      ],
      { one: "ada", two: "ada", three: "scout" },
    );
    expect(
      contributionsOf(rows).map((item) => ({
        bot: item.bot,
        about: item.about,
        ruleAbout: item.ruleAbout,
        from: item.from,
      })),
    ).toEqual([
      { bot: "ada", about: "upload a beta", ruleAbout: "upload, beta", from: ["lead"] },
      { bot: "scout", about: "build the dashboard", ruleAbout: "build, dashboard", from: [] },
    ]);
  });

  it("selects arm A, B, C, and D contributions", () => {
    const rows = resolveReplayRows(
      [
        makeRow({ post: "r0", postText: "upload a beta", createdAt: at(0) }),
        makeRow({
          post: "r1",
          postText: "build the dashboard",
          createdAt: at(10),
          roles: [
            { bot: "lead", role: "answer" },
            { bot: "ada", role: "answer" },
          ],
        }),
        makeRow({
          post: "r2",
          postText: "review the release notes",
          createdAt: at(20),
          roles: [{ bot: "scout", role: "read" }],
        }),
      ],
      { r0: "ada", r1: "scout", r2: "ada" },
    );
    const ordered = timeOrder(rows);
    const contributions = contributionsOf(rows);
    const positionOf = (post: string): number => ordered.findIndex((entry) => entry.row.post === post);
    const pos0 = positionOf("r0");
    const pos1 = positionOf("r1");

    expect(routingFor("A", pos1, contributions)).toBeUndefined();

    const b = routingFor("B", pos1, contributions);
    expect(b?.rules).toEqual([
      { about: "review, release, notes", bot: "ada" },
      { about: "build, dashboard", bot: "scout" },
      { about: "upload, beta", bot: "ada" },
    ]);
    expect(b?.corrections).toEqual([
      { post: "review the release notes", bot: "ada" },
      { post: "build the dashboard", bot: "scout", from: ["lead", "ada"] },
      { post: "upload a beta", bot: "ada", from: ["lead"] },
    ]);
    const bSelf = routingFor("B", pos0, contributions);
    expect(bSelf?.rules.some((rule) => rule.about === "upload, beta")).toBe(true);

    const c = routingFor("C", pos1, contributions);
    expect(c?.rules).toEqual([{ about: "upload, beta", bot: "ada" }]);
    expect(c?.corrections).toEqual([{ post: "upload a beta", bot: "ada", from: ["lead"] }]);
    expect(routingFor("C", pos0, contributions)).toBeUndefined();

    const d = routingFor("D", pos1, contributions);
    expect(d?.rules).toEqual(b?.rules);
    expect(d?.corrections).toEqual([]);
  });

  it("caps rules at 20 and corrections at 5 newest first", () => {
    const rows = resolveReplayRows(
      Array.from({ length: 25 }, (_, index) =>
        makeRow({
          post: `r${String(index)}`,
          postText: `task ${String(index)} details`,
          createdAt: at(index),
        }),
      ),
      Object.fromEntries(Array.from({ length: 25 }, (_, index) => [`r${String(index)}`, "ada"])),
    );
    const contributions = contributionsOf(rows);
    const routing = routingFor("B", 24, contributions);
    expect(routing?.rules).toHaveLength(20);
    expect(routing?.rules[0]?.about).toBe("task, details");
    expect(routing?.rules.at(-1)?.about).toBe("task, details");
    expect(routing?.corrections).toHaveLength(5);
    expect(routing?.corrections[0]?.post).toBe("task 24 details");
    expect(routing?.corrections.at(-1)?.post).toBe("task 20 details");
  });

  it("removes stored routing from the route input and builds facts from the context", () => {
    const stored: TeamRouteRouting = {
      rules: [{ about: "upload a beta", bot: "ada" }],
      corrections: [{ post: "upload a beta", bot: "ada" }],
    };
    const row = makeRow({ postText: "upload a beta", routing: stored, quotedAuthor: "lead" });
    const plain = routeInputFor(row);
    expect("routing" in plain).toBe(false);
    expect(plain.post).toBe("upload a beta");
    expect(plain.members.map((member) => member.id)).toEqual(["lead", "ada", "scout"]);
    expect(plain.quotedAuthorName).toBeNull();
    expect(plain.quotedText).toBeNull();
    expect(routeInputFor(row, { rules: [], corrections: [] }).routing).toEqual({ rules: [], corrections: [] });

    const quoted = routeInputFor(makeRow({ quotedAuthor: "ada", quotedAuthorName: "Ada", quotedText: "upload the beta" }));
    expect(quoted.quotedAuthor).toBe("ada");
    expect(quoted.quotedAuthorName).toBe("Ada");
    expect(quoted.quotedText).toBe("upload the beta");

    const facts = factsFor(row);
    expect(facts.leader).toBe("lead");
    expect(facts.author).toEqual({ botId: "lead", inSeat: true });
    expect(facts.quoted).toBeNull();
    expect(factsFor(makeRow()).author).toBeNull();
  });

  it("reports counts, wrong rows, control changes, and no post text by default", () => {
    const rows: ReplayRow[] = [
      {
        number: 1,
        row: makeRow({ post: "post-1", postText: "secret upload text" }),
        label: { bot: "ada", source: "labels" },
      },
      {
        number: 2,
        row: makeRow({ post: "post-2", postText: "secret dashboard text" }),
        label: { bot: "scout", source: "correction" },
      },
      {
        number: 3,
        row: makeRow({ post: "post-3", postText: "secret control text" }),
        label: null,
      },
    ];
    const outcomes: ReplayOutcome[] = [
      outcome("rules", 1, { A: ["lead"], B: ["ada"], C: ["lead"], D: ["ada"] }),
      outcome("rules", 2, { A: ["lead"], B: ["scout"], C: ["lead"], D: ["scout"] }),
      outcome("rules", 3, { A: ["lead"], B: ["ada"], C: ["lead"], D: ["ada"] }),
    ];
    const report = buildReplayReport({ rows, outcomes });
    expect(report).toContain("rows: 3");
    expect(report).toContain("labelled: 2 (labels file: 1, effective correction: 1, re-mention: 0)");
    expect(report).toContain("control: 1");
    expect(report).toContain("arm A: labelled 0 of 2");
    expect(report).toContain("row 1 (got lead, expected ada)");
    expect(report).toContain("row 2 (got lead, expected scout)");
    expect(report).toContain("arm B: labelled 2 of 2; wrong: none; control changed from A: 1");
    expect(report).toContain("row 3: A lead -> B ada");
    expect(report).toContain("arm C: labelled 0 of 2");
    expect(report).toContain("arm D: labelled 2 of 2");
    expect(report).toContain("arm A answerers: lead 3");
    expect(report).toContain("arm B answerers: ada 2, scout 1");
    expect(report).toContain("rows changed A->B: 3 (rows: 1, 2, 3)");
    expect(report).toContain("pass rules: yes");
    expect(report).toContain("pass jev: not run");
    expect(report).not.toContain("secret upload text");
    expect(report).not.toContain("secret dashboard text");
    expect(report).not.toContain("secret control text");

    const withText = buildReplayReport({ rows, outcomes, includeText: true });
    expect(withText).toContain("secret upload text");
    expect(withText).toContain("secret dashboard text");
    expect(withText).toContain("secret control text");
  });

  it("reports Jev run-to-run noise, D against B, and the Jev pass flag", () => {
    const rows: ReplayRow[] = [
      {
        number: 1,
        row: makeRow({ post: "post-1", postText: "upload a beta" }),
        label: { bot: "ada", source: "labels" },
      },
      {
        number: 2,
        row: makeRow({ post: "post-2", postText: "control wording here" }),
        label: null,
      },
    ];
    const outcomes: ReplayOutcome[] = [
      outcome("jev", 1, { A: ["lead"], A2: ["lead"], B: ["ada"], C: ["lead"], D: ["ada"] }),
      outcome("jev", 2, { A: ["lead"], A2: ["scout"], B: ["lead"], C: ["lead"], D: ["ada"] }),
    ];
    const report = buildReplayReport({ rows, outcomes });
    expect(report).toContain("arm A run-to-run noise: 1 (rows: 2)");
    expect(report).toContain("arm D equals arm B: no (rows: 2)");
    expect(report).toContain("pass jev: yes");
  });

  it("tolerates conflicting labelled teaching rows in the rules pass flag", () => {
    const row1: ReplayRow = {
      number: 1,
      row: makeRow({ post: "a", postText: "upload a beta" }),
      label: { bot: "ada", source: "labels" },
    };
    const row2: ReplayRow = {
      number: 2,
      row: makeRow({ post: "b", postText: "upload a beta build" }),
      label: { bot: "scout", source: "labels" },
    };
    const outcomes: ReplayOutcome[] = [
      outcome("rules", 1, { A: ["lead"], B: ["lead"], C: ["lead"], D: ["lead"] }),
      outcome("rules", 2, { A: ["lead"], B: ["scout"], C: ["lead"], D: ["scout"] }),
    ];
    expect(buildReplayReport({ rows: [row1, row2], outcomes })).toContain("pass rules: yes");
    const sameBot: ReplayRow = { ...row2, label: { bot: "ada", source: "labels" } };
    expect(buildReplayReport({ rows: [row1, sameBot], outcomes })).toContain("pass rules: no");
  });
});
