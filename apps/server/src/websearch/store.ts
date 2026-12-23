import type { DatabaseSync } from "node:sqlite";
import {
  WEB_SEARCH_PROVIDERS,
  type Params,
  type WebSearchProvider,
  type WebSearchProviderName,
  type WebSearchState,
} from "@chaeyn/classify-protocol";
import { lockedError, readAccount, rethrowSeal } from "../accounts/accounts.js";
import { withTransaction } from "../db/database.js";
import { int, text, textOrNull } from "../db/rows.js";
import { MethodError } from "../protocol/errors.js";
import type { FetchLike } from "../providers/types.js";
import type { SecretStore } from "../secrets/store.js";
import { PROVIDERS, type SearchCredential } from "./providers.js";
import { checkProvider } from "./check.js";

interface StoredProvider {
  readonly provider: WebSearchProviderName;
  readonly baseUrl: string | null;
  readonly account: string | null;
  readonly last4: string | null;
}

interface WebSearchServices {
  readonly db: DatabaseSync;
  readonly secrets: SecretStore;
  readonly fetch: FetchLike;
  readonly now: () => Date;
}

export function webSearchSecretId(provider: WebSearchProviderName): string {
  return `websearch:${provider}`;
}

function isWebSearchProvider(value: string): value is WebSearchProviderName {
  return (WEB_SEARCH_PROVIDERS as readonly string[]).includes(value);
}

export function listStoredProviders(db: DatabaseSync): StoredProvider[] {
  return db
    .prepare("SELECT provider, base_url, account_id, last4 FROM web_search_providers ORDER BY ord, provider")
    .all()
    .flatMap((row) => {
      const provider = text(row, "provider");
      if (!isWebSearchProvider(provider)) return [];
      return [{ provider, baseUrl: textOrNull(row, "base_url"), account: textOrNull(row, "account_id"), last4: textOrNull(row, "last4") }];
    });
}

function day(now: Date): string {
  return now.toISOString().slice(0, 10);
}

export function recordSearch(db: DatabaseSync, provider: WebSearchProviderName, now: Date): void {
  db.prepare(
    "INSERT INTO web_search_usage (provider, day, count) VALUES (?, ?, 1) ON CONFLICT (provider, day) DO UPDATE SET count = count + 1",
  ).run(provider, day(now));
}

export function searchCounts(db: DatabaseSync, provider: WebSearchProviderName, now: Date): { month: number; today: number } {
  const today = day(now);
  const row = db
    .prepare(
      "SELECT COALESCE(SUM(count), 0) AS month, COALESCE(SUM(CASE WHEN day = ? THEN count ELSE 0 END), 0) AS today FROM web_search_usage WHERE provider = ? AND day >= ?",
    )
    .get(today, provider, `${today.slice(0, 7)}-01`);
  return row === undefined ? { month: 0, today: 0 } : { month: int(row, "month"), today: int(row, "today") };
}

function googleKeyAccount(db: DatabaseSync, id: string | null): string | null {
  if (id === null) return null;
  const account = readAccount(db, id);
  return account !== null && account.kind === "api-key" && account.provider === "google" ? account.id : null;
}

export function readWebSearch(db: DatabaseSync, now: Date): WebSearchState {
  return {
    providers: listStoredProviders(db).map((stored): WebSearchProvider => {
      const spec = PROVIDERS[stored.provider];
      const ready = stored.provider === "google" ? googleKeyAccount(db, stored.account) !== null : true;
      return {
        provider: stored.provider,
        ready,
        ...searchCounts(db, stored.provider, now),
        free: spec.free,
        dailyCap: spec.dailyCap,
        ...(stored.last4 === null ? {} : { last4: stored.last4 }),
        ...(stored.baseUrl === null ? {} : { baseUrl: stored.baseUrl }),
        ...(stored.account === null ? {} : { account: stored.account }),
      };
    }),
  };
}

