import { joinFrontMatter, type NoteMeta } from "./note.js";
import { inFolder, inPrivateFolder } from "./rules.js";
import { jobOwns, type TidyWriter } from "./tidy-writer.js";
import { HOME_NOTE, INDEX_NOTE, type Vault } from "./vault.js";

const STALE_TASKS_NOTE = "Stale tasks.md";

const DAY_MS = 24 * 60 * 60 * 1000;
const EMPTY_AFTER_MS = DAY_MS;
const STALE_AFTER_MS = 30 * DAY_MS;
const LAYOUT: ReadonlySet<string> = new Set([HOME_NOTE, INDEX_NOTE]);
const ATTACHMENT = /\.(?!md$)[a-z0-9]{1,8}$/iu;

interface LintCounts {
  readonly seen: number;
}

export async function lintVault(vault: Vault, writer: TidyWriter, now: Date): Promise<LintCounts> {
  const review = vault.rules.folders.review;
  const notes = vault.index.all().filter((note) => !inPrivateFolder(vault.rules, note.path) && !inFolder(review, note.path));
  const stale: { readonly path: string; readonly date: string }[] = [];
  for (const note of notes) {
    const broken = brokenLinks(vault, note);
    if (broken.length > 0 && !(await fixedInJobNote(vault, writer, note, broken))) {
      await writer.propose({
        kind: "broken-link",
        targets: [note.path],
        title: `Broken links in ${note.title}`,
        body: `[[${linkName(note.path)}]] links to notes that do not exist:\n\n${broken.map((target) => `- \`${target}\``).join("\n")}\n\nCreate the notes, fix the links, or remove them.`,
      });
    }
    if (!LAYOUT.has(note.path) && now.getTime() - Date.parse(note.updated) > EMPTY_AFTER_MS) {
      const full = await vault.fullNote(note.path);
      if (full !== null && full.body.trim().length === 0) {
        await writer.propose({
          kind: "empty",
          targets: [note.path],
          title: `Empty note ${note.title}`,
          body: `[[${linkName(note.path)}]] has no text. Write it or delete it.`,
        });
      }
    }
    const date = dateOf(note.props["date"]);
    if (note.props["status"] === "open" && date !== null && now.getTime() - Date.parse(date) > STALE_AFTER_MS) stale.push({ path: note.path, date });
  }
  await writeStaleTasks(vault, writer, stale);
  return { seen: notes.length };
}

function brokenLinks(vault: Vault, note: NoteMeta): string[] {
  const broken = new Set<string>();
  for (const link of note.links) {
    const target = link.target.trim();
    if (target.length === 0 || ATTACHMENT.test(target)) continue;
    if (vault.index.resolve(target, note.path) === null) broken.add(target);
  }
  return [...broken];
}

async function fixedInJobNote(vault: Vault, writer: TidyWriter, note: NoteMeta, broken: readonly string[]): Promise<boolean> {
  if (!jobOwns(vault, note)) return false;
  const full = await vault.fullNote(note.path);
  if (full === null) return false;
  let text = full.text;
  for (const target of broken) {
    const match = looseMatch(vault, target);
    if (match === null || !text.includes(`[[${target}`)) return false;
    text = text.split(`[[${target}`).join(`[[${linkName(match)}`);
  }
  await writer.write(note.path, text, { kind: "version", version: note.version });
  return true;
}

function looseMatch(vault: Vault, target: string): string | null {
  const want = loose(target.split("/").at(-1) ?? target);
  const found = vault.index.all().filter((note) => [note.title, ...note.aliases].some((name) => loose(name) === want));
  return found.length === 1 && found[0] !== undefined && !inPrivateFolder(vault.rules, found[0].path) ? found[0].path : null;
}

function loose(name: string): string {
  return name
    .replace(/\.md$/iu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

async function writeStaleTasks(vault: Vault, writer: TidyWriter, stale: readonly { readonly path: string; readonly date: string }[]): Promise<void> {
  const path = `${vault.rules.folders.review}/${STALE_TASKS_NOTE}`;
  const current = vault.index.get(path);
  if (current === undefined && stale.length === 0) return;
  if (current !== undefined && !jobOwns(vault, current)) return;
  const lines = stale.length === 0 ? ["No open task is more than 30 days old."] : stale.map((task) => `- [[${linkName(task.path)}]] (${task.date})`);
  const text = joinFrontMatter({ maru: "tidy" }, `Open tasks dated more than 30 days ago. Classify rewrites this note each day.\n\n${lines.join("\n")}\n`);
  if (current !== undefined && (await vault.fullNote(path))?.text === text) return;
  await writer.write(path, text, current === undefined ? { kind: "new" } : { kind: "version", version: current.version });
}

function dateOf(value: unknown): string | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}/u.test(value)) return null;
  return Number.isNaN(Date.parse(value)) ? null : value.slice(0, 10);
}

function linkName(path: string): string {
  return path.replace(/\.md$/iu, "");
}
