import type { DatabaseSync } from "node:sqlite";
import {
  MAX_CHAIN_ENTRIES,
  modelApplyResult,
  parse,
  type Bot,
  type ChainEntry,
  type Conversation,
  type ModelApplyResult,
  type Params,
  type TaskPatch,
} from "@chaeyn/classify-protocol";
import { assertAccount, readBot, readConversation } from "../bots/bots.js";
import { appendEvent, withTransaction } from "../db/database.js";
import { text } from "../db/rows.js";
import { MethodError } from "../protocol/errors.js";
import { applyTaskUpdate, rememberChatModel } from "./tasks.js";

type BotsParams = Extract<Params<"model.apply">, { scope: "bots" }>;
type OverridesParams = Extract<Params<"model.apply">, { scope: "overrides" }>;

export function applyModels(db: DatabaseSync, params: Params<"model.apply">, now: string): ModelApplyResult {
  return withTransaction(db, () => {
    const stored = storedResult(db, params.key);
    if (stored !== null) return stored;
    return params.scope === "bots" ? applyBots(db, params, now) : applyOverrides(db, params, now);
  });
}

function applyBots(db: DatabaseSync, params: BotsParams, now: string): ModelApplyResult {
  rejectDuplicates(params.ids, "bot");
  validateModel(db, params.model);
  const currents: Bot[] = params.ids.map((id) => {
    const current = readBot(db, id);
    if (current === null) throw new MethodError("not_found", `no bot ${id}`);
    return current;
  });
  let changed = 0;
  let tierCleared = 0;
  for (const current of currents) {
    const nextChain = nextBotChain(current.chain, params.model, params.keepFallbacks);
    const nextEffort = params.effort === undefined ? current.effort : params.effort;
    const hadTier = current.tier !== undefined && current.tier !== null;
    const chainChanged = !sameChain(current.chain, nextChain);
    const effortChanged = current.effort !== nextEffort;
    if (!chainChanged && !hadTier && !effortChanged) continue;
    db.prepare("UPDATE bots SET fallback_chain = ?, effort = ?, model_tier = ? WHERE id = ?").run(
      JSON.stringify(nextChain),
      nextEffort,
      null,
      current.id,
    );
    appendEvent(db, { type: "bot", ref: current.id, createdAt: now });
    changed += 1;
    if (hadTier) tierCleared += 1;
  }
  if (params.includesNewBotDefault) {
    const patch: TaskPatch = {
      tier: "default",
      model: params.model,
      ...(params.effort === undefined ? {} : { effort: params.effort }),
    };
    if (applyTaskUpdate(db, patch)) appendEvent(db, { type: "settings", ref: "defaults", createdAt: now });
  }
  const bots = params.ids.map((id) => {
    const bot = readBot(db, id);
    if (bot === null) throw new Error("model apply did not return a bot");
    return bot;
  });
  const result: ModelApplyResult = { scope: "bots", bots, changed, tierCleared };
  saveResult(db, params.key, result, now);
  return result;
}

function applyOverrides(db: DatabaseSync, params: OverridesParams, now: string): ModelApplyResult {
  rejectDuplicates(params.conversations, "conversation");
  validateModel(db, params.model);
  const currents: Conversation[] = params.conversations.map((id) => {
    const current = readConversation(db, id);
    if (current === null) throw new MethodError("not_found", `no conversation ${id}`);
    return current;
  });
  let changed = 0;
  for (const current of currents) {
    const nextModel = params.model;
    const nextEffort = params.effort === undefined ? current.effort : params.effort;
    const modelChanged = !sameModel(current.model, nextModel);
    if (!modelChanged && current.effort === nextEffort) continue;
    db.prepare("UPDATE conversations SET model_override = ?, effort = ? WHERE id = ?").run(
      nextModel === null ? null : JSON.stringify(nextModel),
      nextEffort,
      current.id,
    );
    appendEvent(db, { type: "conversation", ref: current.id, createdAt: now });
    changed += 1;
    if (nextModel !== null && modelChanged) rememberChatModel(db, nextModel, now);
  }
  const conversations = params.conversations.map((id) => {
    const conversation = readConversation(db, id);
    if (conversation === null) throw new Error("model apply did not return a conversation");
    return conversation;
  });
  const result: ModelApplyResult = { scope: "overrides", conversations, changed };
  saveResult(db, params.key, result, now);
  return result;
}

function nextBotChain(current: readonly ChainEntry[], model: ChainEntry, keepFallbacks: boolean): ChainEntry[] {
  if (!keepFallbacks) return [model];
  const tail = current.slice(1).filter((entry) => !sameEntry(entry, model));
  return [model, ...tail].slice(0, MAX_CHAIN_ENTRIES);
}

function validateModel(db: DatabaseSync, model: ChainEntry | null): void {
  if (model !== null && model.account !== undefined) assertAccount(db, model.account);
}

function rejectDuplicates(values: readonly string[], noun: string): void {
  if (new Set(values).size !== values.length) {
    throw new MethodError("invalid_params", `the batch lists the same ${noun} twice`);
  }
}

function storedResult(db: DatabaseSync, key: string): ModelApplyResult | null {
  const row = db.prepare("SELECT result_json FROM model_apply_keys WHERE key = ?").get(key);
  if (row === undefined) return null;
  const parsed = parse(modelApplyResult, JSON.parse(text(row, "result_json")) as unknown);
  if (!parsed.ok) throw new Error("stored model.apply result does not match the protocol");
  return parsed.value;
}

function saveResult(db: DatabaseSync, key: string, result: ModelApplyResult, now: string): void {
  db.prepare("INSERT INTO model_apply_keys (key, result_json, created_at) VALUES (?, ?, ?)").run(
    key,
    JSON.stringify(result),
    now,
  );
}

function sameEntry(left: ChainEntry, right: ChainEntry): boolean {
  return left.account === right.account && left.model === right.model;
}

function sameModel(left: ChainEntry | null, right: ChainEntry | null): boolean {
  if (left === null || right === null) return left === right;
  return sameEntry(left, right);
}

function sameChain(left: readonly ChainEntry[], right: readonly ChainEntry[]): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const leftEntry = left[index];
    const rightEntry = right[index];
    if (leftEntry === undefined || rightEntry === undefined || !sameEntry(leftEntry, rightEntry)) return false;
  }
  return true;
}
