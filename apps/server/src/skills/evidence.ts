import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Params, SkillEvidence } from "@chaeyn/classify-protocol";
import { text, textOrNull, type Row } from "../db/rows.js";
import { redactStoredText } from "../tools/redact.js";

type EvidenceKind = SkillEvidence["kind"];

const DETAIL_LIMIT = 500;
const LIST_LIMIT = 200;
const SKILL_PATH = /^skill:([a-z0-9-]{1,32})$/;

const CORRECTION_PHRASES: readonly string[] = [
  "no,",
  "no.",
  "no ",
  "nope",
  "wrong",
  "that's wrong",
  "that is wrong",
  "that's not",
  "that is not",
  "not what i",
  "you didn't",
  "you did not",
  "i said",
  "i told you",
  "actually,",
  "instead,",
  "redo",
  "try again",
  "아니",
  "틀렸",
  "잘못",
  "그게 아니",
  "다시 해",
  "말고",
];

const NOT_CORRECTIONS: readonly string[] = ["no problem", "no worries", "no thanks", "no rush"];

interface ToolEvidence {
  readonly turnId: string;
  readonly conversationId: string;
  readonly botId: string;
  readonly messageId: string;
  readonly tool: string;
  readonly arguments: string;
  readonly status: "done" | "failed" | "denied";
  readonly summary: string;
  readonly now: string;
}

export function recordToolEvidence(db: DatabaseSync, call: ToolEvidence): void {
  try {
    const skill = call.tool === "read" ? skillOfRead(call.arguments) : null;
    let kind: EvidenceKind | null = null;
    if (call.status === "failed") kind = "tool-failed";
    else if (call.status === "denied") kind = "tool-denied";
    else if (skill !== null) kind = "skill-load";
    if (kind === null) return;
    const detail = kind === "skill-load" ? `read skill:${skill ?? ""}` : call.summary;
    insertEvidence(db, {
      turnId: call.turnId,
      conversationId: call.conversationId,
      botId: call.botId,
      messageId: call.messageId,
      kind,
      skill,
      tool: call.tool.slice(0, 200),
      detail,
      now: call.now,
    });
  } catch {
    return;
  }
}

export function isCorrection(message: string): boolean {
  const first = (message.split("\n")[0] ?? "").trim().toLowerCase();
  if (first.length === 0) return false;
  if (NOT_CORRECTIONS.some((phrase) => first.startsWith(phrase))) return false;
  return CORRECTION_PHRASES.some((phrase) => first.startsWith(phrase) || first === phrase.trim());
}

export function recordCorrection(
  db: DatabaseSync,
  input: { readonly conversationId: string; readonly newTurnId: string; readonly messageId: string; readonly text: string; readonly now: string },
): void {
  try {
    if (!isCorrection(input.text)) return;
    const previous = db
      .prepare(
        `SELECT turns.id AS id, turns.status AS status, conversations.bot_id AS bot_id
         FROM turns JOIN conversations ON conversations.id = turns.conversation_id
         WHERE turns.conversation_id = ? AND turns.id != ? AND turns.queued = 0
         ORDER BY turns.started_at DESC, turns.rowid DESC LIMIT 1`,
      )
      .get(input.conversationId, input.newTurnId);
    if (previous === undefined || text(previous, "status") !== "done") return;
    const turnId = text(previous, "id");
    const reply = db
      .prepare("SELECT author_bot_id FROM messages WHERE turn_id = ? AND kind = 'assistant' ORDER BY seq DESC LIMIT 1")
      .get(turnId);
    if (reply === undefined) return;
    insertEvidence(db, {
      turnId,
      conversationId: input.conversationId,
      botId: textOrNull(reply, "author_bot_id") ?? text(previous, "bot_id"),
      messageId: input.messageId,
      kind: "correction",
      skill: null,
      tool: null,
      detail: input.text,
      now: input.now,
    });
  } catch {
    return;
  }
}

export function listEvidence(db: DatabaseSync, params: Params<"skill.evidence.list">): SkillEvidence[] {
  const where: string[] = [];
  const args: string[] = [];
  if (params.conversation !== undefined) {
    where.push("conversation_id = ?");
    args.push(params.conversation);
  }
  if (params.bot !== undefined) {
    where.push("bot_id = ?");
    args.push(params.bot);
  }
  if (params.turn !== undefined) {
    where.push("turn_id = ?");
    args.push(params.turn);
  }
  const limit = Math.min(params.limit ?? LIST_LIMIT, LIST_LIMIT);
  const clause = where.length === 0 ? "" : `WHERE ${where.join(" AND ")}`;
  return db
    .prepare(`SELECT * FROM skill_evidence ${clause} ORDER BY created_at DESC, rowid DESC LIMIT ${String(limit)}`)
    .all(...args)
    .map(toEvidence);
}

export function evidenceSince(db: DatabaseSync, since: string, limit: number, bot?: string): SkillEvidence[] {
  const rows =
    bot === undefined
      ? db.prepare("SELECT * FROM skill_evidence WHERE created_at >= ? ORDER BY created_at DESC, rowid DESC LIMIT ?").all(since, limit)
      : db
          .prepare("SELECT * FROM skill_evidence WHERE created_at >= ? AND bot_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?")
          .all(since, bot, limit);
  return rows.map(toEvidence);
}

export function evidenceByIds(db: DatabaseSync, ids: readonly string[]): Map<string, SkillEvidence> {
  const found = new Map<string, SkillEvidence>();
  const statement = db.prepare("SELECT * FROM skill_evidence WHERE id = ?");
  for (const id of ids) {
    const row = statement.get(id);
    if (row !== undefined) found.set(id, toEvidence(row));
  }
  return found;
}

export function turnLoaded(db: DatabaseSync, turnId: string, skill: string): boolean {
  const row = db
    .prepare("SELECT 1 AS ok FROM skill_evidence WHERE turn_id = ? AND kind = 'skill-load' AND skill = ? LIMIT 1")
    .get(turnId, skill);
  return row !== undefined;
}

function insertEvidence(
  db: DatabaseSync,
  row: {
    readonly turnId: string;
    readonly conversationId: string;
    readonly botId: string;
    readonly messageId: string | null;
    readonly kind: EvidenceKind;
    readonly skill: string | null;
    readonly tool: string | null;
    readonly detail: string;
    readonly now: string;
  },
): void {
  if (db.prepare("SELECT 1 FROM conversations WHERE id = ? AND kind = 'quick'").get(row.conversationId) !== undefined) return;
  db.prepare(
    `INSERT INTO skill_evidence (id, turn_id, conversation_id, bot_id, message_id, kind, skill, tool, detail, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    randomUUID(),
    row.turnId,
    row.conversationId,
    row.botId,
    row.messageId,
    row.kind,
    row.skill,
    row.tool,
    redactStoredText(row.detail).slice(0, DETAIL_LIMIT),
    row.now,
  );
}

function skillOfRead(raw: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const path = (parsed as Record<string, unknown>)["path"];
  if (typeof path !== "string") return null;
  return SKILL_PATH.exec(path)?.[1] ?? null;
}

function toEvidence(row: Row): SkillEvidence {
  return {
    id: text(row, "id"),
    turn: text(row, "turn_id"),
    conversation: text(row, "conversation_id"),
    bot: text(row, "bot_id"),
    message: textOrNull(row, "message_id"),
    kind: text(row, "kind") as EvidenceKind,
    skill: textOrNull(row, "skill"),
    tool: textOrNull(row, "tool"),
    detail: text(row, "detail"),
    createdAt: text(row, "created_at"),
  };
}
