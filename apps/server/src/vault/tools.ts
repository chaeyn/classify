import { isPlainObject, type VaultTool } from "@chaeyn/classify-protocol";
import { MethodError } from "../protocol/errors.js";
import { formatDate, parseDay } from "./moment.js";
import { NoteIndex } from "./note-index.js";
import { joinFrontMatter, splitFrontMatter, titleOf, type Note, type NoteMeta } from "./note.js";
import { applyTemplate, readObsidianSettings } from "./obsidian.js";
import { hiddenFrom, ownerRefusal } from "./rules.js";
import { countOf, folderPath, notePath, type Vault } from "./vault.js";

type Args = Readonly<Record<string, unknown>>;

export interface VaultCallContext {
  readonly author: string;
  readonly bot: string | null;
  readonly canWrite: boolean;
  readonly now: () => Date;
  readonly refusal: () => string | null;
}

const READ_ONLY = "This token can only search, read, and list.";
const INBOX = "Inbox.md";

export async function callVaultTool(vault: Vault, tool: VaultTool, args: Args, context: VaultCallContext): Promise<unknown> {
  switch (tool) {
    case "search_documents":
      return search(vault, args, context);
    case "read_document":
      return readTool(vault, args, context);
    case "list_documents":
      return list(vault, args, context);
    case "write_document":
      refuseWrite(context);
      return write(vault, args, context);
    case "edit_document":
      refuseWrite(context);
      return edit(vault, args, context);
    case "add_to_inbox":
      refuseWrite(context);
      return inbox(vault, args, context);
    case "daily_note":
      return daily(vault, args, context);
    case "move_document":
      refuseWrite(context);
      return move(vault, args, context);
    case "delete_document":
      refuseWrite(context);
      return remove(vault, args, context);
  }
}

async function search(vault: Vault, args: Args, context: VaultCallContext): Promise<unknown> {
  const query = requiredString(args, "query");
  if (query.trim().length === 0) throw new MethodError("invalid_params", "the query is empty");
  const limit = boundedInt(args, "limit", 1, 20, 20);
  const folder = optionalString(args, "folder");
  const hits = await vault.find(query, limit, folder === undefined ? undefined : folderPath(folder), visible(vault, context), context.bot);
  return { documents: hits.map((hit) => ({ id: hit.path, path: hit.path, title: hit.title, snippet: hit.snippet, updated: hit.updated })) };
}

async function readTool(vault: Vault, args: Args, context: VaultCallContext): Promise<unknown> {
  const path = pathArg(args);
  const note = await readVisible(vault, path, context);
  if (note === null) {
    const resolved = visible(vault, context).resolve(path.slice(0, -3));
    const found = resolved === null ? null : await vault.read(resolved);
    if (found === null) throw new MethodError("not_found", `no note ${path}`);
    countUse(vault, found, context);
    return view(vault, found, context);
  }
  countUse(vault, note, context);
  return view(vault, note, context);
}

function countUse(vault: Vault, note: Note, context: VaultCallContext): void {
  if (context.bot !== null) vault.recordUse(note.path, context.now().toISOString());
}

