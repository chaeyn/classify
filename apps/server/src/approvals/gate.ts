import type { MethodName, Params } from "@chaeyn/classify-protocol";
import { deletedWithKey } from "../bots/bots.js";
import {
  botApplyResult,
  botLabel,
  describeBotApply,
  describeTeamUpdatePlan,
  guardBotApply,
  guardBotDelete,
  guardTeamDelete,
  guardTeamUpdate,
  requireFullBot,
  teamLabel,
} from "../bots/changes.js";
import { planTeamUpdate, teamDeletedWithKey } from "../conversations/teams.js";
import { CONNECTOR_CHANGE_METHODS } from "../permissions/changes.js";
import { decide } from "../permissions/decide.js";
import { MethodError } from "../protocol/errors.js";
import { isQuickConversation, QUICK_REFUSAL } from "../quick/context.js";
import { readDesignerBotId } from "../designer/state.js";
import type { Caller, Services } from "../protocol/dispatch.js";
import { writeAudit } from "./audit.js";
import { APPROVAL_EXPIRED } from "./constants.js";
import { requestApproval } from "./store.js";
import { assertTurnConversation, TURN_TOKEN_ENV } from "./token.js";

const BOT_READS: ReadonlySet<string> = new Set([
  "bot.list",
  "conversation.read",
  "device.list",
  "agent.list",
  "pin.list",
  "pin.set",
  "run.list",
  "terminal.open",
  "account.list",
  "model.list",
  "websearch.get",
  "connector.list",
  "plugin.catalog",
  "settings.get",
  "bot.soul.get",
  "bot.soul.update",
  "bot.soul.history",
  "team.routeLog",
  "team.memory.read",
  "team.memory.change",
  "team.routing.read",
  "team.routing.change",
  "env.list",
  "memory.list",
  "memory.status",
  "memory.read",
  "memory.save",
  "memory.correct",
  "memory.retire",
  "memory.restore",
  "memory.recall",
  "memory.diagnose",
]);

const ROUTINE_METHODS: ReadonlySet<string> = new Set([
  "routine.list",
  "routine.create",
  "routine.update",
  "routine.delete",
  "routine.run",
]);

const HOOK_METHODS: ReadonlySet<string> = new Set(["hook.list", "hook.create", "hook.update", "hook.delete"]);

const WAKE_METHODS: ReadonlySet<string> = new Set(["wake.list", "wake.create", "wake.cancel"]);

const TODO_METHODS: ReadonlySet<string> = new Set(["todo.list", "todo.add", "todo.set", "todo.remove"]);

const WORKER_METHODS: ReadonlySet<string> = new Set([
  "worker.list",
  "worker.start",
  "worker.update",
  "worker.finish",
  "worker.inbox",
  "worker.steer",
  "worker.stop",
  "worker.rerun",
  "worker.dismiss",
  "worker.switch",
]);

const DESKTOP_METHODS: ReadonlySet<string> = new Set([
  "desktop.list",
  "desktop.start",
  "desktop.stop",
  "desktop.call",
]);

const SETTINGS_ASK: ReadonlySet<string> = new Set([
  "device.add",
  "device.rename",
  "device.revoke",
  "agent.connect",
  "account.add",
  "account.remove",
  "adapter.key.set",
  ...CONNECTOR_CHANGE_METHODS,
  "plugin.install",
  "plugin.remove",
  "settings.update",
]);

const SECRET_KEYS: ReadonlySet<string> = new Set([
  "apiKey",
  "token",
  "passphrase",
  "password",
  "secret",
  "refreshToken",
  TURN_TOKEN_ENV,
]);

const QUICK_SEARCH_METHODS: ReadonlySet<string> = new Set([
  "connector.call",
  "connector.search",
  "web.search",
  "history.search",
]);

const WORKER_MEMORY_METHODS: ReadonlySet<string> = new Set([
  "memory.recall",
  "memory.read",
  "memory.diagnose",
]);

const INSPECT_METHODS: ReadonlySet<string> = new Set([
  "inspect.turns",
  "inspect.queue",
  "inspect.conversations",
  "inspect.thread",
  "inspect.worker",
  "inspect.logs",
]);

export const WORKER_REFUSAL = "A Worker can call only read-only search, memory, and inspect commands.";

const BOT_MANAGE_METHODS: ReadonlySet<string> = new Set([
  "bot.create",
  "bot.update",
  "bot.delete",
  "bot.apply",
  "team.create",
  "team.update",
  "team.delete",
]);

function setsDuplexHooks(method: string, params: unknown): boolean {
  return method === "settings.update" && typeof params === "object" && params !== null && Object.hasOwn(params, "voiceDuplex");
}

