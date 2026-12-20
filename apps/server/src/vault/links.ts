import { posix } from "node:path";
import type { NoteIndex } from "./note-index.js";
import { titleOf } from "./note.js";
import type { LinkFormat } from "./obsidian.js";

export interface NoteChange {
  readonly path: string;
  readonly text: string;
  readonly links: number;
}

export interface AmbiguousLink {
  readonly path: string;
  readonly link: string;
}

export interface MovePlan {
  readonly changes: readonly NoteChange[];
  readonly ambiguous: readonly AmbiguousLink[];
}

type LinkKind = "wiki" | "markdown";

interface LinkSite {
  readonly kind: LinkKind;
  readonly link: string;
  readonly target: string;
  readonly start: number;
  readonly end: number;
  readonly angle: boolean;
}

const WIKI = /!?\[\[([^\]|#^\n]*)(?:[#^][^\]|\n]*)?(?:\|[^\]\n]*)?\]\]/dgu;
const MARKDOWN = /!?\[[^\]\n]*\]\((?:<([^>\n]+?\.md)(?:#[^>\n]*)?>|([^)\s<>]+?\.md)(?:#[^)\s]*)?)(?:\s+"[^"]*")?\)/dgiu;
const FENCE = /^\s*(```|~~~)/u;
const SCHEME = /^[a-z][a-z0-9+.-]*:/iu;

export async function planMove(
  index: NoteIndex,
  from: string,
  to: string,
  format: LinkFormat,
  textOf: (path: string) => Promise<string | null>,
): Promise<MovePlan> {
  const next = index.withMove(from, to);
  const moved = (path: string): string => (path === from ? to : path);
  const changes: NoteChange[] = [];
  const ambiguous: AmbiguousLink[] = [];
  for (const note of index.all()) {
    const text = await textOf(note.path);
    if (text === null) continue;
    const source = moved(note.path);
    const edits: { readonly site: LinkSite; readonly target: string }[] = [];
    for (const site of linkSites(text)) {
      const candidates = index.candidates(site.target);
      if (candidates.length > 1 && candidates.includes(from)) {
        ambiguous.push({ path: source, link: site.link });
        continue;
      }
      const before = index.resolve(site.target, note.path);
      if (before === null) continue;
      const destination = moved(before);
      if (resolvesTo(next, site.target, source, destination)) continue;
      edits.push({ site, target: linkTarget(next, destination, source, format, site) });
    }
    if (edits.length === 0) continue;
    let rewritten = text;
    for (const { site, target } of edits.toSorted((left, right) => right.site.start - left.site.start)) rewritten = `${rewritten.slice(0, site.start)}${target}${rewritten.slice(site.end)}`;
    changes.push({ path: source, text: rewritten, links: edits.length });
  }
  return { changes, ambiguous };
}

function linkSites(text: string): LinkSite[] {
  const prose = masked(text);
  const sites: LinkSite[] = [];
  for (const match of prose.matchAll(WIKI)) {
    const span = match.indices?.[1];
    const raw = match[1] ?? "";
    if (span === undefined || raw.trim().length === 0) continue;
    const lead = raw.length - raw.trimStart().length;
    const target = raw.trim();
    sites.push({ kind: "wiki", link: match[0], target, start: span[0] + lead, end: span[0] + lead + target.length, angle: false });
  }
  for (const match of prose.matchAll(MARKDOWN)) {
    const angle = match[1] !== undefined;
    const span = match.indices?.[angle ? 1 : 2];
    const raw = (angle ? match[1] : match[2]) ?? "";
    if (span === undefined || SCHEME.test(raw)) continue;
    sites.push({ kind: "markdown", link: match[0], target: decoded(raw), start: span[0], end: span[1], angle });
  }
  return sites;
}

function linkTarget(next: NoteIndex, destination: string, source: string, format: LinkFormat, site: LinkSite): string {
  const preferred = format === "absolute" ? destination : format === "relative" ? relativePath(source, destination) : shortest(next, destination);
  for (const path of [preferred, destination]) {
    const text = written(path, site);
    if (resolvesTo(next, site.kind === "markdown" ? decoded(text) : text, source, destination)) return text;
  }
  return written(destination, site);
}

function resolvesTo(index: NoteIndex, target: string, source: string, destination: string): boolean {
  return (target.includes("/") ? index.resolvePath(target, source) : index.resolve(target, source)) === destination;
}

function shortest(next: NoteIndex, destination: string): string {
  const name = titleOf(destination);
  const candidates = next.candidates(name);
  return candidates.length === 1 && candidates[0] === destination ? `${name}.md` : destination;
}

function relativePath(source: string, destination: string): string {
  return posix.relative(posix.dirname(`/${source}`), `/${destination}`);
}

function written(path: string, site: LinkSite): string {
  if (site.kind === "wiki") return path.replace(/\.md$/iu, "");
  return site.angle ? path : path.replace(/ /gu, "%20");
}

function masked(text: string): string {
  let fenced = false;
  return text
    .split("\n")
    .map((line) => {
      if (FENCE.test(line)) {
        fenced = !fenced;
        return " ".repeat(line.length);
      }
      if (fenced) return " ".repeat(line.length);
      return line.replace(/`[^`\n]*`/gu, (code) => " ".repeat(code.length));
    })
    .join("\n");
}

function decoded(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}
