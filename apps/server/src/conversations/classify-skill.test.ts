import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const skill = readFileSync(path.join(root, "skills", "classify", "SKILL.md"), "utf8");

describe("classify skill", () => {
  it("names the TypeSafe secret target", () => {
    expect(skill).toContain("account:typesafe/");
  });

  it("posts a card instead of sending the person to Settings", () => {
    expect(skill).toContain(
      "When a card can do it, post the card. Do not tell the person to open Settings.",
    );
  });

  it("documents team handoff", () => {
    expect(skill).toContain("classify team handoff <bot>");
  });

  it("keeps the section line index accurate", () => {
    const lines = skill.split("\n");
    const headings = lines
      .map((line, index) => ({ title: line, line: index + 1 }))
      .filter((entry) => entry.title.startsWith("## "));
    const listed = [...skill.matchAll(/^- `(## .+)`: lines (\d+)-(\d+)$/gm)].map((match) => ({
      title: match[1] ?? "",
      start: Number(match[2]),
      end: Number(match[3]),
    }));
    expect(listed.map((entry) => entry.title)).toEqual(headings.map((entry) => entry.title));
    listed.forEach((entry, index) => {
      expect(lines[entry.start - 1]).toBe(entry.title);
      expect(entry.end).toBeGreaterThanOrEqual(entry.start);
      const next = headings[index + 1];
      if (next !== undefined) expect(entry.end).toBe(next.line - 1);
    });
  });
});