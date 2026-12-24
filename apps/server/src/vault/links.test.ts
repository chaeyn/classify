import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../db/database.js";
import { systemGit } from "./git.js";
import { formatDate } from "./moment.js";
import { callVaultTool, moveApprovalNote, type VaultCallContext } from "./tools.js";
import { Vault } from "./vault.js";

const folders: string[] = [];
const vaults: Vault[] = [];

afterEach(async () => {
  for (const vault of vaults.splice(0)) await vault.close();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const context: VaultCallContext = {
  author: "Test Bot",
  bot: null,
  canWrite: true,
  now: () => new Date(2026, 0, 2, 9, 5, 7),
  refusal: () => null,
};

async function vaultWith(files: Record<string, string>): Promise<{ readonly root: string; readonly vault: Vault }> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "classify-links-")));
  folders.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  execFileSync("git", ["-C", root, "init", "-q"]);
  execFileSync("git", ["-C", root, "-c", "user.name=Test Person", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "add", "-A"]);
  execFileSync("git", ["-C", root, "-c", "user.name=Test Person", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "start"]);
  const db = openDatabase(":memory:");
  migrate(db);
  const vault = await Vault.open({ root, db, git: systemGit() });
  vaults.push(vault);
  return { root, vault };
}

function call(vault: Vault, tool: Parameters<typeof callVaultTool>[1], args: Record<string, unknown>): Promise<Record<string, unknown>> {
  return callVaultTool(vault, tool, args, context) as Promise<Record<string, unknown>>;
}

function read(root: string, path: string): string {
  return readFileSync(join(root, path), "utf8");
}

function lastCommit(root: string): { readonly message: string; readonly files: string[] } {
  const message = execFileSync("git", ["-C", root, "log", "-1", "--format=%s"], { encoding: "utf8" }).trim();
  const files = execFileSync("git", ["-C", root, "show", "--no-renames", "--name-only", "--format=", "HEAD"], { encoding: "utf8" }).trim().split("\n").sort();
  return { message, files };
}