export async function credentialFor(
  db: DatabaseSync,
  secrets: SecretStore,
  stored: StoredProvider,
): Promise<SearchCredential | null> {
  if (secrets.locked()) throw lockedError(secrets);
  const read = async (id: string): Promise<string | null> => {
    try {
      return await secrets.get(id);
    } catch (error) {
      rethrowSeal(error);
    }
  };
  if (stored.provider === "searxng") {
    if (stored.baseUrl === null) return null;
    return { kind: "url", baseUrl: stored.baseUrl, token: await read(webSearchSecretId("searxng")) };
  }
  const id = stored.provider === "google" ? googleKeyAccount(db, stored.account) : webSearchSecretId(stored.provider);
  const apiKey = id === null ? null : await read(id);
  return apiKey === null ? null : { kind: "key", apiKey };
}

function lastFour(value: string): string | null {
  return value.length >= 12 ? value.slice(-4) : null;
}

async function seal(secrets: SecretStore, id: string, value: string | null): Promise<void> {
  if (secrets.locked()) throw lockedError(secrets);
  try {
    if (value === null) await secrets.delete(id);
    else await secrets.put(id, value);
  } catch (error) {
    rethrowSeal(error);
  }
}

function upsert(db: DatabaseSync, stored: StoredProvider, now: Date): void {
  withTransaction(db, () => {
    const exists = db.prepare("SELECT 1 FROM web_search_providers WHERE provider = ?").get(stored.provider) !== undefined;
    if (exists) {
      db.prepare("UPDATE web_search_providers SET base_url = ?, account_id = ?, last4 = ?, updated_at = ? WHERE provider = ?").run(
        stored.baseUrl,
        stored.account,
        stored.last4,
        now.toISOString(),
        stored.provider,
      );
      return;
    }
    const next = db.prepare("SELECT COALESCE(MAX(ord), -1) + 1 AS next FROM web_search_providers").get();
    db.prepare(
      "INSERT INTO web_search_providers (provider, ord, base_url, account_id, last4, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).run(stored.provider, next === undefined ? 0 : int(next, "next"), stored.baseUrl, stored.account, stored.last4, now.toISOString());
  });
}

export async function saveSearchKey(
  services: WebSearchServices,
  provider: "exa" | "brave" | "tavily",
  apiKey: string,
): Promise<void> {
  await checkProvider(provider, { kind: "key", apiKey }, services.fetch);
  await seal(services.secrets, webSearchSecretId(provider), apiKey);
  upsert(services.db, { provider, baseUrl: null, account: null, last4: lastFour(apiKey) }, services.now());
}

export async function setWebSearch(services: WebSearchServices, params: Params<"websearch.set">): Promise<WebSearchState> {
  const now = services.now();
  if (params.provider === "google") {
    if (googleKeyAccount(services.db, params.account) === null) {
      throw new MethodError("invalid_params", `${params.account} is not a Google API-key account; add one in Models first`);
    }
    upsert(services.db, { provider: "google", baseUrl: null, account: params.account, last4: null }, now);
  } else if (params.provider === "searxng") {
    const token = params.token ?? null;
    await checkProvider("searxng", { kind: "url", baseUrl: params.baseUrl, token }, services.fetch);
    await seal(services.secrets, webSearchSecretId("searxng"), token);
    upsert(services.db, { provider: "searxng", baseUrl: params.baseUrl, account: null, last4: null }, now);
  } else {
    await saveSearchKey(services, params.provider, params.apiKey);
  }
  return readWebSearch(services.db, now);
}

export async function removeWebSearch(services: WebSearchServices, provider: WebSearchProviderName): Promise<WebSearchState> {
  if (provider !== "google") await seal(services.secrets, webSearchSecretId(provider), null);
  services.db.prepare("DELETE FROM web_search_providers WHERE provider = ?").run(provider);
  return readWebSearch(services.db, services.now());
}

export function orderWebSearch(db: DatabaseSync, providers: readonly WebSearchProviderName[], now: Date): WebSearchState {
  const stored = listStoredProviders(db).map((item) => item.provider);
  if (new Set(providers).size !== providers.length) throw new MethodError("invalid_params", "each provider is named once");
  const missing = providers.find((name) => !stored.includes(name));
  if (missing !== undefined) throw new MethodError("invalid_params", `${missing} is not set up`);
  const order = [...providers, ...stored.filter((name) => !providers.includes(name))];
  withTransaction(db, () => {
    const update = db.prepare("UPDATE web_search_providers SET ord = ? WHERE provider = ?");
    order.forEach((name, index) => update.run(index, name));
  });
  return readWebSearch(db, now);
}
