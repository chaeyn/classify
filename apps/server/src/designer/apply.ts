import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { DesignCard, DesignProposal, Params, Result } from "@chaeyn/classify-protocol";
import { claudeHomePath } from "../accounts/claude-homes.js";
import { writeAudit } from "../approvals/audit.js";
import { createBot, listBots, readBot } from "../bots/bots.js";
import { provisionBotFolder } from "../bots/files.js";
import { readSoulSnapshot, writeDesignedSoul } from "../bots/soul.js";
import { BOT_TEMPLATES, namedInstructions } from "../bots/templates.js";
import { proposeConnectCard } from "../connectors/card.js";
import { listConnectors } from "../connectors/connectors.js";
import { readProtocolMessage } from "../conversations/messages.js";
import { appendEvent } from "../db/database.js";
import { text } from "../db/rows.js";
import { slugify } from "../import/agents/skills.js";
import { resolveTurn } from "../models/tasks.js";
import { MethodError } from "../protocol/errors.js";
import type { Caller, Services } from "../protocol/dispatch.js";
import { createRoutine, updateRoutine } from "../routines/routines.js";
import { linkAllBotMemory } from "../vault/service.js";
import { attachHistory, moveAttachedProjects } from "./history.js";
import { connectorCatalogIds, sanitizeNever, uniqueName } from "./proposals.js";

const KEY_LIMIT = 256;
const PENDING_NOTE = "SOUL changes wait for approval";
const applyKeys = new WeakMap<DatabaseSync, Map<string, Result<"designer.apply">>>();
const dismissKeys = new WeakMap<DatabaseSync, Map<string, Result<"designer.dismiss">>>();

type Card = { readonly message: string; readonly data: Record<string, unknown>; readonly design: DesignCard };
type SoulSection = "role" | "in-scope" | "out-of-scope" | "how-i-work";

export async function applyDesigner(
  services: Services,
  caller: Caller,
  params: Params<"designer.apply">,
): Promise<Result<"designer.apply">> {
  const prior = recall(applyKeys, services.db, params.key);
  if (prior !== null) return prior;
  const card = readDesignCard(services.db, params.message);
  const selected = selectProposals(card.design, params);
  const errors: { proposal: string; error: string }[] = [];
  const proposals: DesignProposal[] = [];
  for (const proposal of card.design.proposals) {
    if (!selected.some((entry) => entry.id === proposal.id)) {
      proposals.push(proposal);
      continue;
    }
    try {
      proposals.push(await applyOne(services, card, proposal, params));
    } catch (error) {
      const message = errorMessage(error);
      proposals.push({ ...proposal, state: "error", error: message });
      errors.push({ proposal: proposal.id, error: message });
    }
  }
  const design: DesignCard = { ...card.design, proposals };
  storeDesign(services.db, card.message, card.data, design, services.now().toISOString());
  const result = { design, errors };
  remember(applyKeys, services.db, params.key, result);
  writeAudit(
    services.db,
    services.now().toISOString(),
    actor(caller),
    "designer.apply",
    `card=${params.message} applied=${String(selected.length)} errors=${String(errors.length)}`,
  );
  return result;
}

export function dismissDesigner(
  services: Services,
  caller: Caller,
  params: Params<"designer.dismiss">,
): Result<"designer.dismiss"> {
  const prior = recall(dismissKeys, services.db, params.key);
  if (prior !== null) return prior;
  const card = readDesignCard(services.db, params.message);
  if (params.proposal !== undefined && !card.design.proposals.some((entry) => entry.id === params.proposal)) {
    throw new MethodError("not_found", `no proposal ${params.proposal}`);
  }
  const proposals = card.design.proposals.map((proposal) => {
    if (proposal.state !== "proposed") return proposal;
    if (params.proposal !== undefined && proposal.id !== params.proposal) return proposal;
    return { ...proposal, state: "skipped" as const };
  });
  const design: DesignCard = { ...card.design, proposals };
  storeDesign(services.db, card.message, card.data, design, services.now().toISOString());
  const result = { design };
  remember(dismissKeys, services.db, params.key, result);
  writeAudit(
    services.db,
    services.now().toISOString(),
    actor(caller),
    "designer.dismiss",
    `card=${params.message} proposal=${params.proposal ?? "all"}`,
  );
  return result;
}

