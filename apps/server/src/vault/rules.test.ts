import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { MethodError } from "../protocol/errors.js";
import { linkBotMemory } from "./memory.js";
import { DEFAULT_FOLDERS, hiddenFrom, isLocalOnly, NO_RULES, parseRules, type VaultRules } from "./rules.js";
import { callVaultTool, type VaultCallContext } from "./tools.js";
import { Vault } from "./vault.js";

const folders: string[] = [];
const vaults: Vault[] = [];
const databases: DatabaseSync[] = [];

afterEach(async () => {
  for (const vault of vaults.splice(0)) await vault.close();
  for (const db of databases.splice(0)) db.close();
  removeTempDirs();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const TUTOR = "bot-tutor";
const CHIEF = "bot-chief";
const OTHER = "bot-other";
const PERSON = null;
const SEERS = [TUTOR, PERSON] as const;
const LESSON = "School/Serving/Lesson.md";

const RULES = {
  folders: { review: "Review" },
  owners: { "Projects/Launch": "Chief" },
  private: { "School/Serving": "Tutor" },
  localOnlySources: ["gmail/school"],
};

const FILES: Record<string, string> = {
  ".maru/vault.json": JSON.stringify(RULES),
  "Maru/Tutor/.maru-bot": `${TUTOR}\n`,
  "Maru/Chief/.maru-bot": `${CHIEF}\n`,
  [LESSON]: "---\ntags: [class]\n---\nzinnia lesson plan\n- [ ] grade quizzes\nBased on [[Public]]\n",
  "Public.md": "Read [[Lesson]] before class\n",
  "Projects/Launch/Brief.md": "launch brief\n",
};

function tempFolder(): string {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "classify-rules-")));
  folders.push(folder);
  return folder;
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

async function vaultWith(files: Record<string, string>, logs: string[] = []): Promise<{ readonly root: string; readonly vault: Vault }> {
  const root = tempFolder();
  writeFiles(root, files);
  const db = openDatabase(tempDatabaseFile());
  migrate(db);
  databases.push(db);
  const vault = await Vault.open({ root, db, git: null, log: (message) => logs.push(message) });
  vaults.push(vault);
  return { root, vault };
}

function as(bot: string | null): VaultCallContext {
  return { author: bot ?? "Test Person", bot, canWrite: true, now: () => new Date(2026, 0, 2, 9, 5, 7), refusal: () => null };
}

