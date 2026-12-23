import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { ImportStage } from "@chaeyn/classify-protocol";
import { migrate, openDatabase } from "../../db/database.js";
import { DATABASE_FILENAME } from "../../daemon/paths.js";
import { removeTempHomes, tempHome } from "../../daemon/temp-home.test-util.js";
import { emptyPlan, type AgentSource } from "./registry.js";
import { runAgentImport, type RunAgentImportInput } from "./run.js";

const NOW = "2026-01-02T03:04:05.000Z";
const LATER = "2030-05-06T00:00:00.000Z";
const SECRET = "fixture-secret-value";
const AUTH = "fixture-auth-value";
const CREDENTIAL = "fixture-credential-value";

const REPORT = `| Kind | Source | Imported |
| --- | --- | --- |
| notes | 2 | 1 |
| items | 1 | 1 |

Skipped:
- secret notes/secret.md: withheld
`;

afterEach(() => {
  removeTempHomes();
});

describe("runAgentImport", () => {
  it("prints the same report for a dry run and a real run, then adds nothing", async () => {
    const { home, dataDir } = tempHome();
    mkdirSync(dataDir, { recursive: true });
    const root = join(home, "source");
    writeFixture(root);
    const sourceBefore = readFileSync(join(root, "auth.json"), "utf8");
    const db = openDatabase(join(dataDir, DATABASE_FILENAME));
    migrate(db);
    const seen: string[][] = [];
    const events: Progress[] = [];
    const source = fixtureSource(seen);

    try {
      const dry = await runAgentImport(input(db, dataDir, source, root, NOW, true, events));
      expect(dry.report).toBe(REPORT);
      expect(dry.folder).toBe("import/fixture-2026-01-02");
      expect(existsSync(join(dataDir, "import"))).toBe(false);
      expect(sourceRows(db)).toEqual([]);
      expect(auditRows(db)).toEqual([]);
      expect(events.some((event) => event.stage === "writing")).toBe(false);
      expect(events.some((event) => event.stage === "reading")).toBe(true);
      const staged = events.filter((event) => event.stage === "staging");
      expect(staged[0]).toEqual({ stage: "staging", done: 0, total: 3 });
      expect(staged.at(-1)).toEqual({ stage: "staging", done: 3, total: 3 });
      expect(seen[0]).toEqual(["items/b.txt", "notes/a.md", "notes/secret.md"]);

      events.length = 0;
      const real = await runAgentImport(input(db, dataDir, source, root, NOW, false, events));
      expect(real.report).toBe(dry.report);
      expect(real.folder).toBe(dry.folder);
      expect(readFileSync(join(dataDir, real.folder, "report.md"), "utf8")).toBe(REPORT);
      expect(lstatSync(join(dataDir, real.folder, "report.md")).mode & 0o777).toBe(0o600);
      expect(existsSync(join(dataDir, real.folder, "staging"))).toBe(false);
      expect(sourceRows(db)).toEqual([
        { kind: "file", sourceId: "fixture:items/b.txt", rowId: "staged/items/b.txt" },
        { kind: "file", sourceId: "fixture:notes/a.md", rowId: "staged/notes/a.md" },
        { kind: "file", sourceId: "fixture:report", rowId: "import/fixture-2026-01-02/report.md" },
      ]);
      const audit = auditRows(db);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toContain("fixture");
      expect(audit[0]).toContain("dev-1");
      expect(audit[0]).toContain("notes=1/2");
      expect(audit[0]).toContain("items=1/1");
      expect(audit[0]).not.toContain(home);
      expect(audit[0]).not.toContain("notes/");
      expect(events.some((event) => event.stage === "writing")).toBe(true);
      expect(events.filter((event) => event.stage === "writing").at(-1)?.done).toBe(
        events.filter((event) => event.stage === "writing").at(-1)?.total,
      );
      expect(contains(dataDir, SECRET)).toBe(false);
      expect(contains(dataDir, AUTH)).toBe(false);
      expect(contains(dataDir, CREDENTIAL)).toBe(false);
      expect(readFileSync(join(root, "auth.json"), "utf8")).toBe(sourceBefore);

      const reportPath = join(dataDir, real.folder, "report.md");
      const mtime = lstatSync(reportPath).mtimeMs;
      const rows = sourceRows(db);
      plant(dataDir);
      const again = await runAgentImport(input(db, dataDir, source, root, LATER, false, events));
      expect(again.report).toBe(REPORT);
      expect(again.folder).toBe(real.folder);
      expect(sourceRows(db)).toEqual(rows);
      expect(lstatSync(reportPath).mtimeMs).toBe(mtime);
      expect(auditRows(db)).toHaveLength(2);
      expect(existsSync(join(dataDir, "import", "fixture-1999-01-01"))).toBe(false);
      expect(existsSync(join(dataDir, real.folder, "staging"))).toBe(false);
      expect(seen[2]).toEqual(["items/b.txt", "notes/a.md", "notes/secret.md"]);
      expect(contains(dataDir, "killed-old")).toBe(false);
      expect(contains(dataDir, "killed-now")).toBe(false);
    } finally {
      db.close();
    }
  });

  it("fills every declared kind when the reader returns none", async () => {
    const { dataDir } = tempHome();
    mkdirSync(dataDir, { recursive: true });
    const db = openDatabase(join(dataDir, DATABASE_FILENAME));
    migrate(db);
    const source: AgentSource = {
      name: "fixture",
      bot: "refused",
      takesExport: false,
      kinds: ["notes", "items"],
      allow: [],
      read: () => ({ counts: [], skipped: [], records: [] }),
    };
    try {
      const result = await runAgentImport(input(db, dataDir, source, null, NOW, true, []));
      expect(result.report).toBe(`| Kind | Source | Imported |
| --- | --- | --- |
| notes | 0 | 0 |
| items | 0 | 0 |

Skipped:

`);
      expect(existsSync(join(dataDir, "import"))).toBe(false);
    } finally {
      db.close();
    }
  });

  it("names the running source when a second import starts", async () => {
    const { dataDir } = tempHome();
    mkdirSync(dataDir, { recursive: true });
    const db = openDatabase(join(dataDir, DATABASE_FILENAME));
    migrate(db);
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let opened = (): void => undefined;
    const entered = new Promise<void>((resolve) => {
      opened = resolve;
    });
    const waiting: AgentSource = {
      name: "fixture",
      bot: "refused",
      takesExport: false,
      kinds: ["notes"],
      allow: [],
      read: async () => {
        opened();
        await gate;
        return emptyPlan(["notes"]);
      },
    };
    const other: AgentSource = { ...waiting, name: "other", read: () => emptyPlan(["notes"]) };
    const first = runAgentImport(input(db, dataDir, waiting, null, NOW, true, []));
    try {
      await entered;
      await expect(runAgentImport(input(db, dataDir, other, null, NOW, true, []))).rejects.toMatchObject({
        code: "conflict",
        message: "fixture import is already running",
      });
    } finally {
      release();
      await first;
      db.close();
    }
  });
});

