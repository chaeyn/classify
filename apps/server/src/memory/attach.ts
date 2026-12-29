import type { DatabaseSync } from "node:sqlite";
import { withTransaction } from "../db/database.js";
import { text, textOrNull } from "../db/rows.js";
import { botFolder } from "../permissions/paths.js";
import { sha256Hex } from "./diagnose.js";
import { memoryTurnScope } from "./policy.js";
import { savePrefetchReceipt, type PrefetchReceiptInput } from "./receipts.js";
import { RECALL_MAX_RECORDS, selectMemoryRecall } from "./selector.js";

interface RecallTurn {
  readonly id: string;
  readonly conversationId: string;
  readonly botId: string;
}

const TURN_ROW = "SELECT trigger, team FROM turns WHERE id = ?";
const NEWEST_USER_ROW = "SELECT id, text, data FROM messages WHERE turn_id = ? AND kind = 'user' ORDER BY seq DESC LIMIT 1";
const NEWEST_PROMPT_ROW =
  "SELECT id, text, data FROM messages WHERE turn_id = ? AND kind = 'event' AND json_extract(data, '$.turnPrompt') = 1 ORDER BY seq DESC LIMIT 1";

export interface RecallWrite {
  readonly messageId: string;
  readonly note: string;
  readonly receipt: PrefetchReceiptInput | null;
}

export function prefetchEligible(
  db: DatabaseSync,
  turn: Pick<RecallTurn, "id"> & { readonly trigger?: string },
  quick: boolean,
): boolean {
  if (quick) return false;
  const row = db.prepare(TURN_ROW).get(turn.id);
  const trigger = row === undefined ? turn.trigger : text(row, "trigger");
  if (trigger !== "user" && trigger !== "bot") return false;
  return teamRole(row === undefined ? undefined : row["team"]) !== "read";
}

export function computeRecall(
  db: DatabaseSync,
  dataDir: string | undefined,
  turn: RecallTurn,
  nowIso?: string,
): RecallWrite | null {
  try {
    const row = db.prepare(NEWEST_USER_ROW).get(turn.id) ?? db.prepare(NEWEST_PROMPT_ROW).get(turn.id);
    if (row === undefined) return null;
    const data = JSON.parse(textOrNull(row, "data") ?? "{}") as Record<string, unknown>;
    if (typeof data["recall"] === "string") return null;
    const messageId = text(row, "id");
    const route = data["route"];
    const hidden = typeof route === "object" && route !== null && (route as Record<string, unknown>)["hidden"] === true;
    if (hidden) return { messageId, note: "", receipt: null };
    const query = textOrNull(row, "text") ?? "";
    const turnRow = db.prepare(TURN_ROW).get(turn.id);
    const trigger = turnRow === undefined ? "user" : text(turnRow, "trigger");
    const folder = dataDir === undefined ? undefined : botFolder(dataDir, turn.botId);
    const scope = memoryTurnScope(
      db,
      { botId: turn.botId, conversationId: turn.conversationId, turnId: turn.id },
      folder === undefined ? {} : { folder },
    );
    const now = nowIso ?? new Date().toISOString();
    const result = selectMemoryRecall(db, {
      query,
      allowlist: scope.allowlist,
      limit: RECALL_MAX_RECORDS,
      now,
    });
    const receipt: PrefetchReceiptInput = {
      turnId: turn.id,
      conversationId: turn.conversationId,
      botId: turn.botId,
      trigger,
      querySha256: sha256Hex(query),
      allowlist: scope.allowlist,
      projectStatus: scope.projectStatus,
      selectedIds: result.selected.map((entry) => entry.record.id),
      renderedIds: result.rendered.renderedIds,
      externalSelectedIds: result.externalSelected.map((entry) => entry.chunk.id),
      externalRenderedIds: result.rendered.externalRenderedIds,
      exclusions: result.exclusions,
      createdAt: now,
    };
    return { messageId, note: result.rendered.text, receipt };
  } catch {
    return null;
  }
}

export function writeRecall(db: DatabaseSync, write: RecallWrite): boolean {
  try {
    withTransaction(db, () => {
      db.prepare("UPDATE messages SET data = json_set(data, '$.recall', ?) WHERE id = ?").run(write.note, write.messageId);
      if (write.receipt !== null) savePrefetchReceipt(db, write.receipt);
    });
    return true;
  } catch {
    return false;
  }
}

export function attachRecall(db: DatabaseSync, dataDir: string | undefined, turn: RecallTurn, nowIso?: string): void {
  const write = computeRecall(db, dataDir, turn, nowIso);
  if (write !== null) writeRecall(db, write);
}

function teamRole(team: unknown): string | null {
  if (typeof team !== "string" || team.length === 0) return null;
  try {
    const parsed: unknown = JSON.parse(team);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const role = (parsed as Record<string, unknown>)["role"];
    return typeof role === "string" ? role : null;
  } catch {
    return null;
  }
}
