import { describe, expect, it } from "vitest";
import { parseArgs } from "./run.js";
import { nextPosition, parseArtifactArgs, parseDocumentArgs } from "./artifact.js";

describe("classify artifact", () => {
  it("parses list, show, create, and write", () => {
    expect(parseArgs(["artifact", "cat", "document-1"])).toEqual({ command: "artifact", artifact: { action: "cat", id: "document-1" } });
    expect(() => parseArgs(["note", "ls"])).toThrow(/unknown command note/);
    expect(parseDocumentArgs(["new", "--kind", "collection", "--parent", "document-1", "--title=Plan", "--body", "-kept"])).toEqual({
      action: "new",
      kind: "collection",
      parent: "document-1",
      title: "Plan",
      body: "-kept",
    });
    expect(parseDocumentArgs(["write", "--body=-hidden", "document-1"])).toEqual({
      action: "write",
      id: "document-1",
      body: "-hidden",
    });
    expect(parseDocumentArgs(["new"])).toEqual({ action: "new", kind: "page" });
    expect(
      parseDocumentArgs(["new", "--props", "{\"a\":1}", "--schema", "{\"status\":{\"type\":\"select\"}}", "--views", "[]"]),
    ).toEqual({
      action: "new",
      kind: "page",
      props: { a: 1 },
      schema: { status: { type: "select" } },
      views: [],
    });
    expect(() => parseDocumentArgs(["new", "--props", "nope"])).toThrow(/--props/);
    expect(parseDocumentArgs(["search", "--limit", "5", "--within", "document-1", "hello", "world"])).toEqual({
      action: "search",
      query: "hello world",
      limit: 5,
      within: "document-1",
    });
    expect(parseDocumentArgs(["backlinks", "document-1"])).toEqual({ action: "backlinks", id: "document-1" });
  });

  it("rejects a missing id, a bad kind, and an unknown flag", () => {
    expect(() => parseDocumentArgs([])).toThrow(/usage: classify artifact/);
    expect(() => parseArtifactArgs(["ls", "extra"])).toThrow(/unknown option/);
    expect(() => parseDocumentArgs(["cat"])).toThrow(/classify artifact cat/);
    expect(() => parseDocumentArgs(["write", "document-1"])).toThrow(/--body/);
    expect(() => parseDocumentArgs(["new", "--kind", "folder"])).toThrow(/classify artifact new/);
    expect(() => parseDocumentArgs(["new", "--nope"])).toThrow(/unknown option/);
    expect(() => parseDocumentArgs(["write", "document-1", "--body"])).toThrow(/--body/);
    expect(() => parseDocumentArgs(["search"])).toThrow(/classify artifact search/);
    expect(() => parseDocumentArgs(["search", "--limit", "0", "hello"])).toThrow(/classify artifact search/);
    expect(() => parseDocumentArgs(["search", "--nope", "hello"])).toThrow(/unknown option/);
    expect(() => parseDocumentArgs(["backlinks"])).toThrow(/classify artifact backlinks/);
  });

  it("parses move, trash, restore, revisions, and revert", () => {
    expect(parseArgs(["artifact", "revert", "document-1", "rev-1"])).toEqual({
      command: "artifact",
      artifact: { action: "revert", id: "document-1", revision: "rev-1" },
    });
    expect(parseDocumentArgs(["mv", "document-1", "--parent=document-2", "--position=a0"])).toEqual({
      action: "mv",
      id: "document-1",
      parent: "document-2",
      position: "a0",
    });
    expect(parseDocumentArgs(["mv", "--root", "document-1"])).toEqual({ action: "mv", id: "document-1", parent: null });
    expect(parseDocumentArgs(["mv", "document-1", "--position", "a00"])).toEqual({ action: "mv", id: "document-1", position: "a00" });
    expect(parseDocumentArgs(["rm", "document-1"])).toEqual({ action: "rm", id: "document-1" });
    expect(parseDocumentArgs(["restore", "document-1"])).toEqual({ action: "restore", id: "document-1" });
    expect(parseDocumentArgs(["revisions", "document-1"])).toEqual({ action: "revisions", id: "document-1" });
    expect(() => parseDocumentArgs(["mv", "document-1"])).toThrow(/classify artifact mv/);
    expect(() => parseDocumentArgs(["mv", "document-1", "--parent", "document-2", "--root"])).toThrow(/classify artifact mv/);
    expect(() => parseDocumentArgs(["mv", "document-1", "--position", "a0", "--position", "a00"])).toThrow(/twice/);
    expect(() => parseDocumentArgs(["mv", "document-1", "--nope"])).toThrow(/unknown option/);
    expect(() => parseDocumentArgs(["rm"])).toThrow(/classify artifact rm/);
    expect(() => parseDocumentArgs(["restore", "document-1", "extra"])).toThrow(/classify artifact restore/);
    expect(() => parseDocumentArgs(["revisions"])).toThrow(/classify artifact revisions/);
    expect(() => parseDocumentArgs(["revert", "document-1"])).toThrow(/classify artifact revert/);
  });

  it("places the first sibling at a0 and appends 0 after the last", () => {
    expect(nextPosition([], null)).toBe("a0");
    expect(nextPosition([{ parent: null, position: "a0" }], null)).toBe("a00");
    expect(
      nextPosition(
        [
          { parent: null, position: "a00" },
          { parent: null, position: "a0" },
          { parent: "other", position: "z" },
        ],
        null,
      ),
    ).toBe("a000");
    expect(before("a0", "a00")).toBe(true);
  });
});

function before(left: string, right: string): boolean {
  return left < right;
}
