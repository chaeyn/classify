import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { systemGit } from "./git.js";
import { lastRun } from "./runs.js";
import { tidyTick, type TidyRun, type TidyStep } from "./tidy.js";
import { TidyWriter } from "./tidy-writer.js";
import { Vault } from "./vault.js";

const HOUR = 60 * 60 * 1000;
const folders: string[] = [];
const databases: DatabaseSync[] = [];
const vaults: Vault[] = [];

afterEach(async () => {
  for (const vault of vaults.splice(0)) await vault.close();
  for (const db of databases.splice(0)) db.close();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  removeTempDirs();
});

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

async function setup(files: Record<string, string>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "classify-tidy-")));
  folders.push(root);
  writeFiles(root, files);
  execFileSync("git", ["-C", root, "init", "-q"]);
  const db = openDatabase(tempDatabaseFile());
  migrate(db);
  databases.push(db);
  const vault = await Vault.open({ root, db, git: systemGit() });
  vaults.push(vault);
  const clock = { now: new Date(Date.now() + 2 * 24 * HOUR) };
  const calls: TidyRun[] = [];
  let failing = false;
  const step: TidyStep = {
    name: "fake model",
    run: (run) => {
      calls.push(run);
      if (failing) return Promise.reject(new Error("the model timed out"));
      return Promise.resolve({ tidied: run.work.notes, inputTokens: 10, outputTokens: 5 });
    },
  };
  const logs: string[] = [];
  const tick = () => tidyTick({ db, vault: () => Promise.resolve(vault), now: () => clock.now, steps: [step], log: (line) => logs.push(line), pid: 4242 });
  const later = (ms: number): void => {
    clock.now = new Date(clock.now.getTime() + ms);
  };
  const commits = (): string[] => {
    const out = execFileSync("git", ["-C", root, "log", "--format=%an|%s"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return out.trim().split("\n").filter((line) => line.length > 0);
  };
  return {
    root,
    db,
    vault,
    calls,
    logs,
    tick,
    later,
    commits,
    fail: (on: boolean) => {
      failing = on;
    },
  };
}

const PLAIN = {
  "Projects/Launch.md": "# Launch\n\nShip on Friday. See [[Ideas]].\n",
  "Ideas.md": "Ideas for the launch.\n",
};

describe("the tidy job", () => {
  it("makes no model call when nothing changed since the last run", async () => {
    const { calls, tick, later, db, root, logs } = await setup(PLAIN);
    await tick();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.work.notes.map((note) => note.path).sort()).toEqual(["Ideas.md", "Projects/Launch.md"]);
    later(30 * 60 * 1000);
    expect(await tick()).toEqual([{ kind: "tidy", outcome: "done" }]);
    expect(calls).toHaveLength(1);
    expect(lastRun(db, root)).toMatchObject({ kind: "tidy", seen: 0, written: 0, proposals: 0, inputTokens: 0, outputTokens: 0, error: null });
    expect(logs.at(-1)).toBe("vault tidy: 0 seen, 0 written, 0 proposals, 0 tokens");
  });

  it("finds only notes whose version changed, and never a private note or a proposal", async () => {
    const { calls, tick, later, root, vault } = await setup({
      ...PLAIN,
      ".maru/vault.json": JSON.stringify({ private: { School: "Tutor" }, localOnlySources: ["gmail/school"] }),
      "School/Lesson.md": "A private lesson.\n",
      "Mail.md": "---\nsource: gmail/school/42\n---\nA mail summary.\n",
    });
    await tick();
    expect(calls[0]?.work.notes.map((note) => [note.path, note.localOnly]).sort()).toEqual([
      ["Ideas.md", false],
      ["Mail.md", true],
      ["Projects/Launch.md", false],
    ]);
    writeFiles(root, { "Ideas.md": "Ideas for the launch, and a second one.\n", "School/Lesson.md": "Changed lesson.\n", "Review/2026-01-01 Note.md": "---\nmaru: proposal\nkind: edit\ntarget: Ideas.md\n---\nA proposal.\n" });
    await vault.rescan();
    later(30 * 60 * 1000);
    await tick();
    expect(calls[1]?.work.notes.map((note) => note.path).sort()).toEqual(["Ideas.md"]);
  });

  it("writes every lint change of a run in one commit and does not file a proposal twice", async () => {
    const { tick, later, commits, root, vault } = await setup({
      ...PLAIN,
      "Broken.md": "Links to [[Nowhere]] and [[Gone/Away]] and ![[photo.png]].\n",
      "Empty.md": "---\ntags: [draft]\n---\n",
      "Tasks/Old.md": "---\nstatus: open\ndate: 2020-03-01\n---\nRenew the passport.\n",
      ".maru/vault.json": JSON.stringify({ private: { School: "Tutor" } }),
      "School/Hidden.md": "Links to [[Secret plan]].\n",
    });
    await tick();
    expect(commits()).toEqual(["Classify|tidy: 1 note, 2 proposals"]);
    const review = vault.index.paths().filter((path) => path.startsWith("Review/")).sort();
    const date = new Date(Date.now() + 2 * 24 * HOUR).toISOString().slice(0, 10);
    expect(review).toEqual([`Review/${date} Broken links in Broken.md`, `Review/${date} Empty note Empty.md`, "Review/Stale tasks.md"]);
    const broken = readFileSync(join(root, "Review", `${date} Broken links in Broken.md`), "utf8");
    expect(broken).toContain("maru: proposal\nkind: broken-link\ntarget: Broken.md\n");
    expect(broken).toContain("- `Nowhere`\n- `Gone/Away`");
    expect(broken).not.toContain("photo.png");
    expect(readFileSync(join(root, "Review", "Stale tasks.md"), "utf8")).toContain("- [[Tasks/Old]] (2020-03-01)");
    expect(review.join("\n")).not.toContain("Hidden");

    later(25 * HOUR);
    expect((await tick()).map((result) => result.kind)).toEqual(["lint", "tidy"]);
    expect(commits()).toHaveLength(1);
    expect(vault.index.paths().filter((path) => path.startsWith("Review/"))).toHaveLength(3);
  });

  it("leaves the seeded Home and Index notes out of the work and the empty-note lint", async () => {
    const { tick, vault, calls } = await setup(PLAIN);
    expect(await vault.seedLayout("Maru")).toEqual(["Home.md", "Index.md"]);
    await tick();
    expect(calls[0]?.work.notes.map((note) => note.path).sort()).toEqual(["Ideas.md", "Projects/Launch.md"]);
    expect(vault.index.paths().filter((path) => path.startsWith("Review/"))).toEqual([]);
  });

  it("fixes a broken link in a note the job owns when exactly one note matches", async () => {
    const { tick, vault, root } = await setup({ ...PLAIN, "Second-Brain.md": "How the vault works.\n" });
    const writer = new TidyWriter(vault, new Date());
    await writer.write("Categories/Work.md", "---\nmaru: tidy\n---\n- [[second brain]]\n", { kind: "new" });
    await writer.commit();
    await tick();
    expect(readFileSync(join(root, "Categories", "Work.md"), "utf8")).toBe("---\nmaru: tidy\n---\n- [[Second-Brain]]\n");
    expect(vault.index.paths().filter((path) => path.startsWith("Review/"))).toEqual([]);
  });

  it("files a proposal instead of fixing a job note someone else edited", async () => {
    const { tick, vault, root } = await setup({ ...PLAIN, "Second-Brain.md": "How the vault works.\n" });
    const writer = new TidyWriter(vault, new Date());
    await writer.write("Categories/Work.md", "---\nmaru: tidy\n---\n- [[second brain]]\n", { kind: "new" });
    writeFiles(root, { "Categories/Work.md": "---\nmaru: tidy\n---\n- [[second brain]]\n- mine\n" });
    await vault.read("Categories/Work.md");
    await tick();
    expect(readFileSync(join(root, "Categories", "Work.md"), "utf8")).toContain("[[second brain]]");
    expect(vault.index.paths().some((path) => path.includes("Broken links in Work"))).toBe(true);
  });

  it("skips a run while another holds a fresh lock, and takes over a lock older than 30 minutes", async () => {
    const { tick, db, root, calls, later } = await setup(PLAIN);
    await tick();
    const insert = db.prepare("INSERT INTO vault_runs (root, kind, pid, started) VALUES (?, 'tidy', 1, ?)");
    const now = new Date(Date.now() + 2 * 24 * HOUR + 30 * 60 * 1000);
    later(30 * 60 * 1000);
    insert.run(root, new Date(now.getTime() - 10 * 60 * 1000).toISOString());
    expect(await tick()).toEqual([{ kind: "tidy", outcome: "busy" }]);
    later(21 * 60 * 1000);
    expect(await tick()).toEqual([{ kind: "tidy", outcome: "done" }]);
    const rows = db.prepare("SELECT pid, error FROM vault_runs WHERE kind = 'tidy' ORDER BY id").all();
    expect(rows).toEqual([
      { pid: 4242, error: null },
      { pid: 1, error: "the lock was taken over after 30 minutes" },
      { pid: 4242, error: null },
    ]);
    expect(calls).toHaveLength(1);
  });

  it("waits 1, then 4, then 24 hours after 3 failed runs in a row", async () => {
    const { tick, later, fail, calls, logs, root, vault } = await setup(PLAIN);
    fail(true);
    for (let run = 0; run < 3; run += 1) {
      expect(await tick()).toContainEqual({ kind: "tidy", outcome: "done" });
      later(30 * 60 * 1000);
    }
    expect(calls).toHaveLength(3);
    expect(logs.filter((line) => line.startsWith("vault tidy waits until"))).toHaveLength(1);
    expect(await tick()).toEqual([{ kind: "tidy", outcome: "waiting" }]);
    later(HOUR);
    await tick();
    expect(calls).toHaveLength(4);
    later(3 * HOUR);
    expect(await tick()).toEqual([{ kind: "tidy", outcome: "waiting" }]);
    later(HOUR);
    await tick();
    expect(calls).toHaveLength(5);
    later(23 * HOUR);
    expect((await tick()).at(-1)).toEqual({ kind: "tidy", outcome: "waiting" });
    fail(false);
    later(2 * HOUR);
    await tick();
    expect(calls).toHaveLength(6);
    writeFiles(root, { "Ideas.md": "New ideas.\n" });
    await vault.rescan();
    later(30 * 60 * 1000);
    await tick();
    expect(calls).toHaveLength(7);
  });
});
