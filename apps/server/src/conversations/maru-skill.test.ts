import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const skill = readFileSync(path.join(root, "skills", "maru", "SKILL.md"), "utf8");

describe("maru skill", () => {
  it("names the TypeSafe secret target", () => {
    expect(skill).toContain("account:typesafe/");
  });

  it("posts a card instead of sending the person to Settings", () => {
    expect(skill).toContain(
      "When a card can do it, post the card. Do not tell the person to open Settings.",
    );
  });
});