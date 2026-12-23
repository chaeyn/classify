import type { ExportFile, GrokRoutine, Text } from "./export.js";
import { cronToSchedule, type ClassifySchedule } from "./cron.js";
import { findSecrets, stringLeaves, type SecretKind } from "./secrets.js";

type IsoDate = `${number}-${number}-${number}`;

export type Source = { bot: string; file: string; field: string };

export type Directive = { text: string; observed: IsoDate | null; sources: Source[] };
export type Fact = { agent: string; text: string; observed: IsoDate | null; sources: Source[] };
export type JournalLine = { agent: string; date: IsoDate | null; text: string; sources: Source[] };

export type Automation =
  | {
      kind: "cron";
      cron: string;
      tz: string;
      disabled: boolean;
      schedule: ClassifySchedule | null;
      note: string | null;
    }
  | { kind: "one-shot"; when: string; at: string | null; disabled: boolean }
  | { kind: "gmail-hook"; disabled: boolean }
  | { kind: "webhook"; disabled: boolean }
  | { kind: "manual"; trigger: string; disabled: boolean };

export type RoutinePlan = {
  agent: string;
  name: string;
  source: Source;
  automation: Automation;
  scheduleText: string;
  prompt: string | null;
  instruction: string | null;
  skills: string[];
};

export type SkillEntry = { name: string; description: string | null; agents: string[]; copies: number };

export type Redaction = { file: string; field: string; kinds: SecretKind[] };

export type Conversion = {
  directives: Directive[];
  facts: Fact[];
  journal: JournalLine[];
  routines: RoutinePlan[];
  skills: SkillEntry[];
  redactions: Redaction[];
  counts: Counts;
};

export type Counts = {
  files: number;
  bots: number;
  input: { memories: number; userFacts: number; routines: number; skillEntries: number };
  directives: number;
  facts: number;
  journal: number;
  routines: number;
  uniqueSkills: number;
  duplicatesMerged: number;
  droppedForSecrets: number;
  redactedFields: number;
};

type Kind = "directive" | "fact" | "journal";

type Entry = { kind: Kind; agent: string; text: string; observed: IsoDate | null; source: Source };

const DATE = /\b(\d{4}-\d{2}-\d{2})\b/;
const LEADING_DATE = /^\s*\((\d{4}-\d{2}-\d{2})\)\s*/;
const SHARED_TAG = /^\s*\[shared_(profile|journal)\s+via\s+([^\]]+)\]\s*/i;
const JOURNAL_TAG = /^\s*\[journal\]\s*/i;

