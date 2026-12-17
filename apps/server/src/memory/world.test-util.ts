import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { createBot, listBots } from "../bots/bots.js";
import { provisionBotFolder, writeMemoryText } from "../bots/files.js";
import { botMemoryFolder, teamMemoryFolder } from "../permissions/paths.js";
import { insertMessage } from "../conversations/messages.js";
import { createTeam, seatOf } from "../conversations/teams.js";
import { migrate, openDatabase } from "../db/database.js";
import { tempDatabaseFile } from "../db/temp-database.test-util.js";

export const WORLD_NOW = "2026-12-01T09:00:00.000Z";
export const BOT = "scout";

export interface World {
  readonly db: DatabaseSync;
  readonly dataDir: string;
  readonly main: string;
  readonly seat: string;
  readonly otherMain: string;
}

export async function openWorld(): Promise<World> {
  const filename = tempDatabaseFile();
  const db = openDatabase(filename);
  migrate(db);
  const dataDir = dirname(filename);
  for (const [id, name] of [
    ["lead", "Lead"],
    [BOT, "Scout"],
    ["other", "Other"],
  ] as const) {
    createBot(db, { id, name }, WORLD_NOW);
    await provisionBotFolder(dataDir, id, name);
  }
  createTeam(db, { id: "team-1", title: "Alpha", coordinator: "lead", members: ["lead", BOT] }, WORLD_NOW);
  const conversations = listBots(db).conversations;
  const main = conversations.find((item) => item.bot === BOT && item.kind === "main")?.id;
  const otherMain = conversations.find((item) => item.bot === "other" && item.kind === "main")?.id;
  if (main === undefined || otherMain === undefined) throw new Error("no conversation");
  return { db, dataDir, main, seat: seatOf(db, "team-1", BOT, WORLD_NOW), otherMain };
}

export function writeFacts(world: World, text: string): void {
  if (!writeMemoryText(botMemoryFolder(world.dataDir, BOT), "facts.md", text)) throw new Error("facts not written");
}

export function writeTeamRules(world: World, text: string, teamId = "team-1"): void {
  if (!writeMemoryText(teamMemoryFolder(world.dataDir, teamId), "facts.md", text)) throw new Error("team rules not written");
}

export function say(
  world: World,
  conversationId: string,
  who: "person" | "bot",
  text: string,
  day = "2026-11-30",
  extra: { readonly turnId?: string; readonly data?: Record<string, unknown>; readonly author?: string } = {},
): string {
  const id = randomUUID();
  insertMessage(world.db, {
    id,
    conversationId,
    kind: who === "person" ? "user" : "assistant",
    authorBotId: who === "person" ? null : (extra.author ?? BOT),
    turnId: extra.turnId ?? null,
    text,
    data: extra.data ?? {},
    createdAt: `${day}T10:00:00.000Z`,
    unread: false,
  });
  return id;
}

export function ask(world: World, conversationId: string, text: string, day = "2026-12-01"): { turnId: string; messageId: string } {
  const turnId = randomUUID();
  world.db
    .prepare(
      `INSERT INTO turns (id, conversation_id, trigger, status, started_at, attempts)
       VALUES (?, ?, 'user', 'running', ?, '[]')`,
    )
    .run(turnId, conversationId, `${day}T10:00:00.000Z`);
  return { turnId, messageId: say(world, conversationId, "person", text, day, { turnId }) };
}
