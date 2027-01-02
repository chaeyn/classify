import type { DatabaseSync } from "node:sqlite";
import { listStoredMessages, type StoredMessage } from "../conversations/messages.js";
import { readCompaction } from "../loop/compact.js";
import { toContents } from "../loop/context.js";
import { estimateTokens } from "../loop/tokens.js";
import type { ModelContent } from "../providers/index.js";
import { sentenceLanguage } from "./external.js";

export const VOICE_CALL_HANDOVER_ANNOUNCEMENT = "I'll hand this to the bot.";
const VOICE_CALL_HANDOVER_ANNOUNCEMENT_KO = "\uc774\uac74 \ubd07\uc5d0\uac8c \ub118\uae38\uac8c\uc694.";
export const SPOKEN_HISTORY_MAX_TOKENS = 1_200;
const SPOKEN_HISTORY_SUMMARY_MAX_TOKENS = 300;

function isKorean(language: string): boolean {
  return language.toLowerCase().split(/[-_]/)[0] === "ko";
}

export function handoverAnnouncement(language: string | null, transcript: string): string {
  if (language !== null) return isKorean(language) ? VOICE_CALL_HANDOVER_ANNOUNCEMENT_KO : VOICE_CALL_HANDOVER_ANNOUNCEMENT;
  return sentenceLanguage(transcript) === "ko" ? VOICE_CALL_HANDOVER_ANNOUNCEMENT_KO : VOICE_CALL_HANDOVER_ANNOUNCEMENT;
}

export interface SpokenHistory {
  readonly summary: string;
  readonly messages: readonly ModelContent[];
}

function clipToTokens(value: string, maxTokens: number): string {
  if (maxTokens <= 0 || value.length === 0) return "";
  if (estimateTokens(value) <= maxTokens) return value;
  let low = 0;
  let high = value.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (estimateTokens(value.slice(0, middle)) <= maxTokens) low = middle;
    else high = middle - 1;
  }
  let clipped = value.slice(0, low);
  if (maxTokens > 1 && clipped.length > 0 && estimateTokens(clipped) <= maxTokens - 1) clipped += "…";
  return clipped;
}

function isHistoryRow(row: StoredMessage): boolean {
  const message = row.message;
  if (message.kind === "user") return message.text.trim().length > 0;
  if (message.kind !== "assistant" || message.post !== "reply") return false;
  if (message.choice !== undefined || message.run !== undefined || message.secret !== undefined || message.design !== undefined) {
    return false;
  }
  return message.text.trim().length > 0;
}

export function spokenHistory(db: DatabaseSync, conversationId: string, excludeMessageId: string | null): SpokenHistory {
  const compaction = readCompaction(db, conversationId);
  const summary = clipToTokens(
    compaction.text.trim(),
    Math.min(SPOKEN_HISTORY_SUMMARY_MAX_TOKENS, SPOKEN_HISTORY_MAX_TOKENS),
  );
  const budget = SPOKEN_HISTORY_MAX_TOKENS - estimateTokens(summary);
  const rows = listStoredMessages(db, conversationId, compaction.throughSeq).filter(
    (row) => row.message.id !== excludeMessageId && isHistoryRow(row),
  );
  const contents: { readonly role: "user" | "assistant"; readonly text: string }[] = [];
  for (const content of toContents(rows)) {
    if (content.role !== "user" && content.role !== "assistant") continue;
    if (content.text.trim().length === 0) continue;
    contents.push({ role: content.role, text: content.text });
  }
  const picked: { readonly role: "user" | "assistant"; readonly text: string }[] = [];
  let used = 0;
  for (let index = contents.length - 1; index >= 0; index -= 1) {
    const content = contents[index];
    if (content === undefined) continue;
    const tokens = estimateTokens(content.text);
    if (used + tokens <= budget) {
      picked.unshift(content);
      used += tokens;
      continue;
    }
    if (picked.length === 0) {
      const clipped = clipToTokens(content.text, budget);
      if (clipped.length > 0) picked.unshift({ role: content.role, text: clipped });
    }
    break;
  }
  return { summary, messages: picked };
}
