import { MethodError } from "../protocol/errors.js";
import { redactStoredText } from "../tools/redact.js";
import { HOME_CHARS } from "./home.js";
import type { IngestModel } from "./ingest.js";
import { joinFrontMatter, splitFrontMatter, type NoteMeta } from "./note.js";
import { inFolder, inPrivateFolder } from "./rules.js";
import type { StepResult, TidyRun, TidyStep, WorkNote } from "./tidy.js";
import { jobOwns, type Proposal, type TidyWriter } from "./tidy-writer.js";
import { HOME_NOTE, INDEX_NOTE, type Vault } from "./vault.js";

const INTEGRATE_NOTES = 40;
const NOTE_CHARS = 4_000;
const INDEX_CHARS = 8_000;
const RELATED_PER_NOTE = 5;
const RELATED_MAX = 40;
const UNUSED_MS = 180 * 24 * 60 * 60 * 1000;
const NAME_MAX = 60;
const LINE_MAX = 200;
const UNSAFE_NAME = /[\\/:*?"<>|#^[\]]+/gu;
const LIST_LINE = /^- \[\[([^\]|]+)(?:\|[^\]]*)?\]\](?::\s*(.*))?$/u;

interface Category {
  readonly name: string;
  readonly description: string;
  readonly notes: readonly { readonly path: string; readonly line: string }[];
}

interface Plan {
  readonly categories: readonly Category[];
  readonly home: string | null;
  readonly links: readonly { readonly from: string; readonly to: string; readonly reason: string }[];
  readonly duplicates: readonly { readonly notes: readonly [string, string]; readonly reason: string }[];
}

const INTEGRATE_SYSTEM = [
  "You keep a person's notes vault tidy. You get the notes that changed since the last run, each as a diff or as its text, the current Home.md and Index.md, and the titles of related notes.",
  "Assign each changed note to one category. Reuse a category from Index.md when one fits. Give each category a one-line description and each note a one-line summary.",
  `Write Home.md only when it should change: what the vault is about, the active projects, and where to look first, at most ${String(HOME_CHARS)} characters. Otherwise give null.`,
  "Propose a link only between two notes that clearly belong together and do not link yet. Name a duplicate pair only when two notes say the same thing.",
  "Use only paths from the input. Never copy secrets or another person's data. Write in your own words.",
  'Answer with JSON only: {"categories":[{"name":"...","description":"...","notes":[{"path":"...","line":"..."}]}],"home":null,"links":[{"from":"...","to":"...","reason":"..."}],"duplicates":[{"notes":["...","..."],"reason":"..."}]}',
].join("\n");

export function integrateStep(model: () => IngestModel | null): TidyStep {
  return {
    name: "integrate",
    run: async (run) => {
      const ask = model();
      if (ask === null) return { tidied: [], inputTokens: 0, outputTokens: 0 };
      return integrate(run, ask);
    },
  };
}

async function integrate({ vault, work, writer, now }: TidyRun, ask: IngestModel): Promise<StepResult> {
  const batch = work.notes.slice(0, INTEGRATE_NOTES);
  const changed = batch.filter((note) => !isLayout(vault, note.path) && vault.index.get(note.path) !== undefined);
  if (changed.length === 0) return { tidied: batch, inputTokens: 0, outputTokens: 0 };
  const related = relatedNotes(vault, changed, now);
  const prompt = JSON.stringify({
    home: redactStoredText(await bodyOf(vault, HOME_NOTE)),
    index: redactStoredText(await bodyOf(vault, INDEX_NOTE)),
    changed: await Promise.all(changed.map((note) => changedInput(vault, note))),
    related: related.map((note) => ({ path: note.path, title: note.title })),
  });
  const answer = await ask(INTEGRATE_SYSTEM, prompt, null);
  const plan = parsePlan(answer.text, new Set([...changed.map((note) => note.path), ...related.map((note) => note.path)]));
  if (plan === null) throw new Error("the model did not answer with the JSON asked for");
  await applyPlan(vault, writer, plan);
  return { tidied: batch, inputTokens: answer.inputTokens, outputTokens: answer.outputTokens };
}

