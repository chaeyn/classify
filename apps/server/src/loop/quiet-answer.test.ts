import { describe, expect, it } from "vitest";
import { quietAnswer } from "./quiet-answer.js";

describe("quietAnswer", () => {
  it("treats an empty answer or a bare acknowledgement as quiet", () => {
    for (const body of ["", "  ", "OK.", "Noted, thanks!", "Nothing new to add.", "👍", "네, 알겠습니다.", "새로운 내용 없습니다", "Got it - thanks"]) {
      expect(quietAnswer(body)).toBe(true);
    }
  });

  it("treats placeholder relay sentences as quiet, with or without parentheses", () => {
    for (const body of [
      "(\ubcc4\ub3c4 \uc804\ub2ec \uc5c6\uc74c)",
      "\ubcc4\ub3c4 \uc804\ub2ec \uc5c6\uc74c",
      "(no separate message)",
      "no separate message",
      "(no separate relay)",
      "no relay needed",
      "Nothing to relay.",
      "(nothing to relay)",
    ]) {
      expect(quietAnswer(body)).toBe(true);
    }
  });

  it("keeps an answer that says something", () => {
    for (const body of ["OK. The build is green.", "Done: PR #12 is open.", "No, the deploy failed.", "네, 내일 9시에 보내겠습니다.", "Thanks! ".repeat(30)]) {
      expect(quietAnswer(body)).toBe(false);
    }
  });
});
