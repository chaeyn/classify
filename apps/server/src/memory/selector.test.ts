import { afterEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import {
  getMemoryRecord,
  insertMemoryRecord,
  isValidMemorySubject,
  listMemoryRecords,
  MEMORY_DETAIL_CAP,
  MEMORY_SUMMARY_CAP,
  MEMORY_TAGS_CAP,
  newMemoryRecordId,
  reindexMemoryRecords,
  syncMemoryRecordFts,
  type MemoryScopeEntry,
} from "./records.js";
import {
  RECALL_BUDGET_CHARS,
  RECALL_MAX_RECORDS,
  RECALL_NOTE_HEADER,
  recallUsageBucket,
  renderRecallNote,
  selectMemoryRecall,
} from "./selector.js";
import { buildFtsField, stemEnglish, stripKoreanSuffix, tokenizeQuery } from "./tokenize.js";

const NOW = "2026-12-25T12:00:00.000Z";
const SCOPE_BOT: MemoryScopeEntry = { kind: "bot", ref: "scout" };
const SCOPE_GLOBAL: MemoryScopeEntry = { kind: "global", ref: "default" };
const SCOPE_PROJECT: MemoryScopeEntry = { kind: "project", ref: "repo:0123456789abcdef0123456789abcdef" };

const KO_DEPLOY = "\uBC30\uD3EC";
const KO_DEPLOY_PLEASE = "\uBC30\uD3EC\uD574\uC918";
const KO_FILLER_DEPLOY = "\uC544 \uADF8\uB0E5 \uC9C0\uAE08 \uBC30\uD3EC\uD574\uC918";
const KO_PR_REQUEST = "\uD639\uC2DC PR \uC62C\uB824\uC918";
const KO_PR_PARTICLE = "PR\uC744 \uD655\uC778\uD574\uC918";
const KO_STAGING = "\uC2A4\uD14C\uC774\uC9D5";
const KO_BRANCH = "\uBE0C\uB79C\uCE58";
const KO_WHEN = "\uC5B8\uC81C?";
const KO_RECENT_DECISION = "\uCD5C\uADFC \uACB0\uC815 \uC54C\uB824\uC918";
const KO_LUNCH_QUERY = "\uC624\uB298 \uC810\uC2EC \uBA54\uB274 \uCD94\uCC9C\uD574\uC918";
const KO_DECISION = "\uACB0\uC815";

const dbs: ReturnType<typeof openDatabase>[] = [];

function openTestDb() {
  const db = openDatabase(tempDatabaseFile());
  migrate(db);
  dbs.push(db);
  return db;
}

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  removeTempDirs();
});

describe("structured memory tokenization", () => {
  it("applies light English stemming and preserves uppercase 2+ letter acronyms", () => {
    expect(stemEnglish("deployments")).toBe("deploy");
    expect(stemEnglish("deployed")).toBe("deploy");
    expect(stemEnglish("deploying")).toBe("deploy");
    expect(stemEnglish("quietly")).toBe("quiet");
    expect(stemEnglish("rotations")).toBe("rotat");
    expect(stemEnglish("policies")).toBe("policy");
    expect(stemEnglish("status")).toBe("status");

    const prQuery = tokenizeQuery("Please open a PR and check CI on the DB API");
    expect(prQuery.words).toEqual(["pr", "ci", "db", "api"]);
    expect(prQuery.terms.every((item) => item.isAcronym)).toBe(true);
  });

  it("strips Korean fillers, discourse particles, and request verb endings with fallback", () => {
    expect(stripKoreanSuffix(KO_DEPLOY_PLEASE)).toBe(KO_DEPLOY);
    expect(tokenizeQuery(KO_FILLER_DEPLOY).words).toEqual([KO_DEPLOY]);
    expect(tokenizeQuery(KO_PR_REQUEST).words).toEqual(["pr"]);
    expect(tokenizeQuery(KO_PR_REQUEST).terms[0]?.isAcronym).toBe(true);
    expect(tokenizeQuery(KO_PR_PARTICLE).words).toEqual(["pr"]);

    const enFallback = tokenizeQuery("when?");
    expect(enFallback.fallbackUsed).toBe(true);
    expect(enFallback.words).toEqual(["when"]);

    const koFallback = tokenizeQuery(KO_WHEN);
    expect(koFallback.fallbackUsed).toBe(true);
    expect(koFallback.words).toEqual(["\uC5B8\uC81C"]);

    expect(tokenizeQuery(KO_RECENT_DECISION).isTemporal).toBe(true);
    expect(tokenizeQuery("What was our latest worker decision?").isTemporal).toBe(true);
  });

  it("builds normalized FTS fields with CJK bigrams and stemmed ASCII", () => {
    const field = buildFtsField(`Deployments to ${KO_STAGING} ${KO_BRANCH}`);
    expect(field).toContain("deploy");
    expect(field).toContain("\uC2A4\uD14C");
    expect(field).toContain("\uD14C\uC774");
  });
});

