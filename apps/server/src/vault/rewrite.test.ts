import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../db/database.js";
import type { IngestModel } from "./ingest.js";
import { queryRewriter } from "./rewrite.js";
import { callVaultTool } from "./tools.js";
import { Vault } from "./vault.js";

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const NOTES = {
  "Ops/Preflight.md": "# Preflight\n\nRun the disk and port checklist.",
  "Server.md": "# Server log\n\nThe AI server started at noon before lunch.",
  "School/Grades.md": "# Grades\n\nsecret-grade preflight checklist",
  "Maru/Tutor/.maru-bot": "bot-tutor",
  ".maru/vault.json": JSON.stringify({ private: { School: "Tutor" } }),
};

const QUESTION = "what should I check before starting the AI server #ops";

interface Call {
  readonly system: string;
  readonly prompt: string;
  readonly bot: string | null;
}

function fake(answer: () => Promise<string>): { readonly model: IngestModel; readonly calls: Call[] } {
  const calls: Call[] = [];
  const model: IngestModel = async (system, prompt, bot) => {
    calls.push({ system, prompt, bot });
    return { text: await answer(), inputTokens: 10, outputTokens: 4 };
  };
  return { model, calls };
}

async function open(model: IngestModel | null): Promise<Vault> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "classify-rewrite-")));
  cleanups.push(() => {
    rmSync(root, { recursive: true, force: true });
  });
  for (const [path, text] of Object.entries(NOTES)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const db = openDatabase(":memory:");
  migrate(db);
  const vault = await Vault.open({ root, db, git: null, rewrite: queryRewriter(() => model) });
  cleanups.push(() => vault.close());
  return vault;
}

async function searched(vault: Vault, query: string, bot: string | null = null): Promise<string[]> {
  const result = (await callVaultTool(vault, "search_documents", { query }, { author: "Test Person", bot, canWrite: true, now: () => new Date("2026-12-12T00:00:00Z"), refusal: () => null })) as {
    documents: { path: string }[];
  };
  return result.documents.map((document) => document.path);
}

describe("query rewrite", () => {
  it("finds a note by meaning through the rewritten query and keeps the original hits", async () => {
    const { model, calls } = fake(() => Promise.resolve("preflight checklist"));
    const vault = await open(model);
    const found = await searched(vault, "what should I check before starting the AI server", "bot-ops");
    expect(found).toContain("Ops/Preflight.md");
    expect(found).toContain("Server.md");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.prompt).toBe("what should I check before starting the AI server");
    expect(calls[0]?.bot).toBe("bot-ops");
  });

  it("sends only the query text, without tags, and never note contents", async () => {
    const { model, calls } = fake(() => Promise.resolve("preflight checklist"));
    const vault = await open(model);
    await searched(vault, QUESTION);
    expect(calls.map((call) => call.prompt)).toEqual(["what should I check before starting the AI server"]);
    expect(calls.map((call) => `${call.system}\n${call.prompt}`).join("\n")).not.toMatch(/secret-|disk and port|noon/u);
  });

  it("keeps private folders of other bots hidden when the rewrite matches them", async () => {
    const { model } = fake(() => Promise.resolve("preflight checklist"));
    const vault = await open(model);
    expect(await searched(vault, "what should I check before starting the AI server", "bot-other")).not.toContain("School/Grades.md");
    expect(await searched(vault, "what should I check before starting the AI server", "bot-tutor")).toContain("School/Grades.md");
  });

  it("answers with keyword results alone when no model is set or the call fails", async () => {
    const plain = await searched(await open(null), "what should I check before starting the AI server");
    expect(plain).not.toContain("Ops/Preflight.md");
    const failing = fake(() => Promise.reject(new Error("the model timed out")));
    expect(await searched(await open(failing.model), "what should I check before starting the AI server")).toEqual(plain);
    expect(failing.calls).toHaveLength(1);
    const empty = fake(() => Promise.resolve("   "));
    expect(await searched(await open(empty.model), "what should I check before starting the AI server")).toEqual(plain);
  });

  it("does not call the model for a tag-only query", async () => {
    const { model, calls } = fake(() => Promise.resolve("preflight"));
    await searched(await open(model), "#ops");
    expect(calls).toEqual([]);
  });
});
