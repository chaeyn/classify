import type { DatabaseSync } from "node:sqlite";
import { parser, type InlineContext, type MarkdownConfig } from "@lezer/markdown";
import { text } from "../db/rows.js";
import { isMediaId } from "../media/store.js";
import { indexDocumentSearch } from "./search.js";

const DOCUMENT_URL = "maru://document/";
const MEDIA_URL = "maru://media/";
const DOCUMENT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

export interface LinkTarget {
  readonly id: string;
  readonly title: string;
  readonly aliases: readonly string[];
}

interface ParsedLink {
  readonly kind: "link" | "embed";
  readonly toDocument: string | null;
  readonly targetText: string;
}

interface ParsedBody {
  readonly links: readonly ParsedLink[];
  readonly media: readonly string[];
}

interface WikiParts {
  readonly title: string;
  readonly heading: string | null;
  readonly label: string;
}

interface Replacement {
  readonly from: number;
  readonly to: number;
  readonly text: string;
}

const wikiLinks: MarkdownConfig = {
  defineNodes: ["WikiLink", "WikiEmbed"],
  parseInline: [
    {
      name: "WikiLink",
      before: "Link",
      parse(cx, next, pos) {
        return parseWiki(cx, next, pos);
      },
    },
  ],
};

const documentParser = parser.configure([wikiLinks]);

export function aliasesOf(props: unknown): readonly string[] {
  const record = recordOf(props);
  if (record === null) return [];
  const value = record.aliases;
  if (typeof value === "string") return value.length > 0 ? [value] : [];
  if (!Array.isArray(value)) return [];
  const aliases: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item.length > 0) aliases.push(item);
  }
  return aliases;
}

export function resolveTitle(title: string, documents: readonly LinkTarget[]): string | null {
  if (title.length === 0) return null;
  const folded = title.toLowerCase();
  const steps = [
    documents.filter((document) => document.title === title),
    documents.filter((document) => document.title.toLowerCase() === folded),
    documents.filter((document) => document.aliases.includes(title)),
    documents.filter((document) => document.aliases.some((alias) => alias.toLowerCase() === folded)),
  ];
  for (const step of steps) {
    const pick = oneId(step);
    if (pick.status === "many") return null;
    if (pick.status === "one") return pick.id;
  }
  return null;
}

export function linksIn(body: string, documents: readonly LinkTarget[]): ParsedBody {
  const ids = new Set(documents.map((document) => document.id));
  const links: ParsedLink[] = [];
  const media: string[] = [];
  const seen = new Set<string>();
  documentParser.parse(body).iterate({
    enter(node) {
      if (node.name === "WikiLink" || node.name === "WikiEmbed") {
        const embed = node.name === "WikiEmbed";
        const parts = wikiParts(body.slice(node.from + (embed ? 3 : 2), node.to - 2));
        if (parts.title.length === 0) return false;
        links.push({
          kind: embed ? "embed" : "link",
          toDocument: resolveTitle(parts.title, documents),
          targetText: parts.title,
        });
        return false;
      }
      if (node.name !== "Link" && node.name !== "Image" && node.name !== "Autolink") return;
      const url = urlOf(body, node.from, node.to, node.node.firstChild);
      if (url === null) return false;
      const parsed = parseManifest(url);
      if (parsed === null) return false;
      if (parsed.kind === "media") {
        if (!seen.has(parsed.id)) {
          seen.add(parsed.id);
          media.push(parsed.id);
        }
        return false;
      }
      links.push({
        kind: node.name === "Image" ? "embed" : "link",
        toDocument: ids.has(parsed.id) ? parsed.id : null,
        targetText: parsed.id,
      });
      return false;
    },
  });
  return { links, media };
}

export function resolveWikiLinks(body: string, documents: readonly LinkTarget[]): string {
  const edits: Replacement[] = [];
  documentParser.parse(body).iterate({
    enter(node) {
      if (node.name !== "WikiLink" && node.name !== "WikiEmbed") return;
      const embed = node.name === "WikiEmbed";
      const parts = wikiParts(body.slice(node.from + (embed ? 3 : 2), node.to - 2));
      if (parts.title.length === 0 || unsafeLabel(parts.label)) return false;
      const id = resolveTitle(parts.title, documents);
      if (id === null) return false;
      edits.push({ from: node.from, to: node.to, text: markdownLink(parts.label, id, parts.heading, embed) });
      return false;
    },
  });
  let next = body;
  for (let index = edits.length - 1; index >= 0; index -= 1) {
    const edit = edits[index];
    if (edit === undefined) continue;
    next = `${next.slice(0, edit.from)}${edit.text}${next.slice(edit.to)}`;
  }
  return next;
}

export function recordDerivedRows(
  db: DatabaseSync,
  id: string,
  previous: { readonly title: string; readonly body: string; readonly props: string } | null,
): void {
  indexDocumentSearch(db, id, previous);
  syncDocumentLinks(db, id);
  if (previous === null) {
    retargetDocumentLinks(db, id);
    return;
  }
  const row = db.prepare("SELECT title, props FROM documents WHERE id = ?").get(id);
  if (row === undefined) return;
  if (text(row, "title") !== previous.title || text(row, "props") !== previous.props) retargetDocumentLinks(db, id);
}

