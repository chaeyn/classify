import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { systemGit } from "./git.js";
import { ingestStep, INGEST_PER_RUN, parseSummary, type IngestModel } from "./ingest.js";
import { lastRun } from "./runs.js";
import { tidyTick } from "./tidy.js";
import { Vault } from "./vault.js";

const HOUR = 60 * 60 * 1000;
const START = Date.parse("2026-12-12T00:00:00.000Z");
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

interface Call {
  readonly prompt: string;
  readonly bot: string | null;
}

const ANSWER = JSON.stringify({ title: "Launch plan", lines: ["Ship on Friday.", "api_key = sk-test-123", "Ask Test Person about pricing."], tags: ["launch", "#work", "bad tag"] });

async function setup(files: Record<string, string>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "classify-ingest-")));
  folders.push(root);
  writeFiles(root, files);
  execFileSync("git", ["-C", root, "init", "-q"]);
  const db = openDatabase(tempDatabaseFile());
  migrate(db);
  databases.push(db);
  const vault = await Vault.open({ root, db, git: systemGit() });
  vaults.push(vault);
  const clock = { now: new Date(START) };
  const calls: Call[] = [];
  const state: { answer: string | Error; fast: boolean } = { answer: ANSWER, fast: true };
  const model: IngestModel = (system, prompt, bot) => {
    expect(system).toContain("Never copy secrets");
    calls.push({ prompt, bot });
    return state.answer instanceof Error ? Promise.reject(state.answer) : Promise.resolve({ text: state.answer, inputTokens: 100, outputTokens: 20 });
  };
  const step = ingestStep({ db, model: () => (state.fast ? model : null) });
  const tick = () => tidyTick({ db, vault: () => Promise.resolve(vault), now: () => clock.now, steps: [step], log: () => undefined, pid: 4242 });
  const later = (ms: number): void => {
    clock.now = new Date(clock.now.getTime() + ms);
  };
  const read = (path: string): string => readFileSync(join(root, ...path.split("/")), "utf8");
  const notes = (folder: string): string[] =>
    vault.index
      .paths()
      .filter((path) => path.startsWith(`${folder}/`))
      .sort();
  const commits = (): string[] => {
    const out = execFileSync("git", ["-C", root, "log", "--format=%an|%s"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return out.trim().split("\n").filter((line) => line.length > 0);
  };
  return { root, db, vault, calls, state, tick, later, read, notes, commits, clock };
}

function addConversation(db: DatabaseSync, id: string, kind: string, bot: { id: string; name: string }): void {
  db.prepare("INSERT OR IGNORE INTO bots (id, name, created_at) VALUES (?, ?, ?)").run(bot.id, bot.name, new Date(START).toISOString());
  db.prepare("INSERT INTO conversations (id, bot_id, kind, created_at) VALUES (?, ?, ?, ?)").run(id, bot.id, kind, new Date(START).toISOString());
}

type Row = { kind: "user" | "assistant" | "step"; text: string; author?: string; data?: unknown };

function addRows(db: DatabaseSync, conversation: string, rows: readonly Row[], at: Date): void {
  const next = db.prepare("SELECT coalesce(max(seq), 0) + 1 AS seq FROM messages WHERE conversation_id = ?");
  const insert = db.prepare("INSERT INTO messages (id, conversation_id, seq, kind, author_bot_id, text, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  for (const row of rows) {
    const { seq } = next.get(conversation) as { seq: number };
    insert.run(`${conversation}-${String(seq)}`, conversation, seq, row.kind, row.author ?? null, row.text, row.data === undefined ? null : JSON.stringify(row.data), at.toISOString());
  }
}

function chat(count: number, word: string): Row[] {
  return Array.from({ length: count }, (_, index) => (index % 2 === 0 ? { kind: "user", text: `${word} question ${String(index)}` } : { kind: "assistant", text: `${word} answer ${String(index)}` }));
}

const BOT = { id: "bot-1", name: "Chief" };

describe("ingest of raw files", () => {
  it("writes a summary note that links its source and leaves the raw file unchanged", async () => {
    const raw = "# Launch call\n\nWe ship on Friday.\npassword: hunter2\n";
    const { tick, calls, read, notes, commits, vault } = await setup({ "raw/Launch call.md": raw, "Ideas.md": "Ideas.\n" });
    await tick();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.bot).toBeNull();
    expect(calls[0]?.prompt).toContain("We ship on Friday.");
    expect(calls[0]?.prompt).not.toContain("hunter2");
    expect(notes("Notes")).toEqual(["Notes/Launch plan.md"]);
    const summary = read("Notes/Launch plan.md");
    expect(summary).toContain('sources:\n  - "[[raw/Launch call]]"');
    expect(summary).toContain("tags:\n  - launch\n  - work\n");
    expect(summary).not.toContain("bad tag");
    expect(summary).toContain("- Ship on Friday.\n- [redacted]\n- Ask Test Person about pricing.\n");
    expect(summary).not.toContain("sk-test-123");
    expect(read("raw/Launch call.md")).toBe(raw);
    expect(vault.index.get("Notes/Launch plan.md")?.links.map((link) => link.target)).toEqual([]);
    expect(commits()).toEqual(["Classify|tidy: 1 note, 0 proposals"]);
  });

  it("does not summarize a raw file twice, and rewrites its own summary when the raw file changes", async () => {
    const { tick, later, calls, read, notes, vault, root, state } = await setup({ "raw/Call.md": "First call.\n" });
    await tick();
    later(30 * 60 * 1000);
    await tick();
    expect(calls).toHaveLength(1);
    writeFiles(root, { "raw/Call.md": "First call, with a second part.\n" });
    await vault.rescan();
    state.answer = JSON.stringify({ title: "Another title", lines: ["Two parts."], tags: [] });
    later(30 * 60 * 1000);
    await tick();
    expect(calls).toHaveLength(2);
    expect(notes("Notes")).toEqual(["Notes/Launch plan.md"]);
    expect(read("Notes/Launch plan.md")).toContain("- Two parts.\n");
  });

  it("files an edit proposal when the person edited the summary before the raw file changed", async () => {
    const { tick, later, calls, read, notes, vault, root } = await setup({ "raw/Call.md": "First call.\n" });
    await tick();
    writeFiles(root, { "Notes/Launch plan.md": `${read("Notes/Launch plan.md")}- my own line\n`, "raw/Call.md": "Changed call.\n" });
    await vault.rescan();
    later(30 * 60 * 1000);
    await tick();
    expect(calls).toHaveLength(2);
    expect(read("Notes/Launch plan.md")).toContain("- my own line\n");
    const review = notes("Review");
    expect(review).toHaveLength(1);
    expect(read(review[0] ?? "")).toContain("kind: edit\ntarget: Notes/Launch plan.md\n");
  });

  it("never sends a private or local-only raw file to the model", async () => {
    const { tick, calls, notes } = await setup({
      ".maru/vault.json": JSON.stringify({ private: { "raw/school": "Tutor" }, localOnlySources: ["gmail/school"] }),
      "raw/school/Grades.md": "Private grades.\n",
      "raw/Mail.md": "---\nsource: gmail/school/7\n---\nA local-only mail.\n",
    });
    await tick();
    expect(calls).toEqual([]);
    expect(notes("Notes")).toEqual([]);
  });

  it(`ingests at most ${String(INGEST_PER_RUN)} items per run, oldest first`, async () => {
    const files = Object.fromEntries(Array.from({ length: INGEST_PER_RUN + 3 }, (_, index) => [`raw/Item ${String(index).padStart(2, "0")}.md`, `Item ${String(index)}.\n`]));
    const { tick, later, calls, notes } = await setup(files);
    await tick();
    expect(calls).toHaveLength(INGEST_PER_RUN);
    later(30 * 60 * 1000);
    await tick();
    expect(calls).toHaveLength(INGEST_PER_RUN + 3);
    expect(notes("Notes")).toHaveLength(INGEST_PER_RUN + 3);
  });

  it("leaves the work for the next run when the model fails or answers badly, and backs off", async () => {
    const { tick, later, calls, state, notes, db, root } = await setup({ "raw/Call.md": "A call.\n" });
    state.answer = "not json";
    await tick();
    expect(lastRun(db, root)?.error).toBe("the ingest answer did not parse");
    state.answer = new Error("the model timed out");
    for (let run = 0; run < 2; run += 1) {
      later(30 * 60 * 1000);
      await tick();
    }
    expect(calls).toHaveLength(3);
    expect(notes("Notes")).toEqual([]);
    later(30 * 60 * 1000);
    expect(await tick()).toEqual([{ kind: "tidy", outcome: "waiting" }]);
    state.answer = ANSWER;
    later(HOUR);
    await tick();
    expect(notes("Notes")).toEqual(["Notes/Launch plan.md"]);
  });

  it("does nothing without a fast model", async () => {
    const { tick, calls, notes, state } = await setup({ "raw/Call.md": "A call.\n" });
    state.fast = false;
    await tick();
    expect(calls).toEqual([]);
    expect(notes("Notes")).toEqual([]);
  });
});

