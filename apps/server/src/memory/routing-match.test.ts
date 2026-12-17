import { describe, expect, it } from "vitest";
import { contentWords, routingTerms, similarity, stripped } from "./routing-match.js";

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

  it("computes Jaccard similarity and returns zero for an empty side", () => {
    expect(similarity(["upload", "beta"], ["upload", "beta"])).toBe(1);
    expect(similarity(["upload", "beta"], ["upload", "beta", "build"])).toBeCloseTo(2 / 3);
    expect(similarity([], ["upload"])).toBe(0);
    expect(similarity(["upload"], [])).toBe(0);
  });
});
