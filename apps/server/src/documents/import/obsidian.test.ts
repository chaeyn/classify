import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { stableJson, type Params } from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { parseImportArgs } from "../../cli/import.js";
import { run, USAGE } from "../../cli/run.js";
import { migrate, openDatabase } from "../../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../../db/temp-database.test-util.js";
import { UsageError } from "../../daemon/errors.js";
import { dataPaths } from "../../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../../daemon/serve.js";
import { removeTempHomes, tempHome } from "../../daemon/temp-home.test-util.js";
import { Hub } from "../../protocol/hub.js";
import { listDocumentRows, type DocumentRow } from "../record.js";
import { closeDocumentStore } from "../store.js";
import { documentImport, runDocumentImport } from "./core.js";
import { readObsidianVault, UNLINKED_TITLE, type ObsidianVault } from "./obsidian.js";
import type { ConvertedDocument } from "./types.js";

const PNG = Buffer.from("png-bytes-example");
const PNG_HASH = createHash("sha256").update(PNG).digest("hex");
const STAMP = new Date("2024-06-01T00:00:00.000Z");
const databases: DatabaseSync[] = [];
const vaults: string[] = [];
const running: RunningDaemon[] = [];
const quiet = (): void => undefined;

afterEach(async () => {
  for (const db of databases.splice(0)) {
    closeDocumentStore(db);
    db.close();
  }
  removeTempDirs();
  for (const daemon of running.splice(0)) await daemon.close();
  for (const dir of vaults.splice(0)) rmSync(dir, { recursive: true, force: true });
  removeTempHomes();
});

const GUIDE = `---
tags:
  - alpha
  - beta
aliases: Nickname
published: true
count: 3
site: https://example.com/spec
when: 2026-01-02
contact: person@example.com
phone: "+1 555 0100"
---
Alpha page.
See [[./Solo|Relative]].
`;

const LINKS = [
  "See [[other/Guide|Exact]].",
  "See [[Solo|Unique]].",
  "See [[Guide|Ambiguous]].",
  "See [[Guide.md|File]].",
  "See [[Nickname|Alias]].",
  "See [[./docs/Solo|Dotted]].",
  "See [[missing/Guide|Missed]].",
  "See [[Solo#Heading|Head]].",
  "See [[Solo#^blockid|Block]].",
  "See [Markdown](other/Guide.md).",
  "See [Hash](docs/Solo.md#Section).",
  "See [Web](https://example.com/spec).",
  "See ![[shot.png]].",
  "See ![[shot.png|300]].",
  "See ![](shot.png).",
  "See ![[Solo|Embed]].",
  "See [[Missing page]].",
  "```dataview",
  "TABLE [[Inside]]",
  "```",
  "Keep `[[Solo]]` as code.",
  "Words stay.",
  "",
].join("\n");

const BROKEN = `---
[broken
---
Broken front matter stays.
`;

function world(): {
  db: DatabaseSync;
  call: (params: Params<"document.import">) => Promise<ReturnType<typeof documentImport>>;
} {
  const file = tempDatabaseFile();
  const db = openDatabase(file);
  migrate(db);
  databases.push(db);
  const dataDir = dirname(file);
  const now = (): Date => new Date("2026-01-02T03:04:05.000Z");
  const hub = new Hub(db);
  const call = (params: Params<"document.import">): Promise<ReturnType<typeof documentImport>> =>
    Promise.resolve(documentImport(db, dataDir, now, hub, params));
  return { db, call };
}

function writeText(root: string, rel: string, text: string): void {
  const path = join(root, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function writeBytes(root: string, rel: string, bytes: Buffer): void {
  const path = join(root, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
}

function restamp(root: string, when: Date): void {
  const dirs: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        walk(path);
        dirs.push(path);
        continue;
      }
      utimesSync(path, when, when);
    }
  };
  walk(root);
  for (const dir of dirs.reverse()) utimesSync(dir, when, when);
  utimesSync(root, when, when);
}

