import { readFileSync, readdirSync, realpathSync, statSync, watch, type FSWatcher } from "node:fs";
import { lstat, mkdir, readdir, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { nfc } from "@chaeyn/classify-protocol";
import { errorCode } from "../daemon/errors.js";
import { contained } from "../permissions/paths.js";
import { MethodError } from "../protocol/errors.js";
import { Committer, type RunGit } from "./git.js";
import { planMove, type MovePlan } from "./links.js";
import { NoteIndex } from "./note-index.js";
import { noteMeta, parseNote, splitFrontMatter, versionOf, type Note } from "./note.js";
import { readObsidianSettings } from "./obsidian.js";
import { loadRules, NO_RULES, RULES_FILE, type VaultRules } from "./rules.js";
import type { Embedder } from "./embeddings.js";
import type { QueryRewriter } from "./rewrite.js";
import { VaultSearch, type SearchHit } from "./search.js";
import { VaultVectors } from "./vectors.js";

export const MEMORY_FOLDER = "Maru";
const TRASH_FOLDER = ".trash";
export const HOME_NOTE = "Home.md";
export const INDEX_NOTE = "Index.md";

const NOTE_READ_LIMIT = 8 * 1024 * 1024;
const WATCH_DELAY_MS = 150;
const MEMORY_COMMIT_DELAY_MS = 1000;
const SCAN_BATCH = 128;

interface MoveResult {
  readonly note: Note;
  readonly plan: MovePlan;
}

export type Expect = { readonly kind: "new" } | { readonly kind: "version"; readonly version: string } | { readonly kind: "any" };

interface VaultOptions {
  readonly root: string;
  readonly db: DatabaseSync;
  readonly git: RunGit | null;
  readonly log?: (message: string) => void;
  readonly embedder?: Embedder;
  readonly rewrite?: QueryRewriter;
}

export function isSkippedSegment(segment: string): boolean {
  return segment.startsWith(".") || segment === "node_modules";
}

export function notePath(input: string): string {
  let clean = nfc(input.trim()).replace(/\\/gu, "/").replace(/^(?:\.\/)+/u, "").replace(/^\/+/u, "");
  if (clean.length === 0) throw new MethodError("invalid_params", "the path is empty");
  if (!clean.toLowerCase().endsWith(".md")) clean = `${clean}.md`;
  const segments = clean.split("/");
  for (const segment of segments) {
    if (segment.length === 0 || segment === "." || segment === "..") throw new MethodError("invalid_params", "the path is invalid");
    if (isSkippedSegment(segment)) throw new MethodError("invalid_params", "the path is in a folder notes do not use");
    if (hasControl(segment)) throw new MethodError("invalid_params", "the path is invalid");
  }
  if (segments.at(-1) === ".md") throw new MethodError("invalid_params", "the path is invalid");
  return segments.join("/");
}

function hasControl(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function folderPath(input: string): string {
  const clean = nfc(input.trim()).replace(/\\/gu, "/").replace(/^\/+|\/+$/gu, "");
  if (clean.length === 0) return "";
  for (const segment of clean.split("/")) {
    if (segment.length === 0 || segment === "." || segment === ".." || isSkippedSegment(segment)) {
      throw new MethodError("invalid_params", "the folder is invalid");
    }
  }
  return clean;
}

export class Vault {
  readonly index = new NoteIndex();
  readonly fts: VaultSearch;
  readonly vectors: VaultVectors | null;
  private readonly rewrite: QueryRewriter | null;
  private readonly committer: Committer | null;
  private readonly log: (message: string) => void;
  private watching = false;
  private readonly watchers = new Map<string, FSWatcher>();
  private readonly pending = new Map<string, NodeJS.Timeout>();
  private readonly memoryPending = new Map<string, Set<string>>();
  private memoryTimer: NodeJS.Timeout | null = null;
  private writes: Promise<unknown> = Promise.resolve();
  private readonly disk = new Map<string, string>();
  private closed = false;
  private loadedRules: VaultRules = NO_RULES;
  private rulesLoad: Promise<void> = Promise.resolve();

  readonly root: string;

  private constructor(root: string, db: DatabaseSync, git: RunGit | null, log: (message: string) => void, embedder: Embedder | undefined, rewrite: QueryRewriter | undefined) {
    this.root = root;
    this.fts = new VaultSearch(db, root);
    this.vectors = embedder === undefined ? null : new VaultVectors(db, root, embedder);
    this.rewrite = rewrite ?? null;
    this.log = log;
    this.committer = git === null ? null : new Committer(git, root, log);
  }

  static async open(options: VaultOptions): Promise<Vault> {
    const root = await realpath(options.root);
    const vault = new Vault(root, options.db, options.git, options.log ?? (() => undefined), options.embedder, options.rewrite);
    await vault.rescan();
    await vault.reloadRules();
    return vault;
  }

  get git(): boolean {
    return this.committer !== null;
  }

  get rules(): VaultRules {
    return this.loadedRules;
  }

  reloadRules(): Promise<void> {
    this.rulesLoad = this.rulesLoad.then(async () => {
      this.loadedRules = await loadRules(this.root, this.loadedRules, this.log);
    });
    return this.rulesLoad;
  }

  async rescan(): Promise<string[]> {
    const found = new Set<string>();
    const indexed: string[] = [];
    const batch: Note[] = [];
    const flush = (): void => {
      if (batch.length > 0) indexed.push(...this.fts.sync(batch.splice(0, batch.length)));
    };
    await this.walk(this.root, found, new Set<string>(), batch, flush);
    flush();
    for (const path of this.index.paths()) if (!found.has(path)) this.index.delete(path);
    indexed.push(...this.fts.sync([], found));
    this.syncWatchers();
    return indexed;
  }

  async refreshFolder(folder: string): Promise<void> {
    const batch: Note[] = [];
    const flush = (): void => {
      if (batch.length > 0) this.fts.sync(batch.splice(0, batch.length));
    };
    await this.walk(join(this.root, ...folder.split("/")), new Set<string>(), new Set<string>(), batch, flush);
    flush();
    await this.reloadRules();
    this.syncWatchers();
  }

  search(query: string, limit: number, folder?: string, index: NoteIndex = this.index): SearchHit[] {
    return this.fts.search(index, query, limit, folder, index === this.index, null, null, this.rules.folders.notes, (path) => this.bodyOf(path));
  }

  async find(query: string, limit: number, folder?: string, index: NoteIndex = this.index, bot: string | null = null): Promise<SearchHit[]> {
    const prefix = folder === undefined || folder.length === 0 ? null : `${folder}/`;
    const text = query
      .split(/\s+/u)
      .filter((word) => word.length > 0 && !(word.startsWith("#") && word.length > 1))
      .join(" ");
    const [semantic, rewritten] = await Promise.all([
      this.vectors === null ? null : this.vectors.rank(text, (path) => index.get(path) !== undefined && (prefix === null || path.startsWith(prefix))),
      this.rewrite === null || text.length === 0 ? null : this.rewrite(text, bot),
    ]);
    return this.fts.search(index, query, limit, folder, index === this.index, semantic, rewritten, this.rules.folders.notes, (path) => this.bodyOf(path));
  }

  seedLayout(author: string): Promise<string[]> {
    return this.serial(async () => {
      if (this.fts.layoutSeeded()) return [];
      const taken = new Set(this.index.paths().map((path) => path.toLowerCase()));
      const written: string[] = [];
      for (const path of [HOME_NOTE, INDEX_NOTE]) {
        if (taken.has(path.toLowerCase()) || (await exists(this.absolute(path)))) continue;
        await this.put(path, "");
        const note = await this.load(path);
        if (note !== null) {
          this.store(note);
          this.fts.markTidied([note]);
          this.fts.markWritten([note]);
        }
        written.push(path);
      }
      if (written.length > 0) await this.commit(written, author, `add ${written.join(" and ")}`);
      this.fts.markLayoutSeeded();
      return written;
    });
  }

  recordUse(path: string, at: string): void {
    this.fts.recordUse(path, at);
  }

  async read(path: string): Promise<Note | null> {
    const note = await this.load(path);
    if (note === null) this.drop(path);
    else this.store(note);
    return note;
  }

  fullNote(path: string): Promise<Note | null> {
    return this.load(path);
  }

  bodyOf(path: string): string {
    try {
      return splitFrontMatter(readFileSync(this.absolute(path), "utf8")).body;
    } catch {
      return "";
    }
  }

  async write(path: string, text: string, expect: Expect, author: string, message: string): Promise<Note> {
    const note = await this.save(path, text, expect);
    await this.commit([path], author, message);
    return note;
  }

  save(path: string, text: string, expect: Expect): Promise<Note> {
    return this.serial(async () => {
      const current = await this.load(path);
      if (expect.kind === "new" && (current !== null || (await exists(this.absolute(path))))) throw new MethodError("conflict", `the note ${path} already exists; read it first`);
      if (expect.kind === "version") {
        if (current === null) throw new MethodError("not_found", `no note ${path}`);
        if (current.version !== expect.version) {
          this.store(current);
          throw new MethodError("conflict", `the note ${path} changed since you read it; read it again`);
        }
      }
      await this.put(path, text);
      const note = await this.load(path);
      if (note === null) throw new MethodError("internal", "the note was not written");
      this.store(note);
      return note;
    });
  }

  async previewMove(from: string, to: string): Promise<MovePlan> {
    const settings = await readObsidianSettings(this.root);
    return planMove(this.index, from, to, settings.linkFormat, async (path) => (await this.load(path))?.text ?? null);
  }

  move(from: string, to: string, author: string): Promise<MoveResult> {
    return this.serial(async () => {
      if ((await this.load(from)) === null) throw new MethodError("not_found", `no note ${from}`);
      if (await exists(this.absolute(to))) throw new MethodError("conflict", `the note ${to} already exists`);
      await this.rescan();
      const settings = await readObsidianSettings(this.root);
      const plan = await planMove(this.index, from, to, settings.linkFormat, async (path) => (await this.load(path))?.text ?? null);
      const source = await this.target(from);
      const destination = await this.target(to);
      await mkdir(dirname(destination), { recursive: true });
      await this.target(to);
      await rename(source, destination);
      this.drop(from);
      this.disk.delete(from);
      for (const change of plan.changes) await this.put(change.path, change.text);
      let note: Note | null = null;
      for (const path of [to, ...plan.changes.map((change) => change.path)]) {
        const loaded = await this.load(path);
        if (loaded === null) continue;
        this.store(loaded);
        if (path === to) note = loaded;
      }
      if (note === null) throw new MethodError("internal", "the note was not moved");
      const others = plan.changes.filter((change) => change.path !== to).map((change) => change.path);
      const message = others.length === 0 ? `move ${from} to ${to}` : `move ${from} to ${to} and update links in ${countOf(others.length)}`;
      await this.commit([from, to, ...others], author, message);
      return { note, plan };
    });
  }

  trash(path: string, version: string | undefined, author: string): Promise<string> {
    return this.serial(async () => {
      const current = await this.load(path);
      if (current === null) throw new MethodError("not_found", `no note ${path}`);
      if (version !== undefined && current.version !== version) {
        throw new MethodError("conflict", `the note ${path} changed since you read it; read it again`);
      }
      const source = await this.target(path);
      let destination = join(this.root, TRASH_FOLDER, ...path.split("/"));
      for (let index = 1; await exists(destination); index += 1) {
        destination = join(this.root, TRASH_FOLDER, ...path.replace(/\.md$/iu, ` ${String(index)}.md`).split("/"));
      }
      await mkdir(dirname(destination), { recursive: true });
      await rename(source, destination);
      this.drop(path);
      this.disk.delete(path);
      await this.commit([path], author, `delete ${path}`);
      return relative(this.root, destination).split(sep).join("/");
    });
  }

  diffSince(path: string, version: string): Promise<string | null> {
    if (this.committer === null) return Promise.resolve(null);
    return this.committer.diffSince(path, (text) => versionOf(text) === version);
  }

  commit(paths: readonly string[], author: string, message: string): Promise<void> {
    if (this.committer === null) return Promise.resolve();
    return this.committer.commit(paths, author, message);
  }

  async idle(): Promise<void> {
    await this.writes.catch(() => undefined);
    if (this.committer !== null) await this.committer.idle();
  }

  watch(): void {
    if (this.watching || this.closed) return;
    this.watching = true;
    try {
      this.syncWatchers();
    } catch (error) {
      this.log(`vault watcher did not start: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private syncWatchers(): void {
    if (!this.watching || this.closed) return;
    const dirs = this.watchDirs();
    for (const [dir, watcher] of this.watchers) {
      if (dirs.has(dir)) continue;
      watcher.close();
      this.watchers.delete(dir);
    }
    for (const dir of dirs) {
      if (this.watchers.has(dir)) continue;
      try {
        const watcher = watch(dir, (_event, name) => {
          this.onWatchChange(dir, name);
        });
        watcher.on("error", (error) => {
          this.log(`vault watcher failed: ${error.message}`);
        });
        this.watchers.set(dir, watcher);
      } catch (error) {
        this.log(`${dir === this.root ? "vault watcher did not start" : "vault watcher failed"}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  private watchDirs(): Set<string> {
    const dirs = new Set<string>();
    const visited = new Set<string>();
    const rulesDir = RULES_FILE.split("/")[0] ?? "";
    const visit = (dir: string): void => {
      let real: string;
      try {
        real = realpathSync(dir);
      } catch {
        return;
      }
      if (visited.has(real)) return;
      visited.add(real);
      dirs.add(dir);
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const absolute = join(dir, entry.name);
        if (isSkippedSegment(entry.name)) {
          if (dir === this.root && entry.name === rulesDir && entry.isDirectory()) dirs.add(absolute);
          continue;
        }
        if (entry.isSymbolicLink() && !contained(absolute, [this.root])) continue;
        let isDir = entry.isDirectory();
        if (entry.isSymbolicLink()) {
          try {
            isDir = statSync(absolute).isDirectory();
          } catch {
            continue;
          }
        }
        if (isDir) visit(absolute);
      }
    };
    visit(this.root);
    return dirs;
  }

  private onWatchChange(dir: string, filename: string | Buffer | null): void {
    if (this.closed) return;
    if (filename === null) {
      this.syncWatchers();
      this.schedule("");
      return;
    }
    const name = nfc(relative(this.root, join(dir, filename.toString())).split(sep).join("/"));
    if (!name.toLowerCase().endsWith(".md")) {
      const rulesDir = RULES_FILE.split("/")[0] ?? "";
      if (name === rulesDir || name === RULES_FILE || !name.split("/").some(isSkippedSegment)) this.syncWatchers();
      if (name === rulesDir) this.schedule(RULES_FILE);
    }
    this.schedule(name);
  }

  async close(): Promise<void> {
    this.closed = true;
    this.watching = false;
    for (const watcher of this.watchers.values()) watcher.close();
    this.watchers.clear();
    for (const timer of this.pending.values()) clearTimeout(timer);
    this.pending.clear();
    if (this.memoryTimer !== null) clearTimeout(this.memoryTimer);
    this.memoryTimer = null;
    await this.flushMemory();
    await this.idle();
  }

  private schedule(name: string): void {
    if (name !== RULES_FILE && name.split("/").some((segment) => isSkippedSegment(segment))) return;
    const existing = this.pending.get(name);
    if (existing !== undefined) clearTimeout(existing);
    this.pending.set(
      name,
      setTimeout(() => {
        this.pending.delete(name);
        void this.changed(name).catch((error: unknown) => {
          this.log(`vault index update failed: ${error instanceof Error ? error.message : String(error)}`);
        });
      }, WATCH_DELAY_MS),
    );
  }

  private async changed(name: string): Promise<void> {
    if (this.closed) return;
    if (name === RULES_FILE) {
      await this.reloadRules();
      return;
    }
    if (name.length === 0 || !name.toLowerCase().endsWith(".md")) {
      await this.rescan();
      return;
    }
    await this.read(name);
    const parts = name.split("/");
    if (parts[0] === MEMORY_FOLDER && parts.length > 2) {
      const bot = parts[1] ?? "";
      const set = this.memoryPending.get(bot) ?? new Set<string>();
      set.add(name);
      this.memoryPending.set(bot, set);
      if (this.memoryTimer === null) {
        this.memoryTimer = setTimeout(() => {
          this.memoryTimer = null;
          void this.flushMemory();
        }, MEMORY_COMMIT_DELAY_MS);
      }
    }
  }

  private async flushMemory(): Promise<void> {
    const batches = [...this.memoryPending.entries()];
    this.memoryPending.clear();
    for (const [bot, paths] of batches) {
      await this.commit([...paths], bot, `memory ${[...paths].join(", ")}`);
    }
  }

  private store(note: Note): void {
    this.index.set(noteMeta(note));
    this.fts.sync([note]);
  }

  private drop(path: string): void {
    this.index.delete(path);
    this.fts.remove(path);
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.writes.then(work, work);
    this.writes = next.catch(() => undefined);
    return next;
  }

  private async put(path: string, text: string): Promise<void> {
    const absolute = await this.target(path);
    await mkdir(dirname(absolute), { recursive: true });
    await this.target(path);
    const temp = join(dirname(absolute), `.${randomBytes(6).toString("hex")}.maru-tmp`);
    await writeFile(temp, text, "utf8");
    await rename(temp, absolute);
  }

  private absolute(path: string): string {
    return join(this.root, ...(this.disk.get(path) ?? path).split("/"));
  }

  private async target(path: string): Promise<string> {
    const absolute = this.absolute(path);
    let probe = absolute;
    while (!(await exists(probe)) && probe !== this.root) probe = dirname(probe);
    if (!contained(probe, [this.root])) throw new MethodError("forbidden", "the path leads out of the vault");
    if (await exists(absolute)) {
      const info = await lstat(absolute);
      if (info.isDirectory()) throw new MethodError("invalid_params", "the path is a folder");
    }
    return absolute;
  }

  private async load(path: string): Promise<Note | null> {
    const absolute = this.absolute(path);
    let info;
    try {
      info = await stat(absolute);
    } catch (error) {
      if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR") return null;
      throw error;
    }
    if (!info.isFile() || info.size > NOTE_READ_LIMIT) return null;
    if (!contained(absolute, [this.root])) return null;
    const text = await readFile(absolute, "utf8");
    return parseNote(path, text, info.mtime.toISOString());
  }

  private async walk(dir: string, found: Set<string>, visited: Set<string>, loaded: Note[], flush: () => void): Promise<void> {
    const real = await realpath(dir).catch(() => null);
    if (real === null || visited.has(real)) return;
    visited.add(real);
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (isSkippedSegment(entry.name)) continue;
      const absolute = join(dir, entry.name);
      if (entry.isSymbolicLink() && !contained(absolute, [this.root])) continue;
      let isDir = entry.isDirectory();
      let isFile = entry.isFile();
      if (entry.isSymbolicLink()) {
        try {
          const info = await stat(absolute);
          isDir = info.isDirectory();
          isFile = info.isFile();
        } catch {
          continue;
        }
      }
      if (isDir) {
        await this.walk(absolute, found, visited, loaded, flush);
        continue;
      }
      if (!isFile || !entry.name.toLowerCase().endsWith(".md")) continue;
      const onDisk = relative(this.root, absolute).split(sep).join("/");
      const path = nfc(onDisk);
      if (path !== onDisk) this.disk.set(path, onDisk);
      const known = this.index.get(path);
      if (known !== undefined) {
        const info = await stat(absolute).catch(() => null);
        if (info !== null && info.mtime.toISOString() === known.updated) {
          found.add(path);
          continue;
        }
      }
      const note = await this.load(path).catch(() => null);
      if (note === null) continue;
      this.index.set(noteMeta(note));
      loaded.push(note);
      if (loaded.length >= SCAN_BATCH) flush();
      found.add(path);
    }
  }
}

export function countOf(notes: number): string {
  return notes === 1 ? "1 note" : `${String(notes)} notes`;
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}