function call(vault: Vault, bot: string | null, tool: Parameters<typeof callVaultTool>[1], args: Record<string, unknown>): Promise<Record<string, unknown>> {
  return callVaultTool(vault, tool, args, as(bot)) as Promise<Record<string, unknown>>;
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

async function searched(vault: Vault, bot: string | null, query: string): Promise<string[]> {
  const result = await call(vault, bot, "search_documents", { query });
  return (result["documents"] as { path: string }[]).map((hit) => hit.path);
}

async function listed(vault: Vault, bot: string | null, args: Record<string, unknown>): Promise<string[]> {
  const result = await call(vault, bot, "list_documents", args);
  return (result["items"] as { path: string }[]).map((item) => item.path);
}

describe("a private folder", () => {
  it("is absent from search for another bot", async () => {
    const { vault } = await vaultWith(FILES);
    expect(await searched(vault, OTHER, "zinnia")).toEqual([]);
    for (const bot of SEERS) expect(await searched(vault, bot, "zinnia")).toEqual([LESSON]);
  });

  it("fills the search limit with visible notes when private notes rank higher", async () => {
    const { vault } = await vaultWith({ ...FILES, "School/Serving/Zinnia.md": "zinnia zinnia\n", "Garden.md": "a note on zinnia seeds\n" });
    const first = await call(vault, PERSON, "search_documents", { query: "zinnia", limit: 1 });
    expect((first["documents"] as { path: string }[]).map((hit) => hit.path)).toEqual(["School/Serving/Zinnia.md"]);
    const top = await call(vault, OTHER, "search_documents", { query: "zinnia", limit: 1 });
    expect((top["documents"] as { path: string }[]).map((hit) => hit.path)).toEqual(["Garden.md"]);
  });

  it("reads as not_found for another bot, by path and by name", async () => {
    const { vault } = await vaultWith(FILES);
    for (const path of ["School/Serving/Lesson", "Lesson"]) {
      const error = await refused(call(vault, OTHER, "read_document", { path }));
      expect(error.code).toBe("not_found");
      for (const bot of SEERS) {
        const note = await call(vault, bot, "read_document", { path });
        expect(note["path"]).toBe(LESSON);
        expect(note["body"]).toContain("zinnia");
      }
    }
  });

  it("is absent from a folder listing for another bot", async () => {
    const { vault } = await vaultWith(FILES);
    expect(await listed(vault, OTHER, {})).toEqual(["Projects", "Public.md"]);
    expect(await listed(vault, OTHER, { path: "School/Serving" })).toEqual([]);
    for (const bot of SEERS) {
      expect(await listed(vault, bot, {})).toEqual(["Projects", "School", "Public.md"]);
      expect(await listed(vault, bot, { path: "School/Serving" })).toEqual([LESSON]);
    }
  });

  it("is absent from a tag listing for another bot", async () => {
    const { vault } = await vaultWith(FILES);
    expect(await listed(vault, OTHER, { tag: "#class" })).toEqual([]);
    for (const bot of SEERS) expect(await listed(vault, bot, { tag: "#class" })).toEqual([LESSON]);
  });

  it("is absent from the task list for another bot", async () => {
    const { vault } = await vaultWith(FILES);
    expect(await call(vault, OTHER, "list_documents", { tasks: "open" })).toMatchObject({ items: [] });
    for (const bot of SEERS) {
      expect(await call(vault, bot, "list_documents", { tasks: "open" })).toMatchObject({ items: [{ path: LESSON, text: "grade quizzes" }] });
    }
  });

  it("is absent from backlinks for another bot", async () => {
    const { vault } = await vaultWith(FILES);
    expect((await call(vault, OTHER, "read_document", { path: "Public" }))["backlinks"]).toEqual([]);
    for (const bot of SEERS) expect((await call(vault, bot, "read_document", { path: "Public" }))["backlinks"]).toEqual([LESSON]);
  });

  it("resolves no link into it for another bot", async () => {
    const { vault } = await vaultWith(FILES);
    expect((await call(vault, OTHER, "read_document", { path: "Public" }))["links"]).toEqual([{ target: "Lesson", embed: false, path: null }]);
    for (const bot of SEERS) {
      expect((await call(vault, bot, "read_document", { path: "Public" }))["links"]).toEqual([{ target: "Lesson", embed: false, path: LESSON }]);
    }
  });

  it("holds no daily note for another bot", async () => {
    const { root, vault } = await vaultWith({ ...FILES, ".obsidian/daily-notes.json": JSON.stringify({ folder: "School/Serving" }) });
    expect((await refused(call(vault, OTHER, "daily_note", { date: "2026-01-02", text: "from another bot" }))).code).toBe("not_found");
    expect(existsSync(join(root, "School", "Serving", "2026-01-02.md"))).toBe(false);
    expect(await call(vault, TUTOR, "daily_note", { date: "2026-01-02", text: "graded" })).toMatchObject({ path: "School/Serving/2026-01-02.md" });
    expect((await refused(call(vault, OTHER, "daily_note", { date: "2026-01-02" }))).code).toBe("not_found");
    expect(await call(vault, PERSON, "daily_note", { date: "2026-01-02" })).toMatchObject({ body: "graded\n" });
  });

  it("takes no write from another bot", async () => {
    const { root, vault } = await vaultWith({ ...FILES, "School/Serving/Form.md": "# {{title}}\n" });
    expect((await refused(call(vault, OTHER, "write_document", { path: "School/Serving/New", body: "x" }))).code).toBe("not_found");
    expect((await refused(call(vault, OTHER, "write_document", { title: "New", parent: "School/Serving", body: "x" }))).code).toBe("not_found");
    expect(existsSync(join(root, "School", "Serving", "New.md"))).toBe(false);
    expect((await refused(call(vault, OTHER, "write_document", { path: "Notes/Copy", template: "School/Serving/Form" }))).message).toBe("no template School/Serving/Form");
    expect(await call(vault, TUTOR, "write_document", { path: "School/Serving/New", body: "tutor" })).toMatchObject({ path: "School/Serving/New.md" });
    expect(await call(vault, PERSON, "write_document", { path: "School/Serving/Mine", body: "person" })).toMatchObject({ path: "School/Serving/Mine.md" });
    expect(await call(vault, TUTOR, "write_document", { path: "Notes/Copy", template: "School/Serving/Form" })).toMatchObject({ body: "# Copy\n" });
  });

  it("takes no edit from another bot", async () => {
    const { root, vault } = await vaultWith(FILES);
    expect((await refused(call(vault, OTHER, "edit_document", { path: LESSON, old_text: "zinnia", new_text: "rose" }))).code).toBe("not_found");
    expect(readFileSync(join(root, LESSON), "utf8")).toContain("zinnia lesson plan");
    expect((await call(vault, TUTOR, "edit_document", { path: LESSON, old_text: "zinnia", new_text: "rose" }))["body"]).toContain("rose lesson plan");
    expect((await call(vault, PERSON, "edit_document", { path: LESSON, old_text: "rose", new_text: "tulip" }))["body"]).toContain("tulip lesson plan");
  });

  it("takes no move from another bot, and hides its notes in a move result", async () => {
    const { root, vault } = await vaultWith({ ...FILES, "A/Plan.md": "a", "B/Plan.md": "b", "Ref.md": "[[Plan]]", "School/Serving/Plans.md": "[[Plan]]" });
    expect((await refused(call(vault, OTHER, "move_document", { path: LESSON, to: "Lesson" }))).code).toBe("not_found");
    expect((await refused(call(vault, OTHER, "move_document", { path: "Public", to: "School/Serving/Public" }))).code).toBe("not_found");
    expect(existsSync(join(root, LESSON))).toBe(true);
    expect(existsSync(join(root, "Public.md"))).toBe(true);

    const renamed = await call(vault, OTHER, "move_document", { path: "Public", to: "Archive/Open" });
    expect(renamed["updatedLinks"]).toEqual([]);
    expect(readFileSync(join(root, LESSON), "utf8")).toContain("[[Open]]");
    const again = await call(vault, PERSON, "move_document", { path: "Archive/Open", to: "Archive/Shared" });
    expect(again["updatedLinks"]).toEqual([{ path: LESSON, links: 1 }]);

    expect((await call(vault, OTHER, "move_document", { path: "A/Plan", to: "C/Plan" }))["ambiguousLinks"]).toEqual([{ path: "Ref.md", link: "[[Plan]]" }]);
    expect((await call(vault, PERSON, "move_document", { path: "C/Plan", to: "D/Plan" }))["ambiguousLinks"]).toEqual([
      { path: "Ref.md", link: "[[Plan]]" },
      { path: "School/Serving/Plans.md", link: "[[Plan]]" },
    ]);

    expect(await call(vault, TUTOR, "move_document", { path: LESSON, to: "School/Serving/Old/Lesson" })).toMatchObject({ path: "School/Serving/Old/Lesson.md" });
    expect(await call(vault, PERSON, "move_document", { path: "School/Serving/Old/Lesson", to: LESSON })).toMatchObject({ path: LESSON });
  });

  it("takes no delete from another bot", async () => {
    const { root, vault } = await vaultWith({ ...FILES, "School/Serving/Draft.md": "draft" });
    expect((await refused(call(vault, OTHER, "delete_document", { path: LESSON }))).code).toBe("not_found");
    expect(existsSync(join(root, LESSON))).toBe(true);
    expect(await call(vault, TUTOR, "delete_document", { path: LESSON })).toEqual({ path: LESSON, trashedTo: `.trash/${LESSON}` });
    expect(await call(vault, PERSON, "delete_document", { path: "School/Serving/Draft" })).toEqual({ path: "School/Serving/Draft.md", trashedTo: ".trash/School/Serving/Draft.md" });
  });
});

describe("an owned folder", () => {
  it("refuses another bot's writes with the inbox hint and takes the owner's and the person's", async () => {
    const { root, vault } = await vaultWith({ ...FILES, ".obsidian/daily-notes.json": JSON.stringify({ folder: "Projects/Launch" }) });
    const brief = await call(vault, OTHER, "read_document", { path: "Projects/Launch/Brief" });
    const attempts: [Parameters<typeof callVaultTool>[1], Record<string, unknown>][] = [
      ["write_document", { path: "Projects/Launch/Plan", body: "x" }],
      ["write_document", { path: "Projects/Launch/Brief", body: "x", version: brief["version"] }],
      ["edit_document", { path: "Projects/Launch/Brief", old_text: "launch", new_text: "x" }],
      ["move_document", { path: "Projects/Launch/Brief", to: "Brief" }],
      ["move_document", { path: "Public", to: "Projects/Launch/Public" }],
      ["delete_document", { path: "Projects/Launch/Brief" }],
      ["daily_note", { date: "2026-01-02", text: "x" }],
    ];
    for (const [tool, args] of attempts) {
      const error = await refused(call(vault, OTHER, tool, args));
      expect(error.code).toBe("forbidden");
      expect(error.message).toBe("only Chief writes here; use add_to_inbox");
    }
    expect(readFileSync(join(root, "Projects", "Launch", "Brief.md"), "utf8")).toBe("launch brief\n");
    expect(existsSync(join(root, "Projects", "Launch", "Plan.md"))).toBe(false);
    expect(await call(vault, OTHER, "add_to_inbox", { text: "please update the brief" })).toMatchObject({ path: "Inbox.md" });

    expect(await call(vault, CHIEF, "write_document", { path: "Projects/Launch/Plan", body: "chief" })).toMatchObject({ path: "Projects/Launch/Plan.md" });
    expect(await call(vault, CHIEF, "daily_note", { date: "2026-01-02", text: "standup" })).toMatchObject({ body: "standup\n" });
    expect(await call(vault, PERSON, "edit_document", { path: "Projects/Launch/Brief", old_text: "launch", new_text: "final" })).toMatchObject({ body: "final brief\n" });
  });
});

describe("the rules file", () => {
  it("keeps private folders private while it does not parse, and drops the rest", async () => {
    const logs: string[] = [];
    const { root, vault } = await vaultWith(FILES, logs);
    writeFileSync(join(root, ".maru", "vault.json"), "{ not json");
    await vault.reloadRules();
    expect(logs.join("\n")).toContain("does not parse");
    expect((await refused(call(vault, OTHER, "read_document", { path: LESSON }))).code).toBe("not_found");
    expect(await call(vault, OTHER, "write_document", { path: "Projects/Launch/Plan", body: "x" })).toMatchObject({ path: "Projects/Launch/Plan.md" });
    writeFileSync(join(root, ".maru", "vault.json"), "{ still not json");
    await vault.reloadRules();
    expect((await refused(call(vault, OTHER, "read_document", { path: LESSON }))).code).toBe("not_found");
    writeFileSync(join(root, ".maru", "vault.json"), "{}");
    await vault.reloadRules();
    expect(await call(vault, OTHER, "read_document", { path: LESSON })).toMatchObject({ path: LESSON });
  });

  it("matches no bot for a name with no bot folder", async () => {
    const logs: string[] = [];
    const { vault } = await vaultWith({ ...FILES, ".maru/vault.json": JSON.stringify({ private: { "School/Serving": "Nobody" } }) }, logs);
    expect(logs.join("\n")).toContain("Nobody");
    for (const bot of [TUTOR, OTHER]) expect((await refused(call(vault, bot, "read_document", { path: LESSON }))).code).toBe("not_found");
    expect(await call(vault, PERSON, "read_document", { path: LESSON })).toMatchObject({ path: LESSON });
  });

  it("applies when the watcher sees the file change", async () => {
    const { [".maru/vault.json"]: _rules, ...rest } = FILES;
    const { root, vault } = await vaultWith(rest);
    vault.watch();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await searched(vault, OTHER, "zinnia")).toEqual([LESSON]);
    writeFiles(root, { ".maru/vault.json": JSON.stringify(RULES) });
    await expect.poll(() => searched(vault, OTHER, "zinnia"), { timeout: 5000 }).toEqual([]);
    expect(await searched(vault, TUTOR, "zinnia")).toEqual([LESSON]);
  });

  it("finds the owner once the bot's memory folder is linked", async () => {
    const { ["Maru/Tutor/.maru-bot"]: _owner, ...rest } = FILES;
    const { vault } = await vaultWith(rest);
    expect((await refused(call(vault, TUTOR, "read_document", { path: LESSON }))).code).toBe("not_found");
    const dataDir = tempFolder();
    mkdirSync(join(dataDir, "bots", TUTOR), { recursive: true });
    await linkBotMemory(vault, dataDir, [{ id: TUTOR, name: "Tutor" }]);
    expect(await call(vault, TUTOR, "read_document", { path: LESSON })).toMatchObject({ path: LESSON });
    expect((await refused(call(vault, OTHER, "read_document", { path: LESSON }))).code).toBe("not_found");
  });
});

