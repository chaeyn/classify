import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { DesignProposal, Schedule } from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { createBot } from "../bots/bots.js";
import { readSoulSnapshot, writeDesignedSoul } from "../bots/soul.js";
import { insertMessage } from "../conversations/messages.js";
import { migrate, openDatabase } from "../db/database.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { botFolder } from "../permissions/paths.js";
import type { Services } from "../protocol/dispatch.js";
import { listWorkersFor } from "../workers/workers.js";
import { applyDesigner } from "./apply.js";
import { recommendDesigner } from "./recommend.js";
import { ensureDesigner } from "./state.js";

const NOW = "2026-01-02T03:04:05.000Z";
const SCHEDULE: Schedule = {
  kind: "weekly",
  days: [1],
  times: [{ hour: 9, minute: 0 }],
  tz: "UTC",
};

afterEach(() => {
  removeTempHomes();
});

describe("designer history attach", () => {
  it("moves imported Workers and files to the new bot and lists each session once", async () => {
    const { dataDir } = home();
    const db = openDatabase(joinData(dataDir));
    migrate(db);
    try {
      const services = host(db, dataDir);
      await ensureDesigner(services);
      createBot(db, { id: "bot-import", name: "Import" }, NOW);
      const moved = seedWorker(db, "bot-import", "claude-code:session-1", "Imported session");
      const own = seedWorker(db, "bot-import", "own-session", "Own session", false);
      const relative = "memory/imported/claude-code/demo/topic.md";
      seedImportedFile(db, dataDir, "bot-import", relative, "Imported memory.\n");
      const ownFile = join(botFolder(dataDir, "bot-import"), "notes.txt");
      mkdirSync(dirname(ownFile), { recursive: true });
      writeFileSync(ownFile, "Keep me.\n");
      insertPack(db, "claude-code", "dev-1", [
        packProject({
          key: "claude-code:demo",
          name: "demo",
          sessions: 3,
          attach: { sessions: ["claude-code:session-1"], memory: [relative], routines: [] },
        }),
      ]);
      const messageId = putDesign(db, "classify-designer", {
        packs: [{ source: "claude-code", device: "dev-1" }],
        proposals: [proposal("p1", { projectKeys: ["claude-code:demo"] })],
      });
      const result = await applyDesigner(services, { kind: "local" }, { message: messageId, key: "k-move" });
      expect(result.errors).toEqual([]);
      const newBotId = result.design.proposals[0]?.createdBotId;
      if (newBotId === undefined) throw new Error("no new bot");
      const worker = db.prepare("SELECT * FROM workers WHERE id = ?").get(moved.workerId);
      expect(worker).toMatchObject({
        bot_id: newBotId,
        conversation_id: mainConversation(db, newBotId),
        transcript_conversation_id: moved.conversationId,
        turn_id: null,
        status: "done",
        seen: 1,
        capabilities: '["transcript"]',
      });
      expect(db.prepare("SELECT bot_id, unread_count FROM conversations WHERE id = ?").get(moved.conversationId)).toEqual({
        bot_id: newBotId,
        unread_count: 0,
      });
      expect(listWorkersFor(db, { kind: "local" }, newBotId, undefined).workers.map((entry) => entry.id)).toEqual([
        moved.workerId,
      ]);
      expect(listWorkersFor(db, { kind: "local" }, "bot-import", undefined).workers.map((entry) => entry.id)).toEqual([
        own.workerId,
      ]);
      const newFile = join(botFolder(dataDir, newBotId), relative);
      expect(readFileSync(newFile, "utf8")).toBe("Imported memory.\n");
      expect(existsSync(join(botFolder(dataDir, "bot-import"), relative))).toBe(false);
      expect(readFileSync(ownFile, "utf8")).toBe("Keep me.\n");
      expect(
        db.prepare("SELECT row_id FROM import_sources WHERE kind = 'file' AND source_id = ?").get(
          `claude-code:dev-1:${relative}`,
        ),
      ).toEqual({ row_id: `bots/${newBotId}/${relative}` });
      expect(
        db.prepare("SELECT bot_id, original_bot_id, source, device FROM designer_attachments WHERE project_key = ?").get(
          "claude-code:demo",
        ),
      ).toEqual({ bot_id: newBotId, original_bot_id: "bot-import", source: "claude-code", device: "dev-1" });
    } finally {
      db.close();
    }
  });

  it("leaves both bots as before when a move fails", async () => {
    const { dataDir } = home();
    const db = openDatabase(joinData(dataDir));
    migrate(db);
    try {
      const services = host(db, dataDir);
      await ensureDesigner(services);
      createBot(db, { id: "bot-import", name: "Import" }, NOW);
      const moved = seedWorker(db, "bot-import", "claude-code:session-1", "Imported session");
      const present = "memory/imported/claude-code/demo/present.md";
      seedImportedFile(db, dataDir, "bot-import", present, "Present.\n");
      const missing = "memory/imported/claude-code/demo/missing.md";
      db.prepare("INSERT INTO import_sources (kind, source_id, row_id) VALUES ('file', ?, ?)").run(
        `claude-code:dev-1:${missing}`,
        `bots/bot-import/${missing}`,
      );
      insertPack(db, "claude-code", "dev-1", [
        packProject({
          key: "claude-code:demo",
          name: "demo",
          sessions: 3,
          attach: { sessions: ["claude-code:session-1"], memory: [present, missing], routines: [] },
        }),
      ]);
      const messageId = putDesign(db, "classify-designer", {
        packs: [{ source: "claude-code", device: "dev-1" }],
        proposals: [proposal("p1", { projectKeys: ["claude-code:demo"] })],
      });
      const result = await applyDesigner(services, { kind: "local" }, { message: messageId, key: "k-fail" });
      expect(result.errors[0]?.error).toContain("imported file is missing");
      expect(result.design.proposals[0]?.state).toBe("error");
      expect(db.prepare("SELECT bot_id, conversation_id FROM workers WHERE id = ?").get(moved.workerId)).toEqual({
        bot_id: "bot-import",
        conversation_id: mainConversation(db, "bot-import"),
      });
      expect(db.prepare("SELECT bot_id FROM conversations WHERE id = ?").get(moved.conversationId)).toEqual({
        bot_id: "bot-import",
      });
      expect(readFileSync(join(botFolder(dataDir, "bot-import"), present), "utf8")).toBe("Present.\n");
      expect(
        db.prepare("SELECT row_id FROM import_sources WHERE kind = 'file' AND source_id = ?").get(
          `claude-code:dev-1:${present}`,
        ),
      ).toEqual({ row_id: `bots/bot-import/${present}` });
      expect(db.prepare("SELECT count(*) AS n FROM designer_attachments").get()).toEqual({ n: 0 });
    } finally {
      db.close();
    }
  });

  it("moves nothing on a second apply of the same project", async () => {
    const { dataDir } = home();
    const db = openDatabase(joinData(dataDir));
    migrate(db);
    try {
      const services = host(db, dataDir);
      await ensureDesigner(services);
      createBot(db, { id: "bot-import", name: "Import" }, NOW);
      const moved = seedWorker(db, "bot-import", "claude-code:session-1", "Imported session");
      const relative = "memory/imported/claude-code/demo/topic.md";
      seedImportedFile(db, dataDir, "bot-import", relative, "Imported memory.\n");
      insertPack(db, "claude-code", "dev-1", [
        packProject({
          key: "claude-code:demo",
          name: "demo",
          sessions: 3,
          attach: { sessions: ["claude-code:session-1"], memory: [relative], routines: [] },
        }),
      ]);
      const first = putDesign(db, "classify-designer", {
        packs: [{ source: "claude-code", device: "dev-1" }],
        proposals: [proposal("p1", { projectKeys: ["claude-code:demo"] })],
      });
      const applied = await applyDesigner(services, { kind: "local" }, { message: first, key: "k-1" });
      const newBotId = applied.design.proposals[0]?.createdBotId;
      if (newBotId === undefined) throw new Error("no new bot");
      const second = putDesign(db, "classify-designer", {
        packs: [{ source: "claude-code", device: "dev-1" }],
        proposals: [proposal("p2", { projectKeys: ["claude-code:demo"] })],
      });
      const again = await applyDesigner(services, { kind: "local" }, { message: second, key: "k-2" });
      expect(again.errors).toEqual([]);
      expect(db.prepare("SELECT bot_id FROM workers WHERE id = ?").get(moved.workerId)).toEqual({
        bot_id: newBotId,
      });
      expect(db.prepare("SELECT count(*) AS n FROM designer_attachments").get()).toEqual({ n: 1 });
      expect(existsSync(join(botFolder(dataDir, newBotId), relative))).toBe(true);
    } finally {
      db.close();
    }
  });

  it("proposes Add to for a project that is already attached", async () => {
    const { dataDir } = home();
    const db = openDatabase(joinData(dataDir));
    migrate(db);
    try {
      const services = host(db, dataDir);
      await ensureDesigner(services);
      createBot(db, { id: "bot-import", name: "Import" }, NOW);
      seedWorker(db, "bot-import", "claude-code:session-1", "Imported session");
      insertPack(db, "claude-code", "dev-1", [
        packProject({
          key: "claude-code:demo",
          name: "demo",
          sessions: 3,
          attach: { sessions: ["claude-code:session-1"], memory: [], routines: [] },
        }),
      ]);
      const messageId = putDesign(db, "classify-designer", {
        packs: [{ source: "claude-code", device: "dev-1" }],
        proposals: [proposal("p1", { projectKeys: ["claude-code:demo"] })],
      });
      const applied = await applyDesigner(services, { kind: "local" }, { message: messageId, key: "k-1" });
      const newBotId = applied.design.proposals[0]?.createdBotId;
      if (newBotId === undefined) throw new Error("no new bot");
      const recommended = await recommendDesigner(services, { kind: "local" }, {
        origin: "import",
        key: "k-recommend",
        packs: [{ source: "claude-code", device: "dev-1" }],
      });
      const card = recommended.message?.kind === "assistant" ? recommended.message.design : undefined;
      expect(card?.proposals[0]?.kind).toBe("existing");
      expect(card?.proposals[0]?.existingBotId).toBe(newBotId);
      expect(card?.proposals[0]?.name).toBe(applied.design.proposals[0]?.name);
    } finally {
      db.close();
    }
  });

  it("appends only missing lines to an existing bot's SOUL", async () => {
    const { dataDir } = home();
    const db = openDatabase(joinData(dataDir));
    migrate(db);
    try {
      const services = host(db, dataDir);
      await ensureDesigner(services);
      createBot(db, { id: "bot-existing", name: "Existing" }, NOW);
      await writeDesignedSoul(services, {
        botId: "bot-existing",
        key: "seed",
        sections: [
          { section: "role", text: "Existing role." },
          { section: "in-scope", text: "Existing line." },
        ],
      });
      const instructions = join(botFolder(dataDir, "bot-existing"), "instructions.md");
      mkdirSync(dirname(instructions), { recursive: true });
      writeFileSync(instructions, "Keep these instructions.\n");
      const messageId = putDesign(db, "classify-designer", {
        packs: [],
        proposals: [
          proposal("p1", {
            kind: "existing",
            existingBotId: "bot-existing",
            template: "coder",
          }),
        ],
      });
      const result = await applyDesigner(services, { kind: "local" }, { message: messageId, key: "k-existing" });
      expect(result.errors).toEqual([]);
      expect(result.design.proposals[0]?.state).toBe("added");
      const soul = readSoulSnapshot(dataDir, "bot-existing");
      expect(soul.role).toContain("Existing role.");
      expect(soul.role).toContain("Coding lead");
      expect(soul["in-scope"]).toContain("Existing line.");
      expect(soul["in-scope"]).toContain("Planning and running code changes in Workers.");
      expect(readFileSync(instructions, "utf8")).toBe("Keep these instructions.\n");
      const second = putDesign(db, "classify-designer", {
        packs: [],
        proposals: [
          proposal("p2", {
            kind: "existing",
            existingBotId: "bot-existing",
            template: "coder",
          }),
        ],
      });
      await applyDesigner(services, { kind: "local" }, { message: second, key: "k-existing-2" });
      const again = readSoulSnapshot(dataDir, "bot-existing");
      expect(again["in-scope"].match(/Planning and running code changes in Workers\./gu)).toHaveLength(1);
      expect(again.role.match(/Coding lead/gu)).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  it("moves a Grok Bot project's imported routines and memory, disabled", async () => {
    const { dataDir } = home();
    const db = openDatabase(joinData(dataDir));
    migrate(db);
    try {
      const services = host(db, dataDir);
      await ensureDesigner(services);
      createBot(db, { id: "grok-bot", name: "Grok" }, NOW);
      const instructions = join(botFolder(dataDir, "grok-bot"), "instructions.md");
      mkdirSync(dirname(instructions), { recursive: true });
      writeFileSync(instructions, "Grok instructions.\n");
      const routineId = randomUUID();
      db.prepare(
        `INSERT INTO routines (id, bot_id, name, prompt, schedule, enabled, last_run_at, next_run_at, created_at)
         VALUES (?, ?, 'Grok routine', 'Do it', ?, 1, NULL, '2026-01-03T09:00:00.000Z', ?)`,
      ).run(routineId, "grok-bot", JSON.stringify(SCHEDULE), NOW);
      db.prepare("INSERT INTO import_sources (kind, source_id, row_id) VALUES ('routine', ?, ?)").run(
        "grok-bot:routine:1",
        routineId,
      );
      seedImportedFile(db, dataDir, "grok-bot", "memory/facts.md", "Grok facts.\n");
      insertPack(db, "grok-bot", "dev-1", [
        packProject({
          key: "grok-bot:desk",
          name: "desk",
          sessions: 0,
          attach: { sessions: [], memory: ["memory/facts.md"], routines: [routineId] },
        }),
      ]);
      const messageId = putDesign(db, "classify-designer", {
        packs: [{ source: "grok-bot", device: "dev-1" }],
        proposals: [
          proposal("p1", {
            template: "briefer",
            projectKeys: ["grok-bot:desk"],
            routine: { name: "Grok routine", schedule: SCHEDULE },
          }),
        ],
      });
      const result = await applyDesigner(services, { kind: "local" }, { message: messageId, key: "k-grok" });
      expect(result.errors).toEqual([]);
      const newBotId = result.design.proposals[0]?.createdBotId;
      if (newBotId === undefined) throw new Error("no new bot");
      expect(db.prepare("SELECT bot_id, enabled, next_run_at FROM routines WHERE id = ?").get(routineId)).toEqual({
        bot_id: newBotId,
        enabled: 0,
        next_run_at: null,
      });
      expect(readFileSync(join(botFolder(dataDir, newBotId), "memory/facts.md"), "utf8")).toBe("Grok facts.\n");
      expect(readFileSync(instructions, "utf8")).toBe("Grok instructions.\n");
      expect(
        db.prepare("SELECT original_bot_id FROM designer_attachments WHERE project_key = ?").get("grok-bot:desk"),
      ).toEqual({ original_bot_id: "grok-bot" });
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

function seedWorker(
  db: DatabaseSync,
  botId: string,
  sourceId: string,
  title: string,
  imported = true,
): { workerId: string; conversationId: string } {
  const workerId = randomUUID();
  const conversationId = randomUUID();
  const main = mainConversation(db, botId);
  db.prepare(
    "INSERT INTO conversations (id, bot_id, kind, title, created_at, unread_count) VALUES (?, ?, 'worker', ?, ?, 5)",
  ).run(conversationId, botId, title, NOW);
  db.prepare(
    `INSERT INTO workers (
      id, bot_id, conversation_id, turn_id, kind, engine, prompt, status, title,
      progress, activity, stop_requested, seen, device_id, folder, placement_reason,
      tmux_target, transcript_conversation_id, capabilities, links, inbox, started_at, updated_at
    ) VALUES (
      ?, ?, ?, NULL, 'local-agent', 'claude', 'Do it', 'done', ?,
      NULL, NULL, 0, 1, 'dev-1', NULL, NULL,
      NULL, ?, '["transcript"]', NULL, '[]', ?, ?
    )`,
  ).run(workerId, botId, main, title, conversationId, NOW, NOW);
  if (imported) {
    db.prepare("INSERT INTO import_sources (kind, source_id, row_id) VALUES ('worker', ?, ?)").run(
      sourceId,
      workerId,
    );
    db.prepare("INSERT INTO import_sources (kind, source_id, row_id) VALUES ('conversation', ?, ?)").run(
      sourceId,
      conversationId,
    );
  }
  return { workerId, conversationId };
}

function seedImportedFile(db: DatabaseSync, dataDir: string, botId: string, relative: string, body: string): void {
  const full = join(botFolder(dataDir, botId), relative);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, body);
  db.prepare("INSERT INTO import_sources (kind, source_id, row_id) VALUES ('file', ?, ?)").run(
    `claude-code:dev-1:${relative}`,
    `bots/${botId}/${relative}`,
  );
}

function packProject(input: {
  key: string;
  name: string;
  sessions: number;
  attach: { sessions: string[]; memory: string[]; routines: string[] };
}): Record<string, unknown> {
  return {
    key: input.key,
    name: input.name,
    sessions: input.sessions,
    firstAt: NOW,
    lastAt: NOW,
    activeWeeks: 1,
    taskKinds: { bugfix: 2, ui: 0, docs: 0, deploy: 0, research: 0 },
    tools: [{ name: "Read", sessions: input.sessions }],
    files: { agentFiles: [], memoryFiles: input.attach.memory.length, skills: [] },
    schedule: null,
    attach: input.attach,
  };
}

function insertPack(
  db: DatabaseSync,
  source: string,
  device: string,
  projects: readonly Record<string, unknown>[],
): void {
  db.prepare("INSERT INTO import_signals (source, device, created_at, payload) VALUES (?, ?, ?, ?)").run(
    source,
    device,
    NOW,
    JSON.stringify({ source, device, skills: [], projects }),
  );
}

function putDesign(
  db: DatabaseSync,
  designerId: string,
  design: { packs: { source: string; device: string }[]; proposals: DesignProposal[] },
): string {
  const id = `msg-${randomUUID()}`;
  insertMessage(db, {
    id,
    conversationId: mainConversation(db, designerId),
    kind: "assistant",
    authorBotId: designerId,
    turnId: null,
    text: "Designer card",
    data: { post: "reply", attachments: [], model: null, design: { origin: "import", ...design } },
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