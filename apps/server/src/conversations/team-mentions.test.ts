import { describe, expect, it } from "vitest";
import { teamMentionCheckCue, uncontactedActionableMentions } from "./team-mentions.js";

const roster = [
  { id: "classify-pm", name: "Classify PM" },
  { id: "classify-core", name: "Classify Core" },
  { id: "classify-ui", name: "Classify UI" },
  { id: "scout", name: "Scout" },
];

describe("uncontactedActionableMentions", () => {
  it("flags uncontacted Korean and English work-request mentions", () => {
    const cases = [
      "@Classify UI #2650 \uB808\uC774\uC544\uC6C3 \uC218\uC815 \uC9C4\uD589\uD574 \uC8FC\uC138\uC694.",
      "@Classify UI #2650 \uD655\uC778 \uBD80\uD0C1\uD569\uB2C8\uB2E4.",
      "@Classify UI\uB2D8, #2650 \uC774\uC5B4\uBC1B\uC544 \uC8FC\uC138\uC694.",
      "@Classify UI\uC5D0\uAC8C #2650 \uCC29\uC218\uB97C \uC804\uB2EC\uD588\uC2B5\uB2C8\uB2E4.",
      "@Classify UI please implement #2650.",
      "@classify-ui: check PR #2651",
      "@Classify UI can you verify this?",
    ];
    for (const text of cases) {
      expect(
        uncontactedActionableMentions({
          text,
          roster,
          selfBotId: "classify-pm",
          contacted: new Set(),
        }),
        text,
      ).toEqual([{ id: "classify-ui", name: "Classify UI" }]);
    }
  });

  it("skips third-person status-report mentions in Korean and English", () => {
    const reports = [
      "@Classify Core\uAC00 PR #2632\uB97C \uBA38\uC9C0\uD588\uC2B5\uB2C8\uB2E4.",
      "@Classify Core\uB294 \uD604\uC7AC #2640 \uC791\uC5C5 \uC911\uC785\uB2C8\uB2E4.",
      "@Classify Core\uC5D0\uC11C PR #2632 \uBA38\uC9C0 \uC644\uB8CC\uD588\uC2B5\uB2C8\uB2E4.",
      "@Classify Core merged PR #2632.",
      "@Classify Core is working on #2640.",
    ];
    for (const text of reports) {
      expect(
        uncontactedActionableMentions({
          text,
          roster,
          selfBotId: "classify-pm",
          contacted: new Set(),
        }),
        text,
      ).toEqual([]);
    }
  });

  it("flags only the actionable mention when a report and a request share one reply", () => {
    const text =
      "@Classify Core\uAC00 PR #2632\uB97C \uBA38\uC9C0\uD588\uC2B5\uB2C8\uB2E4. @Classify UI \uC774\uC81C #2636 \uC9C4\uD589\uD574 \uC8FC\uC138\uC694.";
    expect(
      uncontactedActionableMentions({
        text,
        roster,
        selfBotId: "classify-pm",
        contacted: new Set(),
      }),
    ).toEqual([{ id: "classify-ui", name: "Classify UI" }]);
  });

  it("skips members already contacted in the same turn and self-mentions", () => {
    expect(
      uncontactedActionableMentions({
        text: "@Classify PM please note this. @Classify UI please implement #2650.",
        roster,
        selfBotId: "classify-pm",
        contacted: new Set(["classify-ui"]),
      }),
    ).toEqual([]);
  });

  it("ignores bare names, code blocks, inline code, quoted lines, emails, and longer words", () => {
    const text = [
      "Classify UI: please implement #2650.",
      "> @Classify UI please implement #2650.",
      "Use `@Classify UI please implement #2650.` as an example.",
      "```",
      "@Classify UI please implement #2650.",
      "```",
      "~~~",
      "@Scout please check this.",
      "~~~",
      "Contact me@scout.example or @Scouting later.",
    ].join("\n");
    expect(
      uncontactedActionableMentions({
        text,
        roster,
        selfBotId: "classify-pm",
        contacted: new Set(),
      }),
    ).toEqual([]);
  });
});

describe("teamMentionCheckCue", () => {
  it("builds draft and already-posted cues naming each target bot", () => {
    const targets = [{ id: "classify-ui", name: "Classify UI" }];
    const draftCue = teamMentionCheckCue(targets, false);
    expect(draftCue).toContain("@Classify UI (classify-ui)");
    expect(draftCue).toContain("classify bot message <bot> <text>");
    expect(draftCue).toContain("plain text and does not wake or notify");

    const postedCue = teamMentionCheckCue(targets, true);
    expect(postedCue).toContain("@Classify UI (classify-ui)");
    expect(postedCue).toContain("classify send --quiet");
    expect(postedCue).toContain("duplicate chat message");
  });
});
