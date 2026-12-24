import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { MethodError } from "../protocol/errors.js";
import { VaultHost } from "./host.js";
import { bringNotes, overlaps } from "./bring.js";

const folders: string[] = [];
const databases: DatabaseSync[] = [];
const hosts: VaultHost[] = [];

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.close();
  for (const db of databases.splice(0)) db.close();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  removeTempDirs();
});

function tempFolder(): string {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "classify-bring-")));
  folders.push(folder);
  return folder;
}

function put(root: string, path: string, text: string): void {
  const file = join(root, ...path.split("/"));
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, text, "utf8");
}

function snapshot(root: string, dir = ""): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    if (entry.name === ".git") continue;
    const path = dir === "" ? entry.name : `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...snapshot(root, path));
    else out.push(`${path}=${readFileSync(join(root, path), "utf8")}`);
  }
  return out.sort();
}

async function started(): Promise<{ host: VaultHost; old: string }> {
  const db = openDatabase(tempDatabaseFile());
  migrate(db);
  databases.push(db);
  const host = new VaultHost({ db, dataDir: tempFolder(), home: tempFolder(), watch: false });
  hosts.push(host);
  const old = (await host.status()).path;
  return { host, old };
}

describe("maru vault use --bring", () => {
  it("copies notes and bot memory, keeps both copies on a clash, and leaves the old vault as it was", async () => {
    const { host, old } = await started();
    put(old, "Plan.md", "# Plan\n\nship the report\n");
    put(old, "Clash.md", "old text\n");
    put(old, "Same.md", "same text\n");
    put(old, "Projects/Garden.md", "marigold beds\n");
    put(old, "Maru/Test Bot/facts.md", "- likes tea\n");
    put(old, "Maru/Test Bot/.maru-bot", "bot-1\n");
    put(old, ".obsidian/app.json", "{}");
    const target = tempFolder();
    put(target, "Clash.md", "new text\n");
    put(target, "Same.md", "same text\n");
    execFileSync("git", ["-C", target, "init", "-q"]);
    const before = snapshot(old);

    const status = await host.use(target, false, true);

    expect(status.path).toBe(target);
    expect(readFileSync(join(target, "Clash.md"), "utf8")).toBe("new text\n");
    expect(readFileSync(join(target, `Clash (from ${basename(old)}).md`), "utf8")).toBe("old text\n");
    expect(readFileSync(join(target, "Projects", "Garden.md"), "utf8")).toBe("marigold beds\n");
    expect(readFileSync(join(target, "Maru", "Test Bot", "facts.md"), "utf8")).toBe("- likes tea\n");
    expect(readFileSync(join(target, "Maru", "Test Bot", ".maru-bot"), "utf8")).toBe("bot-1\n");
    expect(existsSync(join(target, ".obsidian"))).toBe(false);
    expect(status.notes).toBeGreaterThanOrEqual(6);
    expect(snapshot(old)).toEqual(before);
    const subjects = execFileSync("git", ["-C", target, "log", "--format=%an %s"], { encoding: "utf8" });
    expect(subjects).toContain(`Classify bring notes from ${basename(old)}`);
    const found = (await host.current()).search("marigold", 5, undefined, undefined);
    expect(found.map((hit) => hit.path)).toContain("Projects/Garden.md");
  });

  it("can run again without writing anything new", async () => {
    const { host, old } = await started();
    put(old, "Clash.md", "old text\n");
    put(old, "Plan.md", "# Plan\n");
    const target = tempFolder();
    put(target, "Clash.md", "new text\n");
    execFileSync("git", ["-C", target, "init", "-q"]);
    await host.use(target, false, true);
    const once = snapshot(target);
    const commits = execFileSync("git", ["-C", target, "rev-list", "--count", "HEAD"], { encoding: "utf8" });
    await host.use(old, false, false);
    await host.use(target, false, true);
    expect(snapshot(target)).toEqual(once);
    expect(execFileSync("git", ["-C", target, "rev-list", "--count", "HEAD"], { encoding: "utf8" })).toBe(commits);
  });

  it("numbers a second copy when the first copy was edited", async () => {
    const from = tempFolder();
    const to = tempFolder();
    put(from, "A.md", "version two\n");
    put(to, "A.md", "mine\n");
    put(to, `A (from ${basename(from)}).md`, "edited copy\n");
    const result = await bringNotes(from, to);
    expect(result.renamed).toEqual([`A (from ${basename(from)} 2).md`]);
    expect(readFileSync(join(to, `A (from ${basename(from)}).md`), "utf8")).toBe("edited copy\n");
    expect((await bringNotes(from, to)).renamed).toEqual([]);
  });

  it("refuses a folder that contains or sits inside the current vault", async () => {
    const { host, old } = await started();
    const inside = join(old, "Inner");
    mkdirSync(inside);
    expect((await refused(host.use(inside, true, true))).code).toBe("invalid_params");
    expect((await refused(host.use(join(old, ".."), true, true))).code).toBe("invalid_params");
    expect(overlaps("/a/b", "/a/b/c")).toBe(true);
    expect(overlaps("/a/b", "/a/c")).toBe(false);
  });

  it("does nothing extra without the flag", async () => {
    const { host, old } = await started();
    put(old, "Plan.md", "# Plan\n");
    const target = tempFolder();
    execFileSync("git", ["-C", target, "init", "-q"]);
    await host.use(target, false);
    expect(existsSync(join(target, "Plan.md"))).toBe(false);
  });
});

async function refused(work: Promise<unknown>): Promise<MethodError> {
  try {
    await work;
  } catch (error) {
    if (error instanceof MethodError) return error;
    throw error;
  }
  throw new Error("the call was not refused");
}
