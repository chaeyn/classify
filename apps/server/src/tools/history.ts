import type { DatabaseSync } from "node:sqlite";
import { text } from "../db/rows.js";
import type { ToolOutcome } from "../loop/engine.js";
import { ftsQuery } from "../memory/rank.js";
import { searchMemory, type MemoryHit } from "../memory/recall.js";
import { redactStoredText } from "./redact.js";

const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 20;
const TEXT_CLIP = 500;
const SUMMARY_LIMIT = 200;

export function searchHistory(
  db: DatabaseSync,
  conversationId: string,
  query: string,
  limit = DEFAULT_LIMIT,
  dataDir?: string,
): ToolOutcome {
  if (ftsQuery(query) === null) return failed("The query is empty.");
  const owner = db.prepare("SELECT bot_id FROM conversations WHERE id = ?").get(conversationId);
  if (owner === undefined) return failed("The history search failed.");
  const hits = searchMemory({ db, dataDir, botId: text(owner, "bot_id"), conversationId }, query, clampLimit(limit));
  const lines = hits.map((hit) => {
    const body = hit.text.length <= TEXT_CLIP ? hit.text : hit.text.slice(0, TEXT_CLIP);
    return `${prefixOf(hit)} ${body}`;
  });
  const body = lines.length === 0 ? "No matches." : lines.join("\n");
  return {
    status: "done",
    summary: clipSummary(redactStoredText(`History ${query}`)),
    text: redactStoredText(body),
  };
}

function prefixOf(hit: MemoryHit): string {
  if (hit.source === "here") return `${String(hit.seq ?? 0)} ${hit.kind ?? ""}`;
  const day = hit.time.slice(0, 10);
  if (hit.source === "chat") return `[${hit.label} ${day}]`;
  if (hit.source === "team") return `[${hit.label}${day.length === 0 ? "" : `, as of ${day}`}]`;
  return `[${hit.label}]`;
}

function clampLimit(limit: number): number {
  if (!Number.isSafeInteger(limit)) return DEFAULT_LIMIT;
  if (limit < 1) return 1;
  if (limit > MAX_LIMIT) return MAX_LIMIT;
  return limit;
}

function clipSummary(summary: string): string {
  const line = summary.split("\n")[0] ?? "History";
  return line.length <= SUMMARY_LIMIT ? line : line.slice(0, SUMMARY_LIMIT);
}

function failed(message: string): ToolOutcome {
  return { status: "failed", summary: message, text: message };
}
