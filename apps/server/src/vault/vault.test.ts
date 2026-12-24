import { execFileSync } from "node:child_process";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { readTurnSources } from "../bots/files.js";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { MethodError } from "../protocol/errors.js";
import { systemGit } from "./git.js";
import { VaultHost } from "./host.js";
import { linkBotMemory } from "./memory.js";
import { callVaultTool, type VaultCallContext } from "./tools.js";
import { Vault } from "./vault.js";

const folders: string[] = [];
const databases: DatabaseSync[] = [];
const hosts: VaultHost[] = [];
const vaults: Vault[] = [];
const git = systemGit();

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.close();
  for (const vault of vaults.splice(0)) await vault.close();
  for (const db of databases.splice(0)) db.close();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  removeTempDirs();
});

function tempFolder(): string {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "classify-vault-")));
  folders.push(folder);
  return folder;
}

function database(): DatabaseSync {
  const db = openDatabase(tempDatabaseFile());
  migrate(db);
  databases.push(db);
  return db;
}

async function openVault(root: string, withGit = true): Promise<Vault> {
  if (withGit) execFileSync("git", ["-C", root, "init", "-q"]);
  const vault = await Vault.open({ root, db: database(), git: withGit ? git : null });
  vaults.push(vault);
  return vault;
}

const context: VaultCallContext = {
  author: "Test Bot",
  bot: null,
  canWrite: true,
  now: () => new Date("2026-01-02T03:04:05.000Z"),
  refusal: () => null,
};

function call(vault: Vault, tool: Parameters<typeof callVaultTool>[1], args: Record<string, unknown>): Promise<Record<string, unknown>> {
  return callVaultTool(vault, tool, args, context) as Promise<Record<string, unknown>>;
}

async function refused(work: Promise<unknown>): Promise<MethodError> {
  try {
    await work;
  } catch (error) {
    if (error instanceof MethodError) return error;
    throw error;
  }
  throw new Error("the call was not refused");
}

function settledHeap(): number {
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as (options: { type: "major"; execution: "sync"; flavor: "last-resort" }) => void;
  collect({ type: "major", execution: "sync", flavor: "last-resort" });
  collect({ type: "major", execution: "sync", flavor: "last-resort" });
  return process.memoryUsage().heapUsed;
}

function lastAuthor(root: string, path: string): string {
  return execFileSync("git", ["-C", root, "log", "-1", "--format=%an", "--", path], { encoding: "utf8" }).trim();
}

