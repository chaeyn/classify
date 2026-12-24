#!/usr/bin/env node
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TOP = 5;
const USAGE = "usage: node scripts/vault-compare.mjs <questions.json> --vault <folder>\n";

export function parseQuestions(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("the questions file is not JSON");
  }
  const list = Array.isArray(data?.questions) ? data.questions : null;
  if (list === null || list.length === 0) throw new Error('the questions file needs a non-empty "questions" list');
  return list.map((entry, index) => {
    const number = index + 1;
    if (typeof entry?.question !== "string" || entry.question.trim().length === 0) throw new Error(`question ${number} has no text`);
    if (!Array.isArray(entry.expected) || entry.expected.length === 0 || !entry.expected.every((p) => typeof p === "string" && p.length > 0)) {
      throw new Error(`question ${number} needs the paths the old stack returned`);
    }
    return { question: entry.question, expected: entry.expected };
  });
}

export async function compare(questions, search) {
  const rows = [];
  for (const { question, expected } of questions) {
    const top = (await search(question)).slice(0, TOP);
    const found = expected.filter((p) => top.includes(p));
    rows.push({ question, expected, top, found, missing: expected.filter((p) => !top.includes(p)) });
  }
  return rows;
}

export function report(rows) {
  const lines = rows.map((row) => `${row.missing.length === 0 ? "ok  " : "MISS"} ${row.found.length}/${row.expected.length} ${row.question}${row.missing.length === 0 ? "" : ` (missing: ${row.missing.join(", ")})`}`);
  const passed = rows.filter((row) => row.missing.length === 0).length;
  lines.push(`${passed} of ${rows.length} questions found everything the old stack found in the top ${TOP}`);
  return `${lines.join("\n")}\n`;
}

export async function openFolder(folder, dist = path.join(root, "apps", "server", "dist")) {
  const load = (file) => import(pathToFileURL(path.join(dist, file)).href);
  const { migrate, openDatabase } = await load("db/database.js");
  const { Vault } = await load("vault/vault.js");
  const { callVaultTool } = await load("vault/tools.js");
  const scratch = mkdtempSync(path.join(tmpdir(), "classify-vault-compare-"));
  const db = openDatabase(path.join(scratch, "compare.sqlite"));
  migrate(db);
  const vault = await Vault.open({ root: folder, db, git: null });
  const context = { author: "Classify", bot: null, canWrite: false, now: () => new Date(), refusal: () => null };
  return {
    async search(query) {
      const result = await callVaultTool(vault, "search_documents", { query, limit: TOP }, context);
      return result.documents.map((hit) => hit.path);
    },
    async close() {
      await vault.close();
      db.close();
      rmSync(scratch, { recursive: true, force: true });
    },
  };
}

export async function run(argv, open = openFolder) {
  const [file, flag, folder] = argv;
  if (file === undefined || flag !== "--vault" || folder === undefined || argv.length !== 3) return { code: 2, output: USAGE };
  const questions = parseQuestions(readFileSync(file, "utf8"));
  const session = await open(path.resolve(folder));
  try {
    const rows = await compare(questions, session.search);
    return { code: rows.every((row) => row.missing.length === 0) ? 0 : 1, output: report(rows) };
  } finally {
    await session.close();
  }
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { code, output } = await run(process.argv.slice(2));
    (code === 0 ? process.stdout : process.stderr).write(output);
    process.exit(code);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(2);
  }
}
