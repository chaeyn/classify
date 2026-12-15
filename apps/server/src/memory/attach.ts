import type { DatabaseSync } from "node:sqlite";
import { text, textOrNull } from "../db/rows.js";
import { shownFacts } from "../loop/context.js";
import { sessionSources } from "../loop/facts-snapshot.js";
import { recallNote } from "./recall.js";

interface RecallTurn {
  readonly id: string;
  readonly conversationId: string;
  readonly botId: string;
}

const NEWEST_USER_ROW = "SELECT id, text, data FROM messages WHERE turn_id = ? AND kind = 'user' ORDER BY seq DESC LIMIT 1";

export interface RecallWrite {
  readonly messageId: string;
  readonly note: string;
}

export function computeRecall(
  db: DatabaseSync,
  dataDir: string | undefined,
  turn: RecallTurn,
  shownOverride?: string,
): RecallWrite | null {
  try {
    const row = db.prepare(NEWEST_USER_ROW).get(turn.id);
    if (row === undefined) return null;
    const data = JSON.parse(textOrNull(row, "data") ?? "{}") as Record<string, unknown>;
    if (typeof data["recall"] === "string") return null;
    const route = data["route"];
    const hidden = typeof route === "object" && route !== null && (route as Record<string, unknown>)["hidden"] === true;
    const shown =
      shownOverride ?? (dataDir === undefined ? "" : shownFacts(sessionSources(db, dataDir, turn.botId, turn.conversationId)));
    const note = hidden
      ? ""
      : recallNote({ db, dataDir, botId: turn.botId, conversationId: turn.conversationId }, textOrNull(row, "text") ?? "", shown);
    return { messageId: text(row, "id"), note };
  } catch {
    return null;
  }
}

export function writeRecall(db: DatabaseSync, write: RecallWrite): boolean {
  try {
    db.prepare("UPDATE messages SET data = json_set(data, '$.recall', ?) WHERE id = ?").run(write.note, write.messageId);
    return true;
  } catch {
    return false;
  }
}

export function attachRecall(db: DatabaseSync, dataDir: string | undefined, turn: RecallTurn): void {
  const write = computeRecall(db, dataDir, turn);
  if (write !== null) writeRecall(db, write);
}