describe("the vault index", () => {
  it("finds links, backlinks, tags, aliases, and tasks the way Obsidian reads them", async () => {
    const root = tempFolder();
    mkdirSync(join(root, "Projects"));
    mkdirSync(join(root, ".obsidian"));
    writeFileSync(join(root, ".obsidian", "Hidden.md"), "[[Plan]]");
    writeFileSync(join(root, "Projects", "Plan.md"), "---\naliases: [Roadmap]\ntags: [work]\n---\n# Plan\n- [ ] ship it\n- [x] draft it\n#urgent\n");
    writeFileSync(join(root, "Daily.md"), "See [[Plan|the plan]], [[Roadmap#Goals]], ![[Projects/Plan]], and [notes](Projects/Plan.md).\n`#notatag`\n");
    writeFileSync(join(root, "Other.md"), "Nothing here [[Missing]]");
    const vault = await openVault(root, false);

    expect(vault.index.paths().sort()).toEqual(["Daily.md", "Other.md", "Projects/Plan.md"]);
    const plan = await call(vault, "read_document", { path: "Projects/Plan" });
    expect(plan).toMatchObject({ title: "Plan", tags: ["work", "urgent"], props: { aliases: ["Roadmap"] } });
    expect(plan["tasks"]).toEqual([
      { line: 2, text: "ship it", done: false },
      { line: 3, text: "draft it", done: true },
    ]);
    expect(plan["backlinks"]).toEqual(["Daily.md"]);
    const daily = await call(vault, "read_document", { path: "Daily" });
    expect(daily["tags"]).toEqual([]);
    expect(daily["links"]).toEqual([
      { target: "Plan", embed: false, path: "Projects/Plan.md" },
      { target: "Roadmap", embed: false, path: "Projects/Plan.md" },
      { target: "Projects/Plan", embed: true, path: "Projects/Plan.md" },
      { target: "Projects/Plan.md", embed: false, path: "Projects/Plan.md" },
    ]);
    const other = await call(vault, "read_document", { path: "Other" });
    expect(other["links"]).toEqual([{ target: "Missing", embed: false, path: null }]);

    expect(await call(vault, "list_documents", { tasks: "open" })).toMatchObject({
      items: [{ path: "Projects/Plan.md", line: 2, text: "ship it", done: false }],
    });
    expect(await call(vault, "list_documents", { tag: "#work" })).toMatchObject({ items: [{ path: "Projects/Plan.md" }] });
    expect(await call(vault, "list_documents", {})).toMatchObject({
      items: [{ kind: "folder", path: "Projects" }, { path: "Daily.md" }, { path: "Other.md" }],
    });
    expect(await call(vault, "search_documents", { query: "ship #work" })).toMatchObject({ documents: [{ path: "Projects/Plan.md" }] });
    expect(await call(vault, "read_document", { path: "Plan" })).toMatchObject({ path: "Projects/Plan.md" });
  });

  it("keeps only note metadata in the index and reads note text on demand", async () => {
    const root = tempFolder();
    writeFileSync(join(root, "Large.md"), `needle ${"text ".repeat(2000)}`);
    const vault = await openVault(root, false);

    const indexed = vault.index.get("Large.md");
    expect(indexed).toMatchObject({ path: "Large.md", title: "Large" });
    expect(indexed === undefined ? "" : JSON.stringify(indexed)).not.toContain("needle");

    const read = await call(vault, "read_document", { path: "Large" });
    expect(read["body"]).toContain("needle");
    const found = await call(vault, "search_documents", { query: "needle" });
    expect(found["documents"]).toMatchObject([{ path: "Large.md" }]);
    expect((found["documents"] as { snippet: string }[])[0]?.snippet).toContain("needle");
  });

  it("does not keep a large note body alive in the index", async () => {
    const root = tempFolder();
    const body = `${"word ".repeat(1_200_000)}\n- [ ] ${"task ".repeat(20_000)}\n[[${"link ".repeat(2_000)}]]\n`;
    writeFileSync(join(root, "Huge.md"), body);
    const before = settledHeap();
    const vault = await openVault(root, false);
    const after = settledHeap();
    expect(vault.index.get("Huge.md")).toBeDefined();
    expect(after - before).toBeLessThan(3 * 1024 * 1024);
  });

  it("keeps many tasks and links compact in the index", async () => {
    const root = tempFolder();
    const tasks = Array.from({ length: 40 }, (_, index) => `- [ ] follow up ${String(index)} with a longer task line`).join("\n");
    const links = Array.from({ length: 15 }, (_, index) => `[[Note ${String((index + 1) % 300)}]]`).join(" ");
    const body = `${links}\n${tasks}\n`;
    for (let index = 0; index < 300; index += 1) writeFileSync(join(root, `Note ${String(index)}.md`), `# Note ${String(index)}\n\n${body}`);
    const before = settledHeap();
    const vault = await openVault(root, false);
    const after = settledHeap();
    expect(vault.index.get("Note 0.md")?.tasks).toHaveLength(40);
    expect(vault.index.get("Note 0.md")?.links).toHaveLength(15);
    expect(after - before).toBeLessThan(1.5 * 1024 * 1024);
  });

  it("does not watch ignored folders one file at a time", async () => {
    const root = tempFolder();
    writeFileSync(join(root, "Note.md"), "note");
    mkdirSync(join(root, ".git", "objects"), { recursive: true });
    for (let index = 0; index < 3000; index += 1) writeFileSync(join(root, ".git", "objects", `object-${String(index)}`), "x");
    const vault = await openVault(root, false);
    const before = settledHeap();
    vault.watch();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const after = settledHeap();
    expect(after - before).toBeLessThan(1024 * 1024);
  });

  it("watches folders created after the vault opens", async () => {
    const root = tempFolder();
    writeFileSync(join(root, "Note.md"), "note");
    const vault = await openVault(root, false);
    vault.watch();
    await new Promise((resolve) => setTimeout(resolve, 100));
    mkdirSync(join(root, "Folder", "Nested"), { recursive: true });
    await new Promise((resolve) => setTimeout(resolve, 500));
    writeFileSync(join(root, "Folder", "Nested", "Deep.md"), "marigold grows here");
    await expect.poll(() => vault.index.get("Folder/Nested/Deep.md") !== undefined, { timeout: 5000 }).toBe(true);
  });

  it("updates the index when a file changes on disk", async () => {
    const root = tempFolder();
    const vault = await openVault(root, false);
    vault.watch();
    await new Promise((resolve) => setTimeout(resolve, 100));
    writeFileSync(join(root, "Garden.md"), "marigold grows here");
    await expect.poll(() => vault.search("marigold", 5).map((hit) => hit.path), { timeout: 5000 }).toEqual(["Garden.md"]);
    rmSync(join(root, "Garden.md"));
    await expect.poll(() => vault.index.size, { timeout: 5000 }).toBe(0);
  });
});

