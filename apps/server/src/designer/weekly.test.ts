import { mkdirSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import type { DesignCard, Schedule } from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { createBot } from "../bots/bots.js";
import { readSoulSnapshot, writeDesignedSoul } from "../bots/soul.js";
import { migrate, openDatabase } from "../db/database.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { text } from "../db/rows.js";
import type { Services } from "../protocol/dispatch.js";
import { createRoutine, readRoutine } from "../routines/routines.js";
import { applyDesigner, dismissDesigner } from "./apply.js";
import { ensureDesigner } from "./state.js";
import {
  designerWeeklyJob,
  readWeeklyState,
  runWeeklyCheck,
  setWeekly,
} from "./weekly.js";

const NOW = "2026-01-08T03:04:05.000Z";
const SCHEDULE: Schedule = {
  kind: "weekly",
  days: [1],
  times: [{ hour: 9, minute: 0 }],
  tz: "UTC",
};

afterEach(() => {
  removeTempHomes();
});

describe("designer weekly", () => {
  it("is off by default and posts nothing", async () => {
    const { dataDir } = home();
    const db = openDatabase(joinData(dataDir));
    migrate(db);
    try {
      const services = host(db, dataDir);
      await ensureDesigner(services);
      expect(readWeeklyState(services, new Date(NOW))).toEqual({
        enabled: false,
        lastRunAt: null,
        nextRunAt: null,
      });
      expect(designerWeeklyJob(services).next()).toBeNull();
      const result = runWeeklyCheck(services, { now: new Date(NOW) });
      expect(result).toMatchObject({ status: "quiet", skipped: true });
      expect(designMessages(db)).toHaveLength(0);
      expect(runRows(db)).toHaveLength(0);
    } finally {
      db.close();
    }
  });

  it("posts nothing on a week with no finding", async () => {
    const { dataDir } = home();
    const db = openDatabase(joinData(dataDir));
    migrate(db);
    try {
      const services = host(db, dataDir);
      await ensureDesigner(services);
      setWeekly(services, { kind: "local" }, { enabled: true, key: "weekly-on" });
      const result = runWeeklyCheck(services, { force: true, now: new Date(NOW) });
      expect(result.status).toBe("quiet");
      expect(designMessages(db)).toHaveLength(0);
      expect(runRows(db).map((row) => row.status)).toEqual(["quiet"]);
      const state = readWeeklyState(services, new Date(NOW));
      expect(state.enabled).toBe(true);
      expect(state.lastRunAt).toBe(NOW);
      expect(state.nextRunAt).not.toBeNull();
    } finally {
      db.close();
    }
  });

  it("posts one card for two findings and nothing on a second run that week", async () => {
    const { dataDir } = home();
    const db = openDatabase(joinData(dataDir));
    migrate(db);
    try {
      const services = host(db, dataDir);
      await ensureDesigner(services);
      createBot(db, { id: "target", name: "Target" }, NOW);
      seedHandoff(db, "source", "target", "deploys", "undone", NOW);
      seedHandoff(db, "source", "target", "deploys", "undone", NOW);
      createRoutine(
        db,
        { kind: "local" },
        {
          id: "routine-1",
          bot: "target",
          name: "Quiet routine",
          prompt: "Check",
          schedule: SCHEDULE,
          enabled: true,
        },
        new Date(NOW),
      );
      seedRoutineRun(db, "routine-1", "quiet", NOW);
      seedRoutineRun(db, "routine-1", "quiet", NOW);
      seedRoutineRun(db, "routine-1", "quiet", NOW);
      setWeekly(services, { kind: "local" }, { enabled: true, key: "weekly-on" });
      const first = runWeeklyCheck(services, { force: true, now: new Date(NOW) });
      expect(first.status).toBe("card");
      const card = latestDesign(db);
      expect(card.design.proposals.map((proposal) => proposal.kind)).toEqual([
        "finding",
        "finding",
      ]);
      expect(card.design.proposals.map((proposal) => proposal.id)).toEqual([
        expect.stringContaining("finding-scope-target"),
        "finding-routine-routine-1",
      ]);
      expect(card.text).toContain("Bot: Target");
      expect(card.text).not.toContain("No routine");
      expect(runRows(db).map((row) => [row.status, row.finding_kind])).toEqual([
        ["card", "scope"],
      ]);
      const second = runWeeklyCheck(services, { now: new Date(NOW) });
      expect(second).toMatchObject({ status: "quiet", skipped: true });
      expect(designMessages(db)).toHaveLength(1);
      expect(runRows(db)).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  it("names the owning bot in a quiet routine finding's text", async () => {
    const { dataDir } = home();
    const db = openDatabase(joinData(dataDir));
    migrate(db);
    try {
      const services = host(db, dataDir);
      await ensureDesigner(services);
      createBot(db, { id: "jarvis", name: "Jarvis" }, NOW);
      createRoutine(
        db,
        { kind: "local" },
        {
          id: "routine-1",
          bot: "jarvis",
          name: "Daily check",
          prompt: "Check",
          schedule: SCHEDULE,
          enabled: true,
        },
        new Date(NOW),
      );
      seedRoutineRun(db, "routine-1", "quiet", NOW);
      seedRoutineRun(db, "routine-1", "quiet", NOW);
      seedRoutineRun(db, "routine-1", "quiet", NOW);
      setWeekly(services, { kind: "local" }, { enabled: true, key: "weekly-on" });
      const result = runWeeklyCheck(services, { force: true, now: new Date(NOW) });
      expect(result.status).toBe("card");
      const card = latestDesign(db);
      expect(card.design.proposals[0]).toMatchObject({
        kind: "finding",
        existingBotId: "jarvis",
        routine: null,
      });
      expect(card.text).toContain("Bot: Jarvis");
      expect(card.text).not.toContain("No routine");
    } finally {
      db.close();
    }
  });

  it("does not propose a dismissed finding again within four weeks", async () => {
    const { dataDir } = home();
    const db = openDatabase(joinData(dataDir));
    migrate(db);
    try {
      const services = host(db, dataDir);
      await ensureDesigner(services);
      createBot(db, { id: "target", name: "Target" }, NOW);
      seedHandoff(db, "source", "target", "deploys", "undone", NOW);
      seedHandoff(db, "source", "target", "deploys", "undone", NOW);
      setWeekly(services, { kind: "local" }, { enabled: true, key: "weekly-on" });
      runWeeklyCheck(services, { force: true, now: new Date(NOW) });
      const card = latestDesign(db);
      const proposal = card.design.proposals[0];
      expect(proposal).toBeDefined();
      dismissDesigner(services, { kind: "local" }, {
        message: card.id,
        proposal: proposal?.id ?? "",
        key: "dismiss-1",
      });
      const later = new Date(Date.parse(NOW) + 24 * 3_600_000);
      const result = runWeeklyCheck(services, { force: true, now: later });
      expect(result.status).toBe("quiet");
      expect(designMessages(db)).toHaveLength(1);
      const after = new Date(Date.parse(NOW) + 29 * 24 * 3_600_000);
      seedHandoff(db, "source", "target", "deploys", "undone", after.toISOString());
      seedHandoff(db, "source", "target", "deploys", "undone", after.toISOString());
      const again = runWeeklyCheck(services, { force: true, now: after });
      expect(again.status).toBe("card");
      expect(designMessages(db)).toHaveLength(2);
    } finally {
      db.close();
    }
  });

  it("applies a scope finding to the receiving bot", async () => {
    const { dataDir } = home();
    const db = openDatabase(joinData(dataDir));
    migrate(db);
    try {
      const services = host(db, dataDir);
      await ensureDesigner(services);
      createBot(db, { id: "target", name: "Target" }, NOW);
      seedHandoff(db, "source", "target", "deploys", "undone", NOW);
      seedHandoff(db, "source", "target", "deploys", "undone", NOW);
      setWeekly(services, { kind: "local" }, { enabled: true, key: "weekly-on" });
      runWeeklyCheck(services, { force: true, now: new Date(NOW) });
      const card = latestDesign(db);
      const proposal = card.design.proposals[0];
      expect(proposal).toBeDefined();
      const applied = await applyDesigner(services, { kind: "local" }, {
        message: card.id,
        proposal: proposal?.id ?? "",
        key: "apply-scope",
      });
      expect(applied.design.proposals[0]?.state).toBe("applied");
      expect(readSoulSnapshot(dataDir, "target")["out-of-scope"]).toContain("deploys");
    } finally {
      db.close();
    }
  });

  it("turns off a quiet routine when its finding is applied", async () => {
    const { dataDir } = home();
    const db = openDatabase(joinData(dataDir));
    migrate(db);
    try {
      const services = host(db, dataDir);
      await ensureDesigner(services);
      createBot(db, { id: "target", name: "Target" }, NOW);
      createRoutine(
        db,
        { kind: "local" },
        {
          id: "routine-1",
          bot: "target",
          name: "Quiet routine",
          prompt: "Check",
          schedule: SCHEDULE,
          enabled: true,
        },
        new Date(NOW),
      );
      seedRoutineRun(db, "routine-1", "quiet", NOW);
      seedRoutineRun(db, "routine-1", "quiet", NOW);
      seedRoutineRun(db, "routine-1", "quiet", NOW);
      setWeekly(services, { kind: "local" }, { enabled: true, key: "weekly-on" });
      runWeeklyCheck(services, { force: true, now: new Date(NOW) });
      const card = latestDesign(db);
      await applyDesigner(services, { kind: "local" }, {
        message: card.id,
        proposal: card.design.proposals[0]?.id ?? "",
        key: "apply-routine",
      });
      expect(readRoutine(db, "routine-1")?.enabled).toBe(false);
    } finally {
      db.close();
    }
  });

  it("moves the smaller bot's projects when a merge finding is applied", async () => {
    const { dataDir } = home();
    const db = openDatabase(joinData(dataDir));
    migrate(db);
    try {
      const services = host(db, dataDir);
      await ensureDesigner(services);
      createBot(db, { id: "alpha", name: "Alpha" }, NOW);
      createBot(db, { id: "beta", name: "Beta" }, NOW);
      for (const id of ["alpha", "beta"]) {
        await writeDesignedSoul(services, {
          botId: id,
          key: `soul-${id}`,
          sections: [{ section: "in-scope", text: "planning code review deploys" }],
        });
      }
      seedHandoff(db, "alpha", "beta", "deploys", "handed", NOW);
      seedHandoff(db, "beta", "alpha", "deploys", "handed", NOW);
      seedAttachment(db, "claude-code:one", "alpha");
      seedAttachment(db, "claude-code:two", "beta");
      seedAttachment(db, "claude-code:three", "beta");
      setWeekly(services, { kind: "local" }, { enabled: true, key: "weekly-on" });
      runWeeklyCheck(services, { force: true, now: new Date(NOW) });
      const card = latestDesign(db);
      const proposal = card.design.proposals[0];
      expect(proposal?.id).toBe("finding-merge-alpha");
      await applyDesigner(services, { kind: "local" }, {
        message: card.id,
        proposal: proposal?.id ?? "",
        key: "apply-merge",
      });
      expect(
        db
          .prepare("SELECT bot_id FROM designer_attachments WHERE project_key = 'claude-code:one'")
          .get(),
      ).toMatchObject({ bot_id: "beta" });
    } finally {
      db.close();
    }
  });
});

function seedHandoff(
  db: DatabaseSync,
  botId: string,
  target: string,
  topic: string,
  choice: "handed" | "kept" | "undone",
  at: string,
): void {
  db.prepare(
    "INSERT INTO handoff_choices (id, bot_id, topic, target, choice, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(`handoff-${Math.random().toString(36).slice(2)}`, botId, topic, target, choice, at);
}

function seedRoutineRun(
  db: DatabaseSync,
  routineId: string,
  status: "quiet" | "done" | "error",
  at: string,
): void {
  db.prepare(
    "INSERT INTO routine_runs (id, routine_id, status, card_message_id, started_at, ended_at) VALUES (?, ?, ?, NULL, ?, ?)",
  ).run(`run-${Math.random().toString(36).slice(2)}`, routineId, status, at, at);
}

function seedAttachment(db: DatabaseSync, projectKey: string, botId: string): void {
  db.prepare(
    `INSERT INTO designer_attachments (project_key, bot_id, source, device, original_bot_id, attached_at)
     VALUES (?, ?, 'claude-code', 'dev-1', NULL, ?)`,
  ).run(projectKey, botId, NOW);
}

function designMessages(db: DatabaseSync): unknown[] {
  return db
    .prepare("SELECT id FROM messages WHERE kind = 'assistant' AND data LIKE '%\"design\"%'")
    .all();
}

function runRows(db: DatabaseSync): { status: string; finding_kind: string | null }[] {
  return db
    .prepare("SELECT status, finding_kind FROM designer_runs ORDER BY started_at, id")
    .all()
    .map((row) => ({
      status: text(row, "status"),
      finding_kind: row.finding_kind === null ? null : text(row, "finding_kind"),
    }));
}

function latestDesign(db: DatabaseSync): { id: string; design: DesignCard; text: string } {
  const row = db
    .prepare(
      "SELECT id, data, text FROM messages WHERE kind = 'assistant' AND data LIKE '%\"design\"%' ORDER BY created_at DESC, rowid DESC LIMIT 1",
    )
    .get();
  if (row === undefined) throw new Error("no design card");
  const data = JSON.parse(text(row, "data")) as { design: DesignCard };
  return { id: text(row, "id"), design: data.design, text: text(row, "text") };
}

function home(): { home: string; dataDir: string } {
  const { home, dataDir } = tempHome();
  mkdirSync(dataDir, { recursive: true });
  return { home, dataDir };
}

function joinData(dataDir: string): string {
  return `${dataDir}/${DATABASE_FILENAME}`;
}

function host(db: DatabaseSync, dataDir: string): Services {
  return {
    db,
    dataDir,
    now: () => new Date(NOW),
    hub: { flush() {} },
  } as unknown as Services;
}

