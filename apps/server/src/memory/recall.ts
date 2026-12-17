import type { DatabaseSync } from "node:sqlite";
import { RECALL_ROOM } from "../bots/budget.js";
import { readMemoryText } from "../bots/files.js";
import { botMemoryFolder, teamMemoryFolder } from "../permissions/paths.js";
import { int, text, textOrNull, type Row } from "../db/rows.js";
import { redactStoredText } from "../tools/redact.js";
import { activeItems, itemKey, parseItems, type MemoryItem } from "./items.js";
import { ftsQuery, rank, type RankDoc, type Ranked } from "./rank.js";

export type HitSource = "here" | "chat" | "memory" | "superseded" | "team";

export interface MemoryHit {
  readonly source: HitSource;
  readonly label: string;
  readonly text: string;
  readonly time: string;
  readonly seq: number | null;
  readonly kind: string | null;
  readonly speaker: "person" | "bot" | null;
}

interface MemoryScope {
  readonly db: DatabaseSync;
  readonly dataDir: string | undefined;
  readonly botId: string;
  readonly conversationId: string;
}

const RECALL_LINES = 3;
export const RECALL_CHARS = RECALL_ROOM;
const RECALL_LINE_CHARS = 180;
export const RECALL_HEADER = "[memory] From your memory and other chats with this person. It may be out of date.";
const QUERY_CAP = 400;
const CANDIDATES = 80;
const MIN_MATCHED = 2;
const MIN_COVERAGE = 0.5;

const HERE_SQL = `
  SELECT m.seq AS seq, m.kind AS kind, m.text AS text, m.created_at AS created_at, m.author_bot_id AS author
  FROM messages_fts
  JOIN messages AS m ON m.rowid = messages_fts.rowid
  WHERE messages_fts MATCH ? AND m.conversation_id = ? AND m.replaced_by IS NULL
    AND NOT (m.kind = 'user' AND COALESCE(json_extract(m.data, '$.route.hidden'), 0) = 1)
    AND COALESCE(json_extract(m.data, '$.turnPrompt'), 0) = 0
  ORDER BY bm25(messages_fts), m.seq DESC
  LIMIT ?
`;

const FOLDED_SQL = `
  SELECT m.seq AS seq, m.kind AS kind, m.text AS text, m.created_at AS created_at, m.author_bot_id AS author
  FROM messages_fts
  CROSS JOIN messages AS m ON m.rowid = messages_fts.rowid
  WHERE messages_fts MATCH ? AND m.conversation_id = ? AND m.seq <= ? AND m.replaced_by IS NULL
    AND ((m.kind = 'user' AND m.author_bot_id IS NULL AND COALESCE(json_extract(m.data, '$.route.hidden'), 0) = 0)
      OR (m.kind = 'assistant' AND COALESCE(json_extract(m.data, '$.post'), 'reply') = 'reply'))
  ORDER BY bm25(messages_fts), m.seq DESC
  LIMIT ?
`;

const ELSEWHERE_SQL = `
  SELECT m.conversation_id AS conversation_id, m.seq AS seq, m.kind AS kind, m.text AS text,
         m.created_at AS created_at, m.author_bot_id AS author
  FROM messages_fts
  JOIN messages AS m ON m.rowid = messages_fts.rowid
  WHERE messages_fts MATCH ? AND m.conversation_id IN (SELECT value FROM json_each(?)) AND m.replaced_by IS NULL
    AND ((m.kind = 'user' AND m.author_bot_id IS NULL AND COALESCE(json_extract(m.data, '$.route.hidden'), 0) = 0)
      OR (m.kind = 'assistant' AND COALESCE(json_extract(m.data, '$.post'), 'reply') = 'reply'))
    AND json_extract(m.data, '$.teamPost') IS NULL
    AND json_extract(m.data, '$.planInput') IS NULL
  ORDER BY bm25(messages_fts), m.created_at DESC
  LIMIT ?
`;

