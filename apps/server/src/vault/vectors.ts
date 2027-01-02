import type { DatabaseSync } from "node:sqlite";
import { withTransaction } from "../db/database.js";
import { chunkNote, Embedder, QUERY_TIMEOUT_MS, readEmbeddings, type EmbeddingsServer } from "./embeddings.js";
import type { Note, NoteMeta } from "./note.js";
import { inPrivateFolder, isLocalOnly, type VaultRules } from "./rules.js";
import { FUSION_DEPTH } from "./search.js";

export const BATCH_CHUNKS = 64;
const VECTORS_EVERY_MS = 60_000;
const VECTORS_FIRST_MS = 10_000;
const BATCH_TIMEOUT_MS = 60_000;
const SOURCE_SETTING = "vault.vectors.source";

interface VectorNotes {
  readonly index: { all(): readonly NoteMeta[]; get(path: string): NoteMeta | undefined };
  readonly rules: VaultRules;
  fullNote(path: string): Promise<Note | null>;
}

interface Chunk {
  readonly path: string;
  readonly version: string;
  readonly chunk: number;
  readonly text: string;
}

interface Stored {
  readonly path: string;
  readonly vector: Float32Array;
}

function mayEmbed(server: EmbeddingsServer, rules: VaultRules, note: Pick<NoteMeta, "path" | "props">): boolean {
  if (server.local) return true;
  const source = note.props["source"];
  return !inPrivateFolder(rules, note.path) && !(typeof source === "string" && isLocalOnly(rules, source));
}

export class VaultVectors {
  private readonly db: DatabaseSync;
  private readonly root: string;
  private readonly embedder: Embedder;
  private loaded: readonly Stored[] | null = null;
  private refreshing: Promise<number> | null = null;

  constructor(db: DatabaseSync, root: string, embedder: Embedder) {
    this.db = db;
    this.root = root;
    this.embedder = embedder;
  }

  refresh(notes: VectorNotes): Promise<number> {
    this.refreshing ??= this.embedChanged(notes).finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  async rank(query: string, accept: (path: string) => boolean): Promise<string[] | null> {
    const server = readEmbeddings(this.db);
    if (server === null || query.trim().length === 0 || !this.current(server) || this.stored().length === 0) return null;
    const [wanted] = await this.embedder.embed(server, [query], QUERY_TIMEOUT_MS).catch(() => []);
    if (wanted === undefined) return null;
    const best = new Map<string, number>();
    for (const { path, vector } of this.stored()) {
      if (vector.length !== wanted.length || !accept(path)) continue;
      const score = cosine(wanted, vector);
      if (score > (best.get(path) ?? -Infinity)) best.set(path, score);
    }
    return [...best.entries()]
      .sort((left, right) => right[1] - left[1] || (left[0] < right[0] ? -1 : 1))
      .slice(0, FUSION_DEPTH)
      .map(([path]) => path);
  }

  private async embedChanged(notes: VectorNotes): Promise<number> {
    const server = readEmbeddings(this.db);
    if (server === null) {
      this.clear(null);
      return 0;
    }
    if (!this.current(server)) this.clear(sourceOf(this.root, server));
    const stored = new Map((this.db.prepare("SELECT path, version FROM vault_vectors GROUP BY path").all() as { path: string; version: string }[]).map((row) => [row.path, row.version]));
    const wanted = notes.index.all().filter((note) => mayEmbed(server, notes.rules, note));
    const keep = new Set(wanted.map((note) => note.path));
    const drop = [...stored.keys()].filter((path) => !keep.has(path));
    if (drop.length > 0) {
      withTransaction(this.db, () => {
        const remove = this.db.prepare("DELETE FROM vault_vectors WHERE path = ?");
        for (const path of drop) remove.run(path);
      });
      this.loaded = null;
    }
    const queue: Chunk[] = [];
    for (const note of wanted) {
      if (stored.get(note.path) === note.version) continue;
      const full = await notes.fullNote(note.path);
      if (full === null) continue;
      for (const [chunk, text] of chunkNote(full).entries()) queue.push({ path: note.path, version: note.version, chunk, text });
    }
    const done = new Map<string, Float32Array[]>();
    let embedded = 0;
    for (let start = 0; start < queue.length; start += BATCH_CHUNKS) {
      const batch = queue.slice(start, start + BATCH_CHUNKS);
      const vectors = await this.embedder.embed(server, batch.map((chunk) => chunk.text), BATCH_TIMEOUT_MS);
      for (const [at, chunk] of batch.entries()) {
        const list = done.get(chunk.path) ?? [];
        list[chunk.chunk] = vectors[at] ?? new Float32Array();
        done.set(chunk.path, list);
      }
      embedded += batch.length;
      const next = queue[start + BATCH_CHUNKS];
      this.write(notes, server, [...done.entries()].filter(([path]) => path !== next?.path));
      for (const [path] of done) if (path !== next?.path) done.delete(path);
    }
    return embedded;
  }

  private write(notes: VectorNotes, server: EmbeddingsServer, finished: readonly (readonly [string, Float32Array[]])[]): void {
    withTransaction(this.db, () => {
      const now = readEmbeddings(this.db);
      if (now === null || sourceOf(this.root, now) !== sourceOf(this.root, server) || !this.current(server)) return;
      const remove = this.db.prepare("DELETE FROM vault_vectors WHERE path = ?");
      const insert = this.db.prepare("INSERT INTO vault_vectors (path, chunk, version, vector) VALUES (?, ?, ?, ?)");
      for (const [path, vectors] of finished) {
        const note = notes.index.get(path);
        if (note === undefined || !mayEmbed(server, notes.rules, note)) continue;
        const version = this.versionOf(path, note);
        if (version === null) continue;
        remove.run(path);
        for (const [chunk, vector] of vectors.entries()) insert.run(path, chunk, version, new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength));
      }
    });
    this.loaded = null;
  }

