import type { DatabaseSync } from "node:sqlite";
import { withTransaction } from "../db/database.js";
import { terms } from "../memory/rank.js";
import type { NoteIndex } from "./note-index.js";
import type { Note } from "./note.js";

const INDEX_ROOT_SETTING = "vault.index.root";
const TERMS_SETTING = "vault.index.terms";
const TERMS_VERSION = "2";
const LAYOUT_SETTING = "vault.layout.root";
const VAULT_TERMS = { plural: true } as const;

export interface SearchHit {
  readonly path: string;
  readonly title: string;
  readonly snippet: string;
  readonly updated: string;
}

export interface NoteVersion {
  readonly path: string;
  readonly version: string;
}

const MAX_TERMS = 16;
const FUSION_K = 60;
export const FUSION_DEPTH = 50;
const SNIPPET_RADIUS = 80;
const NOTES_LAYER_WEIGHT = 1.5;
const COMMON_SHARE = 0.5;
const COMMON_MIN_NOTES = 10;

export class VaultSearch {
  private readonly db: DatabaseSync;
  private readonly root: string;

  constructor(db: DatabaseSync, root: string) {
    this.db = db;
    this.root = root;
    withTransaction(db, () => {
      if (this.live() && this.setting(TERMS_SETTING) === JSON.stringify(TERMS_VERSION)) return;
      db.exec("DELETE FROM vault_fts; DELETE FROM vault_notes;");
      this.store(INDEX_ROOT_SETTING, JSON.stringify(root));
      this.store(TERMS_SETTING, JSON.stringify(TERMS_VERSION));
    });
  }

  sync(notes: readonly Note[], present?: ReadonlySet<string>): string[] {
    return withTransaction(this.db, () => {
      if (!this.live()) return [];
      const indexed: string[] = [];
      const known = this.db.prepare("SELECT version FROM vault_notes WHERE path = ?");
      const upsert = this.db.prepare(`
INSERT INTO vault_notes (path, version, updated, source, owner_job) VALUES (?, ?, ?, ?, ?)
ON CONFLICT(path) DO UPDATE SET version = excluded.version, updated = excluded.updated, source = excluded.source, owner_job = excluded.owner_job
RETURNING rowid`);
      const clear = this.db.prepare("DELETE FROM vault_fts WHERE rowid = ?");
      const insert = this.db.prepare("INSERT INTO vault_fts (rowid, title, aliases, tags, terms) VALUES (?, ?, ?, ?, ?)");
      for (const note of notes) {
        const row = known.get(note.path) as { version: string } | undefined;
        if (row?.version === note.version) continue;
        const source = typeof note.props["source"] === "string" ? note.props["source"] : null;
        const { rowid } = upsert.get(note.path, note.version, note.updated, source, note.props["maru"] === "tidy" ? 1 : 0) as { rowid: number };
        clear.run(rowid);
        insert.run(rowid, text(note.title), text(note.aliases.join(" ")), text(note.tags.join(" ")), text(note.body));
        indexed.push(note.path);
      }
      if (present !== undefined) {
        for (const { path } of this.db.prepare("SELECT path FROM vault_notes").all() as { path: string }[]) {
          if (!present.has(path)) this.delete(path);
        }
      }
      return indexed;
    });
  }

  untidied(): NoteVersion[] {
    if (!this.live()) return [];
    return this.db.prepare("SELECT path, version FROM vault_notes WHERE tidied_version IS NOT version ORDER BY updated, path").all() as unknown as NoteVersion[];
  }

  tidiedVersion(path: string): string | null {
    return this.column(path, "tidied_version");
  }

  writtenVersion(path: string): string | null {
    return this.column(path, "job_version");
  }

  lastUsed(path: string): string | null {
    return this.column(path, "last_used");
  }

  markTidied(notes: readonly NoteVersion[]): void {
    this.mark(notes, "UPDATE vault_notes SET tidied_version = ? WHERE path = ?");
  }

  markWritten(notes: readonly NoteVersion[]): void {
    this.mark(notes, "UPDATE vault_notes SET job_version = ? WHERE path = ?");
  }