function exampleVault(): string {
  const root = mkdtempSync(join(tmpdir(), "classify-vault-"));
  vaults.push(root);
  writeText(root, ".obsidian/app.json", "{}\n");
  writeText(root, ".trash/old.md", "Old.\n");
  writeText(root, ".secret.md", "Hidden.\n");
  writeText(root, ".hidden/secret.txt", "Hidden file.\n");
  writeText(root, "docs/Guide.md", GUIDE);
  writeText(root, "docs/Solo.md", "Only solo.\n");
  writeText(root, "docs/deep/page.md", "Deep page.\n");
  writeText(root, "other/Guide.md", "Other guide.\n");
  mkdirSync(join(root, "other/docs"));
  writeText(root, "links.md", LINKS);
  writeText(root, "broken.md", BROKEN);
  writeBytes(root, "shot.png", PNG);
  writeText(root, "loose.canvas", "{\"nodes\":[]}\n");
  writeBytes(root, "spare.bin", Buffer.from([1, 2, 3, 4]));
  symlinkSync(join(root, "docs/Solo.md"), join(root, "alias.md"));
  restamp(root, STAMP);
  return root;
}

function wideVault(): string {
  const root = mkdtempSync(join(tmpdir(), "classify-vault-"));
  vaults.push(root);
  const pages = join(root, "pages");
  mkdirSync(pages);
  for (let index = 0; index < 300; index += 1) {
    const name = `doc-${index.toString().padStart(3, "0")}.md`;
    writeFileSync(join(pages, name), `Document ${String(index)}.\n`);
  }
  restamp(root, STAMP);
  return root;
}

function snapshotVault(root: string): string {
  const lines: string[] = [];
  const walk = (dir: string, rel: string): void => {
    const entries = readdirSync(dir, { withFileTypes: true });
    entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
    for (const entry of entries) {
      const path = join(dir, entry.name);
      const child = rel.length === 0 ? entry.name : `${rel}/${entry.name}`;
      const info = lstatSync(path);
      if (entry.isSymbolicLink()) {
        lines.push(`link ${child} ${String(info.mtimeMs)}`);
        continue;
      }
      if (entry.isDirectory()) {
        lines.push(`dir ${child} ${String(info.mtimeMs)}`);
        walk(path, child);
        continue;
      }
      const hash = createHash("sha256").update(readFileSync(path)).digest("hex");
      lines.push(`file ${child} ${String(info.mtimeMs)} ${hash}`);
    }
  };
  lines.push(`root ${String(lstatSync(root).mtimeMs)}`);
  walk(root, "");
  return lines.join("\n");
}

function page(vault: ObsidianVault, sourceId: string): ConvertedDocument {
  const found = vault.reader.documents().find((item) => item.sourceId === sourceId);
  if (found === undefined) throw new Error(`missing document ${sourceId}`);
  return found;
}

function sourceOf(sourceId: string): string {
  return encodeURIComponent(sourceId);
}

function rowByTitle(rows: readonly DocumentRow[], title: string): DocumentRow {
  const found = rows.find((row) => row.title === title);
  if (found === undefined) throw new Error(`missing row ${title}`);
  return found;
}

function parentTitle(rows: readonly DocumentRow[], row: DocumentRow): string | null {
  if (row.parent === null) return null;
  const parent = rows.find((item) => item.id === row.parent);
  return parent === undefined ? null : parent.title;
}

