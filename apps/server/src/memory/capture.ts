import { FACTS_CAP } from "../bots/budget.js";
import { readMemoryText, writeMemoryText } from "../bots/files.js";
import { botMemoryFolder } from "../permissions/paths.js";
import { containsSecret } from "../tools/redact.js";
import { activeItems, addItem, appendLine, itemKey, ITEM_TEXT_CAP, retireItem, type MemoryItem } from "./items.js";
import { rank } from "./rank.js";

const CAPTURE_LIMIT = 5;
const CAPTURE_SHOWN = 12;

interface CapturedMemory {
  readonly text: string;
  readonly replaces: number | null;
}

export const CAPTURE_RULES = [
  "Also list memories: lasting facts and decisions the person stated in this history that are worth knowing months from now, such as preferences, names, dates, choices made, and how things are set up.",
  "Leave out small talk, one-off requests, things that are only true today, rules for how the bot works (those belong in the SOUL), secrets, and another person's private data.",
  `Write each memory as one short sentence that stands on its own, at most ${String(ITEM_TEXT_CAP)} characters, in the language the person used.`,
  "Current memory lists numbered items already stored. Do not repeat one. When a new memory replaces a numbered item, give that number as replaces.",
  `Give at most ${String(CAPTURE_LIMIT)} memories, or none.`,
].join("\n");

export function relatedItems(dataDir: string, botId: string, history: string): MemoryItem[] {
  const items = activeItems(readMemoryText(botMemoryFolder(dataDir, botId), "facts.md"));
  return rank(
    history,
    items.map((item) => ({ value: item, text: item.text, time: item.date ?? "" })),
  )
    .slice(0, CAPTURE_SHOWN)
    .map((entry) => entry.value);
}

export function memoryPrompt(shown: readonly MemoryItem[]): string {
  if (shown.length === 0) return "Current memory:\n(none)";
  return `Current memory:\n${shown.map((item, index) => `${String(index + 1)}. ${item.text}`).join("\n")}`;
}

export function parseMemories(answer: string): CapturedMemory[] {
  const start = answer.indexOf("{");
  const end = answer.lastIndexOf("}");
  if (start < 0 || end <= start) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(answer.slice(start, end + 1));
  } catch {
    return [];
  }
  if (typeof raw !== "object" || raw === null) return [];
  const list = (raw as Record<string, unknown>)["memories"];
  if (!Array.isArray(list)) return [];
  const out: CapturedMemory[] = [];
  for (const entry of list) {
    if (typeof entry !== "object" || entry === null) continue;
    const { text, replaces } = entry as Record<string, unknown>;
    if (typeof text !== "string" || itemKey(text).length === 0 || containsSecret(text)) continue;
    const target = typeof replaces === "number" && Number.isSafeInteger(replaces) && replaces > 0 ? replaces : null;
    out.push({ text: text.replace(/\s+/g, " ").trim().slice(0, ITEM_TEXT_CAP), replaces: target });
    if (out.length === CAPTURE_LIMIT) break;
  }
  return out;
}

export function storeMemories(
  dataDir: string,
  botId: string,
  memories: readonly CapturedMemory[],
  shown: readonly MemoryItem[],
  now: Date,
): { readonly added: number; readonly retired: number; readonly capped?: number } {
  if (memories.length === 0) return { added: 0, retired: 0 };
  const date = now.toISOString().slice(0, 10);
  const folder = botMemoryFolder(dataDir, botId);
  let facts = readMemoryText(folder, "facts.md");
  let superseded = readMemoryText(folder, "superseded.md");
  let added = 0;
  let retired = 0;
  for (const memory of memories) {
    const old = memory.replaces === null ? undefined : shown[memory.replaces - 1];
    if (old !== undefined && itemKey(old.text) !== itemKey(memory.text)) {
      const current = activeItems(facts).find((item) => item.raw === old.raw);
      const moved = current === undefined ? null : retireItem(facts, current.index, date, memory.text);
      if (moved !== null) {
        facts = moved.facts;
        superseded = appendLine(superseded, moved.line);
        retired += 1;
      }
    }
    const next = addItem(facts, memory.text, date);
    if (next.added) added += 1;
    facts = next.text;
  }
  if (added === 0 && retired === 0) return { added, retired };
  if (facts.length > FACTS_CAP && facts.length > readMemoryText(folder, "facts.md").length) {
    return { added: 0, retired: 0, capped: facts.length };
  }
  if (retired > 0 && !writeMemoryText(folder, "superseded.md", superseded)) return { added: 0, retired: 0 };
  if (!writeMemoryText(folder, "facts.md", facts)) return { added: 0, retired: 0 };
  return { added, retired };
}