function syncDocumentLinks(db: DatabaseSync, id: string): void {
  const row = db.prepare("SELECT body, props FROM documents WHERE id = ?").get(id);
  if (row === undefined) return;
  const props = JSON.parse(text(row, "props")) as unknown;
  const parsed = linksIn(text(row, "body"), targetsOf(db));
  const media = new Set(parsed.media);
  for (const mediaId of mediaInProps(props)) media.add(mediaId);
  db.prepare("DELETE FROM document_links WHERE from_document = ? AND kind IN ('link', 'embed')").run(id);
  db.prepare("DELETE FROM document_media WHERE document = ?").run(id);
  const insertLink = db.prepare(
    "INSERT INTO document_links (from_document, to_document, target_text, kind, property_id) VALUES (?, ?, ?, ?, NULL)",
  );
  for (const link of parsed.links) insertLink.run(id, link.toDocument, link.targetText, link.kind);
  const insertMedia = db.prepare("INSERT INTO document_media (document, media_id) VALUES (?, ?)");
  for (const mediaId of media) insertMedia.run(id, mediaId);
}

function retargetDocumentLinks(db: DatabaseSync, skipId: string): void {
  const rows = db
    .prepare(
      `SELECT id FROM documents
       WHERE id != ? AND (instr(body, '[[') > 0 OR instr(body, 'maru://document/') > 0)`,
    )
    .all(skipId);
  for (const row of rows) syncDocumentLinks(db, text(row, "id"));
}

function targetsOf(db: DatabaseSync): LinkTarget[] {
  return db
    .prepare("SELECT id, title, props FROM documents")
    .all()
    .map((row) => ({
      id: text(row, "id"),
      title: text(row, "title"),
      aliases: aliasesOf(JSON.parse(text(row, "props")) as unknown),
    }));
}

function mediaInProps(props: unknown): readonly string[] {
  const record = recordOf(props);
  if (record === null || !Array.isArray(record.files)) return [];
  const ids: string[] = [];
  for (const item of record.files) {
    if (typeof item === "string" && isMediaId(item)) ids.push(item);
  }
  return ids;
}

function parseWiki(cx: InlineContext, next: number, pos: number): number {
  const embed = next === 33 && cx.char(pos + 1) === 91 && cx.char(pos + 2) === 91;
  const plain = next === 91 && cx.char(pos + 1) === 91;
  if ((!embed && !plain) || cx.hasOpenLink) return -1;
  const content = embed ? pos + 3 : pos + 2;
  let end = content;
  while (end < cx.end) {
    const code = cx.char(end);
    if (code === 10 || code === 13) return -1;
    if (code === 93) break;
    end += 1;
  }
  if (end === content || cx.char(end) !== 93 || cx.char(end + 1) !== 93) return -1;
  return cx.addElement(cx.elt(embed ? "WikiEmbed" : "WikiLink", pos, end + 2));
}

interface UrlChild {
  readonly name: string;
  readonly from: number;
  readonly to: number;
  readonly nextSibling: UrlChild | null;
}

function urlOf(body: string, from: number, to: number, child: UrlChild | null): string | null {
  let current = child;
  while (current !== null) {
    if (current.name === "URL") return body.slice(current.from, current.to);
    current = current.nextSibling;
  }
  const text = body.slice(from, to);
  return text.startsWith("maru://") ? text : null;
}

function parseManifest(url: string): { readonly kind: "document" | "media"; readonly id: string } | null {
  let value = url.trim();
  if (value.startsWith("<") && value.endsWith(">") && value.length >= 2) value = value.slice(1, -1);
  if (value.startsWith(DOCUMENT_URL)) {
    const rest = value.slice(DOCUMENT_URL.length);
    const hash = rest.indexOf("#");
    const id = hash === -1 ? rest : rest.slice(0, hash);
    if (!DOCUMENT_ID.test(id)) return null;
    return { kind: "document", id };
  }
  if (value.startsWith(MEDIA_URL)) {
    const id = value.slice(MEDIA_URL.length);
    if (!isMediaId(id)) return null;
    return { kind: "media", id };
  }
  return null;
}

function wikiParts(raw: string): WikiParts {
  const inner = raw.trim();
  const pipe = inner.indexOf("|");
  const target = (pipe === -1 ? inner : inner.slice(0, pipe)).trim();
  const alias = pipe === -1 ? "" : inner.slice(pipe + 1).trim();
  const hash = target.indexOf("#");
  const title = (hash === -1 ? target : target.slice(0, hash)).trim();
  const heading = hash === -1 ? "" : target.slice(hash + 1).trim();
  return { title, heading: heading.length > 0 ? heading : null, label: alias.length > 0 ? alias : title };
}

function markdownLink(label: string, id: string, heading: string | null, embed: boolean): string {
  const fragment = heading === null ? "" : `#${encodeURIComponent(heading)}`;
  return `${embed ? "!" : ""}[${label}](${DOCUMENT_URL}${id}${fragment})`;
}

function unsafeLabel(label: string): boolean {
  return label.includes("[") || label.includes("]") || label.includes("\n") || label.includes("\r");
}

type TitlePick =
  | { readonly status: "one"; readonly id: string }
  | { readonly status: "none" }
  | { readonly status: "many" };

function oneId(documents: readonly LinkTarget[]): TitlePick {
  const ids = new Set(documents.map((document) => document.id));
  if (ids.size > 1) return { status: "many" };
  if (ids.size === 0) return { status: "none" };
  const id = [...ids][0];
  return id === undefined ? { status: "none" } : { status: "one", id };
}

function recordOf(props: unknown): Record<string, unknown> | null {
  if (typeof props !== "object" || props === null || Array.isArray(props)) return null;
  return props as Record<string, unknown>;
}
