import type { DatabaseSync } from "node:sqlite";
import { FACTS_CAP, TURN_BUDGET_CHARS } from "../../bots/budget.js";
import { readMemoryText, readTurnSources } from "../../bots/files.js";
import { botMemoryFolder } from "../../permissions/paths.js";
import { listStoredMessages } from "../../conversations/messages.js";
import { CLASSIFY_COMMANDS_TEXT, shownFacts, toContents } from "../../loop/context.js";
import { sessionSources } from "../../loop/facts-snapshot.js";
import { searchHistory } from "../../tools/history.js";
import { attachRecall } from "../attach.js";
import { relatedItems, storeMemories } from "../capture.js";
import { importLegacyBotMemory } from "../legacy-sync.js";
import { ask, BOT, openWorld, say, WORLD_NOW, writeFacts, writeTeamRules, type World } from "../world.test-util.js";
import type { EvalCase } from "./cases.js";

interface Outcome {
  readonly inContext: boolean;
  readonly found: boolean;
  readonly stale: boolean;
  readonly note: boolean;
  readonly memoryChars: number;
}

export interface CaseResult {
  readonly id: string;
  readonly group: EvalCase["group"];
  readonly answerable: boolean;
  readonly before: Outcome;
  readonly after: Outcome;
}

const OLD_SEARCH = `
  SELECT m.seq AS seq, m.kind AS kind, m.text AS text
  FROM messages_fts
  JOIN messages AS m ON m.rowid = messages_fts.rowid
  WHERE messages_fts MATCH ? AND m.conversation_id = ? AND m.replaced_by IS NULL
  ORDER BY m.seq DESC
  LIMIT 5
`;

export async function runCase(item: EvalCase): Promise<CaseResult> {
  const world = await openWorld();
  try {
    if (item.teamRules !== undefined) writeTeamRules(world, item.teamRules);
    if (item.facts !== undefined) {
      writeFacts(world, item.facts);
      importLegacyBotMemory(world.db, world.dataDir, BOT, { now: WORLD_NOW });
    }
    const mainIds = (item.main ?? []).map((line) => say(world, world.main, line.who, line.text, line.day));
    for (const line of item.seat ?? []) say(world, world.seat, line.who, line.text, line.day);
    const target = item.ask.chat === "main" ? world.main : world.seat;
    let summary = "";
    let folded = "";
    if (item.fold !== undefined) {
      const last = mainIds[item.fold.rows - 1];
      const row = last === undefined ? undefined : world.db.prepare("SELECT seq FROM messages WHERE id = ?").get(last);
      if (row === undefined) throw new Error(`case ${item.id} folds more rows than it has`);
      folded = (item.main ?? [])
        .slice(0, item.fold.rows)
        .map((line) => line.text)
        .join("\n");
      world.db
        .prepare("UPDATE conversations SET context_summary = ?, summarized_through_seq = ? WHERE id = ?")
        .run(item.fold.summary, row["seq"] as number, world.main);
      if (item.ask.chat === "main") summary = item.fold.summary;
    }

    const before = score(item, {
      context: [oldFacts(world), summary, liveText(world.db, target)].join("\n"),
      history: oldHistory(world.db, target, item.ask.keywords),
      note: "",
      memoryChars: oldFacts(world).length,
    });

    if (item.fold !== undefined) {
      storeMemories(
        world.db,
        world.dataDir,
        BOT,
        item.fold.scripted,
        relatedItems(world.db, BOT, folded),
        new Date(WORLD_NOW),
        { conversationId: target, turnId: null },
      );
    }
    const asked = ask(world, target, item.ask.text);
    attachRecall(world.db, world.dataDir, { id: asked.turnId, conversationId: target, botId: BOT });
    const facts = shownFacts(sessionSources(world.db, world.dataDir, BOT, target));
    const stored = world.db.prepare("SELECT json_extract(data, '$.recall') AS recall FROM messages WHERE id = ?").get(asked.messageId);
    const note = typeof stored?.["recall"] === "string" ? stored["recall"] : "";
    const after = score(item, {
      context: [facts, summary, liveText(world.db, target)].join("\n"),
      history: searchHistory(world.db, target, item.ask.keywords, 5, world.dataDir).text,
      note,
      memoryChars: facts.length + note.length,
    });
    return { id: item.id, group: item.group, answerable: item.expect !== null, before, after };
  } finally {
    world.db.close();
  }
}

