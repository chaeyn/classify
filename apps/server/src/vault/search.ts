import type { DatabaseSync } from "node:sqlite";
import { withTransaction } from "../db/database.js";
import { terms } from "../memory/rank.js";
import type { NoteIndex } from "./note-index.js";
import type { Note, NoteMeta } from "./note.js";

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
const NOTES_LAYER_WEIGHT = 1.25;
const RARE_TERM_MIN = 2;
const RARE_TERM_FRACTION = 0.01;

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
    if (!this.live()) return [];
    if (!this.hasWork(notes, present)) return [];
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

  search(
    index: NoteIndex,
    query: string,
    limit: number,
    folder: string | undefined,
    complete: boolean,
    semantic: readonly string[] | null = null,
    rewritten: string | null = null,
    notesFolder = "Notes",
    bodyOf: (path: string) => string = () => "",
  ): SearchHit[] {
    const words = query.toLowerCase().split(/\s+/u).filter((word) => word.length > 0);
    const tags = words.filter((word) => word.startsWith("#") && word.length > 1).map((word) => word.slice(1));
    const wanted = queryTerms(words.filter((word) => !word.startsWith("#") || word.length === 1).join(" "));
    const again = rewritten === null ? [] : queryTerms(rewritten);
    const other = again.length === 0 || [...again].sort().join(" ") === [...wanted].sort().join(" ") ? null : again;
    const prefix = folder === undefined || folder.length === 0 ? null : `${folder}/`;
    const tagged = (note: NoteMeta): boolean => {
      const have = note.tags.map((tag) => tag.toLowerCase());
      return tags.every((tag) => have.some((one) => one === tag || one.startsWith(`${tag}/`)));
    };
    let notes: NoteMeta[];
    if (wanted.length > 0 && (semantic !== null || other !== null)) {
      const keep = (path: string): NoteMeta | undefined => {
        const note = index.get(path);
        return note !== undefined && (prefix === null || path.startsWith(prefix)) && tagged(note) ? note : undefined;
      };
      const depth = tags.length === 0 && complete ? FUSION_DEPTH : null;
      const lists = [
        this.match(wanted, prefix, depth, false, notesFolder),
        ...(other === null ? [] : [this.match(other, prefix, depth, false, notesFolder)]),
        ...(semantic === null ? [] : [semantic]),
      ];
      notes = this.fuse(lists.map((paths) => paths.filter((path) => keep(path) !== undefined).slice(0, FUSION_DEPTH)))
        .map(keep)
        .filter((note): note is NoteMeta => note !== undefined);
    } else if (wanted.length > 0) {
      notes = this.match(wanted, prefix, tags.length === 0 && complete ? limit : null, true, notesFolder)
        .map((path) => index.get(path))
        .filter((note): note is NoteMeta => note !== undefined && tagged(note));
    } else if (tags.length > 0) {
      notes = index
        .all()
        .filter((note) => (prefix === null || note.path.startsWith(prefix)) && tagged(note))
        .sort((left, right) => (left.updated === right.updated ? 0 : left.updated < right.updated ? 1 : -1));
    } else {
      notes = [];
    }
    const shown = other === null ? wanted : [...wanted, ...other];
    return notes.slice(0, limit).map((note) => ({ path: note.path, title: note.title, snippet: snippetOf(bodyOf(note.path), shown), updated: note.updated }));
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

  private match(wanted: readonly string[], prefix: string | null, limit: number | null, boosted = true, notesFolder = "Notes"): string[] {
    const quoted = wanted.map((term) => `"${term}"`);
    const need = wanted.length <= 2 ? wanted.length : Math.ceil(wanted.length / 2);
    const rare = this.rareTerms(wanted);
    const notes = `${notesFolder}/`;
    const each = quoted.map(() => "SELECT rowid, ? AS rare FROM vault_fts WHERE vault_fts MATCH ?").join(" UNION ALL ");
    const rareGate = rare.size === 0 ? "" : "OR (substr(n.path, 1, ?) = ? AND h.rare >= 1)";
    const layer =
      rare.size === 0 ? "1" : `CASE WHEN substr(n.path, 1, ?) = ? AND h.rare >= 1 THEN ${String(NOTES_LAYER_WEIGHT)} ELSE 1 END`;
    const sql = `
WITH h AS (SELECT rowid, count(*) AS matched, sum(rare) AS rare FROM (${each}) GROUP BY rowid)
SELECT n.path AS path FROM vault_fts JOIN vault_notes n ON n.rowid = vault_fts.rowid JOIN h ON h.rowid = vault_fts.rowid
WHERE vault_fts MATCH ?
  AND (h.matched >= ? ${rareGate})
  ${prefix === null ? "" : "AND substr(n.path, 1, ?) = ?"}
ORDER BY bm25(vault_fts, 10.0, 8.0, 5.0, 1.0) * ${layer}${boosted ? " * (1 + 0.1 * ln(1 + n.uses))" : ""}, n.updated DESC, n.path
${limit === null ? "" : "LIMIT ?"}`;
    const params: (string | number)[] = wanted.flatMap((term, index) => [rare.has(term) ? 1 : 0, quoted[index] ?? ""]);
    params.push(quoted.join(" OR "), need);
    if (rare.size > 0) params.push(notes.length, notes);
    if (prefix !== null) params.push(prefix.length, prefix);
    if (rare.size > 0) params.push(notes.length, notes);
    if (limit !== null) params.push(limit);
    return (this.db.prepare(sql).all(...params) as { path: string }[]).map((row) => row.path);
  }

  private rareTerms(wanted: readonly string[]): Set<string> {
    const total = (this.db.prepare("SELECT count(*) AS n FROM vault_notes").get() as { n: number }).n;
    const line = Math.max(RARE_TERM_MIN, Math.ceil(total * RARE_TERM_FRACTION));
    const count = this.db.prepare("SELECT count(*) AS n FROM vault_fts WHERE vault_fts MATCH ?");
    const rare = new Set<string>();
    for (const term of wanted) {
      const have = (count.get(`"${term}"`) as { n: number }).n;
      if (have > 0 && have <= line) rare.add(term);
    }
    return rare;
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

  private hasWork(notes: readonly Note[], present?: ReadonlySet<string>): boolean {
    const known = this.db.prepare("SELECT version FROM vault_notes WHERE path = ?");
    for (const note of notes) {
      const row = known.get(note.path) as { version: string } | undefined;
      if (row?.version !== note.version) return true;
    }
    if (present === undefined) return false;
    for (const { path } of this.db.prepare("SELECT path FROM vault_notes").all() as { path: string }[]) {
      if (!present.has(path)) return true;
    }
    return false;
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

function queryTerms(query: string): string[] {
  return [...new Set(terms(query, VAULT_TERMS))].slice(0, MAX_TERMS);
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