describe("writing notes", () => {
  it("creates notes, refuses a stale write, and commits each change as the bot", async () => {
    const root = tempFolder();
    const vault = await openVault(root);
    const created = await call(vault, "write_document", { path: "Plan", body: "first", props: { status: "draft" } });
    expect(readFileSync(join(root, "Plan.md"), "utf8")).toBe("---\nstatus: draft\n---\nfirst");
    expect(lastAuthor(root, "Plan.md")).toBe("Test Bot");

    const blind = await refused(call(vault, "write_document", { path: "Plan", body: "blind" }));
    expect(blind.code).toBe("conflict");
    expect(blind.message).toContain("read the note first");

    writeFileSync(join(root, "Plan.md"), "---\nstatus: draft\n---\nedited in Obsidian");
    const stale = await refused(call(vault, "write_document", { path: "Plan", body: "bot text", version: created["version"] }));
    expect(stale.code).toBe("conflict");
    expect(stale.message).toContain("changed since you read it");
    expect(readFileSync(join(root, "Plan.md"), "utf8")).toBe("---\nstatus: draft\n---\nedited in Obsidian");

    const fresh = await call(vault, "read_document", { path: "Plan" });
    const updated = await call(vault, "write_document", { path: "Plan", body: "bot text", props: { owner: "bot" }, version: fresh["version"] });
    expect(updated["props"]).toEqual({ status: "draft", owner: "bot" });
    const edited = await call(vault, "edit_document", { path: "Plan", old_text: "bot text", new_text: "bot text, edited" });
    expect(edited["body"]).toBe("bot text, edited");

    const escape = await refused(call(vault, "write_document", { path: "../outside", body: "no" }));
    expect(escape.code).toBe("invalid_params");
    const hidden = await refused(call(vault, "write_document", { path: ".obsidian/app", body: "no" }));
    expect(hidden.code).toBe("invalid_params");
  });

  it("moves a note and puts a deleted note in the trash, each as one commit", async () => {
    const root = tempFolder();
    const vault = await openVault(root);
    await call(vault, "write_document", { path: "Plan", body: "text" });
    await call(vault, "move_document", { path: "Plan", to: "Archive/Plan" });
    expect(existsSync(join(root, "Archive", "Plan.md"))).toBe(true);
    expect(existsSync(join(root, "Plan.md"))).toBe(false);
    const removed = await call(vault, "delete_document", { path: "Archive/Plan" });
    expect(removed).toEqual({ path: "Archive/Plan.md", trashedTo: ".trash/Archive/Plan.md" });
    expect(readFileSync(join(root, ".trash", "Archive", "Plan.md"), "utf8")).toBe("text");
    await vault.idle();
    const log = execFileSync("git", ["-C", root, "log", "--format=%an %s"], { encoding: "utf8" }).trim().split("\n");
    expect(log).toEqual(["Test Bot delete Archive/Plan.md", "Test Bot move Plan.md to Archive/Plan.md", "Test Bot write Plan.md"]);
  });

  it("never overwrites a file it cannot read, and keeps every trashed copy", async () => {
    const root = tempFolder();
    const vault = await openVault(root, false);
    writeFileSync(join(root, "Big.md"), "x".repeat(9 * 1024 * 1024));
    expect((await refused(call(vault, "write_document", { path: "Big", body: "small" }))).code).toBe("conflict");
    await call(vault, "write_document", { path: "Small", body: "s" });
    expect((await refused(call(vault, "move_document", { path: "Small", to: "Big" }))).code).toBe("conflict");
    expect(readFileSync(join(root, "Big.md"), "utf8").length).toBe(9 * 1024 * 1024);

    writeFileSync(join(root, "Note.MD"), "first");
    await vault.rescan();
    await call(vault, "delete_document", { path: "Note.MD" });
    writeFileSync(join(root, "Note.MD"), "second");
    await vault.rescan();
    await call(vault, "delete_document", { path: "Note.MD" });
    expect(readFileSync(join(root, ".trash", "Note.MD"), "utf8")).toBe("first");
    expect(readFileSync(join(root, ".trash", "Note 1.md"), "utf8")).toBe("second");
  });

  it("indexes a symlink loop once and a decomposed Korean file name once", async () => {
    const root = tempFolder();
    mkdirSync(join(root, "sub"));
    writeFileSync(join(root, "sub", "a.md"), "loop");
    symlinkSync("..", join(root, "sub", "loop"));
    writeFileSync(join(root, "회의".normalize("NFD") + ".md"), "meeting");
    const vault = await openVault(root, false);
    expect(vault.search("loop", 20).length).toBe(1);
    const read = await call(vault, "read_document", { path: "회의" });
    expect(read["body"]).toBe("meeting");
    expect(vault.search("meeting", 20).map((hit) => hit.path)).toEqual(["회의.md"]);
  });

  it("refuses writes for a read-only caller", async () => {
    const vault = await openVault(tempFolder(), false);
    await expect(callVaultTool(vault, "add_to_inbox", { text: "x" }, { ...context, canWrite: false })).rejects.toThrow("only search");
  });
});

