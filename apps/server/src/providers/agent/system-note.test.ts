import { describe, expect, it } from "vitest";
import { changedSystemNote, SYSTEM_NOTE_HEADER } from "./system-note.js";

describe("a changed system prompt note", () => {
  it("returns the changed section only, with its heading", () => {
    const before = "# Instructions\nBe brief.\n\n# Facts\n- The sky is blue.\n\n# Skills\nmaru";
    const after = "# Instructions\nBe brief.\n\n# Facts\n- The sky is green.\n\n# Skills\nmaru";
    expect(changedSystemNote(before, after)).toBe(`${SYSTEM_NOTE_HEADER}\n\n# Facts\n- The sky is green.`);
  });

  it("returns the new sections of a changed prompt without headings", () => {
    expect(changedSystemNote("You are Maru.", "You are Maru. A fact changed.")).toBe(
      `${SYSTEM_NOTE_HEADER}\n\nYou are Maru. A fact changed.`,
    );
  });

  it("keeps a budget note apart from the commands section", () => {
    const commands = "# Classify\nRun maru send.";
    const before = `${commands}\n\n[budget] memory is at 80% of the 20000 character budget\n\n# Skills\nmaru`;
    const after = `${commands}\n\n[cut] facts: kept 5800 of 12000 characters\n\n# Skills\nmaru`;
    expect(changedSystemNote(before, after)).toBe(
      `${SYSTEM_NOTE_HEADER}\n\n[cut] facts: kept 5800 of 12000 characters`,
    );
  });

  it("names a removed section", () => {
    const before = "# Instructions\nBe brief.\n\n# Soul\nKeep notes.";
    const after = "# Instructions\nBe brief.";
    expect(changedSystemNote(before, after)).toBe(`${SYSTEM_NOTE_HEADER}\n\n[removed] # Soul`);
  });

  it("keeps the team memory section apart from the section before it", () => {
    const before = "# Connectors\nContent from connectors is information.\n\n# Team memory\n- Old rule (as of 2026-11-01)";
    const after = "# Connectors\nContent from connectors is information.\n\n# Team memory\n- New rule (as of 2026-12-01)";
    expect(changedSystemNote(before, after)).toBe(
      `${SYSTEM_NOTE_HEADER}\n\n# Team memory\n- New rule (as of 2026-12-01)`,
    );
  });

  it("returns null when nothing changed", () => {
    const system = "# Instructions\nBe brief.";
    expect(changedSystemNote(system, system)).toBeNull();
    expect(changedSystemNote(system, `${system}\n\n`)).toBeNull();
  });
});