async function changedInput(vault: Vault, work: WorkNote): Promise<Record<string, string>> {
  const note = vault.index.get(work.path);
  const title = note?.title ?? work.path;
  if (note === undefined || work.localOnly) return { path: work.path, title };
  const tidied = vault.fts.tidiedVersion(work.path);
  const diff = tidied === null ? null : await vault.diffSince(work.path, tidied);
  if (diff !== null) return { path: work.path, title, diff: redactStoredText(clip(diff, NOTE_CHARS)) };
  const full = await vault.fullNote(work.path);
  if (full === null) return { path: work.path, title };
  return { path: work.path, title, text: redactStoredText(clip(full.text, NOTE_CHARS)) };
}

function relatedNotes(vault: Vault, changed: readonly WorkNote[], now: Date): NoteMeta[] {
  const skip = new Set(changed.map((note) => note.path));
  const found = new Map<string, NoteMeta>();
  for (const work of changed) {
    const title = vault.index.get(work.path)?.title;
    if (title === undefined) continue;
    for (const hit of vault.search(title, RELATED_PER_NOTE + 1)) {
      const note = vault.index.get(hit.path);
      if (note === undefined || skip.has(note.path) || found.has(note.path) || hidden(vault, note.path)) continue;
      const used = Math.max(Date.parse(vault.fts.lastUsed(note.path) ?? "") || 0, Date.parse(note.updated) || 0);
      if (now.getTime() - used > UNUSED_MS && vault.index.backlinks(note.path).length === 0) continue;
      found.set(note.path, note);
      if (found.size >= RELATED_MAX) return [...found.values()];
    }
  }
  return [...found.values()];
}

function hidden(vault: Vault, path: string): boolean {
  return inPrivateFolder(vault.rules, path) || inFolder(vault.rules.folders.review, path) || isLayout(vault, path);
}

function isLayout(vault: Vault, path: string): boolean {
  return path === HOME_NOTE || path === INDEX_NOTE || inFolder(vault.rules.folders.categories, path);
}

export function parsePlan(answer: string, known: ReadonlySet<string>): Plan | null {
  const start = answer.indexOf("{");
  const end = answer.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(answer.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!isRecord(raw)) return null;
  const { categories, home, links, duplicates } = raw;
  if (!Array.isArray(categories) || !(home === null || home === undefined || typeof home === "string")) return null;
  if (!(links === undefined || Array.isArray(links)) || !(duplicates === undefined || Array.isArray(duplicates))) return null;
  return {
    categories: categories.flatMap((item) => categoryOf(item, known)),
    home: typeof home === "string" && home.trim().length > 0 ? home.trim().slice(0, HOME_CHARS) : null,
    links: (links ?? []).flatMap((item: unknown) => {
      if (!isRecord(item) || typeof item["from"] !== "string" || typeof item["to"] !== "string") return [];
      const { from, to } = item;
      return known.has(from) && known.has(to) && from !== to ? [{ from, to, reason: lineOf(item["reason"]) }] : [];
    }),
    duplicates: (duplicates ?? []).flatMap((item: unknown) => {
      if (!isRecord(item) || !Array.isArray(item["notes"]) || item["notes"].length !== 2) return [];
      const [left, right] = item["notes"] as unknown[];
      if (typeof left !== "string" || typeof right !== "string" || left === right || !known.has(left) || !known.has(right)) return [];
      return [{ notes: [left, right] as const, reason: lineOf(item["reason"]) }];
    }),
  };
}

function categoryOf(item: unknown, known: ReadonlySet<string>): Category[] {
  if (!isRecord(item) || typeof item["name"] !== "string" || !Array.isArray(item["notes"])) return [];
  const name = item["name"].replace(UNSAFE_NAME, " ").replace(/\s+/gu, " ").trim().replace(/^\.+/u, "").slice(0, NAME_MAX).trim();
  if (name.length === 0) return [];
  const notes = (item["notes"] as unknown[]).flatMap((note) =>
    isRecord(note) && typeof note["path"] === "string" && known.has(note["path"]) ? [{ path: note["path"], line: lineOf(note["line"]) }] : [],
  );
  return notes.length === 0 ? [] : [{ name, description: lineOf(item["description"]), notes }];
}