describe("the vault location", () => {
  it("creates the default vault with a README and a git repository on first start", async () => {
    const home = tempFolder();
    const host = new VaultHost({ db: database(), dataDir: tempFolder(), home, watch: false });
    hosts.push(host);
    const status = await host.status();
    expect(status).toEqual({ path: join(home, "Classify Vault"), git: true, notes: 3 });
    expect(readFileSync(join(home, "Classify Vault", "README.md"), "utf8")).toContain("Obsidian");
    expect(readFileSync(join(home, "Classify Vault", ".gitignore"), "utf8")).toContain(".trash/");
    expect(execFileSync("git", ["-C", status.path, "log", "--format=%s"], { encoding: "utf8" }).trim()).toBe("add Home.md and Index.md\nStart the vault");
  });

  it("asks before it turns an existing vault into a git repository", async () => {
    const db = database();
    const host = new VaultHost({ db, dataDir: tempFolder(), home: tempFolder(), watch: false });
    hosts.push(host);
    await host.status();
    const existing = tempFolder();
    writeFileSync(join(existing, "Kept.md"), "mine");
    const asked = await refused(host.use(existing, false));
    expect(asked.code).toBe("conflict");
    expect(existsSync(join(existing, ".git"))).toBe(false);
    expect(await host.use(existing, true)).toEqual({ path: existing, git: true, notes: 3 });
    const reopened = new VaultHost({ db, dataDir: tempFolder(), watch: false });
    hosts.push(reopened);
    expect((await reopened.status()).path).toBe(existing);
    await reopened.close();
    rmSync(existing, { recursive: true, force: true });
    const missing = new VaultHost({ db, dataDir: tempFolder(), watch: false });
    hosts.push(missing);
    expect((await refused(missing.status())).code).toBe("unavailable");
    expect(existsSync(existing)).toBe(false);
  });
});

