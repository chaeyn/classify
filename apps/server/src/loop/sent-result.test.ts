import { describe, expect, it } from "vitest";
import { RESULT_LINE_CHARS, RESULT_PATH, SAME_RESULT_MIN_TOKENS, SENT_RESULT_CHARS, resultPart, sentResult } from "./sent-result.js";
import { estimateTokens } from "./tokens.js";

const HINT = /^\[Lines (\d+) to (\d+) of (\d+) are left out\. To read them, call read with path (result:[A-Za-z0-9-]+) and offset (\d+)\. One call shows up to (\d+) of these lines\.\]$/;

describe("sentResult", () => {
  it("leaves results at or under the cap alone", () => {
    expect(sentResult("", "step-1")).toBe("");
    const atCap = "r".repeat(SENT_RESULT_CHARS);
    expect(sentResult(atCap, "step-1")).toBe(atCap);
  });

  it("keeps head and tail lines with a read hint, stays under the cap, and is idempotent", () => {
    const lines = Array.from({ length: 400 }, (_unused, index) => `${String(index + 1).padStart(3, "0")}: ${"x".repeat(80)}`);
    const full = lines.join("\n");
    const short = sentResult(full, "step-42");

    expect(short.length).toBeLessThanOrEqual(SENT_RESULT_CHARS);
    expect(sentResult(short, "step-42")).toBe(short);

    const hintLine = short.split("\n").find((line) => line.startsWith("[Lines "));
    const match = hintLine === undefined ? null : HINT.exec(hintLine);
    expect(match).not.toBeNull();
    if (match === null) return;

    const from = Number(match[1]);
    const to = Number(match[2]);
    const total = Number(match[3]);
    const path = match[4];
    const offset = Number(match[5]);
    const fit = Number(match[6]);

    expect(total).toBe(400);
    expect(path).toBe("result:step-42");
    expect(offset).toBe(from - 1);
    expect(from).toBeGreaterThan(1);
    expect(to).toBeLessThan(400);
    expect(short).toContain(lines[0]);
    expect(short).toContain(lines[from - 2]);
    expect(short).not.toContain(lines[from - 1]);
    expect(short).not.toContain(lines[to - 1]);
    expect(short).toContain(lines[to]);
    expect(short).toContain(lines[399]);

    const recovered: string[] = [];
    for (let next = offset; next < to; next += fit) {
      const part = resultPart(full, next, Math.min(fit, to - next));
      expect(part.length).toBeLessThanOrEqual(SENT_RESULT_CHARS);
      expect(sentResult(part, "follow-up")).toBe(part);
      recovered.push(...part.split("\n"));
    }
    expect(recovered).toEqual(lines.slice(from - 1, to));
  });

  it("splits long lines without cutting a surrogate pair in two", () => {
    const chunk = `${"a".repeat(RESULT_LINE_CHARS - 1)}😀`;
    const full = chunk.repeat(30);
    const short = sentResult(full, "emoji-step");

    expect(short.length).toBeLessThanOrEqual(SENT_RESULT_CHARS);
    expect(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(short)).toBe(false);

    const hintLine = short.split("\n").find((line) => line.startsWith("[Lines "));
    const match = hintLine === undefined ? null : HINT.exec(hintLine);
    expect(match).not.toBeNull();
    if (match === null) return;

    const offset = Number(match[5]);
    const fit = Number(match[6]);
    const part = resultPart(full, offset, fit);
    expect(part.length).toBeLessThanOrEqual(SENT_RESULT_CHARS);
    expect(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(part)).toBe(false);
  });

  it("handles many short lines without overflowing the call stack", () => {
    const full = "a\n".repeat(SENT_RESULT_CHARS);
    const short = sentResult(full, "many-lines");
    expect(short.length).toBeLessThanOrEqual(SENT_RESULT_CHARS);
    expect(short).toContain("path result:many-lines");
  });

  it("sends a repeated result as a pointer to the earlier one", () => {
    const seen = new Map<string, string>();
    const text = "same result line\n".repeat(60);
    expect(estimateTokens(text)).toBeGreaterThanOrEqual(SAME_RESULT_MIN_TOKENS);
    expect(sentResult(text, "step-1", seen)).toBe(text);
    expect(sentResult(text, "step-2", seen)).toBe("[Same text as result:step-1. It has not changed.]");
    expect(sentResult(text, "step-3", seen)).toBe("[Same text as result:step-1. It has not changed.]");
  });

  it("does not merge repeated results under 200 tokens", () => {
    const seen = new Map<string, string>();
    const text = "short line\n".repeat(10);
    expect(estimateTokens(text)).toBeLessThan(SAME_RESULT_MIN_TOKENS);
    expect(sentResult(text, "step-1", seen)).toBe(text);
    expect(sentResult(text, "step-2", seen)).toBe(text);
  });

  it("compares redacted text and caps the first long result", () => {
    const seen = new Map<string, string>();
    const first = `${"line\n".repeat(1_500)}token=firstsecretvalue\n`;
    const second = `${"line\n".repeat(1_500)}token=secondsecretvalue\n`;
    const sent = sentResult(first, "step-1", seen);
    expect(sent.length).toBeLessThanOrEqual(SENT_RESULT_CHARS);
    expect(sent).not.toContain("firstsecretvalue");
    expect(sent).toContain("path result:step-1");
    expect(sentResult(second, "step-2", seen)).toBe("[Same text as result:step-1. It has not changed.]");
  });

  it("does not treat two different long results with the same capped form as equal", () => {
    const seen = new Map<string, string>();
    const lines = (letter: string) => Array.from({ length: 400 }, (_unused, index) => `${String(index + 1).padStart(3, "0")}: ${letter.repeat(80)}`).join("\n");
    const first = sentResult(lines("a"), "step-1", seen);
    const second = sentResult(lines("b"), "step-2", seen);
    expect(first.length).toBeLessThanOrEqual(SENT_RESULT_CHARS);
    expect(second).not.toContain("Same text");
    expect(second).toBe(sentResult(lines("b"), "step-2"));
  });

  it("caps a search result over the cap with the read guide line", () => {
    const matches = Array.from({ length: 50 }, (_unused, index) => `report.md:${String(index + 1)}: ${"hit ".repeat(30)}`);
    const text = matches.join("\n");
    expect(text.length).toBeGreaterThan(SENT_RESULT_CHARS);
    const short = sentResult(text, "search-1");
    expect(short.length).toBeLessThanOrEqual(SENT_RESULT_CHARS);
    expect(short).toContain("call read with path result:search-1");
    expect(short).toContain(matches[0] ?? "");
    expect(short).toContain(matches[49] ?? "");
    expect(short).not.toContain(matches[30] ?? "");
  });
});

describe("resultPart", () => {
  it("returns empty string for out-of-range offsets or zero limit", () => {
    expect(resultPart("one\ntwo\nthree", 5, 10)).toBe("");
    expect(resultPart("one\ntwo\nthree", 0, 0)).toBe("");
    expect(resultPart("", 0, 10)).toBe("");
  });
});

describe("RESULT_PATH", () => {
  it("matches valid step ids and rejects traversal or invalid ids", () => {
    expect(RESULT_PATH.exec("result:550e8400-e29b-41d4-a716-446655440000")?.[1]).toBe("550e8400-e29b-41d4-a716-446655440000");
    expect(RESULT_PATH.test("result:")).toBe(false);
    expect(RESULT_PATH.test("result:../secret")).toBe(false);
    expect(RESULT_PATH.test("result:a/b")).toBe(false);
    expect(RESULT_PATH.test(`result:${"a".repeat(65)}`)).toBe(false);
  });
});
