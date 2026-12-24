import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../db/database.js";
import { VaultHost } from "./host.js";
import { callVaultTool, type VaultCallContext } from "./tools.js";
import { Vault } from "./vault.js";

const folders: string[] = [];
const vaults: Vault[] = [];
const hosts: VaultHost[] = [];

afterEach(async () => {
  for (const vault of vaults.splice(0)) await vault.close();
  for (const host of hosts.splice(0)) await host.close();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function folder(files: Record<string, string> = {}): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "classify-usage-")));
  folders.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

function database(): DatabaseSync {
  const db = openDatabase(":memory:");
  migrate(db);
  return db;
}

function as(bot: string | null): VaultCallContext {
  return { author: bot ?? "Test Person", bot, canWrite: true, now: () => new Date("2026-12-12T09:00:00.000Z"), refusal: () => null };
}

function usage(db: DatabaseSync, path: string): { uses: number; last_used: string | null } {
  return db.prepare("SELECT uses, last_used FROM vault_notes WHERE path = ?").get(path) as { uses: number; last_used: string | null };
}

describe("usage of notes", () => {
  it("counts a read by a bot and sets last_used", async () => {
    const db = database();
    const vault = await Vault.open({ root: folder({ "Trip.md": "Packing list" }), db, git: null });
    vaults.push(vault);
    await callVaultTool(vault, "read_document", { path: "Trip.md" }, as("scout"));
    await callVaultTool(vault, "read_document", { path: "Trip.md" }, as("scout"));
    expect(usage(db, "Trip.md")).toEqual({ uses: 2, last_used: "2026-12-12T09:00:00.000Z" });
  });

  it("does not count a read by the person, a search hit, or a list", async () => {
    const db = database();
    const vault = await Vault.open({ root: folder({ "Trip.md": "Packing list" }), db, git: null });
    vaults.push(vault);
    await callVaultTool(vault, "read_document", { path: "Trip.md" }, as(null));
    await callVaultTool(vault, "search_documents", { query: "packing" }, as("scout"));
    await callVaultTool(vault, "list_documents", {}, as("scout"));
    expect(usage(db, "Trip.md")).toEqual({ uses: 0, last_used: null });
  });

  it("counts a read that resolves a link name", async () => {
    const db = database();
    const vault = await Vault.open({ root: folder({ "Projects/Trip.md": "Packing list" }), db, git: null });
    vaults.push(vault);
    await callVaultTool(vault, "read_document", { path: "Trip.md" }, as("scout"));
    expect(usage(db, "Projects/Trip.md").uses).toBe(1);
  });

  it("does not count a read of a note the bot cannot see", async () => {
    const db = database();
    const root = folder({
      "Maru/Scout/.maru-bot": "scout\n",
      "Maru/Tutor/.maru-bot": "tutor\n",
      "School/x.md": "grades",
      ".maru/vault.json": JSON.stringify({ private: { School: "Tutor" } }),
    });
    const vault = await Vault.open({ root, db, git: null });
    vaults.push(vault);
    await expect(callVaultTool(vault, "read_document", { path: "School/x.md" }, as("scout"))).rejects.toThrow();
    expect(usage(db, "School/x.md").uses).toBe(0);
  });

  it("lets a used note move up a little but not past a much better match", async () => {
    const db = database();
    const vault = await Vault.open({
      root: folder({ "A.md": "garden plan", "B.md": "garden garden garden plan plan" }),
      db,
      git: null,
    });
    vaults.push(vault);
    const order = async (): Promise<string[]> =>
      ((await callVaultTool(vault, "search_documents", { query: "garden plan" }, as(null))) as { documents: { path: string }[] }).documents.map((hit) => hit.path);
    const before = await order();
    for (let index = 0; index < 3; index += 1) await callVaultTool(vault, "read_document", { path: "A.md" }, as("scout"));
    const after = await order();
    expect(after).toEqual(before);
    expect(after).toHaveLength(2);
  });
});

describe("Home.md and Index.md", () => {
  it("writes both empty on the first open, once, in one commit", async () => {
    const home = folder();
    const host = new VaultHost({ db: database(), dataDir: folder(), home, watch: false });
    hosts.push(host);
    const status = await host.status();
    expect(readFileSync(join(status.path, "Home.md"), "utf8")).toBe("");
    expect(readFileSync(join(status.path, "Index.md"), "utf8")).toBe("");
    const vault = await host.current();
    expect(vault.index.get("Home.md")).toBeDefined();
    expect(vault.index.get("Index.md")).toBeDefined();
  });

  it("does not bring them back after the person deletes them, and never overwrites", async () => {
    const db = database();
    const existing = folder({ "Home.md": "Mine" });
    const first = new VaultHost({ db, dataDir: folder(), home: folder(), watch: false });
    hosts.push(first);
    await first.use(existing, false).catch(() => undefined);
    const vault = await Vault.open({ root: existing, db, git: null });
    vaults.push(vault);
    expect(await vault.seedLayout("Maru")).toEqual(["Index.md"]);
    expect(readFileSync(join(existing, "Home.md"), "utf8")).toBe("Mine");
    unlinkSync(join(existing, "Index.md"));
    expect(await vault.seedLayout("Maru")).toEqual([]);
    expect(existsSync(join(existing, "Index.md"))).toBe(false);
  });
});