describe("moving a note updates links", () => {
  it("rewrites wikilinks, embeds, headings, blocks, aliases, and Markdown links in one commit", async () => {
    const { root, vault } = await vaultWith({
      "Plan.md": "# Plan\n",
      "Daily.md": [
        "See [[Plan]] and [[plan|the plan]].",
        "Jump to [[Plan#Goals]] or [[Plan#^abc123|that line]].",
        "![[Plan]] and ![[Plan#Goals]]",
        "A [Markdown link](Plan.md) and [another](Plan.md#Goals \"Title\").",
        "Code `[[Plan]]` stays.",
        "```",
        "[[Plan]]",
        "```",
        "Other [[Unrelated]] stays.",
        "",
      ].join("\n"),
      "Unrelated.md": "Nothing here.\n",
      "Mixed.md": "[first](Plan.md) then [[Plan]] then [last](Plan.md)\n",
    });
    const result = await call(vault, "move_document", { path: "Plan.md", to: "Roadmap.md" });
    expect(result["path"]).toBe("Roadmap.md");
    expect(result["updatedLinks"]).toEqual([
      { path: "Daily.md", links: 8 },
      { path: "Mixed.md", links: 3 },
    ]);
    expect(read(root, "Mixed.md")).toBe("[first](Roadmap.md) then [[Roadmap]] then [last](Roadmap.md)\n");
    expect(read(root, "Daily.md")).toBe(
      [
        "See [[Roadmap]] and [[Roadmap|the plan]].",
        "Jump to [[Roadmap#Goals]] or [[Roadmap#^abc123|that line]].",
        "![[Roadmap]] and ![[Roadmap#Goals]]",
        "A [Markdown link](Roadmap.md) and [another](Roadmap.md#Goals \"Title\").",
        "Code `[[Plan]]` stays.",
        "```",
        "[[Plan]]",
        "```",
        "Other [[Unrelated]] stays.",
        "",
      ].join("\n"),
    );
    await vault.idle();
    expect(lastCommit(root)).toEqual({ message: "move Plan.md to Roadmap.md and update links in 2 notes", files: ["Daily.md", "Mixed.md", "Plan.md", "Roadmap.md"] });
    expect((await call(vault, "read_document", { path: "Roadmap.md" }))["backlinks"]).toEqual(["Daily.md", "Mixed.md"]);
  });

  it("keeps a name link that still resolves and rewrites path links, including the moved note's own", async () => {
    const { root, vault } = await vaultWith({
      "Projects/Plan.md": "Back to [home](../Home.md) and [[Home]].\n",
      "Projects/Tasks.md": "t\n",
      "Tasks.md": "root tasks\n",
      "Projects/Index.md": "[tasks](Tasks.md)\n",
      "Home.md": "[[Plan]], [[Projects/Plan]], and [plan](Projects/Plan.md).\n",
      "Notes/Side.md": "[plan](../Projects/Plan.md)\n",
    });
    await call(vault, "move_document", { path: "Projects/Plan.md", to: "Archive/Old/Plan.md" });
    expect(read(root, "Home.md")).toBe("[[Plan]], [[Plan]], and [plan](Plan.md).\n");
    expect(read(root, "Notes/Side.md")).toBe("[plan](Plan.md)\n");
    expect(read(root, "Archive/Old/Plan.md")).toBe("Back to [home](Home.md) and [[Home]].\n");
    await vault.idle();
    expect(lastCommit(root).files).toEqual(["Archive/Old/Plan.md", "Home.md", "Notes/Side.md", "Projects/Plan.md"]);
  });

  it("follows newLinkFormat absolute and relative from app.json", async () => {
    const files = {
      "A/Plan.md": "x\n",
      "B/Ref.md": "[[Plan]] and [p](../A/Plan.md)\n",
    };
    const absolute = await vaultWith({ ...files, ".obsidian/app.json": JSON.stringify({ newLinkFormat: "absolute" }) });
    await call(absolute.vault, "move_document", { path: "A/Plan.md", to: "C/My Plan.md" });
    expect(read(absolute.root, "B/Ref.md")).toBe("[[C/My Plan]] and [p](C/My%20Plan.md)\n");
    const relative = await vaultWith({ ...files, ".obsidian/app.json": JSON.stringify({ newLinkFormat: "relative" }) });
    await call(relative.vault, "move_document", { path: "A/Plan.md", to: "C/My Plan.md" });
    expect(read(relative.root, "B/Ref.md")).toBe("[[../C/My Plan]] and [p](../C/My%20Plan.md)\n");
  });

  it("writes a full path when the new name is shared and keeps angle-bracket links", async () => {
    const { root, vault } = await vaultWith({
      "Plan.md": "x\n",
      "Other/Goal.md": "y\n",
      "Ref.md": "[[Plan]] and [p](<Plan.md>)\n",
    });
    await call(vault, "move_document", { path: "Plan.md", to: "Deep/Goal.md" });
    expect(read(root, "Ref.md")).toBe("[[Deep/Goal]] and [p](<Deep/Goal.md>)\n");
  });

  it("leaves an ambiguous name alone and reports it", async () => {
    const { root, vault } = await vaultWith({
      "Plan.md": "x\n",
      "Old/Plan.md": "y\n",
      "Ref.md": "[[Plan]] and [[Old/Plan]]\n",
    });
    const result = await call(vault, "move_document", { path: "Old/Plan.md", to: "Old/Draft.md" });
    expect(read(root, "Ref.md")).toBe("[[Plan]] and [[Draft]]\n");
    expect(result["ambiguousLinks"]).toEqual([{ path: "Ref.md", link: "[[Plan]]" }]);
  });

  it("says in the approval how many notes will change", async () => {
    const { vault } = await vaultWith({ "Plan.md": "x\n", "A.md": "[[Plan]]\n", "B.md": "[p](Plan.md)\n", "C.md": "none\n" });
    expect(await moveApprovalNote(vault, { path: "Plan.md", to: "Goal.md" })).toBe("Updates links in 2 notes.");
    expect(await moveApprovalNote(vault, { path: "C.md", to: "D.md" })).toBe("No other note links to it.");
  });
});