const OWN_CHATS_SQL = `
  SELECT c.id AS id, c.kind AS kind, c.title AS title, team.title AS team_title
  FROM conversations AS c
  LEFT JOIN conversations AS team ON team.id = c.team_id
  WHERE c.bot_id = ? AND c.kind IN ('main', 'seat', 'team')
`;

const BOT_TEAMS_SQL = `
  SELECT team.id AS id, team.title AS title
  FROM team_members
  JOIN conversations AS team ON team.id = team_members.conversation_id AND team.kind = 'team'
  WHERE team_members.bot_id = ?
  ORDER BY team.created_at, team.id
`;

export function searchMemory(scope: MemoryScope, query: string, limit: number): MemoryHit[] {
  const clipped = query.slice(0, QUERY_CAP);
  const docs = [
    ...hereDocs(scope, clipped),
    ...elsewhereDocs(scope, clipped),
    ...itemDocs(scope, clipped, { superseded: true, leftOnly: null }),
    ...teamRuleDocs(scope, clipped),
  ];
  return distinct(rank(clipped, docs)).slice(0, limit).map((entry) => entry.value);
}

function candidates(scope: MemoryScope, query: string, shownFacts: string): Ranked<MemoryHit>[] {
  const docs = [
    ...foldedDocs(scope, query),
    ...elsewhereDocs(scope, query),
    ...itemDocs(scope, query, { superseded: false, leftOnly: shownFacts }),
    ...(isMainConversation(scope) ? teamRuleDocs(scope, query) : []),
  ];
  return distinct(rank(query, docs));
}

function strong(entry: Ranked<MemoryHit>): boolean {
  return entry.matched >= MIN_MATCHED && entry.coverage >= MIN_COVERAGE;
}

export function recallNote(scope: MemoryScope, query: string, shownFacts: string): string {
  return noteOf(candidates(scope, query.slice(0, QUERY_CAP), shownFacts).filter(strong).map((entry) => entry.value));
}

function noteOf(hits: readonly MemoryHit[]): string {
  const lines: string[] = [];
  let used = RECALL_HEADER.length;
  for (const hit of hits) {
    if (lines.length === RECALL_LINES) break;
    const line = noteLine(hit);
    if (used + 1 + line.length > RECALL_CHARS) break;
    used += 1 + line.length;
    lines.push(line);
  }
  return lines.length === 0 ? "" : redactStoredText(`${RECALL_HEADER}\n${lines.join("\n")}`);
}

function noteLine(hit: MemoryHit): string {
  const day = hit.time.slice(0, 10);
  const flat = hit.text.replace(/\s+/g, " ").trim();
  const body = flat.length <= RECALL_LINE_CHARS ? flat : `${flat.slice(0, RECALL_LINE_CHARS)}…`;
  if (hit.source === "memory") return `- (memory${day.length === 0 ? "" : `, as of ${day}`}) ${body}`;
  if (hit.source === "team") return `- (${hit.label}${day.length === 0 ? "" : `, as of ${day}`}) ${body}`;
  const who = hit.speaker === "bot" ? "You" : "Person";
  return `- (${hit.label}${day.length === 0 ? "" : `, ${day}`}) ${who}: ${body}`;
}

