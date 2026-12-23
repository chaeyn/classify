import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { isPlainObject } from "@chaeyn/classify-protocol";
import { yaml } from "../lazy/yaml.js";

interface NoteLink {
  readonly target: string;
  readonly embed: boolean;
}

interface NoteTask {
  readonly line: number;
  readonly text: string;
  readonly done: boolean;
}

export interface NoteMeta {
  readonly path: string;
  readonly title: string;
  readonly version: string;
  readonly updated: string;
  readonly props: Readonly<Record<string, unknown>>;
  readonly tags: readonly string[];
  readonly aliases: readonly string[];
  readonly links: readonly NoteLink[];
  readonly tasks: readonly NoteTask[];
}

export interface Note extends NoteMeta {
  readonly text: string;
  readonly body: string;
}

interface PackedMeta {
  readonly tags: string;
  readonly aliases: string;
  readonly links: string;
  readonly tasks: string;
}

export class IndexedNoteMeta implements NoteMeta {
  readonly path: string;
  readonly version: string;
  readonly updated: string;
  readonly #props: string;
  readonly #packed: PackedMeta;

  private constructor(path: string, version: string, updated: string, props: string, packed: PackedMeta) {
    this.path = path;
    this.version = version;
    this.updated = updated;
    this.#props = props;
    this.#packed = packed;
  }

  static from(note: NoteMeta): IndexedNoteMeta {
    return new IndexedNoteMeta(note.path, note.version, note.updated, JSON.stringify(note.props), {
      tags: JSON.stringify(note.tags),
      aliases: JSON.stringify(note.aliases),
      links: JSON.stringify(note.links.map((link) => [link.target, link.embed])),
      tasks: JSON.stringify(note.tasks.map((task) => [task.line, task.text, task.done])),
    });
  }

  withPath(path: string): IndexedNoteMeta {
    return new IndexedNoteMeta(path, this.version, this.updated, this.#props, this.#packed);
  }

  get title(): string {
    return titleOf(this.path);
  }

  get props(): Readonly<Record<string, unknown>> {
    return JSON.parse(this.#props) as Readonly<Record<string, unknown>>;
  }

  get tags(): readonly string[] {
    return JSON.parse(this.#packed.tags) as string[];
  }

  get aliases(): readonly string[] {
    return JSON.parse(this.#packed.aliases) as string[];
  }

  get links(): readonly NoteLink[] {
    return (JSON.parse(this.#packed.links) as [string, boolean][]).map(([target, embed]) => ({ target, embed }));
  }

  get tasks(): readonly NoteTask[] {
    return (JSON.parse(this.#packed.tasks) as [number, string, boolean][]).map(([line, text, done]) => ({ line, text, done }));
  }
}

export function noteMeta(note: Note): NoteMeta {
  return IndexedNoteMeta.from(note);
}

const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u;
const WIKI_LINK = /(!?)\[\[([^\]|#^\n]*)(?:[#^][^\]|\n]*)?(?:\|[^\]\n]*)?\]\]/gu;
const MARKDOWN_LINK = /(!?)\[[^\]\n]*\]\(<?([^)\s>]+?\.md)(?:#[^)\s>]*)?>?(?:\s+"[^"]*")?\)/giu;
const INLINE_TAG = /(?:^|[\s(])#([\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/gu;
const TASK = /^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\]\s+(.*)$/u;
const FENCE = /^\s*(```|~~~)/u;

export function versionOf(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex").slice(0, 16);
}

export function titleOf(path: string): string {
  const name = path.split("/").at(-1) ?? path;
  return name.endsWith(".md") ? name.slice(0, -3) : name;
}

export function splitFrontMatter(text: string): { readonly props: Record<string, unknown>; readonly body: string; readonly raw: string | null } {
  const match = FRONT_MATTER.exec(text);
  if (match === null) return { props: {}, body: text, raw: null };
  const raw = match[1] ?? "";
  let props: Record<string, unknown> = {};
  try {
    const parsed: unknown = yaml().parse(raw);
    if (isPlainObject(parsed)) props = parsed;
  } catch {
    props = {};
  }
  return { props, body: text.slice(match[0].length), raw };
}

export function joinFrontMatter(props: Readonly<Record<string, unknown>>, body: string): string {
  if (Object.keys(props).length === 0) return body;
  return `---\n${yaml().stringify(props).replace(/\n$/u, "")}\n---\n${body}`;
}

function detached(value: string): string {
  return Buffer.from(value, "utf8").toString("utf8");
}

function detachedValue(value: unknown): unknown {
  if (typeof value === "string") return detached(value);
  if (Array.isArray(value)) return value.map(detachedValue);
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) out[detached(key)] = detachedValue(item);
    return out;
  }
  return value;
}

export function parseNote(path: string, text: string, updated: string): Note {
  const parsed = splitFrontMatter(text);
  const body = parsed.body;
  const props = detachedValue(parsed.props) as Readonly<Record<string, unknown>>;
  const prose = withoutCode(body);
  return {
    path,
    title: titleOf(path),
    version: versionOf(text),
    updated,
    text,
    body,
    props,
    tags: tagsOf(props, prose),
    aliases: listOf(props["aliases"] ?? props["alias"], false),
    links: linksOf(prose),
    tasks: tasksOf(body),
  };
}

function linksOf(prose: string): NoteLink[] {
  const links: NoteLink[] = [];
  for (const match of prose.matchAll(WIKI_LINK)) {
    const target = detached((match[2] ?? "").trim());
    if (target.length > 0) links.push({ target, embed: match[1] === "!" });
  }
  for (const match of prose.matchAll(MARKDOWN_LINK)) {
    const raw = match[2] ?? "";
    if (/^[a-z][a-z0-9+.-]*:/iu.test(raw)) continue;
    links.push({ target: detached(decoded(raw)), embed: match[1] === "!" });
  }
  return links;
}

function decoded(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function tagsOf(props: Readonly<Record<string, unknown>>, prose: string): string[] {
  const tags = new Set<string>();
  for (const tag of listOf(props["tags"] ?? props["tag"], true)) {
    const clean = detached(tag.replace(/^#/u, "").trim());
    if (clean.length > 0) tags.add(clean);
  }
  for (const match of prose.matchAll(INLINE_TAG)) {
    const tag = match[1];
    if (tag !== undefined && tag.length > 0) tags.add(detached(tag));
  }
  return [...tags];
}

function tasksOf(body: string): NoteTask[] {
  const tasks: NoteTask[] = [];
  let fenced = false;
  const lines = body.split(/\r?\n/u);
  lines.forEach((line, index) => {
    if (FENCE.test(line)) {
      fenced = !fenced;
      return;
    }
    if (fenced) return;
    const match = TASK.exec(line);
    if (match === null) return;
    tasks.push({ line: index + 1, text: detached((match[2] ?? "").trim()), done: match[1] !== " " });
  });
  return tasks;
}

function withoutCode(body: string): string {
  const out: string[] = [];
  let fenced = false;
  for (const line of body.split(/\r?\n/u)) {
    if (FENCE.test(line)) {
      fenced = !fenced;
      out.push("");
      continue;
    }
    out.push(fenced ? "" : line.replace(/`[^`\n]*`/gu, ""));
  }
  return out.join("\n");
}

function listOf(value: unknown, split: boolean): string[] {
  if (typeof value === "string") return (split ? value.split(/[,\s]+/u) : [value]).map((item) => detached(item.trim())).filter((item) => item.length > 0);
  if (Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === "string" && item.length > 0)
      .map((item) => detached(item));
  }
  return [];
}
