import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { systemGit } from "./git.js";
import type { IngestModel } from "./ingest.js";
import { integrateStep, parsePlan } from "./integrate.js";
import { lastRun } from "./runs.js";
import { tidyTick, type TidyStep } from "./tidy.js";
import { Vault } from "./vault.js";

const folders: string[] = [];
const databases: DatabaseSync[] = [];
const vaults: Vault[] = [];

afterEach(async () => {
  for (const vault of vaults.splice(0)) await vault.close();
  for (const db of databases.splice(0)) db.close();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  removeTempDirs();
});

interface Answer {
  categories?: unknown[];
  home?: string | null;
  links?: unknown[];
  duplicates?: unknown[];
}

interface Changed {
  readonly path: string;
  readonly title: string;
  readonly diff?: string;
  readonly text?: string;
}

interface Prompt {
  readonly home: string;
  readonly index: string;
  readonly changed: readonly Changed[];
  readonly related: readonly { readonly path: string; readonly title: string }[];
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

function git(root: string, ...args: string[]): string {
  return execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
}

async function setup(files: Record<string, string>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "classify-integrate-")));
  folders.push(root);
  writeFiles(root, files);
  git(root, "init", "-q");
  git(root, "add", "-A");
  git(root, "-c", "user.name=Test Person", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "start");
  const db = openDatabase(tempDatabaseFile());
  migrate(db);
  databases.push(db);
  const vault = await Vault.open({ root, db, git: systemGit() });
  vaults.push(vault);
  const prompts: Prompt[] = [];
  const state: { answer: Answer | string; during: (() => Promise<void>) | null; model: boolean } = { answer: { categories: [] }, during: null, model: true };
  const ask: IngestModel = async (_system, prompt) => {
    prompts.push(JSON.parse(prompt) as Prompt);
    if (state.during !== null) await state.during();
    return { text: typeof state.answer === "string" ? state.answer : JSON.stringify(state.answer), inputTokens: 200, outputTokens: 50 };
  };
  let now = new Date("2026-12-12T03:00:00.000Z");
  const tick = async (before: readonly TidyStep[] = []) => {
    now = new Date(now.getTime() + 60 * 60 * 1000);
    return tidyTick({ db, vault: () => Promise.resolve(vault), now: () => now, steps: [...before, integrateStep(() => (state.model ? ask : null))], log: () => undefined, pid: 4242 });
  };
  const read = (path: string): string => readFileSync(join(root, path), "utf8");
  const edit = async (path: string, text: string): Promise<void> => {
    await vault.write(path, text, { kind: "any" }, "Test Bot", `edit ${path}`);
  };
  const untidied = (): string[] => vault.fts.untidied().map((note) => note.path).sort();
  const review = (): string[] => vault.index.paths().filter((path) => path.startsWith("Review/")).sort();
  return { root, db, vault, prompts, state, tick, read, edit, untidied, review };
}

const NOTES = {
  "Projects/Launch.md": "# Launch\n\nShip the beta on Friday.\n",
  "Ideas/Launch ideas.md": "Ideas for the launch party.\n",
  "Recipes/Bread.md": "Flour, water, salt.\n",
};

const CATEGORIES: Answer = {
  categories: [
    {
      name: "Projects",
      description: "Work with a deadline",
      notes: [
        { path: "Projects/Launch.md", line: "The beta launch plan" },
        { path: "Ideas/Launch ideas.md", line: "Party ideas for the launch" },
      ],
    },
    { name: "Cooking", description: "Recipes", notes: [{ path: "Recipes/Bread.md", line: "Basic bread" }] },
  ],
  home: "A vault about the beta launch. Start with Projects.",
  links: [{ from: "Projects/Launch.md", to: "Ideas/Launch ideas.md", reason: "Both are about the launch." }],
  duplicates: [],
};

