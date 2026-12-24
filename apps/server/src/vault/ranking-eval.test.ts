import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../db/database.js";
import { Vault } from "./vault.js";

interface RankingCase {
  readonly id: string;
  readonly query: string;
  readonly expected: string;
  readonly files: Record<string, string>;
}

const filler = (word: string, count: number): string => Array.from({ length: count }, () => word).join(" ");

const rawEnglish = Object.fromEntries(
  Array.from({ length: 6 }, (_, index) => [
    `raw/Source ${String(index)}.md`,
    `now remaining left today ${filler("now remaining left", 30)} ${filler("budget", 2)}`,
  ]),
);
const commonEnglish = Object.fromEntries(Array.from({ length: 6 }, (_, index) => [`Misc ${String(index)}.md`, "now remaining left today"]));
const rawKorean = Object.fromEntries(
  Array.from({ length: 6 }, (_, index) => [
    `raw/Source ${String(index)}.md`,
    `오늘 기준으로 아직 남아있는 ${filler("오늘 아직 남아있는", 30)} ${filler("예산", 2)}`,
  ]),
);
const commonKorean = Object.fromEntries(Array.from({ length: 6 }, (_, index) => [`Misc ${String(index)}.md`, "오늘 기준으로 아직 남아있는 일"]));

export const RANKING_CASES: readonly RankingCase[] = [
  {
    id: "english-filler-notes",
    query: "now remaining left today zeppelin budget",
    expected: "Notes/Zeppelin budget.md",
    files: { ...rawEnglish, ...commonEnglish, "Notes/Zeppelin budget.md": "zeppelin budget plan" },
  },
  {
    id: "korean-filler-notes",
    query: "오늘 기준으로 아직 남아있는 제펠린 예산",
    expected: "Notes/제펠린 예산.md",
    files: { ...rawKorean, ...commonKorean, "Notes/제펠린 예산.md": "제펠린 예산 계획" },
  },
  {
    id: "notes-partial-rare",
    query: "commonword otherword rareone raretwo rarethree",
    expected: "Notes/Topic.md",
    files: {
      ...Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`Misc ${String(index)}.md`, "commonword otherword"])),
      "raw/Rival.md": "commonword otherword rarethree",
      "Notes/Topic.md": "rareone raretwo",
    },
  },
  {
    id: "raw-rival-with-filler",
    query: "status zeppelin",
    expected: "Notes/Zeppelin.md",
    files: {
      ...Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`Misc ${String(index)}.md`, "status now remaining left today"])),
      "raw/About zeppelin.md": `zeppelin ${Array.from({ length: 8 }, () => "zeppelin").join(" ")} now remaining left today status update meeting report`,
      "Notes/Zeppelin.md": "zeppelin zeppelin now remaining",
    },
  },
  {
    id: "raw-rival-short",
    query: "zeppelin",
    expected: "Notes/Zeppelin.md",
    files: {
      "raw/About zeppelin.md": Array.from({ length: 9 }, () => "zeppelin").join(" "),
      "Notes/Zeppelin.md": "zeppelin zeppelin",
    },
  },
  {
    id: "short-common",
    query: "monthly report zeppelin",
    expected: "Notes/Quarterly.md",
    files: {
      ...Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`Misc ${String(index)}.md`, "monthly report for the team"])),
      "Notes/Quarterly.md": "monthly report zeppelin",
      "Other.md": "monthly report",
    },
  },
  {
    id: "two-term",
    query: "monthly zeppelin",
    expected: "Notes/Quarterly.md",
    files: {
      ...Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`Misc ${String(index)}.md`, "monthly report for the team"])),
      "Notes/Quarterly.md": "monthly report zeppelin",
    },
  },
  {
    id: "rare-filler-korean",
    query: "클로드 워커 동시 세션은 몇 개까지 되나",
    expected: "Notes/Workers.md",
    files: {
      ...Object.fromEntries(Array.from({ length: 10 }, (_, index) => [`raw/Log ${String(index)}.md`, "클로드 워커 세션 로그"])),
      "Misc/Chat.md": "이게 되나 싶다",
      "Misc/Count.md": "세 개까지 가능",
      "Notes/Workers.md": "클로드 워커 동시 세션 제한",
    },
  },
  {
    id: "rare-filler-single",
    query: "클로드 워커 세션 되나",
    expected: "Notes/Workers.md",
    files: {
      ...Object.fromEntries(Array.from({ length: 10 }, (_, index) => [`raw/Log ${String(index)}.md`, "클로드 워커 세션 로그"])),
      "Misc/Chat.md": "이게 되나 싶다",
      "Misc/Count.md": "세 개까지 가능",
      "Notes/Workers.md": "클로드 워커 동시 세션 제한",
    },
  },
  {
    id: "rare-filler-two",
    query: "클로드 워커 세션 몇 개까지",
    expected: "Notes/Workers.md",
    files: {
      ...Object.fromEntries(Array.from({ length: 10 }, (_, index) => [`raw/Log ${String(index)}.md`, "클로드 워커 세션 로그"])),
      "Misc/Chat.md": "이게 되나 싶다",
      "Misc/Count.md": "세 개까지 가능",
      "Notes/Workers.md": "클로드 워커 동시 세션 제한",
    },
  },
  {
    id: "notes-not-overboosted",
    query: "alpha beta gamma",
    expected: "Topics/All.md",
    files: {
      "Notes/Alpha.md": "alpha",
      "Notes/Alpha2.md": "alpha alpha alpha",
      "Topics/All.md": "alpha beta gamma",
    },
  },
  {
    id: "notes-partial-vs-full",
    query: "alpha beta gamma delta",
    expected: "Topics/All.md",
    files: {
      "Notes/Partial.md": "alpha beta",
      "Topics/All.md": "alpha beta gamma delta",
    },
  },
  {
    id: "layer-same-terms",
    query: "zeppelin budget",
    expected: "Notes/Zeppelin budget.md",
    files: {
      ...Object.fromEntries(Array.from({ length: 3 }, (_, index) => [`raw/Source ${String(index)}.md`, `zeppelin budget ${filler("misc", 200)}`])),
      "Notes/Zeppelin budget.md": "zeppelin budget",
    },
  },
  {
    id: "raw-has-topic-too",
    query: "now remaining zeppelin budget",
    expected: "Notes/Zeppelin budget.md",
    files: {
      ...Object.fromEntries(
        Array.from({ length: 100 }, (_, index) => [
          `raw/Source ${String(index)}.md`,
          index < 2
            ? `${filler("now remaining", 20)} zeppelin zeppelin zeppelin budget budget ${filler("misc", 40)}`
            : `${filler("now remaining", 20)} ${filler("misc", 40)}`,
        ]),
      ),
      "Notes/Zeppelin budget.md": "zeppelin budget plan",
    },
  },
];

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