const PREFERENCE =
  /\b(?:prefers?|wants?|likes?|dislikes?|does(?:n't| not) (?:want|like)|hates?|addressed as|call(?:ed)? (?:me|them|the user)|communicates in|time ?zone|language|tone|writing style|em dash|greetings?)\b|존댓말|반말|호칭|말투|원함|선호|싫어/i;
const PROFILE = /^(?:(?:the )?user(?:'s)? )?(?:(?:full )?name\b|is (?:a|the) |student at|team leader|works? (?:at|as|on)|role\b)/i;

const REPHRASE: readonly (readonly [RegExp, (m: RegExpMatchArray) => string])[] = [
  [/\b(?:wants|prefers|likes) to be (?:addressed|called) as (.+?)\.?$/i, (m) => `Address the user as ${m[1] ?? ""}.`],
  [/^(?:(?:the )?user(?:'s)? )?time ?zone(?: is)?:?\s*(.+?)\.?$/i, (m) => `Use ${m[1] ?? ""} as the user's time zone.`],
  [/^(?:(?:the )?user )?communicates in (.+?)\.?$/i, (m) => `Communicate with the user in ${m[1] ?? ""}.`],
];

function observedDate(text: string): IsoDate | null {
  const m = LEADING_DATE.exec(text) ?? DATE.exec(text);
  return (m?.[1] as IsoDate | undefined) ?? null;
}

function stripMarkers(text: string): string {
  return text.replace(LEADING_DATE, "").replace(SHARED_TAG, "").replace(JOURNAL_TAG, "").replace(/\s+/g, " ").trim();
}

export function toDirective(fact: string): string {
  const body = fact.replace(/\.$/, "");
  for (const [re, make] of REPHRASE) {
    const m = re.exec(body);
    if (m) return make(m);
  }
  return PREFERENCE.test(body) ? `Honor this preference: ${body}.` : `Remember this about the user: ${body}.`;
}

function dedupeKey(text: string): string {
  return stripMarkers(text)
    .toLowerCase()
    .replace(/^(?:the )?user(?:'s)?\s+/, "")
    .replace(/[\p{P}\p{S}\s]+/gu, "");
}

function classifyFact(bot: string, t: Text, file: string): Entry {
  const source = { bot, file, field: t.field };
  const observed = observedDate(t.value);
  const shared = SHARED_TAG.exec(t.value.replace(LEADING_DATE, ""));
  const text = stripMarkers(t.value);
  if (shared?.[1]?.toLowerCase() === "journal") {
    return { kind: "journal", agent: slug(shared[2] ?? bot), text, observed, source };
  }
  const kind = shared || PREFERENCE.test(text) || PROFILE.test(text) ? "directive" : "fact";
  return { kind, agent: slug(bot), text, observed, source };
}

function classifyMemory(bot: string, t: Text, file: string): Entry {
  const kind = JOURNAL_TAG.test(t.value.replace(LEADING_DATE, "")) ? "journal" : "fact";
  return {
    kind,
    agent: slug(bot),
    text: stripMarkers(t.value),
    observed: observedDate(t.value),
    source: { bot, file, field: t.field },
  };
}

export function slug(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "agent";
}

function latest(a: IsoDate | null, b: IsoDate | null): IsoDate | null {
  if (!a) return b;
  if (!b) return a;
  return a > b ? a : b;
}

function merge<T extends { text: string; observed: IsoDate | null; sources: Source[] }>(
  entries: readonly T[],
  scope: (e: T) => string,
): { kept: T[]; merged: number } {
  const byKey = new Map<string, T>();
  for (const e of entries) {
    const key = `${scope(e)}\u0000${dedupeKey(e.text)}`;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, { ...e, sources: [...e.sources] });
      continue;
    }
    prev.sources.push(...e.sources);
    const newer = latest(prev.observed, e.observed);
    if (newer !== prev.observed) {
      prev.observed = newer;
      prev.text = e.text;
    }
  }
  return { kept: [...byKey.values()], merged: entries.length - byKey.size };
}

export const WITHHELD = "<withheld: looks like a secret>";

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function isoTime(text: string): string | null {
  const trimmed = text.trim();
  return ISO_TIMESTAMP.test(trimmed) ? trimmed : null;
}

type Reveal = (t: Text) => string;

const AUTOMATION: Record<string, (r: GrokRoutine, show: Reveal) => Automation> = {
  schedule: (r, show) => {
    if (!r.scheduleCron.value) {
      const when = show(r.scheduleText);
      const at = when === r.scheduleText.value ? isoTime(when) : null;
      return { kind: "one-shot", when, at, disabled: r.paused };
    }
    const cron = show(r.scheduleCron);
    const tz = show(r.timezone);
    if (cron !== r.scheduleCron.value || tz !== r.timezone.value) {
      return { kind: "cron", cron, tz, disabled: r.paused, schedule: null, note: "the expression contains a secret" };
    }
    const result = cronToSchedule(cron, tz);
    return result.ok
      ? { kind: "cron", cron, tz, disabled: r.paused, schedule: result.schedule, note: null }
      : { kind: "cron", cron, tz, disabled: r.paused, schedule: null, note: result.reason };
  },
  email: (r) => ({ kind: "gmail-hook", disabled: r.paused }),
  webhook: (r) => ({ kind: "webhook", disabled: r.paused }),
};

function proposeAutomation(r: GrokRoutine, show: Reveal): Automation {
  return AUTOMATION[r.trigger.value]?.(r, show) ?? { kind: "manual", trigger: show(r.trigger), disabled: r.paused };
}

function summarizePrompt(instruction: string, max = 240): string {
  const flat = instruction.replace(/\s+/g, " ").trim();
  const sentence = /^(.+?[.!?。])(?:\s|$)/u.exec(flat)?.[1] ?? flat;
  return sentence.length > max ? `${sentence.slice(0, max - 1).trimEnd()}…` : sentence;
}

const compare = (a: string, b: string) => a.localeCompare(b, "en");

function byText<T extends { text: string }>(a: T, b: T): number {
  return compare(a.text, b.text);
}

export function convert(exports: readonly ExportFile[]): Conversion {
  const redactions: Redaction[] = [];
  for (const ex of exports) {
    for (const leaf of stringLeaves(ex.raw)) {
      const kinds = findSecrets(leaf.value);
      if (kinds.length) redactions.push({ file: ex.file, field: leaf.field, kinds });
    }
  }
  const tainted = new Set(redactions.map((r) => `${r.file}\u0000${r.field}`));
  const isTainted = (file: string, field: string) => tainted.has(`${file}\u0000${field}`);
  const revealer = (file: string): Reveal => (t) => (isTainted(file, t.field) ? WITHHELD : t.value);

  const bots = exports
    .flatMap((e) => e.bots)
    .map((b, i) => ({ ...b, label: isTainted(b.file, b.name.field) ? `agent-${String(i + 1)}` : b.name.value, show: revealer(b.file) }));
  const entries: Entry[] = bots.flatMap((b) => [
    ...b.userFacts.map((t) => classifyFact(b.label, t, b.file)),
    ...b.memories.map((t) => classifyMemory(b.label, t, b.file)),
  ]);
  const clean = entries.filter((e) => e.text && !isTainted(e.source.file, e.source.field));

  const directives = merge(
    clean.filter((e) => e.kind === "directive").map((e) => ({ text: e.text, observed: e.observed, sources: [e.source] })),
    () => "",
  );
  const facts = merge(
    clean.filter((e) => e.kind === "fact").map((e) => ({ agent: e.agent, text: e.text, observed: e.observed, sources: [e.source] })),
    (f) => f.agent,
  );
  const journal = merge(
    clean
      .filter((e) => e.kind === "journal")
      .map((e) => ({ agent: e.agent, date: e.observed, text: e.text, observed: e.observed, sources: [e.source] })),
    (j) => `${j.agent}\u0000${j.date ?? ""}`,
  );

  const routines: RoutinePlan[] = bots.flatMap((b) =>
    b.routines.map((r) => ({
      agent: slug(b.label),
      name: b.show(r.name),
      source: { bot: b.label, file: b.file, field: r.field },
      automation: proposeAutomation(r, b.show),
      scheduleText: b.show(r.scheduleText),
      prompt: isTainted(b.file, r.instruction.field) ? null : summarizePrompt(r.instruction.value),
      instruction: isTainted(b.file, r.instruction.field) ? null : r.instruction.value,
      skills: r.skills.map(b.show),
    })),
  );

  const skillMap = new Map<string, SkillEntry>();
  let skillEntries = 0;
  for (const b of bots) {
    for (const s of b.skills) {
      skillEntries++;
      const name = b.show(s.name).trim();
      const key = name.toLowerCase();
      const entry = skillMap.get(key) ?? { name, description: null, agents: [], copies: 0 };
      entry.copies++;
      if (!entry.agents.includes(slug(b.label))) entry.agents.push(slug(b.label));
      if (entry.description === null && s.description.value && !isTainted(b.file, s.description.field)) {
        entry.description = summarizePrompt(s.description.value, 160);
      }
      skillMap.set(key, entry);
    }
  }
  const skills = [...skillMap.values()].sort((a, b) => compare(a.name, b.name));

  const sortedDirectives = directives.kept.map(({ text, observed, sources }) => ({ text, observed, sources })).sort(byText);
  const sortedFacts = facts.kept.sort((a, b) => compare(a.agent, b.agent) || byText(a, b));
  const sortedJournal = journal.kept
    .map(({ agent, date, text, sources }) => ({ agent, date, text, sources }))
    .sort((a, b) => compare(a.agent, b.agent) || compare(a.date ?? "", b.date ?? "") || byText(a, b));

  return {
    directives: sortedDirectives,
    facts: sortedFacts,
    journal: sortedJournal,
    routines,
    skills,
    redactions,
    counts: {
      files: exports.length,
      bots: new Set(bots.map((b) => slug(b.label))).size,
      input: {
        memories: bots.reduce((n, b) => n + b.memories.length, 0),
        userFacts: bots.reduce((n, b) => n + b.userFacts.length, 0),
        routines: routines.length,
        skillEntries,
      },
      directives: sortedDirectives.length,
      facts: sortedFacts.length,
      journal: sortedJournal.length,
      routines: routines.length,
      uniqueSkills: skills.length,
      duplicatesMerged: directives.merged + facts.merged + journal.merged,
      droppedForSecrets: entries.filter((e) => e.text && isTainted(e.source.file, e.source.field)).length,
      redactedFields: redactions.length,
    },
  };
}