describe("obsidian vault reader", () => {
  it("imports the synthetic vault, keeps the folder, and changes nothing on the next run", async () => {
    const root = exampleVault();
    const before = snapshotVault(root);
    const loaded = await readObsidianVault(root, "Example");
    const reader = loaded.reader;
    const links = page(loaded, "links.md");
    const guide = page(loaded, "docs/Guide.md");
    const exact = `[Exact](maru://source/${sourceOf("other/Guide.md")})`;
    const unique = `[Unique](maru://source/${sourceOf("docs/Solo.md")})`;
    const ambiguous = `[Ambiguous](maru://source/${sourceOf("docs/Guide.md")})`;
    const alias = `[Alias](maru://source/${sourceOf("docs/Guide.md")})`;
    const dotted = `[Dotted](maru://source/${sourceOf("docs/Solo.md")})`;
    const missed = `[Missed](maru://source/${sourceOf("missing:missing/Guide")})`;
    const head = `[Head](maru://source/${sourceOf("docs/Solo.md")}#Heading)`;
    const block = `[Block](maru://source/${sourceOf("docs/Solo.md")}) ^blockid`;
    const markdown = `[Markdown](maru://source/${sourceOf("other/Guide.md")})`;
    const hash = `[Hash](maru://source/${sourceOf("docs/Solo.md")}#Section)`;
    const relative = `[Relative](maru://source/${sourceOf("docs/Solo.md")})`;

    expect(links.body).toContain(exact);
    expect(links.body).toContain(unique);
    expect(links.body).toContain(ambiguous);
    expect(links.body).toContain(`[File](maru://source/${sourceOf("docs/Guide.md")})`);
    expect(links.body).toContain(alias);
    expect(links.body).toContain(dotted);
    expect(links.body).toContain(missed);
    expect(links.body).not.toContain(`[Missed](maru://source/${sourceOf("docs/Guide.md")})`);
    expect(links.body).toContain(head);
    expect(links.body).toContain(block);
    expect(links.body).toContain(markdown);
    expect(links.body).toContain(hash);
    expect(links.body).toContain("[Web](https://example.com/spec)");
    expect(links.body).toContain(`![shot.png](maru://media/${PNG_HASH})`);
    expect(links.body).toContain(`![](maru://media/${PNG_HASH})`);
    expect(links.body).not.toContain("|300");
    expect(links.body).toContain(`![Embed](maru://source/${sourceOf("docs/Solo.md")})`);
    expect(links.body).toContain(`[Missing page](maru://source/${sourceOf("missing:Missing page")})`);
    expect(links.body).toContain("```dataview\nTABLE [[Inside]]\n```");
    expect(links.body).toContain("`[[Solo]]`");
    expect(guide.body).toContain(relative);
    expect(guide.body).not.toContain("aliases:");
    expect(guide.body.startsWith("Alpha page.")).toBe(true);
    expect(guide.title).toBe("Guide");
    expect(guide.props).toEqual({
      tags: ["alpha", "beta"],
      aliases: ["Nickname"],
      published: true,
      count: 3,
      site: "https://example.com/spec",
      when: { start: "2026-01-02" },
      contact: "person@example.com",
      phone: "+1 555 0100",
    });
    expect(guide.parentSourceId).toBe("docs");
    expect(guide.created).toBe(guide.updated);
    expect(guide.created).toBe(new Date(lstatSync(join(root, "docs/Guide.md")).mtimeMs).toISOString());
    expect(page(loaded, "docs").body).toBe("");
    expect(page(loaded, "docs").props).toEqual({ path: "docs" });
    expect(page(loaded, "other/docs").props).toEqual({ path: "other/docs" });
    expect(page(loaded, "docs/deep/page.md").parentSourceId).toBe("docs/deep");
    expect(page(loaded, "broken.md").body).toContain("Broken front matter stays.");
    expect(page(loaded, "broken.md").body).toContain("[broken");

    const loose = reader.documents().find((item) => item.title === UNLINKED_TITLE);
    if (loose === undefined) throw new Error("unlinked document is missing");
    expect(loose.body).toContain("loose.canvas");
    expect(loose.body).toContain("spare.bin");
    expect(loose.body).not.toContain("shot.png");
    expect(loose.attachments).toEqual([{ name: "loose.canvas" }, { name: "spare.bin" }]);
    expect(loaded.media.map((item) => item.name).sort()).toEqual(["loose.canvas", "shot.png", "spare.bin"]);
    expect(loaded.media.some((item) => item.name === "shot.png" && readFileSync(item.source).equals(PNG))).toBe(true);

    const skipped = reader.skipped();
    expect(skipped.find((item) => item.rule === ".obsidian")?.count).toBe(1);
    expect(skipped.find((item) => item.rule === ".trash")?.count).toBe(1);
    expect(skipped.find((item) => item.rule === "hidden")?.count).toBe(2);
    expect(skipped.find((item) => item.rule === "symlink")?.count).toBe(1);
    expect(skipped.find((item) => item.rule === "block id")?.count).toBe(1);
    const ambiguousName = skipped.find((item) => item.rule === "ambiguous name" && item.title?.startsWith("Guide ("));
    expect(ambiguousName?.title).toBe("Guide (docs/Guide.md, also other/Guide.md)");
    expect(ambiguousName?.sourceId).toBe("docs/Guide.md");
    expect(reader.brokenTargets()).toContain("missing:Missing page");
    expect(reader.brokenTargets()).toContain("missing:missing/Guide");

    const folderChildren = reader
      .documents()
      .filter((item) => item.parentSourceId === "docs")
      .sort((left, right) => (left.position < right.position ? -1 : left.position > right.position ? 1 : 0));
    expect(folderChildren.map((item) => item.sourceId)).toEqual(["docs/Guide.md", "docs/Solo.md", "docs/deep"]);

    const { db, call } = world();
    const first = await runDocumentImport(reader, call);
    if (first.pass !== "PASS") throw new Error(first.report ?? "import failed");
    expect(first.created).toBeGreaterThan(0);
    const rows = listDocumentRows(db);
    const storedGuide = rows.find((row) => row.body.includes("Alpha page."));
    if (storedGuide === undefined) throw new Error("stored guide is missing");
    expect(storedGuide.props).toBe(stableJson(guide.props));
    expect(parentTitle(rows, storedGuide)).toBe("docs");
    expect(parentTitle(rows, rowByTitle(rows, UNLINKED_TITLE))).toBe("Vault: Example");
    const storedLinks = rowByTitle(rows, "links");
    expect(storedLinks.body).toContain(`maru://media/${PNG_HASH}`);
    expect(storedLinks.body).toContain("^blockid");
    expect(storedLinks.body).toContain("[[Inside]]");
    expect(storedLinks.body).toContain(`[Exact](maru://document/`);
    expect(storedLinks.body).toContain(`[Missed](maru://source/${sourceOf("missing:missing/Guide")})`);
    expect(storedLinks.body).toContain(`[Missing page](maru://source/${sourceOf("missing:Missing page")})`);
    expect(storedLinks.body).not.toContain(`maru://source/${sourceOf("docs/Solo.md")}`);
    expect(first.report).toContain("ambiguous name");
    expect(first.report).toContain("docs/Guide.md");
    expect(first.report).toContain("other/Guide.md");
    expect(first.report).toContain("block id");
    expect(first.report).toContain(".obsidian");
    const again = await readObsidianVault(root, "Example");
    const second = await runDocumentImport(again.reader, call);
    expect(second.pass).toBe("PASS");
    expect(second.created).toBe(0);
    expect(second.updated).toBe(0);
    expect(snapshotVault(root)).toBe(before);
  });
});

