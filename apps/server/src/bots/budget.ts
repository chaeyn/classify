import { selectFacts } from "../memory/items.js";

export const TURN_BUDGET_CHARS = 20_000;
export const PROFILE_SOFT_CAP = 4_000;
export const FACTS_CAP = 12_000;
export const PROMPT_FACTS_CHARS = 6_400;
const FACTS_OVER_CAP_LINE = "facts.md is over its cap; consolidate it.";
export function factsOverCapMessage(length: number): string {
  return `facts.md would be ${String(length)} characters, over the 12 000 cap. Move items that are no longer needed to superseded.md or merge them, then write again.`;
}
export const RECALL_ROOM = 600;

interface BudgetParts {
  readonly instructions: string;
  readonly profile: string;
  readonly facts: string;
  readonly brief: string;
  readonly decisions: string;
  readonly commands: string;
  readonly teamMemory?: string;
}

interface FittedBudget {
  readonly instructions: string;
  readonly profile: string;
  readonly facts: string;
  readonly brief: string;
  readonly decisions: string;
  readonly commands: string;
  readonly teamMemory: string;
  readonly note: string;
}

type TrimKey = "facts" | "profile" | "commands" | "instructions";

export function fitBudget(parts: BudgetParts): FittedBudget {
  const kept = {
    instructions: parts.instructions,
    profile: parts.profile,
    facts: parts.facts,
    brief: parts.brief,
    decisions: parts.decisions,
    commands: parts.commands,
    teamMemory: parts.teamMemory ?? "",
  };
  const notes: string[] = [];

  if (total() > TURN_BUDGET_CHARS && kept.decisions.length > 0) {
    const lines = kept.decisions.split("\n");
    let dropped = 0;
    while (total() > TURN_BUDGET_CHARS && lines.length > 0) {
      const before = kept.decisions.length;
      lines.shift();
      dropped += 1;
      kept.decisions = lines.join("\n");
      if (kept.decisions.length === before) break;
    }
    const noun = dropped === 1 ? "line" : "lines";
    notes.push(`decisions: dropped ${String(dropped)} oldest ${noun}`);
  }

  if (total() > TURN_BUDGET_CHARS && kept.brief.length > 0) {
    kept.brief = "";
    notes.push("brief: removed");
  }

  trim("facts", PROMPT_FACTS_CHARS);
  trim("profile", PROFILE_SOFT_CAP);
  trim("commands", null);
  trim("instructions", null);

  const overCap = parts.facts.length > FACTS_CAP ? FACTS_OVER_CAP_LINE : "";
  if (notes.length > 0) return { ...kept, note: [`[cut] ${notes.join("; ")}`, overCap].filter((line) => line.length > 0).join("\n") };

  const warnings: string[] = [];
  if (kept.profile.length > PROFILE_SOFT_CAP) {
    warnings.push(
      `profile is ${String(kept.profile.length)} characters, over the ${String(PROFILE_SOFT_CAP)} character soft cap`,
    );
  }
  if (total() * 5 >= TURN_BUDGET_CHARS * 4) {
    const percent = Math.round((total() * 100) / TURN_BUDGET_CHARS);
    warnings.push(`memory is at ${String(percent)}% of the ${String(TURN_BUDGET_CHARS)} character budget`);
  }
  const budget = warnings.length === 0 ? "" : `[budget] ${warnings.join("; ")}`;
  return { ...kept, note: [budget, overCap].filter((line) => line.length > 0).join("\n") };

  function total(): number {
    return (
      kept.instructions.length +
      kept.profile.length +
      kept.facts.length +
      kept.brief.length +
      kept.decisions.length +
      kept.commands.length +
      kept.teamMemory.length
    );
  }

  function trim(key: TrimKey, cap: number | null): void {
    if (kept[key].length === 0) return;
    const original = kept[key].length;
    const overFactsPrompt = key === "facts" && cap !== null && original > cap;
    if (total() <= TURN_BUDGET_CHARS && !overFactsPrompt) return;
    let target = original;
    if (cap !== null && original > cap) target = cap;
    if (total() > TURN_BUDGET_CHARS) {
      const excess = total() - TURN_BUDGET_CHARS;
      const removed = original - target;
      if (excess > removed) target = Math.max(0, target - (excess - removed));
    }
    kept[key] = key === "facts" ? selectFacts(kept[key], Math.max(0, target - RECALL_ROOM)).text : kept[key].slice(0, target);
    notes.push(`${key}: kept ${String(kept[key].length)} of ${String(original)} characters`);
  }
}

export function noteWithUnread(note: string, unread: readonly { readonly kind: string; readonly kept: number }[]): string {
  if (unread.length === 0) return note;
  let next = note;
  const extras: string[] = [];
  for (const item of unread) {
    const pattern = new RegExp(`${item.kind}: kept (\\d+) of (\\d+) characters`);
    if (pattern.test(next)) {
      next = next.replace(pattern, `${item.kind}: kept $1 of more than $2 characters`);
    } else {
      extras.push(`${item.kind}: kept ${String(item.kept)} of more than ${String(item.kept)} characters`);
    }
  }
  if (extras.length === 0) return next;
  const clause = extras.join("; ");
  if (!next.startsWith("[cut] ")) return next.includes(FACTS_OVER_CAP_LINE) ? `[cut] ${clause}\n${FACTS_OVER_CAP_LINE}` : `[cut] ${clause}`;
  const split = next.indexOf("\n");
  return split < 0 ? `${next}; ${clause}` : `${next.slice(0, split)}; ${clause}${next.slice(split)}`;
}