export async function gateBot(services: Services, caller: Caller, method: string, params: unknown): Promise<void> {
  if (caller.kind !== "bot") return;
  if (setsDuplexHooks(method, params)) {
    throw new MethodError("forbidden", "a bot cannot set duplex call hooks");
  }
  if (caller.workerId !== undefined) {
    if (!QUICK_SEARCH_METHODS.has(method) && !WORKER_MEMORY_METHODS.has(method) && !INSPECT_METHODS.has(method)) {
      throw new MethodError("forbidden", WORKER_REFUSAL);
    }
    return;
  }
  if (isQuickConversation(services.db, caller.conversationId)) {
    if (!QUICK_SEARCH_METHODS.has(method)) throw new MethodError("forbidden", QUICK_REFUSAL);
    return;
  }
  if (!INSPECT_METHODS.has(method)) {
    const named = conversationOf(params);
    if (named !== null) assertTurnConversation(caller.conversationId, named);
  }
  if (method.startsWith("designer.")) {
    const designer = readDesignerBotId(services.db);
    if (
      designer !== null &&
      caller.botId === designer &&
      (method === "designer.recommend" || method === "designer.sources")
    ) {
      return;
    }
    throw new MethodError("forbidden", "only Designer can call this");
  }
  if (BOT_MANAGE_METHODS.has(method)) {
    await gateBotManagement(services, caller, method, params);
    return;
  }
  if (
    method === "conversation.post" ||
    method === "bot.message" ||
    method === "team.handoff" ||
    method === "message.react" ||
    method === "connector.propose" ||
    method === "connector.call" ||
    method === "connector.search" ||
    method === "web.search" ||
    method === "history.search" ||
    method === "device.exec" ||
    method === "terminal.new" ||
    method === "device.find" ||
    method === "device.read" ||
    method === "device.pull" ||
    method === "device.push" ||
    BOT_READS.has(method) ||
    INSPECT_METHODS.has(method) ||
    ROUTINE_METHODS.has(method) ||
    HOOK_METHODS.has(method) ||
    WAKE_METHODS.has(method) ||
    TODO_METHODS.has(method) ||
    WORKER_METHODS.has(method) ||
    DESKTOP_METHODS.has(method)
  ) {
    return;
  }
  if (method === "connection.add") {
    throw new MethodError("forbidden", "a bot cannot add a connection");
  }
  if (!SETTINGS_ASK.has(method)) {
    throw new MethodError("forbidden", "a bot cannot call this");
  }
  const decision = decide(
    "guarded",
    {
      tool: method,
      effect: "command",
      contained: false,
      command: null,
      alwaysAsk: false,
      settingsChange: true,
      review: null,
      connector: null,
    },
    { allowlist: [], orchestrator: caller.orchestrator },
  );
  if (decision === "deny") {
    throw new MethodError("forbidden", "only the orchestrator bot can change settings");
  }
  if (decision === "allow") return;
  await approved(services, caller, method, `Settings: ${method}`, publicParams(params));
}

async function gateBotManagement(
  services: Services,
  caller: Extract<Caller, { kind: "bot" }>,
  method: string,
  params: unknown,
): Promise<void> {
  const db = services.db;
  requireFullBot(db, caller);
  if (method === "bot.delete") {
    const p = params as Params<"bot.delete">;
    if (deletedWithKey(db, p.key, p.id)) return;
    guardBotDelete(db, caller, p);
    await approved(services, caller, method, `delete bot ${botLabel(db, p.id)}`, publicParams(params));
    return;
  }
  if (method === "team.delete") {
    const p = params as Params<"team.delete">;
    if (teamDeletedWithKey(db, p.key, p.id)) return;
    guardTeamDelete(db, caller, p);
    await approved(services, caller, method, `delete team ${teamLabel(db, p.id)}`, publicParams(params));
    return;
  }
  if (method === "team.update") {
    const p = params as Params<"team.update">;
    const plan = planTeamUpdate(db, p);
    if (plan.removed.length === 0) return;
    guardTeamUpdate(db, caller, p, plan);
    await approved(services, caller, method, describeTeamUpdatePlan(db, plan), publicParams(params));
    return;
  }
  if (method === "bot.apply") {
    const p = params as Params<"bot.apply">;
    if (botApplyResult(db, p.key) !== null) return;
    guardBotApply(db, caller, p.changes);
    const card = describeBotApply(db, p.changes);
    await approved(services, caller, method, card.summary, card.detail);
  }
}

async function approved(
  services: Services,
  caller: Extract<Caller, { kind: "bot" }>,
  method: string,
  summary: string,
  detail: string,
): Promise<void> {
  const answer = await requestApproval({
    db: services.db,
    hub: services.hub,
    now: services.now().toISOString(),
    botId: caller.botId,
    conversationId: caller.conversationId,
    turnId: caller.turnId,
    tool: method,
    summary,
    detail,
    actor: `bot:${caller.botId}`,
  });
  if (answer === "allow") return;
  if (answer === "expire") throw new MethodError("forbidden", APPROVAL_EXPIRED);
  throw new MethodError("forbidden", "the approval was denied");
}

export function noteBotChange(services: Services, caller: Caller, method: MethodName): void {
  if (caller.kind !== "bot") return;
  if (method.startsWith("plugin.")) return;
  if (!SETTINGS_ASK.has(method)) return;
  const action = method.startsWith("connector.") || method.startsWith("connection.") ? "connector.change" : "settings.change";
  writeAudit(services.db, services.now().toISOString(), `bot:${caller.botId}`, action, method);
}

function conversationOf(params: unknown): string | null {
  if (typeof params !== "object" || params === null) return null;
  const value = (params as Record<string, unknown>)["conversation"];
  return typeof value === "string" ? value : null;
}

function publicParams(params: unknown): string {
  const json = JSON.stringify(redact(params));
  return json.length <= 2000 ? json : `${json.slice(0, 2000)}…`;
}

function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => redact(item));
  if (typeof value !== "object" || value === null) return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = SECRET_KEYS.has(key) ? "[redacted]" : redact(item);
  }
  return out;
}