  private versionOf(path: string, note: NoteMeta): string | null {
    const row = this.db.prepare("SELECT version FROM vault_notes WHERE path = ?").get(path) as { version: string } | undefined;
    return row?.version === note.version ? note.version : null;
  }

  private stored(): readonly Stored[] {
    this.loaded ??= (this.db.prepare("SELECT path, vector FROM vault_vectors").all() as { path: string; vector: Uint8Array }[]).map((row) => ({
      path: row.path,
      vector: new Float32Array(row.vector.buffer.slice(row.vector.byteOffset, row.vector.byteOffset + row.vector.byteLength)),
    }));
    return this.loaded;
  }

  private current(server: EmbeddingsServer): boolean {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(SOURCE_SETTING) as { value?: unknown } | undefined;
    return row?.value === sourceOf(this.root, server);
  }

  private clear(source: string | null): void {
    const hasVectors = this.db.prepare("SELECT 1 FROM vault_vectors LIMIT 1").get() !== undefined;
    const current = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(SOURCE_SETTING) as { value?: unknown } | undefined;
    const sameSource = source === null ? current === undefined : current?.value === source;
    if (!hasVectors && sameSource) return;
    withTransaction(this.db, () => {
      this.db.exec("DELETE FROM vault_vectors");
      if (source === null) this.db.prepare("DELETE FROM settings WHERE key = ?").run(SOURCE_SETTING);
      else this.db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(SOURCE_SETTING, source);
    });
    this.loaded = null;
  }
}

export function startVectorJob(options: { readonly refresh: () => Promise<unknown>; readonly log: (message: string) => void }): { stop(): void } {
  const tick = (): void => {
    void options.refresh().catch((error: unknown) => {
      options.log(`vault embeddings: ${error instanceof Error ? error.message : String(error)}`);
    });
  };
  let interval: NodeJS.Timeout | null = null;
  const first = setTimeout(() => {
    tick();
    interval = setInterval(tick, VECTORS_EVERY_MS);
    interval.unref();
  }, VECTORS_FIRST_MS);
  first.unref();
  return {
    stop: () => {
      clearTimeout(first);
      if (interval !== null) clearInterval(interval);
    },
  };
}

function sourceOf(root: string, server: EmbeddingsServer): string {
  return JSON.stringify({ root, url: server.url, model: server.model });
}

function cosine(left: Float32Array, right: Float32Array): number {
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index] ?? 0;
    const b = right[index] ?? 0;
    dot += a * b;
    leftNorm += a * a;
    rightNorm += b * b;
  }
  return leftNorm === 0 || rightNorm === 0 ? 0 : dot / Math.sqrt(leftNorm * rightNorm);
}