  layoutSeeded(): boolean {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(LAYOUT_SETTING) as { value?: unknown } | undefined;
    return row?.value === JSON.stringify(this.root);
  }

  markLayoutSeeded(): void {
    this.db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(LAYOUT_SETTING, JSON.stringify(this.root));
  }

  recordUse(path: string, at: string): void {
    withTransaction(this.db, () => {
      if (this.live()) this.db.prepare("UPDATE vault_notes SET uses = uses + 1, last_used = ? WHERE path = ?").run(at, path);
    });
  }

  remove(path: string): void {
    withTransaction(this.db, () => {
      if (this.live()) this.delete(path);
    });
  }

  search(index: NoteIndex, query: string, limit: number, folder: string | undefined, complete: boolean, semantic: readonly string[] | null = null): SearchHit[] {
    const words = query.toLowerCase().split(/\s+/u).filter((word) => word.length > 0);
    const tags = words.filter((word) => word.startsWith("#") && word.length > 1).map((word) => word.slice(1));
    const wanted = [...new Set(terms(words.filter((word) => !word.startsWith("#") || word.length === 1).join(" "), VAULT_TERMS))].slice(0, MAX_TERMS);
    const rare = this.rare(wanted);
    const prefix = folder === undefined || folder.length === 0 ? null : `${folder}/`;
    const tagged = (note: Note): boolean => {
      const have = note.tags.map((tag) => tag.toLowerCase());
      return tags.every((tag) => have.some((one) => one === tag || one.startsWith(`${tag}/`)));
    };
    let notes: Note[];
    if (wanted.length > 0 && semantic !== null) {
      const keep = (path: string): Note | undefined => {
        const note = index.get(path);
        return note !== undefined && (prefix === null || path.startsWith(prefix)) && tagged(note) ? note : undefined;
      };
      notes = this.fuse([this.match(wanted, rare, prefix, tags.length === 0 && complete ? FUSION_DEPTH : null, false), semantic].map((paths) => paths.filter((path) => keep(path) !== undefined).slice(0, FUSION_DEPTH)))
        .map(keep)
        .filter((note): note is Note => note !== undefined);
    } else if (wanted.length > 0) {
      notes = this.match(wanted, rare, prefix, tags.length === 0 && complete ? limit : null)
        .map((path) => index.get(path))
        .filter((note): note is Note => note !== undefined && tagged(note));
    } else if (tags.length > 0) {
      notes = index
        .all()
        .filter((note) => (prefix === null || note.path.startsWith(prefix)) && tagged(note))
        .sort((left, right) => (left.updated === right.updated ? 0 : left.updated < right.updated ? 1 : -1));
    } else {
      notes = [];
    }
    return notes.slice(0, limit).map((note) => ({ path: note.path, title: note.title, snippet: snippetOf(note.body, wanted), updated: note.updated }));
  }

  private fuse(lists: readonly (readonly string[])[]): string[] {
    const scores = new Map<string, number>();
    for (const list of lists) {
      for (const [rank, path] of list.entries()) scores.set(path, (scores.get(path) ?? 0) + 1 / (FUSION_K + rank + 1));
    }
    const usage = this.db.prepare("SELECT uses, updated FROM vault_notes WHERE path = ?");
    return [...scores.entries()]
      .map(([path, score]) => {
        const row = usage.get(path) as { uses: number; updated: string } | undefined;
        return { path, score: score * (1 + 0.1 * Math.log(1 + (row?.uses ?? 0))), updated: row?.updated ?? "" };
      })
      .sort((left, right) => right.score - left.score || (left.updated === right.updated ? (left.path < right.path ? -1 : 1) : left.updated < right.updated ? 1 : -1))
      .map((entry) => entry.path);
  }

  private rare(wanted: readonly string[]): string[] {
    if (wanted.length <= 2) return [];
    const total = (this.db.prepare("SELECT count(*) AS n FROM vault_notes").get() as { n: number }).n;
    if (total < COMMON_MIN_NOTES) return [];
    const count = this.db.prepare("SELECT count(*) AS n FROM vault_fts WHERE vault_fts MATCH ?");
    const kept = wanted.filter((term) => (count.get(`"${term}"`) as { n: number }).n <= total * COMMON_SHARE);
    return kept.length === wanted.length ? [] : kept;
  }

