import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../db/database.js";
import { Vault } from "./vault.js";

const folders: string[] = [];
const vaults: Vault[] = [];

afterEach(async () => {
  for (const vault of vaults.splice(0)) await vault.close();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function database(): DatabaseSync {
  const db = openDatabase(":memory:");
  migrate(db);
  return db;
}

function folderWith(files: Record<string, string>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "maru-search-")));
  folders.push(root);
  write(root, files);
  return root;
}

function write(root: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

async function open(root: string, db = database()): Promise<Vault> {
  const vault = await Vault.open({ root, db, git: null });
  vaults.push(vault);
  return vault;
}

function paths(vault: Vault, query: string, folder?: string): string[] {
  return vault.search(query, 20, folder).map((hit) => hit.path);
}

const filler = (word: string, count: number): string => Array.from({ length: count }, () => word).join(" ");

describe("vault search", () => {
  it("ranks a rare word above a common one", async () => {
    const common = Object.fromEntries(Array.from({ length: 8 }, (_, index) => [`Common ${String(index)}.md`, `meeting ${filler("notes", 20)}`]));
    const vault = await open(folderWith({ ...common, "Rare.md": `zeppelin ${filler("notes", 20)}`, "Long.md": `${filler("meeting", 6)} ${filler("notes", 20)}` }));
    const found = paths(vault, "zeppelin meeting notes");
    expect(found[0]).toBe("Rare.md");
    expect(found).toContain("Long.md");
  });

  it("ranks a Notes page above raw sources when both match", async () => {
    const raw = Object.fromEntries(Array.from({ length: 4 }, (_, index) => [`raw/Source ${String(index)}.md`, `budget review ${filler("filler", 10)}`]));
    const vault = await open(folderWith({ ...raw, "Notes/Summary.md": "budget review summary" }));
    expect(paths(vault, "budget review")[0]).toBe("Notes/Summary.md");
  });

  it("keeps filler words in a long question from outranking the Notes page", async () => {
    const raw = Object.fromEntries(Array.from({ length: 6 }, (_, index) => [`raw/Source ${String(index)}.md`, `now remaining left today ${filler("now remaining left", 30)} ${filler("budget", 2)}`]));
    const common = Object.fromEntries(Array.from({ length: 6 }, (_, index) => [`Misc ${String(index)}.md`, "now remaining left today"]));
    const vault = await open(folderWith({ ...raw, ...common, "Notes/Zeppelin budget.md": "zeppelin budget plan" }));
    expect(paths(vault, "now remaining left today zeppelin budget")[0]).toBe("Notes/Zeppelin budget.md");
  });

  it("keeps the best match of a short three-word query first when one word is common", async () => {
    const common = Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`Misc ${String(index)}.md`, "monthly report for the team"]));
    const vault = await open(folderWith({ ...common, "Notes/Quarterly.md": "monthly report zeppelin", "Other.md": "monthly report" }));
    expect(paths(vault, "monthly report zeppelin")[0]).toBe("Notes/Quarterly.md");
    expect(paths(vault, "monthly zeppelin")).toContain("Notes/Quarterly.md");
  });

  it("ranks a title hit above a body hit", async () => {
    const vault = await open(folderWith({ "Budget.md": "the plan for next year", "Other.md": "a line about the budget and the plan" }));
    expect(paths(vault, "budget")).toEqual(["Budget.md", "Other.md"]);
  });

  it("weighs aliases and tags above the body", async () => {
    const vault = await open(
      folderWith({
        "A.md": "---\naliases: [lighthouse]\n---\nsomething else",
        "B.md": "lighthouse lighthouse lighthouse in the body",
        "C.md": "#lighthouse is a tag here",
      }),
    );
    expect(paths(vault, "lighthouse")).toEqual(["A.md", "C.md", "B.md"]);
  });

  it("finds Korean words through particles and two-letter words", async () => {
    const vault = await open(folderWith({ "서버.md": "서버 보안 점검 일정", "회의록.md": "데이터베이스를 옮겼다", "Other.md": "nothing here" }));
    expect(paths(vault, "보안")).toEqual(["서버.md"]);
    expect(paths(vault, "보안을")).toEqual(["서버.md"]);
    expect(paths(vault, "데이터베이스는")).toEqual(["회의록.md"]);
    expect(vault.search("보안을", 1)[0]?.snippet).toContain("보안");
  });

  it("finds a note through the Korean plural -들 and the particles after it", async () => {
    const vault = await open(folderWith({ "현재 문제 목록.md": "남은 문제 정리", "Other.md": "nothing here" }));
    for (const query of ["남은 문제들", "문제들이", "문제들을", "문제들의", "문제들에서"]) expect(paths(vault, query)).toEqual(["현재 문제 목록.md"]);
  });

  it("rebuilds an index made under older term rules without editing the notes", async () => {
    const root = folderWith({ "Plural.md": "남은 문제들 정리", "Other.md": "nothing here" });
    const db = database();
    await (await open(root, db)).close();
    vaults.length = 0;
    db.prepare("DELETE FROM settings WHERE key = 'vault.index.terms'").run();
    db.exec("UPDATE vault_fts SET terms = replace(terms, '문제', '문제들')");
    expect(db.prepare("SELECT count(*) AS n FROM vault_fts WHERE vault_fts MATCH '문제들'").get()).toEqual({ n: 1 });
    const vault = await open(root, db);
    expect(paths(vault, "문제들")).toEqual(["Plural.md"]);
  });

  it("needs at least half of the query terms, and every term of a two-term query", async () => {
    const vault = await open(
      folderWith({ "One.md": "apple only", "Two.md": "apple banana", "Three.md": "apple banana cherry", "Four.md": "cherry durian" }),
    );
    expect(paths(vault, "apple banana").sort()).toEqual(["Three.md", "Two.md"]);
    expect(paths(vault, "apple banana cherry durian").sort()).toEqual(["Four.md", "Three.md", "Two.md"]);
  });

  it("filters by folder and by tag or child tag", async () => {
    const vault = await open(
      folderWith({
        "Work/Plan.md": "ship the release #project/alpha",
        "Work/Other.md": "ship the boat",
        "Home/Plan.md": "ship the parcel #project",
        "Workshop/Plan.md": "ship the tools",
      }),
    );
    expect(paths(vault, "ship", "Work").sort()).toEqual(["Work/Other.md", "Work/Plan.md"]);
    expect(paths(vault, "ship #project").sort()).toEqual(["Home/Plan.md", "Work/Plan.md"]);
    expect(paths(vault, "ship #project/alpha")).toEqual(["Work/Plan.md"]);
    expect(paths(vault, "#project", "Home")).toEqual(["Home/Plan.md"]);
    expect(paths(vault, "?")).toEqual([]);
  });

  it("re-indexes only changed files when the vault opens again, and drops deleted ones", async () => {
    const root = folderWith({ "A.md": "alpha", "B.md": "bravo", "C.md": "charlie" });
    const db = database();
    const first = await open(root, db);
    await first.close();
    write(root, { "B.md": "bravo two" });
    rmSync(join(root, "C.md"));
    const second = await open(root, db);
    expect(await second.rescan()).toEqual([]);
    write(root, { "A.md": "alpha changed" });
    expect(await second.rescan()).toEqual(["A.md"]);
    expect(paths(second, "two")).toEqual(["B.md"]);
    expect(paths(second, "charlie")).toEqual([]);
    expect(db.prepare("SELECT count(*) AS n FROM vault_notes").get()).toEqual({ n: 2 });
  });

  it("empties the index when another vault opens on the same database", async () => {
    const db = database();
    const first = await open(folderWith({ "Old.md": "kiwi" }), db);
    await first.close();
    const second = await open(folderWith({ "New.md": "mango" }), db);
    expect(paths(second, "kiwi")).toEqual([]);
    expect(paths(second, "mango")).toEqual(["New.md"]);
    expect(db.prepare("SELECT count(*) AS n FROM vault_notes").get()).toEqual({ n: 1 });
  });

  it("keeps writes, moves, and deletes in the index", async () => {
    const root = folderWith({});
    const vault = await open(root);
    await vault.write("Plan.md", "walnut", { kind: "new" }, "Test Bot", "write");
    expect(paths(vault, "walnut")).toEqual(["Plan.md"]);
    await vault.move("Plan.md", "Archive/Plan.md", "Test Bot");
    expect(paths(vault, "walnut")).toEqual(["Archive/Plan.md"]);
    await vault.trash("Archive/Plan.md", undefined, "Test Bot");
    expect(paths(vault, "walnut")).toEqual([]);
  });
});