interface Progress {
  readonly stage: ImportStage;
  readonly done: number;
  readonly total: number;
}

function input(
  db: DatabaseSync,
  dataDir: string,
  source: AgentSource,
  root: string | null,
  now: string,
  dryRun: boolean,
  events: Progress[],
): RunAgentImportInput {
  return {
    db,
    dataDir,
    now,
    actor: "local",
    source,
    deviceId: "dev-1",
    root,
    exportDir: null,
    dryRun,
    botId: null,
    emit(stage, done, total) {
      events.push({ stage, done, total });
    },
  };
}

function fixtureSource(seen: string[][]): AgentSource {
  return {
    name: "fixture",
    bot: "refused",
    takesExport: false,
    kinds: ["notes", "items"],
    allow: [{ include: "notes/**/*.md" }, { include: "items/*.txt" }],
    read: (reader) => {
      const files = relativeFiles(reader.root);
      seen.push(files);
      expect(files).not.toContain("auth.json");
      expect(files).not.toContain(".credentials.json");
      expect(files).not.toContain("notes/link.md");
      expect(lstatSync(reader.root).mode & 0o777).toBe(0o700);
      expect(lstatSync(join(reader.root, "notes", "a.md")).mode & 0o777).toBe(0o600);
      expect(readFileSync(join(reader.root, "notes", "secret.md"), "utf8")).toBe(`${SECRET}\n`);
      return {
        counts: [
          { kind: "notes", source: 2, imported: 1 },
          { kind: "items", source: 1, imported: 1 },
        ],
        skipped: [{ kind: "secret", item: "notes/secret.md", reason: "withheld" }],
        records: [
          { kind: "file", sourceId: "fixture:notes/a.md", rowId: "staged/notes/a.md" },
          { kind: "file", sourceId: "fixture:items/b.txt", rowId: "staged/items/b.txt" },
        ],
      };
    },
  };
}

function writeFixture(root: string): void {
  mkdirSync(join(root, "notes"), { recursive: true });
  mkdirSync(join(root, "items"), { recursive: true });
  writeFileSync(join(root, "notes", "a.md"), "note\n");
  writeFileSync(join(root, "notes", "secret.md"), `${SECRET}\n`);
  writeFileSync(join(root, "items", "b.txt"), "item\n");
  writeFileSync(join(root, "auth.json"), `${AUTH}\n`);
  writeFileSync(join(root, ".credentials.json"), `${CREDENTIAL}\n`);
  symlinkSync(join(root, "auth.json"), join(root, "notes", "link.md"));
}

function plant(dataDir: string): void {
  for (const folder of ["fixture-1999-01-01", "fixture-2026-01-02"]) {
    const dir = join(dataDir, "import", folder, "staging", "dev-1");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "killed.txt"), folder.endsWith("1999-01-01") ? "killed-old" : "killed-now");
  }
}

function relativeFiles(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const absolute = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(absolute);
        continue;
      }
      if (!entry.isFile()) continue;
      found.push(relative(root, absolute).split(sep).join("/"));
    }
  };
  walk(root);
  found.sort();
  return found;
}

function sourceRows(db: DatabaseSync): { kind: string; sourceId: string; rowId: string }[] {
  return db
    .prepare("SELECT kind, source_id, row_id FROM import_sources ORDER BY source_id")
    .all()
    .map((row) => ({
      kind: String(row.kind),
      sourceId: String(row.source_id),
      rowId: String(row.row_id),
    }));
}

function auditRows(db: DatabaseSync): string[] {
  return db
    .prepare("SELECT target FROM audit WHERE action = 'import.run' ORDER BY id")
    .all()
    .map((row) => String(row.target));
}

function contains(dir: string, needle: string): boolean {
  const bytes = Buffer.from(needle);
  const walk = (current: string): boolean => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const absolute = join(current, entry.name);
      if (entry.isDirectory()) {
        if (walk(absolute)) return true;
        continue;
      }
      if (!entry.isFile()) continue;
      if (readFileSync(absolute).includes(bytes)) return true;
    }
    return false;
  };
  return walk(dir);
}
