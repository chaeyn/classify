import type { DatabaseSync } from "node:sqlite";
import { APIError, noul, TypeSafeClient, type JsonValue, type Questions } from "@typesafe-ai/sdk";
import type { TypesafeState } from "@chaeyn/maru-protocol";
import { lockedError, rethrowSeal } from "../accounts/accounts.js";
import { textOrNull } from "../db/rows.js";
import { MethodError } from "../protocol/errors.js";
import type { FetchLike } from "../providers/types.js";
import type { SecretStore } from "../secrets/store.js";

export const TYPESAFE_SECRET = "typesafe";
export const JEV_TIMEOUT_MS = 3000;
const CHECK_KEY = "typesafe.key";
const MESSAGE_MAX = 300;

export interface JevAnswer {
  readonly choice?: string;
  readonly probabilities?: Readonly<Record<string, number>>;
  readonly noul?: number;
}

export interface JevUsage {
  readonly input: number | null;
  readonly output: number | null;
}

export interface JevResult {
  readonly answers: Readonly<Record<string, JevAnswer>>;
  readonly model: string;
  readonly usage: JevUsage;
}

export type JevState = { readonly [key: string]: JsonValue };

export interface JevClient {
  ask(state: JevState, questions: Questions, signal: AbortSignal): Promise<JevResult>;
}

export type JevFactory = (key: string, fetch: FetchLike) => JevClient;

const typesafeClient: JevFactory = (key, fetch) => {
  const client = new TypeSafeClient({ apiKey: key, fetch, timeout: JEV_TIMEOUT_MS, retry: { maxRetries: 0 }, logLevel: "off" });
  return {
    async ask(state, questions, signal) {
      const result = await client.systemOne({ state, questions }, { signal });
      return {
        answers: result.answers as Readonly<Record<string, JevAnswer>>,
        model: result.model,
        usage: { input: result.usage.input_tokens, output: result.usage.output_tokens },
      };
    },
  };
};

let jevFactory: JevFactory = typesafeClient;

export function setJevFactory(next: JevFactory | null): void {
  jevFactory = next ?? typesafeClient;
}

export function jevClient(key: string, fetch: FetchLike): JevClient {
  return jevFactory(key, fetch);
}

interface TypesafeServices {
  readonly db: DatabaseSync;
  readonly secrets: SecretStore;
  readonly fetch: FetchLike;
  readonly now: () => Date;
}

type KeyCheck = "ok" | "invalid";

interface CheckRecord {
  readonly check: KeyCheck;
  readonly at: string;
  readonly last4: string | null;
}

export function refusedKey(error: unknown): boolean {
  return error instanceof APIError && (error.status === 401 || error.status === 403);
}

function lastFour(key: string): string | null {
  return key.length >= 12 ? key.slice(-4) : null;
}

export function recordKeyCheck(db: DatabaseSync, key: string, check: KeyCheck, now: Date): void {
  const record: CheckRecord = { check, at: now.toISOString(), last4: lastFour(key) };
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(
    CHECK_KEY,
    JSON.stringify(record),
  );
}

function readCheck(db: DatabaseSync, key: string): CheckRecord | null {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(CHECK_KEY);
  const raw = row === undefined ? null : textOrNull(row, "value");
  if (raw === null) return null;
  try {
    const value = JSON.parse(raw) as Partial<CheckRecord>;
    if ((value.check !== "ok" && value.check !== "invalid") || typeof value.at !== "string") return null;
    if ((value.last4 ?? null) !== lastFour(key)) return null;
    return { check: value.check, at: value.at, last4: value.last4 ?? null };
  } catch {
    return null;
  }
}

async function storedKey(secrets: SecretStore): Promise<string | null> {
  if (secrets.locked()) throw lockedError(secrets);
  try {
    const key = await secrets.get(TYPESAFE_SECRET);
    return key === null || key.length === 0 ? null : key;
  } catch (error) {
    rethrowSeal(error);
  }
}

function stateOf(db: DatabaseSync, key: string | null): TypesafeState {
  if (key === null) return { status: "none" };
  const last4 = lastFour(key);
  const record = readCheck(db, key);
  return {
    status: record?.check === "invalid" ? "invalid" : "set",
    ...(last4 === null ? {} : { last4 }),
    ...(record?.check === "ok" ? { checkedAt: record.at } : {}),
  };
}

type Probe = { readonly outcome: "ok" } | { readonly outcome: "refused"; readonly message: string };

async function probe(key: string, fetch: FetchLike): Promise<Probe> {
  try {
    await jevClient(key, fetch).ask(
      { purpose: "key check" },
      { check: noul("Is this a short check that the key works?") },
      AbortSignal.timeout(JEV_TIMEOUT_MS * 2),
    );
    return { outcome: "ok" };
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    const message = raw.split(key).join("••••").slice(0, MESSAGE_MAX);
    if (refusedKey(error)) return { outcome: "refused", message };
    throw new MethodError("unavailable", `TypeSafe could not be reached: ${message}`);
  }
}

export async function readTypesafe(services: TypesafeServices): Promise<TypesafeState> {
  return stateOf(services.db, await storedKey(services.secrets));
}

export async function setTypesafe(services: TypesafeServices, apiKey: string): Promise<TypesafeState> {
  if (services.secrets.locked()) throw lockedError(services.secrets);
  const result = await probe(apiKey, services.fetch);
  if (result.outcome === "refused") throw new MethodError("invalid_params", `TypeSafe refused the key: ${result.message}. Nothing was saved.`);
  try {
    await services.secrets.put(TYPESAFE_SECRET, apiKey);
  } catch (error) {
    rethrowSeal(error);
  }
  recordKeyCheck(services.db, apiKey, "ok", services.now());
  return stateOf(services.db, apiKey);
}

export async function testTypesafe(services: TypesafeServices): Promise<TypesafeState> {
  const key = await storedKey(services.secrets);
  if (key === null) throw new MethodError("invalid_params", "no TypeSafe key is set");
  const result = await probe(key, services.fetch);
  recordKeyCheck(services.db, key, result.outcome === "ok" ? "ok" : "invalid", services.now());
  return stateOf(services.db, key);
}

export async function removeTypesafe(services: TypesafeServices): Promise<TypesafeState> {
  if (services.secrets.locked()) throw lockedError(services.secrets);
  try {
    await services.secrets.delete(TYPESAFE_SECRET);
  } catch (error) {
    rethrowSeal(error);
  }
  services.db.prepare("DELETE FROM settings WHERE key = ?").run(CHECK_KEY);
  return { status: "none" };
}