async function applyOne(
  services: Services,
  card: Card,
  proposal: DesignProposal,
  params: Params<"designer.apply">,
): Promise<DesignProposal> {
  const template = BOT_TEMPLATES.find((entry) => entry.id === proposal.template);
  if (template === undefined) throw new MethodError("invalid_params", `unknown template ${proposal.template}`);
  const overrides = params.all === true ? undefined : params.overrides;
  const now = services.now().toISOString();
  if (proposal.kind === "finding") return applyFinding(services, proposal, now);
  const job = overrides?.job ?? proposal.job;
  const notDo =
    overrides?.notDo === undefined
      ? proposal.notDo
      : overrides.notDo.map((entry) => sanitizeNever(entry)).filter((entry): entry is string => entry !== null);
  const routine = overrides?.routine !== undefined ? overrides.routine : proposal.routine;
  const connectors = allowedConnectors(services.db, overrides?.connectors ?? proposal.connectors);
  const enabled = params.all === true;
  if (proposal.kind === "existing") {
    const botId = proposal.existingBotId;
    if (botId === undefined) throw new MethodError("invalid_params", "an Add to proposal has no bot");
    const bot = readBot(services.db, botId);
    if (bot === null) throw new MethodError("not_found", `no bot ${botId}`);
    const conversationId = mainConversation(services.db, botId);
    const account = resolveTurn(services.db, conversationId).chain[0]?.account ?? null;
    const pending = await appendDesignedSoul(
      services,
      botId,
      `designer-apply:${card.message}:${proposal.id}`,
      soulSections(template, notDo, account, proposal.howIWork ?? []),
    );
    attachHistory(services, {
      packs: card.design.packs,
      projectKeys: proposal.projectKeys,
      toBotId: botId,
      now,
    });
    postConnectCards(services.db, botId, conversationId, connectors, now);
    createProposalRoutine(services.db, botId, routine, job, enabled, now);
    return {
      ...proposal,
      state: "added",
      name: bot.name,
      job,
      notDo,
      connectors,
      routine,
      ...(pending ? { error: PENDING_NOTE } : {}),
    };
  }
  const name = uniqueName(overrides?.name ?? proposal.name, listBots(services.db).bots);
  const id = uniqueBotId(services.db, name);
  const model = overrides?.model ?? null;
  createBot(
    services.db,
    {
      id,
      name,
      appearance: { role: template.role },
      chain: model === null ? [] : [model],
    },
    now,
  );
  services.db
    .prepare("UPDATE bots SET permission_mode = 'guarded', allowlist = '[]' WHERE id = ?")
    .run(id);
  await provisionBotFolder(services.dataDir, id, name, namedInstructions(template.instructions, name));
  await linkMemory(services, id);
  const conversationId = mainConversation(services.db, id);
  const account = model?.account ?? resolveTurn(services.db, conversationId).chain[0]?.account ?? null;
  const { pending } = await writeDesignedSoul(services, {
    botId: id,
    key: `designer-apply:${card.message}:${proposal.id}`,
    sections: soulSections(template, notDo, account, proposal.howIWork ?? []),
  });
  attachHistory(services, {
    packs: card.design.packs,
    projectKeys: proposal.projectKeys,
    toBotId: id,
    now,
  });
  postConnectCards(services.db, id, conversationId, connectors, now);
  createProposalRoutine(services.db, id, routine, job, enabled, now);
  return {
    ...proposal,
    state: "created",
    name,
    job,
    notDo,
    connectors,
    routine,
    createdBotId: id,
    ...(pending ? { error: PENDING_NOTE } : {}),
  };
}

