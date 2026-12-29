import type { DatabaseSync } from "node:sqlite";
import {
  modelList,
  parse,
  timestamp,
  type ConcreteChainEntry,
  type ModelInfo,
  type ModelList,
} from "@chaeyn/classify-protocol";
import { appendEvent, withTransaction } from "../db/database.js";
import { int, json, text, textOrNull, type Row } from "../db/rows.js";
import type { ModelListState } from "../db/schema.js";
import { MethodError } from "../protocol/errors.js";
import { DEFAULT_BASE_URL, wireForProvider } from "../providers/index.js";
import { decorateModel, shippedModels, type CatalogFacts } from "./catalog.js";
import { manifestEfforts } from "./chat-default.js";
import { currentManifest, resolveAccountModels } from "./manifest.js";

export const MODEL_LIST_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export const NOT_FETCHED_REASON = "the model list has not been fetched";
export const EMPTY_LIST_ERROR = "the provider returned no models";
export const NO_ENDPOINT_ERROR = "this provider has no model list endpoint";
export const INTERRUPTED_REASON = "the refresh was interrupted";
export const TIMEOUT_ERROR = "the provider did not answer";
export const CATALOG_UPDATED_REASON = "the model catalog was updated";

const MAX_MODELS = 2000;
const MAX_EFFORTS = 16;

const LIVE = new WeakMap<DatabaseSync, Set<string>>();

export function refreshInFlight(db: DatabaseSync, id: string): boolean {
  return LIVE.get(db)?.has(id) === true;
}

export function setRefreshInFlight(db: DatabaseSync, id: string, live: boolean): void {
  let ids = LIVE.get(db);
  if (ids === undefined) {
    ids = new Set();
    LIVE.set(db, ids);
  }
  if (live) ids.add(id);
  else ids.delete(id);
}

type StoredModel = {
  readonly id: string;
  readonly label: string | null;
  readonly efforts: readonly string[];
  readonly contextWindow: number | null;
  readonly fetchedAt: string;
};

export type ListHeader = {
  readonly id: string;
  readonly provider: string;
  readonly kind: string;
  readonly accountStatus: string;
  readonly skipUntil: string | null;
  readonly state: ModelListState;
  readonly error: string | null;
  readonly builtIn: boolean;
  readonly baseUrl: string | null;
};

type ModelWrite = {
  readonly state: ModelListState;
  readonly error: string | null;
  readonly models: readonly StoredModel[] | "keep";
  readonly builtIn?: boolean;
};

export function listModelAccounts(db: DatabaseSync, now: Date, account?: string): { accounts: ModelList[] } {
  if (account !== undefined) {
    const one = readPresented(db, account, now);
    if (one === null) throw new MethodError("not_found", `no account ${account}`);
    return { accounts: [one] };
  }
  const accounts: ModelList[] = [];
  for (const id of accountIds(db)) {
    const presented = readPresented(db, id, now);
    if (presented !== null) accounts.push(presented);
  }
  return { accounts };
}

export function readPresented(db: DatabaseSync, id: string, now: Date): ModelList | null {
  const header = readHeader(db, id);
  if (header === undefined) return null;
  return present(db, header, readModels(db, id), now);
}

export function commitModelList(db: DatabaseSync, id: string, write: ModelWrite, now: string): boolean {
  return withTransaction(db, () => {
    const header = readHeader(db, id);
    if (header === undefined) return false;
    const current = readModels(db, id);
    const nextModels = write.models === "keep" ? current : write.models;
    const builtIn = write.builtIn ?? header.builtIn;
    if (header.state === write.state && header.error === write.error && builtIn === header.builtIn && sameModels(current, nextModels)) {
      return false;
    }
    if (write.models !== "keep") replaceModels(db, id, nextModels);
    db.prepare("UPDATE accounts SET model_list_state = ?, model_list_error = ?, model_list_builtin = ? WHERE id = ?").run(
      write.state,
      write.error,
      builtIn ? 1 : 0,
      id,
    );
    appendEvent(db, { type: "model", ref: id, createdAt: now });
    return true;
  });
}

export function readHeader(db: DatabaseSync, id: string): ListHeader | undefined {
  const row = db
    .prepare(
      "SELECT id, provider, kind, status, skip_until, model_list_state, model_list_error, model_list_builtin, base_url FROM accounts WHERE id = ?",
    )
    .get(id);
  if (row === undefined) return undefined;
  return {
    id: text(row, "id"),
    provider: text(row, "provider"),
    kind: text(row, "kind"),
    accountStatus: text(row, "status"),
    skipUntil: textOrNull(row, "skip_until"),
    state: modelState(text(row, "model_list_state"), id),
    error: textOrNull(row, "model_list_error"),
    builtIn: int(row, "model_list_builtin") === 1,
    baseUrl: textOrNull(row, "base_url"),
  };
}

export function latestFetchedAt(db: DatabaseSync, id: string): string | null {
  let latest: string | null = null;
  for (const model of readModels(db, id)) {
    if (latest === null || model.fetchedAt > latest) latest = model.fetchedAt;
  }
  return latest;
}