describe("memory records store and FTS5 reindex", () => {
  it("inserts, fetches, lists, and rebuilds disposable memory_records_fts", () => {
    const db = openTestDb();
    expect(newMemoryRecordId()).toMatch(/^mem_[0-9a-f]{16}$/);
    expect(isValidMemorySubject("worker-model")).toBe(true);
    expect(isValidMemorySubject("Bad_Subject")).toBe(false);
    expect(MEMORY_SUMMARY_CAP).toBe(300);
    expect(MEMORY_DETAIL_CAP).toBe(4000);
    expect(MEMORY_TAGS_CAP).toBe(8);

    const record = insertMemoryRecord(db, {
      scopeKind: "project",
      scopeRef: SCOPE_PROJECT.ref,
      botId: "scout",
      kind: "decision",
      subject: "worker-model",
      summary: `Deployments to ${KO_STAGING} use deepseek eco.`,
      tags: ["deploy", KO_STAGING, "deploy"],
      pinned: true,
      createdAt: NOW,
    });

    expect(getMemoryRecord(db, record.id)).toEqual(record);
    expect(record.tags).toEqual(["deploy", KO_STAGING]);
    expect(listMemoryRecords(db, { scopeKind: "project", status: "active" })).toEqual([record]);

    const initialHits = db
      .prepare("SELECT record_id FROM memory_records_fts WHERE memory_records_fts MATCH 'deploy'")
      .all();
    expect(initialHits).toEqual([{ record_id: record.id }]);

    db.exec("DELETE FROM memory_records_fts;");
    expect(
      db.prepare("SELECT record_id FROM memory_records_fts WHERE memory_records_fts MATCH 'deploy'").all(),
    ).toEqual([]);

    expect(reindexMemoryRecords(db)).toBe(1);
    expect(
      db.prepare("SELECT record_id FROM memory_records_fts WHERE memory_records_fts MATCH 'deploy'").all(),
    ).toEqual([{ record_id: record.id }]);

    db.prepare("UPDATE memory_records SET summary = ? WHERE id = ?").run("Canary rollout uses heron-box.", record.id);
    const updated = getMemoryRecord(db, record.id);
    expect(updated).not.toBeNull();
    if (updated !== null) syncMemoryRecordFts(db, updated);
    expect(
      db.prepare("SELECT record_id FROM memory_records_fts WHERE memory_records_fts MATCH 'canary'").all(),
    ).toEqual([{ record_id: record.id }]);
  });
});