describe("integrate in the tidy job", () => {
  it("writes its own files and files proposals for notes the person wrote", async () => {
    const { prompts, state, tick, read, review, untidied, root } = await setup(NOTES);
    state.answer = CATEGORIES;
    await tick();

    expect(prompts).toHaveLength(1);
    expect(prompts[0]?.changed.map((note) => note.path).sort()).toEqual(["Ideas/Launch ideas.md", "Projects/Launch.md", "Recipes/Bread.md"]);
    expect(read("Categories/Projects.md")).toBe(
      "---\nmaru: tidy\n---\nWork with a deadline\n\n- [[Ideas/Launch ideas]]: Party ideas for the launch\n- [[Projects/Launch]]: The beta launch plan\n",
    );
    expect(read("Index.md")).toBe("---\nmaru: tidy\n---\nCategories of this vault. Classify keeps this note.\n\n- [[Categories/Cooking]]: Recipes\n- [[Categories/Projects]]: Work with a deadline\n");
    expect(read("Home.md")).toBe("---\nmaru: tidy\n---\nA vault about the beta launch. Start with Projects.\n");
    expect(read("Projects/Launch.md")).toBe(NOTES["Projects/Launch.md"]);
    expect(review()).toEqual(["Review/2026-12-12 Link Launch.md"]);
    expect(read("Review/2026-12-12 Link Launch.md")).toContain("kind: link");
    expect(read("Review/2026-12-12 Link Launch.md")).toContain("Add a link from [[Projects/Launch]] to [[Ideas/Launch ideas]].");
    expect(git(root, "log", "-1", "--format=%an|%s").trim()).toBe("Classify|tidy: 4 notes, 1 proposal");
    expect(untidied()).toEqual(["Categories/Cooking.md", "Categories/Projects.md", "Home.md", "Index.md"]);

    await tick();
    expect(prompts).toHaveLength(1);
    expect(untidied()).toEqual([]);
  });

  it("integrates a note the job itself wrote, such as an ingest summary, on the next run", async () => {
    const { vault, prompts, state, tick, read } = await setup(NOTES);
    const ingest: TidyStep = {
      name: "fake ingest",
      run: async ({ writer }) => {
        if (vault.index.get("Notes/Bread summary.md") === undefined) await writer.write("Notes/Bread summary.md", "---\nmaru: tidy\n---\nBread needs yeast.\n", { kind: "new" });
        return { tidied: [], inputTokens: 0, outputTokens: 0 };
      },
    };
    state.answer = { categories: [{ name: "Cooking", description: "Recipes", notes: [{ path: "Notes/Bread summary.md", line: "Bread" }] }] };
    await tick([ingest]);
    expect(prompts[0]?.changed.map((note) => note.path)).not.toContain("Notes/Bread summary.md");
    await tick([ingest]);
    expect(prompts[1]?.changed.map((note) => note.path)).toEqual(["Notes/Bread summary.md"]);
    expect(read("Categories/Cooking.md")).toContain("- [[Notes/Bread summary]]: Bread");
  });

  it("sends only the notes that changed, as a diff when git has the version it last saw", async () => {
    const { prompts, tick, edit } = await setup(NOTES);
    await tick();
    await edit("Projects/Launch.md", "# Launch\n\nShip the beta on Monday.\n");
    await tick();

    expect(prompts).toHaveLength(2);
    const changed = prompts[1]?.changed ?? [];
    expect(changed.map((note) => note.path)).toEqual(["Projects/Launch.md"]);
    expect(changed[0]?.text).toBeUndefined();
    expect(changed[0]?.diff).toContain("-Ship the beta on Friday.");
    expect(changed[0]?.diff).toContain("+Ship the beta on Monday.");
    expect(changed[0]?.diff).not.toContain("diff --git");
  });

  it("proposes an edit to a job file the person changed, also on later runs", async () => {
    const { prompts, state, tick, read, edit, review, untidied } = await setup(NOTES);
    state.answer = CATEGORIES;
    await tick();
    const mine = "---\nmaru: tidy\n---\nMy own index.\n";
    await edit("Index.md", mine);
    await edit("Recipes/Bread.md", "Flour, water, salt, yeast.\n");
    state.answer = { categories: [{ name: "Baking", description: "Bread and cakes", notes: [{ path: "Recipes/Bread.md", line: "Yeast bread" }] }] };
    await tick();

    expect(prompts[1]?.changed.map((note) => note.path)).toEqual(["Recipes/Bread.md"]);
    expect(prompts[1]?.index).toBe("My own index.");
    expect(read("Index.md")).toBe(mine);
    expect(read("Categories/Baking.md")).toContain("- [[Recipes/Bread]]: Yeast bread");
    expect(review()).toContain("Review/2026-12-12 Index.md");
    expect(read("Review/2026-12-12 Index.md")).toContain("kind: edit");
    expect(read("Review/2026-12-12 Index.md")).toContain("- [[Categories/Baking]]: Bread and cakes");
    expect(untidied()).toEqual(["Categories/Baking.md"]);

    await edit("Recipes/Bread.md", "Flour, water, salt, yeast, honey.\n");
    await tick();
    expect(read("Index.md")).toBe(mine);
  });

  it("turns a write to a note edited during the run into a proposal and keeps that note as work", async () => {
    const { prompts, state, tick, read, review, untidied, vault, root } = await setup(NOTES);
    state.answer = CATEGORIES;
    await tick();
    await vault.write("Recipes/Bread.md", "Flour, water, salt, butter.\n", { kind: "any" }, "Test Bot", "edit");
    state.answer = { ...CATEGORIES, links: [], home: "A vault about bread." };
    state.during = async () => {
      writeFileSync(join(root, "Home.md"), "My home.\n");
      writeFileSync(join(root, "Recipes/Bread.md"), "Flour, water, salt, butter, milk.\n");
      await vault.read("Recipes/Bread.md");
    };
    await tick();

    expect(prompts).toHaveLength(2);
    expect(read("Home.md")).toBe("My home.\n");
    expect(review()).toContain("Review/2026-12-12 Home.md");
    expect(read("Review/2026-12-12 Home.md")).toContain("A vault about bread.");
    expect(untidied()).toEqual(["Home.md", "Recipes/Bread.md"]);
  });

  it("never puts a private note in the prompt and sends a local-only note as title and path", async () => {
    const { prompts, state, tick, read, review } = await setup({
      ...NOTES,
      ".maru/vault.json": JSON.stringify({ private: { "School/Serving": "Tutor" }, localOnlySources: ["gmail/school"] }),
      "School/Serving/Launch grades.md": "Launch grades: secret mark 91.\n",
      "Mail/Launch mail.md": "---\nsource: gmail/school/42\n---\nLaunch mail body text.\n",
    });
    state.answer = {
      categories: [{ name: "School", description: "School", notes: [{ path: "School/Serving/Launch grades.md", line: "Grades" }] }],
      links: [{ from: "Projects/Launch.md", to: "School/Serving/Launch grades.md", reason: "grades" }],
      duplicates: [{ notes: ["School/Serving/Launch grades.md", "Projects/Launch.md"], reason: "same" }],
    };
    await tick();

    const sent = JSON.stringify(prompts);
    expect(sent).not.toContain("School/Serving");
    expect(sent).not.toContain("secret mark");
    expect(sent).not.toContain("Launch mail body text");
    expect(prompts[0]?.changed.find((note) => note.path === "Mail/Launch mail.md")).toEqual({ path: "Mail/Launch mail.md", title: "Launch mail" });
    expect(() => read("Categories/School.md")).toThrow();
    expect(review()).toEqual([]);
  });

  it("files duplicates as merge proposals and never merges", async () => {
    const { state, tick, read, review } = await setup(NOTES);
    state.answer = { categories: [], duplicates: [{ notes: ["Projects/Launch.md", "Ideas/Launch ideas.md"], reason: "Both plan the launch." }] };
    await tick();

    expect(review()).toEqual(["Review/2026-12-12 Merge Launch and Launch ideas.md"]);
    const proposal = read("Review/2026-12-12 Merge Launch and Launch ideas.md");
    expect(proposal).toContain("kind: merge");
    expect(proposal).toContain("Projects/Launch.md");
    expect(read("Projects/Launch.md")).toBe(NOTES["Projects/Launch.md"]);
    expect(read("Ideas/Launch ideas.md")).toBe(NOTES["Ideas/Launch ideas.md"]);
  });

  it("applies nothing from a malformed answer and leaves the work for the next run", async () => {
    const { db, vault, state, tick, review, untidied } = await setup(NOTES);
    state.answer = "Sure! Here are the categories you asked for.";
    await tick();

    expect(lastRun(db, vault.root)?.error).toBe("the model did not answer with the JSON asked for");
    expect(review()).toEqual([]);
    expect(vault.index.get("Index.md")).toBeUndefined();
    expect(untidied()).toEqual(["Ideas/Launch ideas.md", "Projects/Launch.md", "Recipes/Bread.md"]);
  });

  it("makes no model call without a fast model and keeps the work", async () => {
    const { db, vault, prompts, state, tick, untidied } = await setup(NOTES);
    state.model = false;
    await tick();

    expect(prompts).toEqual([]);
    expect(lastRun(db, vault.root)).toMatchObject({ kind: "tidy", seen: 3, written: 0, inputTokens: 0, error: null });
    expect(untidied()).toEqual(["Ideas/Launch ideas.md", "Projects/Launch.md", "Recipes/Bread.md"]);
  });

  it("drops paths the answer made up", () => {
    const known = new Set(["a.md", "b.md"]);
    const plan = parsePlan(
      JSON.stringify({
        categories: [{ name: "../Odd/Name", description: "d", notes: [{ path: "a.md", line: "x" }, { path: "zzz.md", line: "y" }] }],
        home: null,
        links: [{ from: "a.md", to: "nope.md" }],
        duplicates: [{ notes: ["a.md", "a.md"] }, { notes: ["a.md", "b.md"], reason: "same" }],
      }),
      known,
    );
    expect(plan).toEqual({
      categories: [{ name: "Odd Name", description: "d", notes: [{ path: "a.md", line: "x" }] }],
      home: null,
      links: [],
      duplicates: [{ notes: ["a.md", "b.md"], reason: "same" }],
    });
    expect(parsePlan('{"categories": "none"}', known)).toBeNull();
  });
});