describe("maru import obsidian", () => {
  it("rejects a missing label or folder before it talks to the daemon", async () => {
    expect(USAGE).toContain("import obsidian --label <label> --from <vault folder> [--dry-run]");
    expect(() => parseImportArgs(["obsidian"])).toThrow(UsageError);
    const root = exampleVault();
    expect(parseImportArgs(["obsidian", "--label=Example", `--from=${root}`, "--dry-run"])).toEqual({
      source: "obsidian",
      label: "Example",
      from: root,
      dryRun: true,
    });
    const { home, dataDir } = tempHome();
    const env = { MARU_HOME: dataDir, HOME: home };
    const missingLabel = await run(["import", "obsidian", "--from", root], { env, home });
    expect(missingLabel.exitCode).toBe(2);
    expect(missingLabel.stderr).toContain("--label");
    const missingFolder = await run(["import", "obsidian", "--label", "Example", "--from", join(home, "absent")], { env, home });
    expect(missingFolder.exitCode).toBe(2);
    expect(missingFolder.stderr).toContain("vault folder is missing");
    const file = join(home, "not-a-folder");
    writeFileSync(file, "text\n");
    const notFolder = await run(["import", "obsidian", "--label", "Example", "--from", file], { env, home });
    expect(notFolder.exitCode).toBe(2);
    expect(notFolder.stderr).toContain("must be a vault folder");
  });

  it("prints a dry run, then PASS, and stores media without touching the vault", async () => {
    const root = exampleVault();
    const before = snapshotVault(root);
    const { home, dataDir } = tempHome();
    const env = { MARU_HOME: dataDir, HOME: home };
    const cli = (argv: string[]): ReturnType<typeof run> => run(argv, { env, home });
    const dry = await cli(["import", "obsidian", "--label", "Example", "--from", root, "--dry-run"]);
    expect(dry.exitCode).toBe(0);
    expect(dry.stdout).toContain("pages:");
    expect(dry.stdout).toContain("attachments:");
    expect(dry.stdout).toContain("internal links:");
    expect(dry.stdout).toContain("skipped .obsidian:");
    expect(dry.stdout.trim().endsWith("dry run")).toBe(true);
    expect(dry.stdout).not.toContain("PASS");
    expect(snapshotVault(root)).toBe(before);

    const daemon = await startDaemon({ dataDir, port: 0, home, platform: "linux", stderr: quiet });
    running.push(daemon);
    const first = await cli(["import", "obsidian", "--label", "Example", "--from", root]);
    expect(first.exitCode, first.stdout).toBe(0);
    expect(first.stdout.trim().endsWith("PASS")).toBe(true);
    const db = openDatabase(dataPaths(dataDir).databasePath);
    try {
      const row = db.prepare("SELECT id FROM media WHERE id = ?").get(PNG_HASH);
      expect(row).toBeDefined();
    } finally {
      db.close();
    }
    expect(snapshotVault(root)).toBe(before);
    const second = await cli(["import", "obsidian", "--label", "Example", "--from", root]);
    expect(second.exitCode, second.stdout).toBe(0);
    expect(second.stdout).toContain("Created: 0");
    expect(second.stdout).toContain("Updated: 0");
    expect(second.stdout.trim().endsWith("PASS")).toBe(true);
    expect(snapshotVault(root)).toBe(before);
  }, 90_000);

  it("imports 300 documents and reports no changes on the next run", async () => {
    const root = wideVault();
    const before = snapshotVault(root);
    const { home, dataDir } = tempHome();
    const env = { MARU_HOME: dataDir, HOME: home };
    const daemon = await startDaemon({ dataDir, port: 0, home, platform: "linux", stderr: quiet });
    running.push(daemon);
    const cli = (argv: string[]): ReturnType<typeof run> => run(argv, { env, home });
    const dry = await cli(["import", "obsidian", "--label", "Wide", "--from", root, "--dry-run"]);
    expect(dry.exitCode).toBe(0);
    expect(dry.stdout).toContain("pages: 301");
    expect(dry.stdout.trim().endsWith("dry run")).toBe(true);
    const first = await cli(["import", "obsidian", "--label", "Wide", "--from", root]);
    expect(first.exitCode, first.stdout).toBe(0);
    expect(first.stdout.trim().endsWith("PASS")).toBe(true);
    const second = await cli(["import", "obsidian", "--label", "Wide", "--from", root]);
    expect(second.exitCode, second.stdout).toBe(0);
    expect(second.stdout).toContain("Created: 0");
    expect(second.stdout).toContain("Updated: 0");
    expect(second.stdout.trim().endsWith("PASS")).toBe(true);
    expect(snapshotVault(root)).toBe(before);
  }, 120_000);
});