function soulSections(
  template: (typeof BOT_TEMPLATES)[number],
  notDo: readonly string[],
  account: string | null,
  extraHow: readonly string[],
): { section: SoulSection; text: string }[] {
  const how = [...template.soul.howIWork, ...extraHow];
  const filtered =
    template.id === "coder" && !claudeHasPstack(account)
      ? how.filter((line) => !line.includes("/pstack:poteto-mode"))
      : how;
  return [
    { section: "role", text: template.role },
    { section: "in-scope", text: template.soul.inScope.join("\n") },
    { section: "out-of-scope", text: [...template.soul.outOfScope, ...notDo].join("\n") },
    { section: "how-i-work", text: filtered.join("\n") },
  ];
}

async function applyFinding(
  services: Services,
  proposal: DesignProposal,
  now: string,
): Promise<DesignProposal> {
  if (proposal.id.startsWith("finding-scope-")) {
    const botId = proposal.existingBotId;
    if (botId === undefined) throw new MethodError("invalid_params", "a scope finding has no bot");
    const bot = readBot(services.db, botId);
    if (bot === null) throw new MethodError("not_found", `no bot ${botId}`);
    const lines = proposal.notDo
      .map((line) => sanitizeNever(line))
      .filter((line): line is string => line !== null);
    const pending =
      lines.length === 0
        ? false
        : await appendDesignedSoul(services, botId, `designer-finding:${proposal.id}`, [
            { section: "out-of-scope", text: lines.join("\n") },
          ]);
    return {
      ...proposal,
      state: "applied",
      name: bot.name,
      ...(pending ? { error: PENDING_NOTE } : {}),
    };
  }
  if (proposal.id.startsWith("finding-routine-")) {
    const routineId = proposal.id.slice("finding-routine-".length);
    updateRoutine(
      services.db,
      { kind: "local" },
      { id: routineId, enabled: false, key: `designer-finding:${proposal.id}` },
      new Date(now),
    );
    return { ...proposal, state: "applied" };
  }
  if (proposal.id.startsWith("finding-merge-")) {
    const fromBotId = proposal.id.slice("finding-merge-".length);
    const toBotId = proposal.existingBotId;
    if (toBotId === undefined) throw new MethodError("invalid_params", "a merge finding has no bot");
    const moved = moveAttachedProjects(services, {
      fromBotId,
      toBotId,
      projectKeys: proposal.projectKeys,
      now,
    });
    return {
      ...proposal,
      state: "applied",
      ...(moved === 0 ? { error: "No project moved" } : {}),
    };
  }
  throw new MethodError("invalid_params", "unknown finding");
}

async function appendDesignedSoul(
  services: Services,
  botId: string,
  key: string,
  additions: readonly { section: SoulSection; text: string }[],
): Promise<boolean> {
  const current = readSoulSnapshot(services.dataDir, botId);
  const sections: { section: SoulSection; text: string }[] = [];
  for (const addition of additions) {
    const existing = current[addition.section]
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    const missing = addition.text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !existing.includes(line));
    if (missing.length === 0) continue;
    sections.push({ section: addition.section, text: [...existing, ...missing].join("\n") });
  }
  if (sections.length === 0) return false;
  const { pending } = await writeDesignedSoul(services, { botId, key, sections });
  return pending;
}

function allowedConnectors(db: DatabaseSync, requested: readonly string[]): string[] {
  const allowed = new Set([
    ...connectorCatalogIds(),
    ...listConnectors(db).connectors.map((connector) => connector.id),
  ]);
  return requested.filter((connector) => allowed.has(connector));
}

function postConnectCards(
  db: DatabaseSync,
  botId: string,
  conversationId: string,
  connectors: readonly string[],
  now: string,
): void {
  for (const connector of connectors) {
    proposeConnectCard(db, { botId, conversationId, turnId: null }, connector, null, now);
  }
}

function createProposalRoutine(
  db: DatabaseSync,
  botId: string,
  routine: DesignProposal["routine"],
  job: string,
  enabled: boolean,
  now: string,
): void {
  if (routine === null) return;
  createRoutine(
    db,
    { kind: "local" },
    {
      id: randomUUID(),
      bot: botId,
      name: routine.name,
      prompt: job,
      schedule: routine.schedule,
      enabled,
    },
    new Date(now),
  );
}

