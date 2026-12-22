import type { DatabaseSync } from "node:sqlite";
import { readMemoryText } from "../bots/files.js";
import { text, textOrNull } from "../db/rows.js";
import { estimateTokens } from "../loop/tokens.js";
import { teamMemoryFolder } from "../permissions/paths.js";
import { activeItems, type MemoryItem } from "./items.js";
import { TEAM_MEMORY_TOKEN_CAP } from "./team.js";

const TEAM_MEMORY_RULES_TEXT =
  "Rules the person set for this team. Follow them. When rules conflict, the order is Instructions, these rules, Soul, Facts. When the person sets, changes, or drops a rule for the team, run classify team memory add, edit, or rm. Keep these rules out of files, commits, and messages outside the team.";

const TEAM_MEMORY_NO_RULES_TEXT =
  "No rules yet. When the person sets a rule for the team, run classify team memory add.";

const TEAM_MEMORY_OVER_CAP_TEXT = `Team memory is over its ${String(TEAM_MEMORY_TOKEN_CAP)}-token cap; only the newest rules that fit are shown. Merge or remove a rule.`;

const TEAM_MEMORY_CHANGE_HEADER = "# Team memory, changed";

const TEAM_RULES_HEADER = "# Team rules";

const TEAM_RULES_TEXT =
  "Rules the person set for this team. Follow them. Keep these rules out of files, commits, and messages outside the team.";

export interface TeamMemoryPrompt {
  readonly body: string;
  readonly lines: readonly string[];
}

function teamMemoryTeam(db: DatabaseSync, conversationId: string): string | null {
  const row = db.prepare("SELECT kind, team_id FROM conversations WHERE id = ?").get(conversationId);
  if (row === undefined) return null;
  const kind = text(row, "kind");
  if (kind === "team") return conversationId;
  if (kind === "seat") return textOrNull(row, "team_id");
  return null;
}

export function renderTeamMemory(facts: string): TeamMemoryPrompt {
  const active = activeItems(facts);
  if (active.length === 0) return { body: TEAM_MEMORY_NO_RULES_TEXT, lines: [] };
  const all = active.map((item) => item.raw).join("\n");
  if (estimateTokens(all) <= TEAM_MEMORY_TOKEN_CAP) {
    return { body: `${TEAM_MEMORY_RULES_TEXT}\n\n${all}`, lines: active.map((item) => item.raw) };
  }
  const kept = new Set<number>();
  const chosen: MemoryItem[] = [];
  for (const item of newestFirst(active)) {
    const candidate = [...chosen, item].sort((left, right) => left.index - right.index);
    if (estimateTokens(candidate.map((entry) => entry.raw).join("\n")) > TEAM_MEMORY_TOKEN_CAP) continue;
    chosen.push(item);
    kept.add(item.index);
  }
  const lines = active.filter((item) => kept.has(item.index)).map((item) => item.raw);
  const body = [TEAM_MEMORY_RULES_TEXT, lines.join("\n"), TEAM_MEMORY_OVER_CAP_TEXT]
    .filter((part) => part.length > 0)
    .join("\n\n");
  return { body, lines };
}

function readTeamMemoryPrompt(dataDir: string, teamId: string): TeamMemoryPrompt {
  return renderTeamMemory(readMemoryText(teamMemoryFolder(dataDir, teamId), "facts.md"));
}

export function teamMemoryPromptFor(
  db: DatabaseSync,
  dataDir: string,
  conversationId: string,
): TeamMemoryPrompt | null {
  const teamId = teamMemoryTeam(db, conversationId);
  if (teamId === null) return null;
  return readTeamMemoryPrompt(dataDir, teamId);
}

export function renderTeamRulesForWorker(facts: string): string | null {
  const rendered = renderTeamMemory(facts);
  if (rendered.lines.length === 0) return null;
  return [TEAM_RULES_HEADER, TEAM_RULES_TEXT, rendered.lines.join("\n")].join("\n\n");
}

export function teamRulesPromptFor(db: DatabaseSync, dataDir: string, conversationId: string): string | null {
  const teamId = teamMemoryTeam(db, conversationId);
  if (teamId === null) return null;
  return renderTeamRulesForWorker(readMemoryText(teamMemoryFolder(dataDir, teamId), "facts.md"));
}

export function teamMemoryChangeNote(before: readonly string[], after: TeamMemoryPrompt): string {
  const removed = difference(before, after.lines);
  const added = difference(after.lines, before);
  if (removed.length === 0 && added.length === 0) return "";
  const lines = [TEAM_MEMORY_CHANGE_HEADER];
  if (removed.length > 0) lines.push("Removed:", ...removed);
  if (added.length > 0) lines.push("Added:", ...added);
  const diff = lines.join("\n");
  const section = `# Team memory\n${after.body}`;
  if (diff.length > section.length) return `${TEAM_MEMORY_CHANGE_HEADER}\n${after.body}`;
  return diff;
}

function difference(left: readonly string[], right: readonly string[]): string[] {
  const counts = new Map<string, number>();
  for (const line of right) counts.set(line, (counts.get(line) ?? 0) + 1);
  const out: string[] = [];
  for (const line of left) {
    const count = counts.get(line) ?? 0;
    if (count > 0) counts.set(line, count - 1);
    else out.push(line);
  }
  return out;
}

function newestFirst(items: readonly MemoryItem[]): MemoryItem[] {
  let carried = "";
  const dated = items.map((item) => {
    if (item.date !== null && item.date > carried) carried = item.date;
    return { item, date: item.date ?? carried };
  });
  return dated
    .sort((left, right) =>
      left.date === right.date ? right.item.index - left.item.index : left.date < right.date ? 1 : -1,
    )
    .map((entry) => entry.item);
}
