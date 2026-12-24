import type { DatabaseSync } from "node:sqlite";
import type { Bot } from "@chaeyn/classify-protocol";
import { createBot, readBot } from "../bots/bots.js";
import { provisionBotFolder } from "../bots/files.js";
import { writeDesignedSoul } from "../bots/soul.js";
import { appendEvent } from "../db/database.js";
import { text, textOrNull } from "../db/rows.js";
import type { Services } from "../protocol/dispatch.js";

const DESIGNER_SETTING = "designer.botId";
const DESIGNER_BASE_ID = "classify-designer";
const DESIGNER_NAME = "Designer";
const DESIGNER_ALLOWLIST = ["classify designer recommend", "classify designer sources"];

export function readDesignerBotId(db: DatabaseSync): string | null {
  const row = db
    .prepare("SELECT value FROM settings WHERE key = ?")
    .get(DESIGNER_SETTING);
  if (row === undefined) return null;
  try {
    const parsed = JSON.parse(text(row, "value")) as unknown;
    if (typeof parsed !== "string" || parsed.length === 0) return null;
    const bot = db
      .prepare("SELECT built_in FROM bots WHERE id = ?")
      .get(parsed);
    return bot !== undefined && textOrNull(bot, "built_in") === "designer"
      ? parsed
      : null;
  } catch {
    return null;
  }
}

export function readDesignerBot(db: DatabaseSync): Bot | null {
  const id = readDesignerBotId(db);
  return id === null ? null : readBot(db, id);
}

export async function ensureDesigner(
  services: Services,
): Promise<{ bot: Bot; created: boolean }> {
  const now = services.now().toISOString();
  const existingId = readDesignerBotId(services.db);
  const existing =
    existingId === null ? null : readBot(services.db, existingId);
  const created = existing === null;
  const id = existing?.id ?? nextDesignerId(services.db);
  if (existing === null) {
    createBot(services.db, { id, name: DESIGNER_NAME }, now);
    services.db
      .prepare(
        "UPDATE bots SET built_in = 'designer', permission_mode = 'guarded', allowlist = ? WHERE id = ?",
      )
      .run(JSON.stringify(DESIGNER_ALLOWLIST), id);
    writeDesignerBotId(services.db, id);
    appendEvent(services.db, { type: "bot", ref: id, createdAt: now });
    await provisionBotFolder(services.dataDir, id, DESIGNER_NAME);
  }
  await writeDesignedSoul(services, {
    botId: id,
    key: `designer-ensure:${id}`,
    sections: [
      {
        section: "role",
        text: "Proposes bots from onboarding answers and imported agent history.",
      },
      {
        section: "in-scope",
        text: "Propose bots from answers and imported signals.",
      },
      {
        section: "out-of-scope",
        text: "Creating bots, connecting accounts, reading notes or transcripts.",
      },
      {
        section: "how-i-work",
        text: [
          "Ask at most four questions, one at a time, then run `classify designer recommend`.",
          "1. What do you want help with? Offer Coding, Research, Writing, Briefings, General help, or free text.",
          "2. Which apps do you use? Offer the connector catalog, or None.",
          "3. How should a bot reach you? In Classify, A notification, or Drafts only. Write the answer to How I work.",
          "4. What must a bot never do? Optional.",
          "When the request comes from Get started, pass --origin onboarding. When it names imported packs, pass --origin import. Otherwise pass --origin chat.",
        ].join("\n"),
      },
    ],
  });
  const bot = readBot(services.db, id);
  if (bot === null) throw new Error("designer bot is missing after ensure");
  return { bot, created };
}

function writeDesignerBotId(db: DatabaseSync, id: string): void {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  ).run(DESIGNER_SETTING, JSON.stringify(id));
}

function nextDesignerId(db: DatabaseSync): string {
  if (!botRowExists(db, DESIGNER_BASE_ID)) return DESIGNER_BASE_ID;
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${DESIGNER_BASE_ID}-${String(suffix)}`;
    if (!botRowExists(db, candidate)) return candidate;
  }
}

function botRowExists(db: DatabaseSync, id: string): boolean {
  return db.prepare("SELECT 1 FROM bots WHERE id = ?").get(id) !== undefined;
}