function distinct(ranked: readonly Ranked<MemoryHit>[]): Ranked<MemoryHit>[] {
  const seen = new Set<string>();
  const out: Ranked<MemoryHit>[] = [];
  for (const entry of ranked) {
    const key = itemKey(entry.value.text);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return out;
}

function hereDocs(scope: MemoryScope, query: string): RankDoc<MemoryHit>[] {
  const match = ftsQuery(query);
  if (match === null) return [];
  return all(scope.db, HERE_SQL, [match, scope.conversationId, CANDIDATES]).map((row) => chatDoc(row, "here", ""));
}

function foldedDocs(scope: MemoryScope, query: string): RankDoc<MemoryHit>[] {
  const match = ftsQuery(query);
  if (match === null) return [];
  const row = scope.db.prepare("SELECT summarized_through_seq AS through FROM conversations WHERE id = ?").get(scope.conversationId);
  const through = row === undefined ? null : row["through"];
  if (typeof through !== "number" || through <= 0) return [];
  return all(scope.db, FOLDED_SQL, [match, scope.conversationId, through, CANDIDATES]).map((found) =>
    chatDoc(found, "chat", "earlier in this chat"),
  );
}

function elsewhereDocs(scope: MemoryScope, query: string): RankDoc<MemoryHit>[] {
  const match = ftsQuery(query);
  if (match === null) return [];
  const labels = new Map<string, string>();
  for (const row of all(scope.db, OWN_CHATS_SQL, [scope.botId])) {
    const id = text(row, "id");
    if (id === scope.conversationId) continue;
    const kind = text(row, "kind");
    const title = (kind === "seat" ? textOrNull(row, "team_title") : textOrNull(row, "title")) ?? "";
    labels.set(id, kind === "main" ? "1:1 chat" : title.length === 0 ? "team chat" : `team ${title.replace(/\s+/g, " ").slice(0, 40)}`);
  }
  if (labels.size === 0) return [];
  return all(scope.db, ELSEWHERE_SQL, [match, JSON.stringify([...labels.keys()]), CANDIDATES]).map((row) =>
    chatDoc(row, "chat", labels.get(text(row, "conversation_id")) ?? "chat"),
  );
}

function chatDoc(row: Row, source: HitSource, label: string): RankDoc<MemoryHit> {
  const body = textOrNull(row, "text") ?? "";
  const time = text(row, "created_at");
  const kind = text(row, "kind");
  return {
    text: body,
    time,
    value: {
      source,
      label,
      text: body,
      time,
      seq: int(row, "seq"),
      kind,
      speaker: kind === "user" && row["author"] === null ? "person" : kind === "assistant" ? "bot" : null,
    },
  };
}

function itemDocs(
  scope: MemoryScope,
  query: string,
  options: { readonly superseded: boolean; readonly leftOnly: string | null },
): RankDoc<MemoryHit>[] {
  if (scope.dataDir === undefined || query.length === 0) return [];
  const shown = options.leftOnly;
  const folder = botMemoryFolder(scope.dataDir, scope.botId);
  const active = activeItems(readMemoryText(folder, "facts.md")).filter(
    (item) => shown === null || !shown.includes(item.raw),
  );
  const docs = active.map((item) => itemDoc(item, "memory"));
  if (!options.superseded) return docs;
  const retired = [
    ...parseItems(readMemoryText(folder, "facts.md")).filter((item) => item.superseded),
    ...parseItems(readMemoryText(folder, "superseded.md")),
  ];
  return [...docs, ...retired.map((item) => itemDoc(item, "superseded"))];
}

function itemDoc(item: MemoryItem, source: "memory" | "superseded" | "team", label: string = source): RankDoc<MemoryHit> {
  const time = item.date ?? "";
  return {
    text: item.text,
    time,
    value: { source, label, text: item.text, time, seq: null, kind: null, speaker: null },
  };
}

function isMainConversation(scope: MemoryScope): boolean {
  const row = scope.db.prepare("SELECT kind FROM conversations WHERE id = ?").get(scope.conversationId);
  return row !== undefined && text(row, "kind") === "main";
}

function teamRuleDocs(scope: MemoryScope, query: string): RankDoc<MemoryHit>[] {
  if (scope.dataDir === undefined || query.length === 0) return [];
  const docs: RankDoc<MemoryHit>[] = [];
  for (const row of all(scope.db, BOT_TEAMS_SQL, [scope.botId])) {
    const title = (textOrNull(row, "title") ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
    const label = `team ${title.length === 0 ? text(row, "id") : title} rule`;
    const facts = readMemoryText(teamMemoryFolder(scope.dataDir, text(row, "id")), "facts.md");
    for (const item of activeItems(facts)) docs.push(itemDoc(item, "team", label));
  }
  return docs;
}

function all(db: DatabaseSync, sql: string, params: readonly (string | number)[]): readonly Row[] {
  try {
    return db.prepare(sql).all(...params);
  } catch {
    return [];
  }
}
