import type { ArtifactListEntry } from "@chaeyn/classify-protocol";

export type ArtifactLineDocument = {
  readonly id: string;
  readonly title: string;
  readonly updated: string;
  readonly trashedAt: string | null;
  readonly conversation?: string | null;
};

type ArtifactLineScope = {
  readonly conversation?: string;
  readonly bot?: string;
  readonly conversations?: readonly string[];
};

export function selectArtifactDocuments(
  documents: readonly ArtifactLineDocument[],
  scope: ArtifactLineScope,
): ArtifactLineDocument[] {
  const scoped = scope.conversation !== undefined || scope.bot !== undefined;
  const allowed = new Set(scope.conversations ?? []);
  return documents.filter((document) => {
    if (document.trashedAt !== null) return false;
    if (!scoped) return true;
    const conversation = document.conversation;
    if (conversation === undefined || conversation === null || conversation.length === 0) return false;
    if (scope.conversation !== undefined && conversation !== scope.conversation) return false;
    if (scope.bot !== undefined && !allowed.has(conversation)) return false;
    return true;
  });
}

export function formatCombinedArtifactLines(
  artifacts: readonly ArtifactListEntry[],
  documents: readonly ArtifactLineDocument[],
): string {
  const rows = [
    ...artifacts.map((entry) => ({ time: entry.time, line: fileFields(entry).join("  ") })),
    ...documents
      .filter((document) => document.trashedAt === null)
      .map((document) => ({ time: document.updated, line: documentLine(document) })),
  ];
  rows.sort((left, right) => (left.time < right.time ? 1 : left.time > right.time ? -1 : 0));
  if (rows.length === 0) return "no artifacts\n";
  return rows.map((row) => `${row.line}\n`).join("");
}

function fileFields(entry: ArtifactListEntry): readonly string[] {
  const sender = entry.sender.kind === "user" ? "user" : `bot ${entry.sender.id}`;
  return ["file", entry.name, entry.type, String(entry.size), entry.conversation, entry.message, sender, entry.time].map(oneLine);
}

function documentLine(document: ArtifactLineDocument): string {
  const title = document.title.trim() === "" ? "Untitled" : document.title;
  return ["document", oneLine(title), document.id, oneLine(conversationOf(document)), document.updated].join("  ");
}

function conversationOf(document: ArtifactLineDocument): string {
  const conversation = document.conversation;
  if (conversation === undefined || conversation === null || conversation.length === 0) return "-";
  return conversation;
}

function oneLine(value: string): string {
  return value.replace(/[\r\n\t]+/g, " ");
}
