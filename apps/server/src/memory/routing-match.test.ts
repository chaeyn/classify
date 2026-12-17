import { describe, expect, it } from "vitest";
import { aboutOf, contentWords, routingTerms, ruleMatches, ruleMatchScore, similarity, stripped } from "./routing-match.js";

const roster = [
  { id: "lead", name: "Lead" },
  { id: "ada", name: "Ada" },
  { id: "scout", name: "Scout" },
  { id: "reviewer", name: "Code Reviewer" },
];

describe("routing match", () => {
  it("strips quoted lines, member mentions, and start-of-post names", () => {
    expect(stripped("@Ada upload a beta", roster)).toBe("upload a beta");
    expect(stripped("Ada, please upload a beta", roster)).toBe("please upload a beta");
    expect(stripped("Code Reviewer: check it", roster)).toBe("check it");
    expect(stripped("> @Lead quoted line\n@Ada hi", roster)).toBe("hi");
    expect(stripped("@Ada @Scout upload a beta", roster)).toBe("upload a beta");
    expect(stripped("  @Ada   upload\n\n a beta  ", roster)).toBe("upload a beta");
  });

  it("keeps content words and drops follow-up words in English and Korean", () => {
    expect(contentWords("upload a beta again")).toEqual(["upload", "beta"]);
    expect(contentWords("go on")).toEqual([]);
    expect(contentWords("do this")).toEqual([]);
    expect(contentWords("다시 해줘")).toEqual([]);
    expect(contentWords("이어서 계속")).toEqual([]);
  });

  it("splits long CJK words into two-character routing terms", () => {
    expect(routingTerms("업로드")).toEqual(["업로", "로드"]);
    expect(routingTerms("upload the beta")).toEqual(["upload", "beta"]);
  });

  it("builds an about from stripped text, with single quotes and a safe cut", () => {
    expect(aboutOf("@Ada upload a \"beta\"", roster)).toBe("upload a 'beta'");
    const long = "word ".repeat(30).trim();
    expect(aboutOf(long, roster)).toBe("word ".repeat(16).trim());
    const noSpace = "a".repeat(100);
    expect(aboutOf(noSpace, roster)).toBe("a".repeat(80));
    const emoji = `${"x".repeat(79)}\u{1f680}\u{1f680}`;
    expect(aboutOf(emoji, roster)).toBe("x".repeat(79));
  });

  it("computes Jaccard similarity and returns zero for an empty side", () => {
    expect(similarity(["upload", "beta"], ["upload", "beta"])).toBe(1);
    expect(similarity(["upload", "beta"], ["upload", "beta", "build"])).toBeCloseTo(2 / 3);
    expect(similarity([], ["upload"])).toBe(0);
    expect(similarity(["upload"], [])).toBe(0);
  });

  it("matches a rule when most of the rule is in the post from enough of its words", () => {
    expect(ruleMatches("upload a beta", "upload the beta build", roster)).toBe(true);
    expect(ruleMatchScore("upload a beta", "upload the beta build", roster)).toEqual({ ratio: 1, shared: 2 });
    expect(ruleMatches("upload a beta", "@Ada upload the beta build", roster)).toBe(true);
    expect(ruleMatches("invoice", "send the invoice today", roster)).toBe(true);
    expect(ruleMatches("upload", "upload", roster)).toBe(true);
    expect(ruleMatchScore("go on", "go on", roster)).toBeNull();
    expect(ruleMatches("upload a beta", "@Ada", roster)).toBe(false);
  });

  it("rejects a rule when the shared coverage or post share is too low", () => {
    expect(ruleMatches("upload a beta", "upload", roster)).toBe(false);
    expect(ruleMatches("upload a beta", "upload beta alpha bravo charlie delta echo foxtrot golf hotel", roster)).toBe(true);
    expect(
      ruleMatches("upload a beta", "upload beta alpha bravo charlie delta echo foxtrot golf hotel india", roster),
    ).toBe(false);
  });

  it("counts the about's content words for CJK terms and needs one word only when there is one", () => {
    expect(ruleMatches("업로드", "업로드", roster)).toBe(true);
    expect(ruleMatches("업로드 베타", "업로드 베타 빌드", roster)).toBe(true);
    expect(ruleMatches("업로드 베타", "업로드", roster)).toBe(false);
    expect(ruleMatchScore("업로드 베타", "업로드", roster)).toBeNull();
  });
});