describe("parseRules", () => {
  it("reads owners, private folders, and local-only sources, and ignores other keys", () => {
    expect(parseRules(JSON.stringify({ ...RULES, private: { "/School/Serving/": "Tutor" } }))).toEqual({
      folders: DEFAULT_FOLDERS,
      owners: [{ folder: "Projects/Launch", name: "Chief" }],
      private: [{ folder: "School/Serving", name: "Tutor" }],
      localOnlySources: ["gmail/school"],
    });
    expect(parseRules("{}")).toEqual({ folders: DEFAULT_FOLDERS, owners: [], private: [], localOnlySources: [] });
  });

  it("renames the folders the tidy job writes", () => {
    expect(parseRules(JSON.stringify({ folders: { review: "Inbox/Proposals/" } }))?.folders).toEqual({ ...DEFAULT_FOLDERS, review: "Inbox/Proposals" });
  });

  it("refuses a file of the wrong shape", () => {
    for (const text of ['{"folders": {"review": ""}}', '{"folders": {"trash": "Bin"}}', '{"folders": {"review": ".hidden"}}', "", "[]", '{"private": []}', '{"owners": {"": "Chief"}}', '{"private": {"School": 3}}', '{"private": {"../School": "Tutor"}}', '{"localOnlySources": "gmail"}']) {
      expect(parseRules(text)).toBeNull();
    }
  });
});

describe("folder matching", () => {
  const rules: VaultRules = {
    ...NO_RULES,
    private: [
      { folder: "School", name: "Tutor", botId: TUTOR },
      { folder: "School/Shared", name: "Chief", botId: CHIEF },
    ],
    localOnlySources: ["gmail/school"],
  };

  it("lets the deepest private folder decide, in any letter case", () => {
    expect(hiddenFrom(rules, "School/Shared/Plan.md", CHIEF)).toBe(false);
    expect(hiddenFrom(rules, "School/Shared/Plan.md", TUTOR)).toBe(true);
    expect(hiddenFrom(rules, "school/plan.md", CHIEF)).toBe(true);
    expect(hiddenFrom(rules, "School.md", CHIEF)).toBe(false);
    expect(hiddenFrom(rules, "School/Plan.md", PERSON)).toBe(false);
  });

  it("marks a note local-only by the start of its source", () => {
    expect(isLocalOnly(rules, "gmail/school/123")).toBe(true);
    expect(isLocalOnly(rules, "gmail/home/123")).toBe(false);
  });
});
