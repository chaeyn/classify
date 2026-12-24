#!/usr/bin/env node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(here, "..", "dist");
const { migrate, openDatabase } = await import(pathToFileURL(path.join(dist, "db/database.js")).href);
const { Vault } = await import(pathToFileURL(path.join(dist, "vault/vault.js")).href);

const NOTES = 3000;
const QUERIES = 50;
const BUDGET_MS = 100;

const ENGLISH = "server release plan budget meeting garden recipe travel invoice backup deploy review migration schedule design customer report lighthouse marigold zeppelin".split(" ");
const KOREAN = "서버 보안 점검 일정 회의 예산 정원 여행 영수증 백업 배포 검토 이전 고객 보고서 데이터베이스 디자인 계획 요리 등대".split(" ");
const PARTICLES = ["", "을", "를", "은", "는", "에서", "으로"];

let seed = 7;
function random() {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
}

function pick(list) {
  return list[Math.floor(random() ** 2 * list.length)];
}

function sentence(words) {
  return Array.from({ length: words }, () => (random() < 0.5 ? pick(ENGLISH) : `${pick(KOREAN)}${pick(PARTICLES)}`)).join(" ");
}

const root = mkdtempSync(path.join(tmpdir(), "classify-bench-vault-"));
try {
  for (let index = 0; index < NOTES; index += 1) {
    const folder = path.join(root, `Folder ${String(index % 30)}`);
    mkdirSync(folder, { recursive: true });
    const tags = random() < 0.3 ? `\n#${pick(ENGLISH)}` : "";
    writeFileSync(path.join(folder, `${pick(ENGLISH)} ${String(index)}.md`), `${Array.from({ length: 6 }, () => sentence(30)).join("\n\n")}${tags}\n`);
  }
  const db = openDatabase(path.join(root, ".maru.sqlite"));
  migrate(db);
  const started = performance.now();
  const vault = await Vault.open({ root, db, git: null });
  const opened = performance.now() - started;
  const timings = [];
  for (let index = 0; index < QUERIES; index += 1) {
    const query = index % 2 === 0 ? `${pick(ENGLISH)} ${pick(ENGLISH)}` : `${pick(KOREAN)}${pick(PARTICLES)} ${pick(KOREAN)}`;
    const before = performance.now();
    vault.search(query, 20);
    timings.push(performance.now() - before);
  }
  await vault.close();
  db.close();
  timings.sort((left, right) => left - right);
  const median = timings[Math.floor(timings.length / 2)];
  console.log(`notes ${String(NOTES)}, open ${opened.toFixed(0)} ms, median search ${median.toFixed(2)} ms, slowest ${timings.at(-1).toFixed(2)} ms`);
  if (median > BUDGET_MS) {
    console.error(`median search is over ${String(BUDGET_MS)} ms`);
    process.exitCode = 1;
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