export function lastModelEventAt(db: DatabaseSync, id: string): string | null {
  const row = db
    .prepare("SELECT created_at FROM events WHERE type = 'model' AND ref = ? ORDER BY seq DESC LIMIT 1")
    .get(id);
  if (row === undefined) return null;
  return text(row, "created_at");
}

export function normalizeModels(models: readonly ModelInfo[], fetchedAt: string): StoredModel[] {
  const seen = new Set<string>();
  const stored: StoredModel[] = [];
  for (const model of models) {
    if (!isModelId(model.id) || seen.has(model.id)) continue;
    seen.add(model.id);
    const label = model.label !== null && model.label.length >= 1 && model.label.length <= 200 ? model.label : null;
    const decorated = decorateModel({
      id: model.id,
      label,
      efforts: model.efforts.filter((effort) => effort.length >= 1 && effort.length <= 32).slice(0, MAX_EFFORTS),
      contextWindow: model.contextWindow,
      images: model.images,
    });
    stored.push({ ...decorated, fetchedAt });
  }
  stored.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  return stored.slice(0, MAX_MODELS);
}

function present(db: DatabaseSync, header: ListHeader, models: readonly StoredModel[], now: Date): ModelList {
  const fetchedAt = latestOf(models);
  const aged = fetchedAt === null || olderThan(fetchedAt, now, MODEL_LIST_MAX_AGE_MS);
  const catalogNewer = catalogNewerThanList(header, fetchedAt);
  const builtIn =
    header.builtIn || (wireForProvider(header.provider) === undefined && shippedModels(header.provider) !== null && models.length > 0);
  const info = modelChoices(header.provider, models, now, {
    gateway: isAnthropicGateway(header),
    subscription: isSubscriptionAccount(header),
  }).map(({ model }) => model);
  const base = { account: header.id, models: info, builtIn, fetchedAt };
  let value: ModelList;
  if (header.state === "refreshing") {
    value = refreshInFlight(db, header.id)
      ? { state: "refreshing", ...base }
      : { state: "stale", ...base, reason: withDetail(INTERRUPTED_REASON, header.error) };
  } else if (header.state === "failed") {
    value = { state: "failed", ...base, error: header.error && header.error.length > 0 ? header.error : "the model list could not be loaded" };
  } else if (header.state === "stale" || aged || catalogNewer) {
    value = {
      state: "stale",
      ...base,
      reason: catalogNewer && !aged ? CATALOG_UPDATED_REASON : staleReason(fetchedAt, header.error, now),
    };
  } else {
    value = { state: "fresh", ...base };
  }
  const parsed = parse(modelList, value);
  if (!parsed.ok) throw new Error(`stored model list for ${header.id} is not valid`);
  return parsed.value;
}

type ModelChoice = {
  readonly model: ModelInfo;
  readonly sourceIds: readonly string[];
};

function modelChoices(
  provider: string,
  models: readonly StoredModel[],
  now: Date,
  options: { readonly gateway: boolean; readonly subscription: boolean },
): ModelChoice[] {
  return resolveAccountModels(provider, models, currentManifest(), now, options).map((resolved) => {
    const catalog: CatalogFacts = {
      ...(resolved.pricing === undefined ? {} : { pricing: resolved.pricing }),
      ...(resolved.tools === undefined ? {} : { tools: resolved.tools }),
      ...(resolved.family === undefined ? {} : { family: resolved.family }),
      ...(resolved.description === undefined ? {} : { description: resolved.description }),
      ...(resolved.releasedAt === undefined ? {} : { releasedAt: resolved.releasedAt }),
      ...(resolved.images === undefined ? {} : { images: resolved.images }),
    };
    return {
      model: {
        ...decorateModel({
          id: resolved.id,
          label: resolved.label,
          efforts: resolved.efforts.length > 0 ? resolved.efforts : manifestEfforts(resolved.id),
          contextWindow: resolved.contextWindow,
          catalog,
        }),
        name: resolved.name,
        status: resolved.status,
        isNew: resolved.isNew,
      },
      sourceIds: resolved.sourceIds,
    };
  });
}

export function readModelChoices(db: DatabaseSync, account: string): ModelChoice[] | null {
  const header = readHeader(db, account);
  return header === undefined
    ? null
    : modelChoices(header.provider, readModels(db, account), new Date(), {
        gateway: isAnthropicGateway(header),
        subscription: isSubscriptionAccount(header),
      });
}

function isSubscriptionAccount(header: Pick<ListHeader, "kind">): boolean {
  return header.kind === "agent" || header.kind === "chatgpt";
}

function isOfficialAnthropicApiKey(header: Pick<ListHeader, "kind" | "provider" | "baseUrl">): boolean {
  return header.kind === "api-key" && header.provider === "anthropic" && header.baseUrl === null;
}

export function catalogNewerThanList(
  header: Pick<ListHeader, "kind" | "provider" | "baseUrl">,
  fetchedAt: string | null,
): boolean {
  if (!isOfficialAnthropicApiKey(header) || fetchedAt === null) return false;
  const updated = Date.parse(currentManifest().updatedAt);
  const fetched = Date.parse(fetchedAt);
  return Number.isFinite(updated) && Number.isFinite(fetched) && updated > fetched;
}

