import type { DatabaseSync } from "node:sqlite";
import { nfc, type ArtifactListEntry, type Params, type Result } from "@chaeyn/classify-protocol";
import { int, text, textOrNull, type Row } from "../db/rows.js";
import { MethodError } from "../protocol/errors.js";

const ARTIFACT_LIST_LIMIT = 50;

const CURSOR =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))\t([A-Za-z0-9][A-Za-z0-9._:-]{0,127})\t(\d+)$/;

const LIST_SQL = `
SELECT message_id, conversation_id, author_bot_id, kind, created_at, bot_id, media, name, type, size, idx
FROM (
  SELECT
    messages.id AS message_id,
    messages.conversation_id AS conversation_id,
    messages.author_bot_id AS author_bot_id,
    messages.kind AS kind,
    messages.created_at AS created_at,
    conversations.bot_id AS bot_id,
    json_extract(item.value, '$.media') AS media,
    json_extract(item.value, '$.name') AS name,
    json_extract(item.value, '$.type') AS type,
    json_extract(item.value, '$.size') AS size,
    CAST(item.key AS INTEGER) AS idx,
    lower(trim(
      CASE
        WHEN instr(json_extract(item.value, '$.type'), ';') > 0
        THEN substr(json_extract(item.value, '$.type'), 1, instr(json_extract(item.value, '$.type'), ';') - 1)
        ELSE json_extract(item.value, '$.type')
      END
    )) AS mime,
    lower(json_extract(item.value, '$.name')) AS lname
  FROM messages
  JOIN conversations ON conversations.id = messages.conversation_id
  JOIN bots ON bots.id = conversations.bot_id AND bots.archived_at IS NULL
  JOIN json_each(messages.data, '$.attachments') AS item
  WHERE messages.replaced_by IS NULL
    AND json_extract(messages.data, '$.attachments') IS NOT NULL
    AND json_extract(item.value, '$.document') IS NULL
    AND (? IS NULL OR messages.conversation_id = ?)
    AND (? IS NULL OR conversations.bot_id = ?)
) AS listed
WHERE (
  mime = 'text/html'
  OR mime = 'text/markdown'
  OR mime = 'image/svg+xml'
  OR (
    mime = 'application/octet-stream'
    AND (
      lname LIKE '%.html' OR lname LIKE '%.htm'
      OR lname LIKE '%.md' OR lname LIKE '%.markdown'
      OR lname LIKE '%.svg'
    )
  )
)
  AND typeof(media) = 'text' AND length(media) BETWEEN 1 AND 128
  AND media GLOB '[0-9A-Za-z]*' AND media NOT GLOB '*[^0-9A-Za-z._:-]*'
  AND typeof(name) = 'text' AND length(name) BETWEEN 1 AND 200
  AND typeof(type) = 'text' AND length(type) BETWEEN 1 AND 200
  AND typeof(size) = 'integer' AND size >= 0
  AND (
    ? IS NULL
    OR created_at < ?
    OR (created_at = ? AND message_id < ?)
    OR (created_at = ? AND message_id = ? AND idx < ?)
  )
ORDER BY created_at DESC, message_id DESC, idx DESC
LIMIT ?`;

interface Cursor {
  readonly at: string;
  readonly message: string;
  readonly index: number;
}

function parseCursor(before: string): Cursor {
  const match = CURSOR.exec(before);
  const index = match === null ? Number.NaN : Number(match[3]);
  if (match === null || !Number.isSafeInteger(index)) {
    throw new MethodError("invalid_params", "before is not a cursor from artifact.list");
  }
  return { at: match[1] ?? "", message: match[2] ?? "", index };
}

function requireReadable(db: DatabaseSync, params: Params<"artifact.list">): void {
  if (params.conversationId !== undefined) {
    const row = db
      .prepare(
        `SELECT conversations.id AS id
         FROM conversations
         JOIN bots ON bots.id = conversations.bot_id AND bots.archived_at IS NULL
         WHERE conversations.id = ?`,
      )
      .get(params.conversationId);
    if (row === undefined) throw new MethodError("not_found", `no conversation ${params.conversationId}`);
  }
  if (params.botId !== undefined) {
    const row = db.prepare("SELECT id FROM bots WHERE id = ? AND archived_at IS NULL").get(params.botId);
    if (row === undefined) throw new MethodError("not_found", `no bot ${params.botId}`);
  }
}

function senderOf(row: Row): ArtifactListEntry["sender"] {
  const author = textOrNull(row, "author_bot_id");
  if (author !== null) return { kind: "bot", id: author };
  if (text(row, "kind") === "user") return { kind: "user" };
  return { kind: "bot", id: text(row, "bot_id") };
}

function toEntry(row: Row): ArtifactListEntry {
  return {
    media: text(row, "media"),
    name: nfc(text(row, "name")),
    type: text(row, "type"),
    size: int(row, "size"),
    conversation: text(row, "conversation_id"),
    message: text(row, "message_id"),
    sender: senderOf(row),
    time: text(row, "created_at"),
  };
}

function cursorOf(row: Row): string {
  return `${text(row, "created_at")}\t${text(row, "message_id")}\t${String(int(row, "idx"))}`;
}

export function listArtifacts(db: DatabaseSync, params: Params<"artifact.list">): Result<"artifact.list"> {
  requireReadable(db, params);
  const cursor = params.before === undefined ? null : parseCursor(params.before);
  const limit = params.limit ?? ARTIFACT_LIST_LIMIT;
  const conversationId = params.conversationId ?? null;
  const botId = params.botId ?? null;
  const rows = db.prepare(LIST_SQL).all(
    conversationId,
    conversationId,
    botId,
    botId,
    cursor === null ? null : "1",
    cursor?.at ?? null,
    cursor?.at ?? null,
    cursor?.message ?? null,
    cursor?.at ?? null,
    cursor?.message ?? null,
    cursor?.index ?? null,
    limit + 1,
  ) as Row[];
  const page = rows.slice(0, limit);
  const artifacts = page.map(toEntry);
  const last = page.at(-1);
  if (rows.length > limit && last !== undefined) {
    return { artifacts, more: true, next: cursorOf(last) };
  }
  return { artifacts, more: false };
}
