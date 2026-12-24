import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { DesignAnswers, DesignCard, Params, Result } from "@chaeyn/classify-protocol";
import { listBots, readBot } from "../bots/bots.js";
import { writeAudit } from "../approvals/audit.js";
import { appendEvent } from "../db/database.js";
import { text } from "../db/rows.js";
import { insertMessage, readProtocolMessage } from "../conversations/messages.js";
import { MethodError } from "../protocol/errors.js";
import type { Caller, Services } from "../protocol/dispatch.js";
import { buildDesignProposals, connectorCatalogIds } from "./proposals.js";
import { readSignalPayloads } from "./signals.js";
import { readDesignerBot } from "./state.js";
import { applyModelWording } from "./wording.js";

const KEY_LIMIT = 256;
const keys = new WeakMap<DatabaseSync, Map<string, Result<"designer.recommend">>>();

export async function recommendDesigner(
  services: Services,
  caller: Caller,
  params: Params<"designer.recommend">,
): Promise<Result<"designer.recommend">> {
  const prior = recall(services.db, params.key);
  if (prior !== null) return prior;
  const designer = readDesignerBot(services.db);
  if (designer === null) throw new MethodError("not_found", "Designer is not set up");
  const packs = params.packs === undefined ? [] : readSignalPayloads(services.db, params.packs);
  const answers = normalizeAnswers(params.answers);
  const catalog = connectorCatalogIds();
  const local = buildDesignProposals({
    origin: params.origin,
    packs,
    answers,
    context: {
      db: services.db,
      dataDir: services.dataDir,
      bots: listBots(services.db).bots,
      designerId: designer.id,
      catalog,
    },
  });
  const proposals = await applyModelWording(services, {
    packs,
    answers,
    proposals: local,
    catalog,
    designerId: designer.id,
  });
  const now = services.now().toISOString();
  let result: Result<"designer.recommend">;
  if (proposals.length === 0) {
    result = { status: "empty" };
  } else {
    const design: DesignCard = { origin: params.origin, packs: params.packs ?? [], proposals };
    const id = randomUUID();
    insertMessage(services.db, {
      id,
      conversationId: mainConversation(services.db, designer.id),
      kind: "assistant",
      authorBotId: designer.id,
      turnId: null,
      text: designText(design, services.db),
      data: { post: "reply", attachments: [], model: null, design },
      createdAt: now,
      unread: true,
    });
    appendEvent(services.db, { type: "message", ref: id, createdAt: now });
    const message = readProtocolMessage(services.db, id);
    if (message === null) throw new Error("designer card was not stored");
    result = { status: "card", message };
  }
  remember(services.db, params.key, result);
  writeAudit(
    services.db,
    now,
    actor(caller),
    "designer.recommend",
    `origin=${params.origin} packs=${String(packs.length)} proposals=${String(proposals.length)}`,
  );
  return result;
}

export function designText(design: DesignCard, db: DatabaseSync): string {
  const lines = ["Designer"];
  for (const proposal of design.proposals) {
    lines.push("", `${proposal.name} — ${proposal.job}`);
    if (proposal.notDo.length > 0) lines.push(`Not for: ${proposal.notDo.join("; ")}`);
    if (proposal.skills.length > 0) lines.push(`Skills: ${proposal.skills.join(", ")}`);
    if (proposal.connectors.length > 0) lines.push(`Connectors: ${proposal.connectors.join(", ")}`);
    let routineLine =
      proposal.routine === null ? "No routine" : `Routine: ${proposal.routine.name}`;
    if (proposal.kind === "finding" && proposal.existingBotId !== undefined) {
      const owner = readBot(db, proposal.existingBotId);
      if (owner !== null) routineLine = `Bot: ${owner.name}`;
    }
    lines.push(routineLine);
    lines.push("Based on:", ...proposal.reasons.map((reason) => `- ${reason}`));
  }
  return lines.join("\n");
}

function mainConversation(db: DatabaseSync, botId: string): string {
  const row = db
    .prepare("SELECT id FROM conversations WHERE bot_id = ? AND kind = 'main' ORDER BY created_at, id LIMIT 1")
    .get(botId);
  if (row === undefined) throw new MethodError("not_found", "Designer has no main conversation");
  return text(row, "id");
}

function normalizeAnswers(value: unknown): DesignAnswers | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const help = firstString(record, ["help", "q1", "question1", "what"]);
  const apps = firstStringArray(record, ["apps", "q2", "appsUsed"]);
  const reach = normalizeReach(firstString(record, ["reach", "q3"]));
  const never = firstString(record, ["never", "q4", "notDo"]);
  if (help === undefined && apps === undefined && reach === undefined && never === undefined) return undefined;
  return {
    ...(help === undefined ? {} : { help }),
    ...(apps === undefined ? {} : { apps }),
    ...(reach === undefined ? {} : { reach }),
    ...(never === undefined ? {} : { never }),
  };
}

function firstString(record: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) return value;
  }
  return undefined;
}

function firstStringArray(record: Record<string, unknown>, keys: readonly string[]): string[] | undefined {
  for (const key of keys) {
    const value = record[key];
    if (Array.isArray(value)) return value.filter((entry): entry is string => typeof entry === "string");
  }
  return undefined;
}

function normalizeReach(value: string | undefined): DesignAnswers["reach"] {
  const text = value?.trim().toLowerCase() ?? "";
  if (text === "classify" || text === "maru" || text === "notification" || text === "drafts") return text === "classify" ? "maru" : text;
  if (text.includes("notification")) return "notification";
  if (text.includes("draft")) return "drafts";
  if (text.includes("classify") || text.includes("maru")) return "maru";
  return undefined;
}

function actor(caller: Caller): string {
  if (caller.kind === "bot") return `bot:${caller.botId}`;
  if (caller.kind === "device") return `device:${caller.id}`;
  return "local";
}

function recall(db: DatabaseSync, key: string): Result<"designer.recommend"> | null {
  return keys.get(db)?.get(key) ?? null;
}

function remember(db: DatabaseSync, key: string, result: Result<"designer.recommend">): void {
  let map = keys.get(db);
  if (map === undefined) {
    map = new Map<string, Result<"designer.recommend">>();
    keys.set(db, map);
  }
  if (map.size >= KEY_LIMIT && !map.has(key)) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, result);
}