function list(vault: Vault, args: Args, context: VaultCallContext): unknown {
  const index = visible(vault, context);
  const limit = boundedInt(args, "limit", 1, 10_000, 100);
  const cursor = boundedInt(args, "cursor", 0, Number.MAX_SAFE_INTEGER, 0);
  const tag = optionalString(args, "tag");
  const tasks = optionalString(args, "tasks");
  if (tasks !== undefined) {
    if (tasks !== "open" && tasks !== "done" && tasks !== "all") throw new MethodError("invalid_params", "tasks must be open, done, or all");
    const rows = index.all().flatMap((note) =>
      note.tasks
        .filter((task) => tasks === "all" || (tasks === "done") === task.done)
        .map((task) => ({ path: note.path, line: task.line, text: task.text, done: task.done })),
    );
    return page("tasks", rows, cursor, limit);
  }
  if (tag !== undefined) {
    const wanted = tag.replace(/^#/u, "").toLowerCase();
    const rows = index
      .all()
      .filter((note) => note.tags.some((have) => have.toLowerCase() === wanted || have.toLowerCase().startsWith(`${wanted}/`)))
      .map((note) => summary(note));
    return page("documents", rows, cursor, limit);
  }
  const raw = optionalString(args, "path") ?? optionalString(args, "parent") ?? "";
  const folder = folderPath(raw);
  const prefix = folder.length === 0 ? "" : `${folder}/`;
  const folders = new Set<string>();
  const notes: NoteMeta[] = [];
  for (const note of index.all()) {
    if (!note.path.startsWith(prefix)) continue;
    const rest = note.path.slice(prefix.length);
    const slash = rest.indexOf("/");
    if (slash < 0) notes.push(note);
    else folders.add(`${prefix}${rest.slice(0, slash)}`);
  }
  const rows = [
    ...[...folders].sort().map((path) => ({ kind: "folder" as const, path, title: path.split("/").at(-1) ?? path })),
    ...notes.map((note) => ({ kind: "note" as const, ...summary(note) })),
  ];
  return page("children", rows, cursor, limit);
}

async function write(vault: Vault, args: Args, context: VaultCallContext): Promise<unknown> {
  const path = targetPath(args);
  refuseOwned(vault, path, context);
  const body = optionalString(args, "body");
  const props = propsOf(args["props"]);
  const version = optionalString(args, "version");
  const template = optionalString(args, "template");
  const current = await vault.read(path);
  if (current === null) {
    const text = template === undefined ? joinFrontMatter(props ?? {}, body ?? "") : await fromTemplate(vault, template, path, props, body, context);
    const note = await vault.write(path, text, { kind: "new" }, context.author, `write ${path}`);
    return view(vault, note, context);
  }
  if (template !== undefined) throw new MethodError("invalid_params", `a template applies only to a new note, and ${path} exists`);
  if (version === undefined) throw new MethodError("conflict", `the note ${path} exists; read the note first and pass its version`);
  const parts = splitFrontMatter(current.text);
  const nextProps = props === undefined ? parts.props : { ...parts.props, ...props };
  const nextBody = body ?? parts.body;
  const text = props === undefined && parts.raw !== null ? `${current.text.slice(0, current.text.length - parts.body.length)}${nextBody}` : joinFrontMatter(nextProps, nextBody);
  const note = await vault.write(path, text, { kind: "version", version }, context.author, `write ${path}`);
  return view(vault, note, context);
}

async function edit(vault: Vault, args: Args, context: VaultCallContext): Promise<unknown> {
  const path = pathArg(args);
  refuseOwned(vault, path, context);
  const oldText = requiredString(args, "old_text");
  const newText = requiredString(args, "new_text");
  if (oldText.length === 0) throw new MethodError("invalid_params", "old_text is empty");
  const version = optionalString(args, "version");
  const current = await vault.read(path);
  if (current === null) throw new MethodError("not_found", `no note ${path}`);
  if (version !== undefined && version !== current.version) {
    throw new MethodError("conflict", `the note ${path} changed since you read it; read it again`);
  }
  const count = occurrences(current.text, oldText);
  if (count === 0) throw new MethodError("invalid_params", "old_text does not occur");
  if (count > 1) throw new MethodError("invalid_params", "old_text occurs more than once");
  const text = current.text.replace(oldText, () => newText);
  const note = await vault.write(path, text, { kind: "version", version: current.version }, context.author, `edit ${path}`);
  return view(vault, note, context);
}

async function inbox(vault: Vault, args: Args, context: VaultCallContext): Promise<unknown> {
  const text = requiredString(args, "text");
  const title = optionalString(args, "title");
  const lines = [`## ${context.now().toISOString().slice(0, 10)}`];
  if (title !== undefined && title.length > 0) lines.push("", `### ${title}`);
  lines.push("", text);
  const entry = lines.join("\n");
  const current = await vault.read(INBOX);
  if (current === null) {
    const note = await vault.write(INBOX, `${entry}\n`, { kind: "new" }, context.author, `inbox ${INBOX}`);
    return view(vault, note, context);
  }
  const next = current.text.trim().length === 0 ? `${entry}\n` : `${current.text.replace(/\s*$/u, "")}\n\n${entry}\n`;
  const note = await vault.write(INBOX, next, { kind: "version", version: current.version }, context.author, `inbox ${INBOX}`);
  return view(vault, note, context);
}

async function daily(vault: Vault, args: Args, context: VaultCallContext): Promise<unknown> {
  const settings = await readObsidianSettings(vault.root);
  const date = dayArg(args, context.now());
  const name = formatDate(date, settings.daily.format);
  const folder = folderPath(settings.daily.folder);
  const path = notePath(folder.length === 0 ? name : `${folder}/${name}`);
  refuseHidden(vault, path, context);
  const text = optionalString(args, "text");
  const current = await vault.read(path);
  if (current !== null && text === undefined) return view(vault, current, context);
  refuseWrite(context);
  refuseOwned(vault, path, context);
  if (current === null) {
    const template = settings.daily.template.length === 0 ? null : await readVisible(vault, notePath(settings.daily.template), context);
    const filled = applyTemplate(template?.text ?? "", { title: titleOf(path), date, dateFormat: settings.daily.format, timeFormat: settings.templates.timeFormat });
    const note = await vault.write(path, text === undefined ? filled : appended(filled, text), { kind: "new" }, context.author, `daily ${path}`);
    return view(vault, note, context);
  }
  const note = await vault.write(path, appended(current.text, text ?? ""), { kind: "version", version: current.version }, context.author, `daily ${path}`);
  return view(vault, note, context);
}

async function fromTemplate(
  vault: Vault,
  name: string,
  path: string,
  props: Record<string, unknown> | undefined,
  body: string | undefined,
  context: VaultCallContext,
): Promise<string> {
  const settings = await readObsidianSettings(vault.root);
  const folder = folderPath(settings.templates.folder);
  const paths = [...(folder.length === 0 ? [] : [notePath(`${folder}/${name}`)]), notePath(name)];
  let template: Note | null = null;
  for (const candidate of paths) {
    template = await readVisible(vault, candidate, context);
    if (template !== null) break;
  }
  if (template === null) throw new MethodError("not_found", `no template ${name}`);
  const filled = applyTemplate(template.text, {
    title: titleOf(path),
    date: context.now(),
    dateFormat: settings.templates.dateFormat,
    timeFormat: settings.templates.timeFormat,
  });
  if (props === undefined && body === undefined) return filled;
  const parts = splitFrontMatter(filled);
  const nextBody = body === undefined ? parts.body : appended(parts.body, body);
  if (props === undefined && parts.raw !== null) return `${filled.slice(0, filled.length - parts.body.length)}${nextBody}`;
  return joinFrontMatter({ ...parts.props, ...props }, nextBody);
}

export async function moveApprovalNote(vault: Vault, args: Args): Promise<string> {
  const from = pathArg(args);
  const to = notePath(requiredString(args, "to"));
  const plan = await vault.previewMove(from, to);
  const others = plan.changes.filter((change) => change.path !== to).length;
  return others === 0 ? "No other note links to it." : `Updates links in ${countOf(others)}.`;
}

async function move(vault: Vault, args: Args, context: VaultCallContext): Promise<unknown> {
  const from = pathArg(args);
  const to = notePath(requiredString(args, "to"));
  if (from === to) throw new MethodError("invalid_params", "the note is already there");
  refuseOwned(vault, from, context);
  refuseOwned(vault, to, context);
  const { note, plan } = await vault.move(from, to, context.author);
  const shown = (path: string): boolean => !hiddenFrom(vault.rules, path, context.bot);
  return {
    ...view(vault, note, context),
    updatedLinks: plan.changes.filter((change) => shown(change.path)).map((change) => ({ path: change.path, links: change.links })),
    ambiguousLinks: plan.ambiguous.filter((link) => shown(link.path)),
  };
}

async function remove(vault: Vault, args: Args, context: VaultCallContext): Promise<unknown> {
  const path = pathArg(args);
  refuseOwned(vault, path, context);
  const trashed = await vault.trash(path, optionalString(args, "version"), context.author);
  return { path, trashedTo: trashed };
}

function appended(existing: string, text: string): string {
  const head = existing.replace(/\s*$/u, "");
  return head.length === 0 ? `${text}\n` : `${head}\n${text}\n`;
}

function dayArg(args: Args, now: Date): Date {
  const raw = optionalString(args, "date");
  if (raw === undefined) return now;
  const day = parseDay(raw);
  if (day === null) throw new MethodError("invalid_params", "date must be YYYY-MM-DD");
  day.setHours(now.getHours(), now.getMinutes(), now.getSeconds());
  return day;
}

function view(vault: Vault, note: Note, context: VaultCallContext): Record<string, unknown> {
  const index = visible(vault, context);
  return {
    id: note.path,
    path: note.path,
    title: note.title,
    version: note.version,
    updated: note.updated,
    props: note.props,
    body: note.body,
    tags: note.tags,
    tasks: note.tasks,
    links: note.links.map((link) => ({ target: link.target, embed: link.embed, path: index.resolve(link.target, note.path) })),
    backlinks: index.backlinks(note.path),
  };
}

function summary(note: NoteMeta): { readonly id: string; readonly path: string; readonly title: string; readonly updated: string } {
  return { id: note.path, path: note.path, title: note.title, updated: note.updated };
}

function page(kind: string, rows: readonly unknown[], cursor: number, limit: number): unknown {
  const items = rows.slice(cursor, cursor + limit);
  const next = cursor + items.length < rows.length ? String(cursor + items.length) : null;
  return { kind, items, nextCursor: next };
}

function refuseWrite(context: VaultCallContext): void {
  if (!context.canWrite) throw new MethodError("forbidden", READ_ONLY);
  const refusal = context.refusal();
  if (refusal !== null) throw new MethodError("unavailable", refusal);
}

function visible(vault: Vault, context: VaultCallContext): NoteIndex {
  const { rules } = vault;
  if (context.bot === null || rules.private.every((rule) => rule.botId === context.bot)) return vault.index;
  const index = new NoteIndex();
  for (const note of vault.index.all()) if (!hiddenFrom(rules, note.path, context.bot)) index.set(note);
  return index;
}

function readVisible(vault: Vault, path: string, context: VaultCallContext): Promise<Note | null> {
  return hiddenFrom(vault.rules, path, context.bot) ? Promise.resolve(null) : vault.read(path);
}

function refuseHidden(vault: Vault, path: string, context: VaultCallContext): void {
  if (hiddenFrom(vault.rules, path, context.bot)) throw new MethodError("not_found", `no note ${path}`);
}

function refuseOwned(vault: Vault, path: string, context: VaultCallContext): void {
  refuseHidden(vault, path, context);
  const refusal = ownerRefusal(vault.rules, path, context.bot);
  if (refusal !== null) throw new MethodError("forbidden", refusal);
}

function pathArg(args: Args): string {
  const raw = optionalString(args, "path") ?? optionalString(args, "id");
  if (raw === undefined) throw new MethodError("invalid_params", "path is required");
  return notePath(raw);
}

function targetPath(args: Args): string {
  const raw = optionalString(args, "path") ?? optionalString(args, "id");
  if (raw !== undefined) return notePath(raw);
  const title = optionalString(args, "title");
  if (title === undefined || title.trim().length === 0) throw new MethodError("invalid_params", "path or title is required");
  const parent = folderPath(optionalString(args, "parent") ?? "");
  return notePath(parent.length === 0 ? title : `${parent}/${title}`);
}

function propsOf(value: unknown): Record<string, unknown> | undefined {
  if (value === undefined) return undefined;
  if (!isPlainObject(value)) throw new MethodError("invalid_params", "props must be an object");
  return value;
}

function occurrences(haystack: string, needle: string): number {
  let count = 0;
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(needle, from);
    if (at < 0) return count;
    count += 1;
    from = at + needle.length;
  }
}

function optionalString(args: Args, name: string): string | undefined {
  const value = args[name];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new MethodError("invalid_params", `${name} must be a string`);
  return value;
}

function requiredString(args: Args, name: string): string {
  const value = optionalString(args, name);
  if (value === undefined) throw new MethodError("invalid_params", `${name} is required`);
  return value;
}

function boundedInt(args: Args, name: string, min: number, max: number, fallback: number): number {
  const value = args[name];
  if (value === undefined) return fallback;
  const number = typeof value === "string" && /^\d+$/u.test(value) ? Number(value) : value;
  if (typeof number !== "number" || !Number.isInteger(number) || number < min || number > max) {
    throw new MethodError("invalid_params", `${name} must be an integer from ${String(min)} to ${String(max)}`);
  }
  return number;
}
