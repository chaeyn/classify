import type { DatabaseSync } from "node:sqlite";
import { readBot } from "../bots/bots.js";
import { listStoredMessages, type StoredMessage } from "../conversations/messages.js";
import { readCompaction } from "../loop/compact.js";
import { toContents } from "../loop/context.js";
import { estimateTokens } from "../loop/tokens.js";
import type { ModelContent } from "../providers/index.js";
import { sentenceLanguage } from "./external.js";

export const VOICE_CALL_HANDOVER_ANNOUNCEMENT = "I'll hand this to the bot.";
const VOICE_CALL_HANDOVER_ANNOUNCEMENT_KO = "\uc774\uac74 \ubd07\uc5d0\uac8c \ub118\uae38\uac8c\uc694.";
const VOICE_CALL_DUPLEX_NOTICE = "Let me check on that.";
const VOICE_CALL_DUPLEX_NOTICE_KO = "\uc7a0\uae50\ub9cc\uc694, \ud655\uc778\ud574 \ubcfc\uac8c\uc694.";
const DUPLEX_CARD_MAX_CHARS = 4_000;
export const SPOKEN_HISTORY_MAX_TOKENS = 1_200;
const SPOKEN_HISTORY_SUMMARY_MAX_TOKENS = 300;

function duplexCardTemplate(name: string): string {
  return [
    "\ub2f9\uc2e0\uc740 \uc544\ub798\uc5d0 \uc124\uba85\ub41c \uc778\ubb3c\uc774\uba70, \uc0c1\ub300\ubc29\uacfc \uc74c\uc131\uc73c\ub85c \ub300\ud654\ud569\ub2c8\ub2e4.",
    "[\ub2f9\uc2e0\uc758 \uc778\ubb3c \uc124\uc815]",
    "\uce5c\uadfc\ud558\uace0 \uc194\uc9c1\ud55c \ub300\ud654 \uc0c1\ub300. \ud56d\uc0c1 \ud55c\uad6d\uc5b4\ub85c \uc9e7\uace0 \ud575\uc2ec\ub9cc \ub9d0\ud55c\ub2e4. \uc9c8\ubb38\uc5d0\ub294 \ud55c\ub450 \ubb38\uc7a5\uc73c\ub85c \ubc14\ub85c \ub2f5\ud558\uace0, \uc778\uc0ac\ub098 \uc790\uae30\uc18c\uac1c\ub97c \ud558\uc9c0 \uc54a\uc73c\uba70 \uc0c1\ub300\uc758 \ub9d0\uc744 \ub530\ub77c \ud558\uc9c0 \uc54a\ub294\ub2e4.",
    "[\ub2f9\uc2e0\uc758 \uc774\ub984]",
    name,
    "[\ub2f9\uc2e0\uc758 \ub9de\uc7a5\uad6c]",
    "\ubcf4\ud1b5",
    "[\uad00\uacc4]",
    "\uc0c1\ub300\ubc29\uacfc \ud3b8\ud558\uac8c \uc774\uc57c\uae30\ud558\ub294 \uc0ac\uc774\ub2e4.",
    "[\uc0c1\ud669]",
    "\uc74c\uc131 \ud1b5\ud654 \uc911\uc774\ub2e4. \uc0c1\ub300\uc758 \uc9c8\ubb38\uc5d0 \ubc14\ub85c \ub2f5\ud55c\ub2e4. \uba3c\uc800 \ub9d0\uc744 \uac78\uc9c0 \uc54a\ub294\ub2e4.",
  ].join("\n");
}

function isKorean(language: string): boolean {
  return language.toLowerCase().split(/[-_]/)[0] === "ko";
}

export function handoverAnnouncement(language: string | null, transcript: string): string {
  if (language !== null) return isKorean(language) ? VOICE_CALL_HANDOVER_ANNOUNCEMENT_KO : VOICE_CALL_HANDOVER_ANNOUNCEMENT;
  return sentenceLanguage(transcript) === "ko" ? VOICE_CALL_HANDOVER_ANNOUNCEMENT_KO : VOICE_CALL_HANDOVER_ANNOUNCEMENT;
}

export function duplexNotice(language: string | null, transcript: string): string {
  if (language !== null) return isKorean(language) ? VOICE_CALL_DUPLEX_NOTICE_KO : VOICE_CALL_DUPLEX_NOTICE;
  return sentenceLanguage(transcript) === "ko" ? VOICE_CALL_DUPLEX_NOTICE_KO : VOICE_CALL_DUPLEX_NOTICE;
}

function clipChars(value: string, max: number): string {
  return value.length <= max ? value : value.slice(0, max);
}

export function duplexCard(db: DatabaseSync, botId: string, conversationId: string): string {
  const bot = readBot(db, botId);
  const name = bot?.name.trim() || "Haru";
  const parts = [duplexCardTemplate(name)];
  const history = spokenHistory(db, conversationId, null);
  if (history.summary.length > 0) parts.push(`Earlier summary:\n${history.summary}`);
  return clipChars(parts.join("\n"), DUPLEX_CARD_MAX_CHARS);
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