function claudeHasPstack(account: string | null): boolean {
  if (account === null) return false;
  const home = claudeHomePath(account);
  if (home === null) return false;
  try {
    const settings = JSON.parse(readFileSync(join(home, "settings.json"), "utf8")) as {
      enabledPlugins?: Record<string, unknown>;
    };
    return Object.entries(settings.enabledPlugins ?? {}).some(
      ([id, enabled]) => enabled === true && id.startsWith("pstack@"),
    );
  } catch {
    return false;
  }
}

async function linkMemory(services: Services, botId: string): Promise<void> {
  if (services.vault === undefined) return;
  try {
    await linkAllBotMemory(services, await services.vault.current(), botId);
  } catch {
    return;
  }
}

function readDesignCard(db: DatabaseSync, id: string): Card {
  const message = readProtocolMessage(db, id);
  if (message === null || message.kind !== "assistant" || message.design === undefined) {
    throw new MethodError("not_found", `no design card ${id}`);
  }
  const row = db.prepare("SELECT data FROM messages WHERE id = ?").get(id);
  const data = row === undefined ? {} : (JSON.parse(text(row, "data")) as Record<string, unknown>);
  return { message: id, data, design: message.design };
}

function selectProposals(design: DesignCard, params: Params<"designer.apply">): DesignProposal[] {
  if (params.all === true) return design.proposals.filter((proposal) => proposal.state === "proposed");
  if (params.proposal !== undefined) {
    const found = design.proposals.find((proposal) => proposal.id === params.proposal);
    if (found === undefined) throw new MethodError("not_found", `no proposal ${params.proposal}`);
    return found.state === "proposed" ? [found] : [];
  }
  const first = design.proposals.find((proposal) => proposal.state === "proposed");
  return first === undefined ? [] : [first];
}

function storeDesign(
  db: DatabaseSync,
  id: string,
  data: Record<string, unknown>,
  design: DesignCard,
  now: string,
): void {
  db.prepare("UPDATE messages SET data = ? WHERE id = ?").run(JSON.stringify({ ...data, design }), id);
  appendEvent(db, { type: "message", ref: id, createdAt: now });
}

function mainConversation(db: DatabaseSync, botId: string): string {
  const row = db
    .prepare("SELECT id FROM conversations WHERE bot_id = ? AND kind = 'main' ORDER BY created_at, id LIMIT 1")
    .get(botId);
  if (row === undefined) throw new MethodError("not_found", `no main conversation for ${botId}`);
  return text(row, "id");
}

function uniqueBotId(db: DatabaseSync, name: string): string {
  const base = slugify(name) || "bot";
  if (!botRowExists(db, base)) return base;
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${base}-${String(suffix)}`;
    if (!botRowExists(db, candidate)) return candidate;
  }
}

function botRowExists(db: DatabaseSync, id: string): boolean {
  return db.prepare("SELECT 1 FROM bots WHERE id = ?").get(id) !== undefined;
}

function actor(caller: Caller): string {
  if (caller.kind === "bot") return `bot:${caller.botId}`;
  if (caller.kind === "device") return `device:${caller.id}`;
  return "local";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function recall<T>(map: WeakMap<DatabaseSync, Map<string, T>>, db: DatabaseSync, key: string): T | null {
  return map.get(db)?.get(key) ?? null;
}

function remember<T>(map: WeakMap<DatabaseSync, Map<string, T>>, db: DatabaseSync, key: string, value: T): void {
  let keys = map.get(db);
  if (keys === undefined) {
    keys = new Map<string, T>();
    map.set(db, keys);
  }
  if (keys.size >= KEY_LIMIT && !keys.has(key)) {
    const oldest = keys.keys().next().value;
    if (oldest !== undefined) keys.delete(oldest);
  }
  keys.set(key, value);
}