  private match(wanted: readonly string[], rare: readonly string[], prefix: string | null, limit: number | null, boosted = true): string[] {
    const quoted = wanted.map((term) => `"${term}"`);
    const need = wanted.length <= 2 ? wanted.length : Math.ceil(wanted.length / 2);
    const group = (terms: readonly string[]): string => `SELECT rowid FROM (${terms.map(() => "SELECT rowid FROM vault_fts WHERE vault_fts MATCH ?").join(" UNION ALL ")}) GROUP BY rowid HAVING count(*) >= ?`;
    const rareQuoted = rare.map((term) => `"${term}"`);
    const enough = rare.length === 0 ? group(quoted) : `${group(quoted)} UNION ${group(rare)}`;
    const sql = `
SELECT n.path AS path FROM vault_fts JOIN vault_notes n ON n.rowid = vault_fts.rowid
WHERE vault_fts MATCH ?
  AND +vault_fts.rowid IN (${enough})
  ${prefix === null ? "" : "AND substr(n.path, 1, ?) = ?"}
ORDER BY ${rare.map(() => "(n.rowid IN (SELECT rowid FROM vault_fts WHERE vault_fts MATCH ?))").join(" + ") || "(0 + 0)"} DESC, bm25(vault_fts, 10.0, 8.0, 5.0, 1.0) * (CASE WHEN substr(n.path, 1, 6) = 'Notes/' THEN ${String(NOTES_LAYER_WEIGHT)} ELSE 1 END)${boosted ? " * (1 + 0.1 * ln(1 + n.uses))" : ""}, n.updated DESC, n.path
${limit === null ? "" : "LIMIT ?"}`;
    const params: (string | number)[] = [quoted.join(" OR "), ...quoted, need];
    if (rare.length > 0) params.push(...rareQuoted, Math.ceil(rare.length / 2));
    if (prefix !== null) params.push(prefix.length, prefix);
    params.push(...rareQuoted);
    if (limit !== null) params.push(limit);
    return (this.db.prepare(sql).all(...params) as { path: string }[]).map((row) => row.path);
  }

  private column(path: string, column: "tidied_version" | "job_version" | "last_used"): string | null {
    if (!this.live()) return null;
    const row = this.db.prepare(`SELECT ${column} AS value FROM vault_notes WHERE path = ?`).get(path) as { value: string | null } | undefined;
    return row?.value ?? null;
  }

  private mark(notes: readonly NoteVersion[], sql: string): void {
    withTransaction(this.db, () => {
      if (!this.live()) return;
      const mark = this.db.prepare(sql);
      for (const note of notes) mark.run(note.version, note.path);
    });
  }

  private delete(path: string): void {
    this.db.prepare("DELETE FROM vault_fts WHERE rowid IN (SELECT rowid FROM vault_notes WHERE path = ?)").run(path);
    this.db.prepare("DELETE FROM vault_notes WHERE path = ?").run(path);
  }

  private live(): boolean {
    return this.setting(INDEX_ROOT_SETTING) === JSON.stringify(this.root);
  }

  private setting(key: string): unknown {
    return (this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value?: unknown } | undefined)?.value;
  }

  private store(key: string, value: string): void {
    this.db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }
}

function text(value: string): string {
  return terms(value, VAULT_TERMS).join(" ");
}

function snippetOf(body: string, wanted: readonly string[]): string {
  const lower = body.toLowerCase();
  const hits = wanted.map((term) => lower.indexOf(term)).filter((at) => at >= 0);
  const at = hits.length === 0 ? 0 : Math.min(...hits);
  const start = Math.max(0, at - SNIPPET_RADIUS);
  const end = Math.min(body.length, at + SNIPPET_RADIUS);
  const clipped = body.slice(start, end).replace(/\s+/gu, " ").trim();
  return `${start > 0 ? "…" : ""}${clipped}${end < body.length ? "…" : ""}`;
}
