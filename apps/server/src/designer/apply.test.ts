import { mkdirSync, readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import type { DesignProposal, Schedule } from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { gateBot } from "../approvals/gate.js";
import { listBots, readBot } from "../bots/bots.js";
import { readSoulSnapshot } from "../bots/soul.js";
import { migrate, openDatabase } from "../db/database.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { insertMessage } from "../conversations/messages.js";
import { botFolder } from "../permissions/paths.js";
import type { Caller, Services } from "../protocol/dispatch.js";
import { applyDesigner, dismissDesigner } from "./apply.js";
import { ensureDesigner } from "./state.js";

const NOW = "2026-01-02T03:04:05.000Z";
const SCHEDULE: Schedule = {
  kind: "weekly",
  days: [1, 2, 3, 4, 5],
  times: [{ hour: 9, minute: 0 }],
  tz: "UTC",
};

afterEach(() => {
  removeTempHomes();
});

describe("designer.apply", () => {
  it("creates one bot with four SOUL sections, guarded permission, a connect card, and a disabled routine", async () => {
    const { dataDir } = home();
    const db = openDatabase(joinData(dataDir));
    migrate(db);
    try {
      const services = host(db, dataDir);
      await ensureDesigner(services);
      const messageId = putCard(db, "classify-designer", [
        proposal("p1", {
          name: "demo Coder",
          connectors: ["github"],
          routine: { name: "Weekday briefing", schedule: SCHEDULE },
        }),
      ]);
      const result = await applyDesigner(services, { kind: "local" }, { message: messageId, key: "k-1" });
      expect(result.errors).toEqual([]);
      const created = result.design.proposals[0];
      expect(created?.state).toBe("created");
      const botId = created?.createdBotId;
      expect(botId).toBeDefined();
      if (botId === undefined) throw new Error("no created bot");
      const bot = readBot(db, botId);
      expect(bot).toMatchObject({ name: "demo Coder", permission: "guarded", allowlist: [] });
      const soul = readSoulSnapshot(dataDir, botId);
      expect(soul.role).toBe("Coding lead");
      expect(soul["in-scope"]).toContain("Planning and running code changes");
      expect(soul["out-of-scope"]).toContain("Do not touch production.");
      expect(soul["how-i-work"]).toContain("Read the repository's own rules first.");
      expect(soul["how-i-work"]).toContain("Commit each logical change");
      expect(soul["how-i-work"]).toContain("worktree");
      expect(readFileSync(`${botFolder(dataDir, botId)}/instructions.md`, "utf8")).toContain("# demo Coder");
      const conversation = mainConversation(db, botId);
      expect(count(db, `SELECT count(*) AS n FROM messages WHERE conversation_id = '${conversation}' AND kind = 'connect'`)).toBe(1);
      const routine = db.prepare("SELECT enabled FROM routines WHERE bot_id = ?").get(botId);
      expect(routine).toEqual({ enabled: 0 });
    } finally {
      db.close();
    }
  });

  it("creates each routine enabled with Create all", async () => {
    const { dataDir } = home();
    const db = openDatabase(joinData(dataDir));
    migrate(db);
    try {
      const services = host(db, dataDir);
      await ensureDesigner(services);
      const messageId = putCard(db, "classify-designer", [
        proposal("p1", { name: "One", routine: { name: "One routine", schedule: SCHEDULE } }),
        proposal("p2", { name: "Two", routine: { name: "Two routine", schedule: SCHEDULE } }),
      ]);
      const result = await applyDesigner(services, { kind: "local" }, {
        message: messageId,
        key: "k-all",
        all: true,
      });
      expect(result.errors).toEqual([]);
      expect(result.design.proposals.map((entry) => entry.state)).toEqual(["created", "created"]);
      const rows = db.prepare("SELECT enabled FROM routines ORDER BY name").all();
      expect(rows).toEqual([{ enabled: 1 }, { enabled: 1 }]);
    } finally {
      db.close();
    }
  });

  it("creates one bot for the same key twice", async () => {
    const { dataDir } = home();
    const db = openDatabase(joinData(dataDir));
    migrate(db);
    try {
      const services = host(db, dataDir);
      await ensureDesigner(services);
      const messageId = putCard(db, "classify-designer", [proposal("p1", { name: "Once" })]);
      const before = count(db, "SELECT count(*) AS n FROM bots");
      const first = await applyDesigner(services, { kind: "local" }, { message: messageId, key: "same" });
      const second = await applyDesigner(services, { kind: "local" }, { message: messageId, key: "same" });
      expect(second).toEqual(first);
      expect(count(db, "SELECT count(*) AS n FROM bots")).toBe(before + 1);
    } finally {
      db.close();
    }
  });

  it("still creates the other proposals when one fails", async () => {
    const { dataDir } = home();
    const db = openDatabase(joinData(dataDir));
    migrate(db);
    try {
      const services = host(db, dataDir);
      await ensureDesigner(services);
      const messageId = putCard(db, "classify-designer", [
        proposal("bad", { name: "Bad", template: "nope" }),
        proposal("good", { name: "Good" }),
      ]);
      const result = await applyDesigner(services, { kind: "local" }, {
        message: messageId,
        key: "k-mixed",
        all: true,
      });
      expect(result.errors).toEqual([{ proposal: "bad", error: "unknown template nope" }]);
      expect(result.design.proposals.map((entry) => entry.state)).toEqual(["error", "created"]);
      expect(listBots(db).bots.some((bot) => bot.name === "Good")).toBe(true);
      expect(listBots(db).bots.some((bot) => bot.name === "Bad")).toBe(false);
    } finally {
      db.close();
    }
  });

  it("refuses every bot caller", async () => {
    const { dataDir } = home();
    const db = openDatabase(joinData(dataDir));
    migrate(db);
    try {
      const services = host(db, dataDir);
      const { bot } = await ensureDesigner(services);
      const caller: Caller = {
        kind: "bot",
        botId: bot.id,
        conversationId: "conv",
        turnId: "turn",
        orchestrator: false,
      };
      await expect(gateBot(services, caller, "designer.apply", { message: "m", key: "k" })).rejects.toThrow(
        "only Designer can call this",
      );
      await expect(gateBot(services, caller, "designer.dismiss", { message: "m", key: "k" })).rejects.toThrow(
        "only Designer can call this",
      );
    } finally {
      db.close();
    }
  });
});

describe("designer.dismiss", () => {
  it("skips one proposal or all open proposals", async () => {
    const { dataDir } = home();
    const db = openDatabase(joinData(dataDir));
    migrate(db);
    try {
      const services = host(db, dataDir);
      await ensureDesigner(services);
      const messageId = putCard(db, "classify-designer", [proposal("p1"), proposal("p2")]);
      const one = dismissDesigner(services, { kind: "local" }, { message: messageId, key: "d1", proposal: "p1" });
      expect(one.design.proposals.map((entry) => entry.state)).toEqual(["skipped", "proposed"]);
      const rest = dismissDesigner(services, { kind: "local" }, { message: messageId, key: "d2" });
      expect(rest.design.proposals.map((entry) => entry.state)).toEqual(["skipped", "skipped"]);
    } finally {
      db.close();
    }
  });
});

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

function proposal(id: string, extra: Partial<DesignProposal> = {}): DesignProposal {
  return {
    id,
    kind: "new",
    state: "proposed",
    name: `Bot ${id}`,
    template: "coder",
    job: "Fix bugs.",
    notDo: ["Do not touch production."],
    teamNames: [],
    projectKeys: [],
    reasons: ["demo · 3 sessions", "demo · mostly bug fixes", "demo · Read in 3 sessions"],
    skills: [],
    connectors: [],
    routine: null,
    ...extra,
  };
}

function putCard(db: DatabaseSync, designerId: string, proposals: DesignProposal[]): string {
  const id = `msg-${Math.random().toString(36).slice(2)}`;
  insertMessage(db, {
    id,
    conversationId: mainConversation(db, designerId),
    kind: "assistant",
    authorBotId: designerId,
    turnId: null,
    text: "Designer card",
    data: {
      post: "reply",
      attachments: [],
      model: null,
      design: { origin: "chat", packs: [], proposals },
    },
    createdAt: NOW,
    unread: true,
  });
  return id;
}

function mainConversation(db: DatabaseSync, botId: string): string {
  const row = db
    .prepare("SELECT id FROM conversations WHERE bot_id = ? AND kind = 'main' ORDER BY created_at, id LIMIT 1")
    .get(botId);
  if (row === undefined) throw new Error("no main conversation");
  return String(row.id);
}

function count(db: DatabaseSync, sql: string): number {
  return (db.prepare(sql).get() as { n: number }).n;
}