describe("selectMemoryRecall", () => {
  it("fails closed on allowlist and counts exclusions by reason", () => {
    const db = openTestDb();
    const active = insertMemoryRecord(db, {
      scopeKind: "bot",
      scopeRef: "scout",
      kind: "fact",
      summary: "Staging deploy uses blue-green rollout.",
      createdAt: "2026-12-20T00:00:00.000Z",
    });
    insertMemoryRecord(db, {
      scopeKind: "bot",
      scopeRef: "other-bot",
      kind: "fact",
      summary: "Staging deploy secret from another bot.",
      createdAt: "2026-12-20T00:00:00.000Z",
    });
    insertMemoryRecord(db, {
      scopeKind: "bot",
      scopeRef: "scout",
      kind: "episode",
      summary: "Staging deploy freeze ended last month.",
      expiresAt: "2026-12-01T00:00:00.000Z",
      createdAt: "2026-11-20T00:00:00.000Z",
    });
    insertMemoryRecord(db, {
      scopeKind: "bot",
      scopeRef: "scout",
      kind: "fact",
      summary: "Staging deploy old rule.",
      status: "superseded",
      createdAt: "2026-11-01T00:00:00.000Z",
    });
    insertMemoryRecord(db, {
      scopeKind: "bot",
      scopeRef: "scout",
      kind: "fact",
      summary: "Staging deploy retired rule.",
      status: "retired",
      retireReason: "no_longer_true",
      createdAt: "2026-11-02T00:00:00.000Z",
    });
    insertMemoryRecord(db, {
      scopeKind: "bot",
      scopeRef: "scout",
      kind: "fact",
      summary: "Staging deploy pending review from worker.",
      status: "pending_review",
      createdAt: "2026-12-24T00:00:00.000Z",
    });

    const result = selectMemoryRecall(db, {
      query: "staging deploy",
      allowlist: [SCOPE_BOT],
      now: NOW,
    });

    expect(result.selected.map((item) => item.record.id)).toEqual([active.id]);
    expect(result.totalRecords).toBe(6);
    expect(result.eligibleCount).toBe(1);
    expect(result.exclusions).toEqual({
      scope_mismatch: 1,
      expired: 1,
      superseded: 1,
      retired: 1,
      pending_review: 1,
    });

    const denied = selectMemoryRecall(db, { query: "staging deploy", allowlist: [], now: NOW });
    expect(denied.selected).toEqual([]);
    expect(denied.rendered.text).toBe("");
    expect(denied.exclusions.scope_mismatch).toBe(6);
  });

  it("collapses by (scope, subject) and never resurfaces an older record when the newer one expires", () => {
    const db = openTestDb();
    insertMemoryRecord(db, {
      id: "mem_0000000000000001",
      scopeKind: "project",
      scopeRef: SCOPE_PROJECT.ref,
      kind: "decision",
      subject: "release-window",
      summary: "Release window is Mondays.",
      createdAt: "2026-10-01T00:00:00.000Z",
    });
    insertMemoryRecord(db, {
      id: "mem_0000000000000002",
      scopeKind: "project",
      scopeRef: SCOPE_PROJECT.ref,
      kind: "decision",
      subject: "release-window",
      summary: "Release window is temporary Friday freeze.",
      expiresAt: "2026-12-10T00:00:00.000Z",
      createdAt: "2026-12-01T00:00:00.000Z",
    });

    const expiredResult = selectMemoryRecall(db, {
      query: "release window",
      allowlist: [SCOPE_PROJECT],
      now: NOW,
    });
    expect(expiredResult.selected).toEqual([]);
    expect(expiredResult.exclusions.expired).toBe(1);
    expect(expiredResult.exclusions.superseded).toBe(1);

    const newerActive = insertMemoryRecord(db, {
      id: "mem_0000000000000003",
      scopeKind: "project",
      scopeRef: SCOPE_PROJECT.ref,
      kind: "decision",
      subject: "worker-model",
      summary: "Use legacy model for workers.",
      createdAt: "2026-10-01T00:00:00.000Z",
    });
    const latestActive = insertMemoryRecord(db, {
      id: "mem_0000000000000004",
      scopeKind: "project",
      scopeRef: SCOPE_PROJECT.ref,
      kind: "decision",
      subject: "worker-model",
      summary: "Use deepseek eco as default worker model.",
      createdAt: "2026-12-20T00:00:00.000Z",
    });
    insertMemoryRecord(db, {
      id: "mem_0000000000000005",
      scopeKind: "project",
      scopeRef: SCOPE_PROJECT.ref,
      kind: "decision",
      subject: "worker-model",
      summary: "Retired experimental model.",
      status: "retired",
      retireReason: "user_asked",
      createdAt: "2026-12-24T00:00:00.000Z",
    });

    const workerResult = selectMemoryRecall(db, {
      query: "worker model",
      allowlist: [SCOPE_PROJECT],
      now: NOW,
    });
    expect(workerResult.selected.map((item) => item.record.id)).toEqual([latestActive.id]);
    expect(workerResult.selected.map((item) => item.record.id)).not.toContain(newerActive.id);
  });

  it("handles English and Korean single-term short action prompts and rejects short non-acronym noise", () => {
    const db = openTestDb();
    const deployEn = insertMemoryRecord(db, {
      scopeKind: "project",
      scopeRef: SCOPE_PROJECT.ref,
      kind: "procedure",
      summary: "Deploy always runs smoke tests before switching traffic.",
      tags: ["release"],
      createdAt: "2026-12-20T00:00:00.000Z",
    });
    const prRule = insertMemoryRecord(db, {
      scopeKind: "project",
      scopeRef: SCOPE_PROJECT.ref,
      kind: "procedure",
      summary: "Every PR requires Conventional Commits title and zero Hangul.",
      createdAt: "2026-12-21T00:00:00.000Z",
    });
    const deployKo = insertMemoryRecord(db, {
      scopeKind: "bot",
      scopeRef: "scout",
      kind: "procedure",
      summary: `${KO_DEPLOY} ${KO_BRANCH} checklist must pass first.`,
      createdAt: "2026-12-22T00:00:00.000Z",
    });
    const catNote = insertMemoryRecord(db, {
      scopeKind: "bot",
      scopeRef: "scout",
      kind: "fact",
      summary: "The office cat sleeps near the window.",
      createdAt: "2026-12-22T00:00:00.000Z",
    });
    const catTagged = insertMemoryRecord(db, {
      scopeKind: "bot",
      scopeRef: "scout",
      kind: "fact",
      summary: "Feed the feline twice daily.",
      tags: ["cat"],
      createdAt: "2026-12-22T00:00:00.000Z",
    });

    const allowlist = [SCOPE_BOT, SCOPE_PROJECT];

    expect(selectMemoryRecall(db, { query: "deploy", allowlist, now: NOW }).selected.map((s) => s.record.id)).toEqual([
      deployEn.id,
    ]);
    expect(
      selectMemoryRecall(db, { query: "Please open a PR", allowlist, now: NOW }).selected.map((s) => s.record.id),
    ).toEqual([prRule.id]);
    expect(
      selectMemoryRecall(db, { query: KO_PR_REQUEST, allowlist, now: NOW }).selected.map((s) => s.record.id),
    ).toEqual([prRule.id]);
    expect(
      selectMemoryRecall(db, { query: KO_FILLER_DEPLOY, allowlist, now: NOW }).selected.map((s) => s.record.id),
    ).toEqual([deployKo.id]);

    const catResult = selectMemoryRecall(db, { query: "cat", allowlist, now: NOW });
    expect(catResult.selected.map((s) => s.record.id)).toEqual([catTagged.id]);
    expect(catResult.selected.map((s) => s.record.id)).not.toContain(catNote.id);

    expect(selectMemoryRecall(db, { query: KO_LUNCH_QUERY, allowlist, now: NOW }).selected).toEqual([]);
  });

  it("ranks coverage-first with 2x tag/subject weight, drops IDF filler traps, and supports temporal queries", () => {
    const db = openTestDb();
    for (let index = 0; index < 8; index += 1) {
      insertMemoryRecord(db, {
        scopeKind: "bot",
        scopeRef: "scout",
        kind: "fact",
        summary: `Routine note ${String(index)} about staging server maintenance.`,
        createdAt: `2026-11-0${String(index + 1)}T00:00:00.000Z`,
      });
    }

    const fillerTrap = insertMemoryRecord(db, {
      scopeKind: "bot",
      scopeRef: "scout",
      kind: "fact",
      summary: "Quirky umbrella story with zero relation to infrastructure.",
      createdAt: "2026-12-24T00:00:00.000Z",
    });
    const taggedStaging = insertMemoryRecord(db, {
      scopeKind: "project",
      scopeRef: SCOPE_PROJECT.ref,
      kind: "decision",
      subject: "staging-deploy",
      summary: "Staging server hostname is heron-box.",
      tags: ["staging", "deploy"],
      createdAt: "2026-12-10T00:00:00.000Z",
    });
    const summaryOnlyStaging = insertMemoryRecord(db, {
      scopeKind: "project",
      scopeRef: SCOPE_PROJECT.ref,
      kind: "fact",
      summary: "Staging deploy checklist lives in docs.",
      createdAt: "2026-12-15T00:00:00.000Z",
    });

    const allowlist = [SCOPE_BOT, SCOPE_PROJECT];
    const ranked = selectMemoryRecall(db, {
      query: "Please quickly check staging deploy umbrella",
      allowlist,
      now: NOW,
    });
    expect(ranked.selected[0]?.record.id).toBe(taggedStaging.id);
    expect(ranked.selected[1]?.record.id).toBe(summaryOnlyStaging.id);
    expect(ranked.selected.map((s) => s.record.id)).not.toContain(fillerTrap.id);

    const olderDecision = insertMemoryRecord(db, {
      scopeKind: "global",
      scopeRef: "default",
      kind: "decision",
      subject: "policy-old",
      summary: `${KO_DECISION} about worker retry backoff is fixed at 3 attempts.`,
      tags: [KO_DECISION],
      createdAt: "2026-08-01T00:00:00.000Z",
    });
    const newerDecision = insertMemoryRecord(db, {
      scopeKind: "global",
      scopeRef: "default",
      kind: "decision",
      summary: `${KO_DECISION} about worker retry backoff switched to exponential.`,
      createdAt: "2026-12-24T00:00:00.000Z",
    });

    const temporal = selectMemoryRecall(db, {
      query: KO_RECENT_DECISION,
      allowlist: [SCOPE_GLOBAL],
      now: NOW,
    });
    expect(temporal.isTemporal).toBe(true);
    expect(temporal.selected[0]?.record.id).toBe(newerDecision.id);
    expect(temporal.selected[1]?.record.id).toBe(olderDecision.id);
  });

  it("computes saturating recall-usage buckets with 30/180-day decay and uses them as tie-breakers", () => {
    const nowMs = Date.parse(NOW);
    expect(recallUsageBucket(0, null, nowMs)).toBe(0);
    expect(recallUsageBucket(2, "2026-12-20T00:00:00.000Z", nowMs)).toBe(1);
    expect(recallUsageBucket(5, "2026-12-20T00:00:00.000Z", nowMs)).toBe(2);
    expect(recallUsageBucket(15, "2026-12-20T00:00:00.000Z", nowMs)).toBe(3);
    expect(recallUsageBucket(15, "2026-11-01T00:00:00.000Z", nowMs)).toBe(2);
    expect(recallUsageBucket(15, "2026-05-01T00:00:00.000Z", nowMs)).toBe(1);
    expect(recallUsageBucket(2, "2026-11-01T00:00:00.000Z", nowMs)).toBe(0);

    const db = openTestDb();
    const cold = insertMemoryRecord(db, {
      id: "mem_aaaaaaaaaaaaaaaa",
      scopeKind: "bot",
      scopeRef: "scout",
      kind: "fact",
      summary: "Backup archive runs nightly at 03:00 UTC.",
      recallCount: 0,
      createdAt: "2026-12-20T00:00:00.000Z",
    });
    const warm = insertMemoryRecord(db, {
      id: "mem_bbbbbbbbbbbbbbbb",
      scopeKind: "bot",
      scopeRef: "scout",
      kind: "fact",
      summary: "Backup archive runs nightly at 04:00 UTC.",
      recallCount: 8,
      lastRecalledAt: "2026-12-24T00:00:00.000Z",
      createdAt: "2026-12-20T00:00:00.000Z",
    });

    const result = selectMemoryRecall(db, {
      query: "backup archive nightly",
      allowlist: [SCOPE_BOT],
      now: NOW,
    });
    expect(result.selected.map((s) => s.record.id)).toEqual([warm.id, cold.id]);
  });

  it("renders prefix-ordered recall notes within 5 records and 900 chars with [detail] marker", () => {
    const db = openTestDb();
    const first = insertMemoryRecord(db, {
      id: "mem_a1b2c3d4e5f60001",
      scopeKind: "project",
      scopeRef: SCOPE_PROJECT.ref,
      kind: "decision",
      subject: "worker-model",
      summary: "Default worker model is deepseek eco.",
      detail: "Full rationale and benchmark notes stored in drawer.",
      createdAt: "2026-12-21T00:00:00.000Z",
    });
    const huge = insertMemoryRecord(db, {
      id: "mem_a1b2c3d4e5f60002",
      scopeKind: "bot",
      scopeRef: "scout",
      kind: "fact",
      summary: "x".repeat(280),
      createdAt: "2026-12-21T00:00:00.000Z",
    });
    const tiny = insertMemoryRecord(db, {
      id: "mem_a1b2c3d4e5f60003",
      scopeKind: "bot",
      scopeRef: "scout",
      kind: "fact",
      summary: "Tiny note.",
      createdAt: "2026-12-21T00:00:00.000Z",
    });

    const rendered = renderRecallNote([first, huge, tiny], { maxChars: 240 });
    expect(rendered.renderedIds).toEqual([first.id]);
    expect(rendered.text).toBe(
      `${RECALL_NOTE_HEADER}\n- [mem_a1b2c3d4e5f60001] (project, decision, 2026-12-21, subject:worker-model) Default worker model is deepseek eco. [detail]`,
    );

    const seven = Array.from({ length: 7 }, (_, index) =>
      insertMemoryRecord(db, {
        id: `mem_000000000000001${String(index)}`,
        scopeKind: "bot",
        scopeRef: "scout",
        kind: "fact",
        summary: `Short rule ${String(index)}.`,
        createdAt: "2026-12-21T00:00:00.000Z",
      }),
    );
    const capped = renderRecallNote(seven);
    expect(capped.renderedIds.length).toBe(RECALL_MAX_RECORDS);
    expect(capped.text.length).toBeLessThanOrEqual(RECALL_BUDGET_CHARS);
  });
});
