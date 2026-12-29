import { describe, expect, it } from "vitest";
import {
  EXTERNAL_CHUNK_MAX_CHARS,
  EXTERNAL_DEFAULT_INCLUDES,
  defaultExternalIncludes,
  externalDocumentId,
  externalExcerpt,
  isEpisodicExternalPath,
  isExternalMarkdown,
  isHardExcludedExternalPath,
  isHiddenExternalPath,
  matchesExternalExclude,
  matchesExternalInclude,
  newExternalSourceId,
  normalizeExternalPathList,
  normalizeExternalRelPath,
  splitMarkdownChunks,
} from "./external.js";

describe("external memory source helpers", () => {
  it("uses the Aside defaults and refuses paths outside the source root", () => {
    expect(defaultExternalIncludes("aside")).toEqual([
      "USER.md",
      "MEMORY.md",
      "user/",
      "work/",
      "entities/",
      "playbooks/",
      "reference/",
      "concepts/",
    ]);
    expect(EXTERNAL_DEFAULT_INCLUDES).toHaveLength(8);
    expect(normalizeExternalPathList(["user/", "./work/notes", "user/"])).toEqual(["user/", "work/notes"]);
    expect(normalizeExternalRelPath("user/notes.md")).toBe("user/notes.md");
    for (const bad of ["", "/abs/path", "../up", "user/../x", "a//b", "a\\b", "./", "~/inside.md", "user/notes.md/"]) {
      expect(normalizeExternalRelPath(bad), bad).toBeNull();
    }
    expect(normalizeExternalRelPath("user/")).toBeNull();
    expect(normalizeExternalPathList(["user/"])).toEqual(["user/"]);
  });

  it("applies hard exclusions at any depth and case-insensitively", () => {
    expect(isEpisodicExternalPath("episodic/2026-12-01.md")).toBe(true);
    expect(isEpisodicExternalPath("user/EPISODIC/log.md")).toBe(true);
    expect(isEpisodicExternalPath("user/episodic-notes.md")).toBe(false);
    expect(isHiddenExternalPath("user/.notes/a.md")).toBe(true);
    expect(isHiddenExternalPath(".git/notes.md")).toBe(true);
    expect(isHiddenExternalPath("user/visible.md")).toBe(false);
    expect(isHardExcludedExternalPath("work/episodic/a.md")).toBe(true);
    expect(isHardExcludedExternalPath("user/notes.md")).toBe(false);
    expect(matchesExternalInclude("user/notes.md", ["USER.md", "user/"])).toBe(true);
    expect(matchesExternalInclude("other/notes.md", ["USER.md", "user/"])).toBe(false);
    expect(matchesExternalExclude("drafts/a.md", ["drafts/"])).toBe(true);
    expect(matchesExternalExclude("user/drafts/a.md", ["drafts/"])).toBe(false);
    expect(isExternalMarkdown("A.MD")).toBe(true);
    expect(isExternalMarkdown("notes.markdown")).toBe(true);
    expect(isExternalMarkdown("notes.txt")).toBe(false);
  });

  it("splits Markdown at headings and blank lines within the chunk cap", () => {
    const chunks = splitMarkdownChunks(
      [
        "Intro line before headings.",
        "",
        "# Home",
        "",
        "First paragraph.",
        "",
        "Second paragraph.",
        "",
        "## Work",
        "",
        "Project note.",
        "",
        "### Deep",
        "",
        "Deep note.",
      ].join("\n"),
    );
    expect(chunks).toEqual([
      { heading: "", ordinal: 0, content: "Intro line before headings." },
      { heading: "Home", ordinal: 1, content: "First paragraph." },
      { heading: "Home", ordinal: 2, content: "Second paragraph." },
      { heading: "Home > Work", ordinal: 3, content: "Project note." },
      { heading: "Home > Work > Deep", ordinal: 4, content: "Deep note." },
    ]);

    const huge = splitMarkdownChunks(`# Big\n\n${"a".repeat(EXTERNAL_CHUNK_MAX_CHARS + 100)}`);
    expect(huge.length).toBeGreaterThan(1);
    for (const chunk of huge) {
      expect(chunk.content.length).toBeLessThanOrEqual(EXTERNAL_CHUNK_MAX_CHARS);
      expect(chunk.heading).toBe("Big");
    }
    expect(huge.map((chunk) => chunk.ordinal)).toEqual([0, 1]);

    const fenced = splitMarkdownChunks("# Code\n\n```md\n# not a heading\n```\n");
    expect(fenced).toEqual([{ heading: "Code", ordinal: 0, content: "```md\n# not a heading\n```" }]);
  });

  it("makes stable ids and compact excerpts", () => {
    const sourceId = newExternalSourceId();
    expect(sourceId).toMatch(/^src_[0-9a-f]{16}$/);
    const id = externalDocumentId("src_0123456789abcdef", "user/notes.md", 0, "abc");
    expect(id).toMatch(/^xmd_[0-9a-f]{16}$/);
    expect(id).toBe(externalDocumentId("src_0123456789abcdef", "user/notes.md", 0, "abc"));
    expect(id).not.toBe(externalDocumentId("src_0123456789abcdef", "user/notes.md", 1, "abc"));
    expect(externalExcerpt("  one\n\n two\tthree  ")).toBe("one two three");
    expect(externalExcerpt("x".repeat(20), 10)).toBe("xxxxxxx...");
  });
});