describe("bot memory in the vault", () => {
  it("moves memory into Maru/<bot name>/, keeps a backup, and can run twice", async () => {
    const dataDir = tempFolder();
    const memory = join(dataDir, "bots", "bot-1", "memory");
    mkdirSync(join(memory, "notes"), { recursive: true });
    writeFileSync(join(memory, "facts.md"), "- likes tea\n");
    writeFileSync(join(memory, "notes", "trip.md"), "A trip in May\n");
    mkdirSync(join(dataDir, "bots", "bot-2"), { recursive: true });
    const root = tempFolder();
    const vault = await openVault(root);
    const bots = [
      { id: "bot-1", name: "Test Bot" },
      { id: "bot-2", name: "Test Bot" },
    ];

    await linkBotMemory(vault, dataDir, bots);
    await linkBotMemory(vault, dataDir, bots);
    await vault.idle();

    expect(readFileSync(join(root, "Maru", "Test Bot", "facts.md"), "utf8")).toBe("- likes tea\n");
    expect(readFileSync(join(root, "Maru", "Test Bot", "notes", "trip.md"), "utf8")).toBe("A trip in May\n");
    expect(lstatSync(memory).isSymbolicLink()).toBe(true);
    expect(readlinkSync(memory)).toBe(join(root, "Maru", "Test Bot"));
    expect(readFileSync(join(dataDir, "bots", "bot-1", "memory.backup", "facts.md"), "utf8")).toBe("- likes tea\n");
    expect(existsSync(join(dataDir, "bots", "bot-1", "memory.backup-2"))).toBe(false);
    expect(existsSync(join(root, "Maru", "Test Bot (bot-2)", "facts.md"))).toBe(true);
    expect(readFileSync(join(memory, "facts.md"), "utf8")).toBe("- likes tea\n");
    expect(lastAuthor(root, "Maru/Test Bot/facts.md")).toBe("Test Bot");
    expect(vault.index.get("Maru/Test Bot/notes/trip.md")).toBeDefined();
    expect(readTurnSources(dataDir, "bot-1").facts).toBe("- likes tea\n");

    await linkBotMemory(vault, dataDir, [
      { id: "bot-1", name: "Renamed" },
      { id: "bot-2", name: "Test Bot" },
      { id: "bot-3", name: "Test Bot" },
    ]);
    expect(readlinkSync(memory)).toBe(join(root, "Maru", "Test Bot"));

    const next = tempFolder();
    const moved = await openVault(next);
    await linkBotMemory(moved, dataDir, bots);
    expect(readlinkSync(memory)).toBe(join(next, "Maru", "Test Bot"));
    expect(readFileSync(join(next, "Maru", "Test Bot", "facts.md"), "utf8")).toBe("- likes tea\n");

    mkdirSync(join(dataDir, "bots", "bot-3"), { recursive: true });
    await linkBotMemory(moved, dataDir, [...bots, { id: "bot-3", name: "Test Bot" }], "bot-3");
    expect(readlinkSync(join(dataDir, "bots", "bot-3", "memory"))).toBe(join(next, "Maru", "Test Bot (bot-3)"));
  });
});
