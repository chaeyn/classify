import { describe, expect, it } from "vitest";
import type { ArtifactListEntry } from "@chaeyn/classify-protocol";
import { formatCombinedArtifactLines, selectArtifactDocuments, type ArtifactLineDocument } from "./artifact-lines.js";

const file = (time: string): ArtifactListEntry => ({
  media: "media-1",
  name: "report.html",
  type: "text/html",
  size: 12,
  conversation: "conv-main",
  message: "msg-1",
  sender: { kind: "user" },
  time,
});

const document = (
  id: string,
  title: string,
  updated: string,
  conversation: string | null,
  trashedAt: string | null = null,
): ArtifactLineDocument => ({ id, title, updated, conversation, trashedAt });

describe("classify artifact ls lines", () => {
  it("prints a document and a file newest first, and nothing when both are empty", () => {
    expect(formatCombinedArtifactLines([], [])).toBe("no artifacts\n");
    expect(
      formatCombinedArtifactLines(
        [file("2026-01-02T03:04:05.000Z")],
        [
          document("doc-new", "", "2026-01-03T00:00:00.000Z", "conv-main"),
          document("doc-old", "Plan", "2026-01-01T00:00:00.000Z", null),
          document("doc-gone", "Gone", "2026-01-04T00:00:00.000Z", "conv-main", "2026-01-04T00:00:00.000Z"),
        ],
      ),
    ).toBe(
      "document  Untitled  doc-new  conv-main  2026-01-03T00:00:00.000Z\n" +
        "file  report.html  text/html  12  conv-main  msg-1  user  2026-01-02T03:04:05.000Z\n" +
        "document  Plan  doc-old  -  2026-01-01T00:00:00.000Z\n",
    );
  });

  it("omits a document with no conversation when a conversation or a bot is named", () => {
    const linked = document("doc-linked", "Plan", "2026-01-03T00:00:00.000Z", "conv-main");
    const loose = document("doc-loose", "Loose", "2026-01-04T00:00:00.000Z", null);
    const other = document("doc-other", "Other", "2026-01-05T00:00:00.000Z", "conv-other");
    expect(selectArtifactDocuments([linked, loose, other], {})).toEqual([linked, loose, other]);
    expect(selectArtifactDocuments([linked, loose, other], { conversation: "conv-main" })).toEqual([linked]);
    expect(selectArtifactDocuments([linked, loose], { bot: "bot-1", conversations: ["conv-main"] })).toEqual([linked]);
    expect(
      selectArtifactDocuments([linked, other], { conversation: "conv-main", bot: "bot-1", conversations: ["conv-other"] }),
    ).toEqual([]);
    expect(formatCombinedArtifactLines([], selectArtifactDocuments([loose], { conversation: "conv-main" }))).toBe(
      "no artifacts\n",
    );
  });
});