describe("ingest of idle conversations", () => {
  it("summarizes 10 new rows from the person and the bot once the conversation is idle for 6 hours", async () => {
    const { tick, later, calls, db, read, notes, clock } = await setup({});
    addConversation(db, "conv-1", "main", BOT);
    addRows(db, "conv-1", chat(9, "launch"), clock.now);
    addRows(db, "conv-1", [{ kind: "user", text: "hand-off from another bot", author: BOT.id }, { kind: "assistant", text: "a progress post", data: { post: "progress" } }, { kind: "step", text: "a tool step" }], clock.now);
    later(7 * HOUR);
    await tick();
    expect(calls).toEqual([]);

    addRows(db, "conv-1", chat(1, "token: abc123"), clock.now);
    later(5 * HOUR);
    await tick();
    expect(calls).toEqual([]);
    later(HOUR);
    await tick();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.bot).toBe(BOT.id);
    expect(calls[0]?.prompt).toContain("Person: launch question 0\nBot: launch answer 1");
    expect(calls[0]?.prompt).not.toContain("hand-off");
    expect(calls[0]?.prompt).not.toContain("progress post");
    expect(calls[0]?.prompt).not.toContain("tool step");
    expect(calls[0]?.prompt).not.toContain("abc123");
    const date = clock.now.toISOString().slice(0, 10);
    expect(notes("Notes")).toEqual([`Notes/Conversations/Chief/${date} Launch plan.md`]);
    const note = read(`Notes/Conversations/Chief/${date} Launch plan.md`);
    expect(note).toContain(`date: ${date}\nconversation: conv-1\nfrom: ${new Date(START).toISOString()}\nto: ${new Date(START + 7 * HOUR).toISOString()}\n`);

    later(30 * 60 * 1000);
    await tick();
    expect(calls).toHaveLength(1);
    addRows(db, "conv-1", chat(10, "pricing"), clock.now);
    later(7 * HOUR);
    await tick();
    expect(calls).toHaveLength(2);
    expect(calls[1]?.prompt).toContain("pricing question 0");
    expect(calls[1]?.prompt).not.toContain("launch");
    expect(notes("Notes")).toEqual([`Notes/Conversations/Chief/${date} Launch plan 2.md`, `Notes/Conversations/Chief/${date} Launch plan.md`]);
  });

  it("skips worker and quick conversations", async () => {
    const { tick, later, calls, db, clock } = await setup({});
    addConversation(db, "conv-w", "worker", BOT);
    addConversation(db, "conv-q", "quick", BOT);
    addRows(db, "conv-w", chat(12, "worker"), clock.now);
    addRows(db, "conv-q", chat(12, "quick"), clock.now);
    later(7 * HOUR);
    await tick();
    expect(calls).toEqual([]);
  });
});

describe("parseSummary", () => {
  it("rejects an answer without lines and caps lines and tags", () => {
    expect(parseSummary('{"title":"x","lines":[]}')).toBeNull();
    expect(parseSummary("nothing")).toBeNull();
    const many = parseSummary(JSON.stringify({ title: "secret: x", lines: Array.from({ length: 14 }, (_, index) => `line ${String(index)}`), tags: Array.from({ length: 12 }, (_, index) => `t${String(index)}`) }));
    expect(many?.title).toBe("");
    expect(many?.lines).toHaveLength(10);
    expect(many?.tags).toHaveLength(8);
  });
});