async function applyPlan(vault: Vault, writer: TidyWriter, plan: Plan): Promise<void> {
  const folder = vault.rules.folders.categories;
  for (const category of plan.categories) {
    const path = `${folder}/${category.name}.md`;
    const lines = listOf(await bodyOf(vault, path));
    for (const note of category.notes) lines.set(linkName(note.path), note.line);
    await change(vault, writer, path, jobNote(`${category.description}\n\n${render(lines)}`), `Category ${category.name}`);
  }
  if (plan.categories.length > 0) {
    const index = listOf(await bodyOf(vault, INDEX_NOTE));
    for (const category of plan.categories) index.set(`${folder}/${category.name}`, category.description);
    await change(vault, writer, INDEX_NOTE, jobNote(`Categories of this vault. Classify keeps this note.\n\n${capped(render(index), INDEX_CHARS)}`), "Index");
  }
  if (plan.home !== null) await change(vault, writer, HOME_NOTE, jobNote(plan.home), "Home");
  for (const link of plan.links) {
    const from = vault.index.get(link.from);
    if (from === undefined || from.links.some((one) => vault.index.resolve(one.target, from.path) === link.to)) continue;
    const full = await vault.fullNote(link.from);
    if (full === null) continue;
    await change(vault, writer, from.path, `${full.text.trimEnd()}\n\n[[${linkName(link.to)}]]\n`, `Link ${from.title}`, {
      kind: "link",
      body: `Add a link from [[${linkName(from.path)}]] to [[${linkName(link.to)}]].${link.reason.length === 0 ? "" : `\n\n${link.reason}`}`,
    });
  }
  for (const pair of plan.duplicates) {
    await writer.propose({
      kind: "merge",
      targets: [...pair.notes],
      title: `Merge ${titleOf(pair.notes[0])} and ${titleOf(pair.notes[1])}`,
      body: `[[${linkName(pair.notes[0])}]] and [[${linkName(pair.notes[1])}]] look like the same note. Merge them into one.${pair.reason.length === 0 ? "" : `\n\n${pair.reason}`}`,
    });
  }
}

async function change(
  vault: Vault,
  writer: TidyWriter,
  path: string,
  text: string,
  title: string,
  proposal: { readonly kind: Proposal["kind"]; readonly body: string } = { kind: "edit", body: `Classify would write this note as:\n\n${fenced(text)}` },
): Promise<void> {
  const current = vault.index.get(path);
  if (current !== undefined && (await vault.fullNote(path))?.text === text) return;
  if (current === undefined || jobOwns(vault, current)) {
    try {
      await writer.write(path, text, current === undefined ? { kind: "new" } : { kind: "version", version: current.version });
      return;
    } catch (error) {
      if (!(error instanceof MethodError && error.code === "conflict")) throw error;
    }
  }
  await writer.propose({ kind: proposal.kind, targets: [path], title, body: proposal.body });
}

function listOf(body: string): Map<string, string> {
  const lines = new Map<string, string>();
  for (const line of body.split("\n")) {
    const match = LIST_LINE.exec(line.trim());
    if (match?.[1] !== undefined) lines.set(match[1], match[2]?.trim() ?? "");
  }
  return lines;
}

function render(lines: ReadonlyMap<string, string>): string {
  return [...lines]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([target, line]) => `- [[${target}]]${line.length === 0 ? "" : `: ${line}`}`)
    .join("\n");
}

function capped(list: string, max: number): string {
  if (list.length <= max) return list;
  const cut = list.slice(0, max);
  return cut.slice(0, Math.max(0, cut.lastIndexOf("\n")));
}

function jobNote(body: string): string {
  return joinFrontMatter({ maru: "tidy" }, `${body.trim()}\n`);
}

async function bodyOf(vault: Vault, path: string): Promise<string> {
  const note = await vault.fullNote(path);
  return note === null ? "" : splitFrontMatter(note.text).body.trim();
}

function fenced(text: string): string {
  const fence = text.includes("```") ? "~~~~" : "```";
  return `${fence}markdown\n${text.trimEnd()}\n${fence}`;
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n…`;
}

function lineOf(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/gu, " ").trim().slice(0, LINE_MAX) : "";
}

function linkName(path: string): string {
  return path.replace(/\.md$/iu, "");
}

function titleOf(path: string): string {
  return linkName(path.split("/").at(-1) ?? path);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