function score(
  item: EvalCase,
  seen: { readonly context: string; readonly history: string; readonly note: string; readonly memoryChars: number },
): Outcome {
  return {
    inContext: item.expect !== null && seen.context.includes(item.expect),
    found: item.expect !== null && seen.history.includes(item.expect),
    stale: item.stale !== undefined && seen.context.includes(item.stale),
    note: seen.note.length > 0,
    memoryChars: seen.memoryChars,
  };
}

function liveText(db: DatabaseSync, conversationId: string): string {
  const row = db.prepare("SELECT summarized_through_seq AS through FROM conversations WHERE id = ?").get(conversationId);
  const through = typeof row?.["through"] === "number" ? row["through"] : null;
  return toContents(listStoredMessages(db, conversationId, through))
    .map((content) => content.text)
    .join("\n");
}

function oldFacts(world: World): string {
  const sources = readTurnSources(world.dataDir, BOT);
  const facts = readMemoryText(botMemoryFolder(world.dataDir, BOT), "facts.md");
  const total = sources.instructions.length + sources.profile.length + facts.length + CLASSIFY_COMMANDS_TEXT.length;
  if (total <= TURN_BUDGET_CHARS) return facts;
  let target = Math.min(facts.length, FACTS_CAP);
  const excess = total - TURN_BUDGET_CHARS;
  const removed = facts.length - target;
  if (excess > removed) target = Math.max(0, target - (excess - removed));
  return facts.slice(0, target);
}

function oldHistory(db: DatabaseSync, conversationId: string, query: string): string {
  const found = query.match(/\p{L}+|\p{N}+/gu) ?? [];
  if (found.length === 0) return "";
  try {
    return db
      .prepare(OLD_SEARCH)
      .all(`"${found.join(" ")}"`, conversationId)
      .map((row) => String(row["text"] ?? ""))
      .join("\n");
  } catch {
    return "";
  }
}

interface Totals {
  readonly inContext: string;
  readonly found: string;
  readonly stale: string;
  readonly wrongNote: string;
  readonly meanChars: number;
  readonly maxChars: number;
}

export function totals(results: readonly CaseResult[], side: "before" | "after"): Totals {
  const answerable = results.filter((result) => result.answerable);
  const negative = results.filter((result) => !result.answerable);
  const staleCases = results.filter((result) => result.group === "superseded");
  const count = (list: readonly CaseResult[], pick: (outcome: Outcome) => boolean): number =>
    list.filter((result) => pick(result[side])).length;
  const chars = results.map((result) => result[side].memoryChars);
  return {
    inContext: `${String(count(answerable, (outcome) => outcome.inContext))}/${String(answerable.length)}`,
    found: `${String(count(answerable, (outcome) => outcome.found))}/${String(answerable.length)}`,
    stale: `${String(count(staleCases, (outcome) => outcome.stale))}/${String(staleCases.length)}`,
    wrongNote: `${String(count(negative, (outcome) => outcome.note))}/${String(negative.length)}`,
    meanChars: Math.round(chars.reduce((sum, value) => sum + value, 0) / Math.max(1, chars.length)),
    maxChars: Math.max(0, ...chars),
  };
}

export function report(results: readonly CaseResult[]): string {
  const before = totals(results, "before");
  const after = totals(results, "after");
  const mark = (value: boolean): string => (value ? "yes" : "no");
  const rows = results.map(
    (result) =>
      `| ${result.id} | ${result.group} | ${mark(result.before.inContext)} → ${mark(result.after.inContext)} | ${mark(result.before.found)} → ${mark(result.after.found)} | ${String(result.before.memoryChars)} → ${String(result.after.memoryChars)} |`,
  );
  return [
    "| Measure | Before | After |",
    "| --- | --- | --- |",
    `| In context (no tool call) | ${before.inContext} | ${after.inContext} |`,
    `| Found by history, first 5 | ${before.found} | ${after.found} |`,
    `| Stale value in context | ${before.stale} | ${after.stale} |`,
    `| Wrong note on an unrelated question | ${before.wrongNote} | ${after.wrongNote} |`,
    `| Memory characters per turn, mean | ${String(before.meanChars)} | ${String(after.meanChars)} |`,
    `| Memory characters per turn, largest | ${String(before.maxChars)} | ${String(after.maxChars)} |`,
    "",
    "| Case | Group | In context | Found by history | Memory characters |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
  ].join("\n");
}
