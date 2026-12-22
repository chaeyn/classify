import { IndexedNoteMeta, titleOf, type NoteMeta } from "./note.js";

export class NoteIndex {
  private readonly notes = new Map<string, NoteMeta>();
  private names: Map<string, string[]> | null = null;

  get size(): number {
    return this.notes.size;
  }

  get(path: string): NoteMeta | undefined {
    return this.notes.get(path);
  }

  all(): NoteMeta[] {
    return [...this.notes.values()].sort((left, right) => compare(left.path, right.path));
  }

  paths(): string[] {
    return [...this.notes.keys()];
  }

  set(note: NoteMeta): void {
    this.notes.set(note.path, note);
    this.names = null;
  }

  delete(path: string): void {
    this.notes.delete(path);
    this.names = null;
  }

  clear(): void {
    this.notes.clear();
    this.names = null;
  }

  resolve(target: string, from?: string): string | null {
    const clean = target.trim().replace(/^\/+/u, "");
    if (clean.length === 0) return null;
    const withExt = clean.toLowerCase().endsWith(".md") ? clean : `${clean}.md`;
    const found = this.resolvePath(clean, from);
    if (found !== null) return found;
    const name = (withExt.split("/").at(-1) ?? withExt).slice(0, -3).toLowerCase();
    const names = this.nameMap();
    return names.get(name)?.[0] ?? names.get(clean.toLowerCase())?.[0] ?? null;
  }

  resolvePath(target: string, from?: string): string | null {
    const clean = target.trim().replace(/^\/+/u, "");
    if (!clean.includes("/")) return null;
    const withExt = clean.toLowerCase().endsWith(".md") ? clean : `${clean}.md`;
    const folder = from === undefined ? "" : from.split("/").slice(0, -1).join("/");
    for (const candidate of [withExt, folder.length === 0 ? withExt : normalize(`${folder}/${withExt}`)]) {
      const found = this.findPath(candidate);
      if (found !== null) return found;
    }
    return null;
  }

  candidates(target: string): readonly string[] {
    const clean = target.trim().replace(/\.md$/iu, "").toLowerCase();
    if (clean.length === 0 || clean.includes("/")) return [];
    return this.nameMap().get(clean) ?? [];
  }

  withMove(from: string, to: string): NoteIndex {
    const next = new NoteIndex();
    for (const note of this.notes.values()) {
      if (note.path !== from) {
        next.set(note);
        continue;
      }
      next.set(note instanceof IndexedNoteMeta ? note.withPath(to) : { ...note, path: to, title: titleOf(to) });
    }
    return next;
  }

  backlinks(path: string): string[] {
    const out: string[] = [];
    for (const note of this.all()) {
      if (note.path === path) continue;
      if (note.links.some((link) => this.resolve(link.target, note.path) === path)) out.push(note.path);
    }
    return out;
  }

  private nameMap(): Map<string, string[]> {
    if (this.names !== null) return this.names;
    const names = new Map<string, string[]>();
    const add = (key: string, path: string): void => {
      const list = names.get(key);
      if (list === undefined) names.set(key, [path]);
      else if (!list.includes(path)) list.push(path);
    };
    for (const note of this.notes.values()) {
      add(note.title.toLowerCase(), note.path);
      for (const alias of note.aliases) add(alias.toLowerCase(), note.path);
    }
    for (const list of names.values()) list.sort((left, right) => left.length - right.length || compare(left, right));
    this.names = names;
    return names;
  }

  private findPath(candidate: string): string | null {
    if (this.notes.has(candidate)) return candidate;
    const lower = candidate.toLowerCase();
    for (const path of this.notes.keys()) if (path.toLowerCase() === lower) return path;
    return null;
  }
}

function normalize(path: string): string {
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