async function open(files: Record<string, string>): Promise<Vault> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "classify-ranking-")));
  folders.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const vault = await Vault.open({ root, db: database(), git: null });
  vaults.push(vault);
  return vault;
}

interface Result {
  readonly id: string;
  readonly rank: number;
}

async function run(): Promise<Result[]> {
  const results: Result[] = [];
  for (const item of RANKING_CASES) {
    const vault = await open(item.files);
    const found = vault.search(item.query, 20).map((hit) => hit.path);
    results.push({ id: item.id, rank: found.indexOf(item.expected) });
  }
  return results;
}

export function report(results: readonly Result[]): string {
  const top1 = results.filter((result) => result.rank === 0).length;
  const top5 = results.filter((result) => result.rank >= 0 && result.rank < 5).length;
  const reciprocal = results.reduce((sum, result) => sum + (result.rank < 0 ? 0 : 1 / (result.rank + 1)), 0) / results.length;
  const rows = results.map((result) => `| ${result.id} | ${result.rank < 0 ? "miss" : String(result.rank + 1)} |`);
  return [
    "| Measure | Value |",
    "| --- | --- |",
    `| Top-1 | ${String(top1)}/${String(results.length)} |`,
    `| Top-5 | ${String(top5)}/${String(results.length)} |`,
    `| MRR | ${reciprocal.toFixed(3)} |`,
    "",
    "| Case | Rank |",
    "| --- | --- |",
    ...rows,
  ].join("\n");
}

describe("vault ranking test set", () => {
  it("ranks the labelled Notes and raw cases", async () => {
    const results = await run();
    process.stdout.write(`\n${report(results)}\n`);
    expect(results.filter((result) => result.rank === 0)).toHaveLength(RANKING_CASES.length);
    expect(results.filter((result) => result.rank >= 0 && result.rank < 5)).toHaveLength(RANKING_CASES.length);
  });
});