export function isAnthropicGateway(header: Pick<ListHeader, "provider" | "baseUrl">): boolean {
  if (header.provider !== "anthropic" || header.baseUrl === null) return false;
  const root = header.baseUrl.replace(/\/(v1\/?)?$/, "");
  return `${root}/v1` !== DEFAULT_BASE_URL.anthropic;
}

export function findModelChoice(choices: readonly ModelChoice[], id: string): ModelChoice | undefined {
  return choices.find((choice) => choice.model.id === id || choice.sourceIds.includes(id));
}

export function modelForExecution(db: DatabaseSync, entry: ConcreteChainEntry): string {
  const choice = findModelChoice(readModelChoices(db, entry.account) ?? [], entry.model);
  if (choice === undefined || choice.sourceIds.includes(entry.model)) return entry.model;
  return choice.sourceIds[0] ?? entry.model;
}

function staleReason(fetchedAt: string | null, stored: string | null, now: Date): string {
  if (fetchedAt === null) return stored && stored.length > 0 ? stored : NOT_FETCHED_REASON;
  return withDetail(ageText(fetchedAt, now), stored);
}

function withDetail(reason: string, detail: string | null): string {
  if (detail === null || detail.length === 0 || detail === reason) return reason;
  return `${reason}: ${detail}`;
}

function ageText(fetchedAt: string, now: Date): string {
  const elapsed = now.getTime() - Date.parse(fetchedAt);
  const hours = Math.max(1, Math.floor(elapsed / 3_600_000));
  if (hours < 48) return `the list is ${String(hours)} ${hours === 1 ? "hour" : "hours"} old`;
  const days = Math.floor(hours / 24);
  return `the list is ${String(days)} days old`;
}

function olderThan(iso: string, now: Date, maxAge: number): boolean {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return true;
  return now.getTime() - then >= maxAge;
}

function latestOf(models: readonly StoredModel[]): string | null {
  let latest: string | null = null;
  for (const model of models) {
    if (latest === null || model.fetchedAt > latest) latest = model.fetchedAt;
  }
  return latest;
}

function sameModels(left: readonly StoredModel[], right: readonly StoredModel[]): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index];
    const b = right[index];
    if (a === undefined || b === undefined) return false;
    if (a.id !== b.id || a.label !== b.label || a.fetchedAt !== b.fetchedAt || a.contextWindow !== b.contextWindow) return false;
    if (a.efforts.length !== b.efforts.length || a.efforts.some((effort, i) => effort !== b.efforts[i])) return false;
  }
  return true;
}

function replaceModels(db: DatabaseSync, id: string, models: readonly StoredModel[]): void {
  db.prepare("DELETE FROM models WHERE account_id = ?").run(id);
  const insert = db.prepare(
    `INSERT INTO models (account_id, model_id, name, effort_levels, context_size, fetched_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  for (const model of models) {
    insert.run(id, model.id, model.label ?? model.id, JSON.stringify(model.efforts), model.contextWindow, model.fetchedAt);
  }
}

function readModels(db: DatabaseSync, id: string): StoredModel[] {
  const rows = db
    .prepare(
      `SELECT model_id, name, effort_levels, context_size, fetched_at
       FROM models WHERE account_id = ? ORDER BY model_id`,
    )
    .all(id);
  return rows.map((row) => readModel(row, id));
}

function readModel(row: Row, account: string): StoredModel {
  const id = text(row, "model_id");
  const name = text(row, "name");
  return {
    id,
    label: name === id ? null : name,
    efforts: readEfforts(row, account, id),
    contextWindow: readContext(row, account, id),
    fetchedAt: readTime(row, account, id),
  };
}

function readEfforts(row: Row, account: string, id: string): string[] {
  const value = json(row, "effort_levels");
  if (!Array.isArray(value)) throw new Error(`stored model ${id} on ${account} has bad effort levels`);
  const efforts: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.length < 1 || item.length > 32) {
      throw new Error(`stored model ${id} on ${account} has bad effort levels`);
    }
    efforts.push(item);
  }
  return efforts;
}

function readContext(row: Row, account: string, id: string): number | null {
  const value = row.context_size;
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new Error(`stored model ${id} on ${account} has a bad context size`);
  }
  return value;
}

function readTime(row: Row, account: string, id: string): string {
  const value = text(row, "fetched_at");
  const parsed = parse(timestamp, value);
  if (!parsed.ok) throw new Error(`stored model ${id} on ${account} has a bad fetched-at`);
  return parsed.value;
}

function modelState(value: string, id: string): ModelListState {
  if (value === "fresh" || value === "refreshing" || value === "stale" || value === "failed") return value;
  throw new Error(`stored account ${id} has an unknown model list state`);
}

export function accountIds(db: DatabaseSync): string[] {
  return db
    .prepare("SELECT id FROM accounts ORDER BY label, id")
    .all()
    .map((row) => text(row, "id"));
}

function isModelId(id: string): boolean {
  return id.length >= 1 && id.length <= 200;
}