describe("daily notes", () => {
  it("uses Obsidian's defaults when there is no config", async () => {
    const { root, vault } = await vaultWith({});
    const first = await call(vault, "daily_note", { text: "- woke up" });
    expect(first["path"]).toBe("2026-01-02.md");
    await call(vault, "daily_note", { text: "- coffee" });
    expect(read(root, "2026-01-02.md")).toBe("- woke up\n- coffee\n");
    expect((await call(vault, "daily_note", {}))["body"]).toBe("- woke up\n- coffee\n");
    await vault.idle();
    expect(lastCommit(root).message).toBe("daily 2026-01-02.md");
  });

  it("follows daily-notes.json for the folder, format, and template", async () => {
    const { root, vault } = await vaultWith({
      ".obsidian/daily-notes.json": JSON.stringify({ folder: "Journal", format: "YYYY/MM/YYYY-MM-DD ddd", template: "Templates/Daily" }),
      "Templates/Daily.md": "# {{title}}\n{{date:dddd, MMMM Do}} at {{time}}\n",
    });
    const note = await call(vault, "daily_note", { date: "2026-03-01" });
    expect(note["path"]).toBe("Journal/2026/03/2026-03-01 Sun.md");
    expect(read(root, "Journal/2026/03/2026-03-01 Sun.md")).toBe("# 2026-03-01 Sun\nSunday, March 1st at 09:05\n");
  });

  it("refuses a bad date and lets a read-only token read but not create", async () => {
    const { vault } = await vaultWith({ "2026-01-02.md": "today\n" });
    await expect(call(vault, "daily_note", { date: "2026-02-30" })).rejects.toThrow("YYYY-MM-DD");
    const readOnly = { ...context, canWrite: false };
    expect(((await callVaultTool(vault, "daily_note", {}, readOnly)) as Record<string, unknown>)["body"]).toBe("today\n");
    await expect(callVaultTool(vault, "daily_note", { date: "2026-01-03" }, readOnly)).rejects.toThrow("only search");
  });
});

describe("templates", () => {
  it("creates a note from a template in the templates folder", async () => {
    const { root, vault } = await vaultWith({
      ".obsidian/templates.json": JSON.stringify({ folder: "Templates", dateFormat: "DD.MM.YYYY", timeFormat: "h:mm A" }),
      "Templates/Meeting.md": "---\ntype: meeting\n---\n# {{title}}\nOn {{date}} at {{time}} ({{date:YYYY-[W]WW}})\n",
    });
    await call(vault, "write_document", { path: "Meetings/Kickoff", template: "Meeting" });
    expect(read(root, "Meetings/Kickoff.md")).toBe("---\ntype: meeting\n---\n# Kickoff\nOn 02.01.2026 at 9:05 AM (2026-W01)\n");
    await call(vault, "write_document", { path: "Sync", template: "Templates/Meeting", props: { team: "core" }, body: "Notes." });
    expect(read(root, "Sync.md")).toBe("---\ntype: meeting\nteam: core\n---\n# Sync\nOn 02.01.2026 at 9:05 AM (2026-W01)\nNotes.\n");
    await expect(call(vault, "write_document", { path: "Sync", template: "Meeting" })).rejects.toThrow("only to a new note");
    await expect(call(vault, "write_document", { path: "New", template: "Missing" })).rejects.toThrow("no template Missing");
  });
});

describe("formatDate", () => {
  it("formats the common Moment tokens", () => {
    const date = new Date(2026, 11, 31, 23, 4, 5);
    expect(formatDate(date, "YYYY YY Q MMMM MMM MM M DDDD DD D Do")).toBe("2026 26 4 December Dec 12 12 365 31 31 31st");
    expect(formatDate(date, "dddd ddd dd d E GGGG-[W]WW W")).toBe("Thursday Thu Th 4 4 2026-W53 53");
    expect(formatDate(date, "HH:mm:ss h hh A a [YYYY]")).toBe("23:04:05 11 11 PM pm YYYY");
  });
});
