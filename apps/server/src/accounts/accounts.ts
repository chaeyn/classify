import type { DatabaseSync } from "node:sqlite";
import {
  AGENT_ENGINES,
  HTTP_PROVIDERS,
  parse,
  timestamp,
  type Account,
  type Params,
  type Result,
} from "@chaeyn/classify-protocol";
import { appendEvent, withTransaction } from "../db/database.js";
import { text, textOrNull, type Row } from "../db/rows.js";
import { DaemonError } from "../daemon/errors.js";
import { readPrimary } from "../devices/devices.js";
import { commitModelList } from "../models/store.js";
import { syncTaskModels } from "../models/tasks.js";
import { ENGINES, engineRunner } from "../engines/worker.js";
import { MethodError } from "../protocol/errors.js";
import type { SecretStore } from "../secrets/store.js";
import { claudeMainRoute } from "../engines/claude-route.js";
import { CHAT_ENGINES, agentProvider, chatEngineName, closeAgentProcess, subscriptionSignIn } from "../providers/agent/index.js";
import { AgentError } from "../providers/agent/error.js";
import { cancelClaudeLogin, claudeSignInProgress, finishClaudeLogin, logOutClaudeFolder, readClaudeAccountIdentity, startClaudeLogin } from "./claude-login.js";
import {
  antigravityHomePath,
  createAntigravityHome,
  hasAntigravityHome,
  removeAntigravityHome,
} from "./antigravity-homes.js";
import { readAntigravityAccountAuth, readAntigravityAccountIdentity } from "./antigravity-auth.js";
import { claudeHomePath, createClaudeHome, hasClaudeHome, removeClaudeHome, signOutClaudeHome } from "./claude-homes.js";
import { engineAuthMethod, engineTokenEnv, engineTokenId } from "./engine-token.js";
import { closeSignIns, SILENT_PROGRESS, signInKey, type SignInProgress } from "./sign-in.js";
import { clearAccountUsage, readAccountUsage } from "./usage.js";
import {
  Cancelled,
  DEFAULT_BASE_URL,
  ProviderError,
  apiKeyProvider,
  defaultBaseUrl,
  isHttpAccount,
  providerFor,
  wireForProvider,
  type FailureClass,
  type AgentAccount,
  type ChatEngineName,
  type FetchLike,
  type HttpAccount,
  type ModelCatalog,
  type Provider,
  type ProviderAccount,
} from "../providers/index.js";
import {
  CHATGPT_ISSUER,
  CHATGPT_SHARING_SCOPE,
  DYNAMIC_AGENT_CLIENT,
  ChatGptRefreshError,
  ChatGptSignInError,
  loadIssuerKeys,
  refreshChatGpt,
} from "@chaeyn/classify-sign-in";
import { OAuthError, verifyIdToken, type IdTokenClaims } from "./oauth.js";

const COLUMNS = "id, provider, kind, label, base_url, status, error, skip_until, client_id, subject, identity, auth";
const REFRESH_WINDOW_MS = 60_000;
const USAGE_LIMIT_MS = 10 * 60 * 1000;

type SignInReader = (accountId: string) => Promise<boolean>;

let signInReader: SignInReader | null = null;

export function setSubscriptionSignInReader(next: SignInReader | null): void {
  signInReader = next;
}

const refreshTail = new Map<string, Promise<void>>();

export function listAccounts(db: DatabaseSync, now: Date = new Date()): { accounts: Account[] } {
  const accounts = db
    .prepare(`SELECT ${COLUMNS} FROM accounts ORDER BY label, id`)
    .all()
    .map((row) => toAccount(db, row, now));
  return { accounts };
}

export function readAccount(db: DatabaseSync, id: string, now: Date = new Date()): Account | null {
  const row = db.prepare(`SELECT ${COLUMNS} FROM accounts WHERE id = ?`).get(id);
  return row === undefined ? null : toAccount(db, row, now);
}

export async function providerAccountFor(
  db: DatabaseSync,
  secrets: SecretStore,
  id: string,
  options?: { readonly fetch?: FetchLike; readonly now?: Date; readonly turn?: boolean },
): Promise<{ readonly provider: Provider; readonly account: ProviderAccount }> {
  const row = readRow(db, id);
  if (row === undefined) throw new MethodError("not_found", `no account ${id}`);
  if (row.kind === "agent") return agentAccount(db, secrets, row);
  if (row.kind === "chatgpt") return chatgptProviderAccount(db, secrets, row, options);
  const providerName = apiKeyProvider(row.provider);
  const wire = providerName === undefined ? undefined : wireForProvider(providerName);
  if (row.kind !== "api-key" || providerName === undefined || wire === undefined) {
    throw new MethodError("unavailable", "this account has no adapter yet");
  }
  if (secrets.locked()) throw lockedError(secrets);
  let apiKey: string | null;
  try {
    apiKey = await secrets.get(id);
  } catch (error) {
    rethrowSeal(error);
  }
  if (apiKey === null) throw new MethodError("unavailable", "this account has no API key");
  const baseUrl = wire === "messages" ? messagesBaseUrl(row.baseUrl) : (row.baseUrl ?? defaultBaseUrl(providerName));
  if (baseUrl === undefined) throw new MethodError("unavailable", "an openai-compatible account needs a base URL");
  const bearer = row.bearer ? { bearer: true as const } : {};
  if (options?.turn === true && claudeMainRoute({ kind: row.kind, provider: providerName }) === "sdk") {
    return {
      provider: agentProvider,
      account: { id, provider: "claude", wire: "agent", sdk: { apiKey, ...(row.baseUrl === null ? {} : { baseUrl: row.baseUrl }), ...bearer } },
    };
  }
  return {
    provider: providerFor(wire),
    account: {
      id,
      provider: providerName,
      wire,
      baseUrl,
      apiKey,
      ...bearer,
    },
  };
}

export async function listAccountModels(
  db: DatabaseSync,
  loaded: { readonly provider: Provider; readonly account: ProviderAccount },
  fetchImpl: FetchLike,
): Promise<ModelCatalog> {
  const account = loaded.account;
  const gateway = isAnthropicGatewayAccount(account);
  const preferred = gateway && account.bearer !== true ? withCredential(account, true) : account;
  try {
    const catalog = await loaded.provider.models(preferred, { fetch: fetchImpl });
    persistCredential(db, account, preferred);
    return catalog;
  } catch (error) {
    const fallback = credentialFallback(account, preferred, error);
    if (fallback === null) throw error;
    let catalog: ModelCatalog;
    try {
      catalog = await loaded.provider.models(fallback, { fetch: fetchImpl });
    } catch {
      throw error;
    }
    persistCredential(db, account, fallback);
    return catalog;
  }
}

function isAnthropicGatewayAccount(account: ProviderAccount): account is HttpAccount {
  return (
    isHttpAccount(account) &&
    account.wire === "messages" &&
    account.baseUrl !== DEFAULT_BASE_URL.anthropic
  );
}

function withCredential(account: HttpAccount, bearer: boolean): HttpAccount {
  if (bearer) return { ...account, bearer: true };
  const copy: { -readonly [K in keyof HttpAccount]: HttpAccount[K] } = { ...account };
  delete copy.bearer;
  return copy;
}

function credentialFallback(
  account: ProviderAccount,
  attempted: ProviderAccount,
  error: unknown,
): HttpAccount | null {
  if (!(error instanceof ProviderError) || error.status !== 401) return null;
  if (!isAnthropicGatewayAccount(account) || !isHttpAccount(attempted)) return null;
  if (attempted.bearer !== true) return null;
  return withCredential(account, false);
}

function persistCredential(db: DatabaseSync, account: ProviderAccount, used: ProviderAccount): void {
  if (!isAnthropicGatewayAccount(account) || !isHttpAccount(used)) return;
  const wasBearer = account.bearer === true;
  const isBearer = used.bearer === true;
  if (wasBearer === isBearer) return;
  db.prepare("UPDATE accounts SET auth = ? WHERE id = ?").run(isBearer ? "bearer" : null, account.id);
}

function messagesBaseUrl(stored: string | null): string {
  return stored === null ? DEFAULT_BASE_URL.anthropic : `${stored.replace(/\/(v1\/?)?$/, "")}/v1`;
}

export async function addAccount(
  db: DatabaseSync,
  secrets: SecretStore,
  params: Params<"account.add">,
  now: string,
  fetchImpl: FetchLike,
  runEnv?: NodeJS.ProcessEnv,
): Promise<Account> {
  if (params.kind === "chatgpt") return addChatGpt(db, secrets, params, now, fetchImpl);
  if (params.kind === "subscription") return addSubscription(db, secrets, params, now, runEnv);
  if (params.provider === "openai-compatible" && params.baseUrl === undefined) {
    throw new MethodError("unavailable", "an openai-compatible account needs a base URL");
  }
  if (wireForProvider(params.provider) === undefined) {
    throw new MethodError("unavailable", "this account has no adapter yet");
  }
  const existing = readAccount(db, params.id);
  if (existing !== null) {
    if (!secrets.locked()) await repairKey(secrets, params.id, params.apiKey);
    return existing;
  }
  if (secrets.locked()) throw lockedError(secrets);
  try {
    await secrets.put(params.id, params.apiKey);
  } catch (error) {
    rethrowSeal(error);
  }
  try {
    return withTransaction(db, () => insertAccount(db, params, now));
  } catch (error) {
    const stored = readAccount(db, params.id);
    if (stored !== null) return stored;
    await discardKey(secrets, params.id);
    throw error;
  }
}

export async function removeAccount(
  db: DatabaseSync,
  secrets: SecretStore,
  id: string,
  now: string,
): Promise<Record<string, never>> {
  if (secrets.locked()) throw lockedError(secrets);
  const existing = readAccount(db, id);
  if (existing?.kind === "chatgpt") return signOutChatGpt(db, secrets, id, now);
  try {
    await secrets.delete(id);
  } catch (error) {
    rethrowSeal(error);
  }
  clearAccountUsage(db, id);
  if (existing === null) return {};
  const claude = existing.kind === "subscription" && existing.engine === "claude";
  const antigravity = existing.kind === "subscription" && existing.engine === "antigravity";
  if (claude) cancelClaudeLogin(id);
  if (antigravity) closeSignIns(signInKey("antigravity", id));
  await closeAgentProcess(id);
  withTransaction(db, () => {
    db.prepare("DELETE FROM models WHERE account_id = ?").run(id);
    db.prepare("DELETE FROM accounts WHERE id = ?").run(id);
    appendEvent(db, { type: "account", ref: id, createdAt: now });
  });
  if (claude) await signOutClaudeHome(id, (folder) => logOutClaudeFolder(folder));
  if (antigravity) await removeAntigravityHome(id);
  syncTaskModels(db, now);
  return {};
}

export function renameAccount(db: DatabaseSync, id: string, name: string, now: string): Account {
  const label = name.trim();
  if (label.length === 0) throw new MethodError("invalid_params", "the account name is empty");
  const updated = withTransaction(db, () => {
    const row = db.prepare("SELECT label FROM accounts WHERE id = ?").get(id);
    if (row === undefined) return false;
    if (text(row, "label") !== label) {
      db.prepare("UPDATE accounts SET label = ? WHERE id = ?").run(label, id);
      appendEvent(db, { type: "account", ref: id, createdAt: now });
    }
    return true;
  });
  const account = updated ? readAccount(db, id) : null;
  if (account === null) throw new MethodError("not_found", `no account ${id}`);
  return account;
}

export async function testAccount(
  db: DatabaseSync,
  secrets: SecretStore,
  fetchImpl: FetchLike,
  id: string,
  now: string,
  log?: AccountLog,
  runEnv?: NodeJS.ProcessEnv,
): Promise<Result<"account.test">> {
  const row = readRow(db, id);
  if (row === undefined) throw new MethodError("not_found", `no account ${id}`);
  if (row.kind === "agent") {
    if (row.status !== "signed-in") await closeAgentProcess(id);
    const checked = await subscriptionCheck(await agentAccountOf(db, secrets, row));
    if (!checked.signedIn) {
      recordStatus(db, id, "signed-out", null, now);
      if (checked.reason !== undefined) log?.("error", "account.test.status", { account: id, reason: checked.reason });
      return { outcome: "failed", error: checked.reason ?? "signed out" };
    }
    recordStatus(db, id, "signed-in", null, now);
    if (row.provider === "claude" || row.provider === "antigravity") {
      const identity = await accountIdentity(row.provider, id, runEnv).catch(() => null);
      if (identity !== null) recordAccountIdentity(db, id, identity, now);
    }
  }
  const loaded = await providerAccountFor(db, secrets, id, { fetch: fetchImpl, now: new Date(now) });
  try {
    await listAccountModels(db, loaded, fetchImpl);
  } catch (error) {
    if (error instanceof Cancelled) throw error;
    const failure = loaded.provider.classify(error);
    if (failure.failure === "cancelled") throw new Cancelled();
    const message = clip(failure.message);
    if (row.kind === "api-key") {
      recordStatus(db, id, failure.action === "skip" ? "unusable" : undefined, message, now);
    } else {
      recordFailure(db, id, row.kind, failure, message, now);
    }
    return { outcome: "failed", error: message };
  }
  recordStatus(db, id, row.kind === "api-key" ? "ok" : "signed-in", null, now);
  return { outcome: "ok" };
}

function requireAgentRow(db: DatabaseSync, id: string): StoredAccount {
  const row = readRow(db, id);
  if (row === undefined) throw new MethodError("not_found", `no account ${id}`);
  if (row.kind !== "agent" || row.provider !== "claude") throw new MethodError("invalid_params", "only a Claude subscription signs in this way");
  return row;
}

export async function signInAccount(
  db: DatabaseSync,
  id: string,
  runEnv?: NodeJS.ProcessEnv,
  progress?: SignInProgress,
): Promise<Result<"account.signIn">> {
  requireAgentRow(db, id);
  return startClaudeLogin(id, runEnv, progress);
}

export async function signInAccountCode(
  db: DatabaseSync,
  id: string,
  code: string,
  now: () => string,
  runEnv?: NodeJS.ProcessEnv,
): Promise<Result<"account.signIn.code">> {
  requireAgentRow(db, id);
  const progress = claudeSignInProgress(id) ?? SILENT_PROGRESS;
  const finished = await finishClaudeLogin(id, code);
  if (finished.outcome === "failed") return finished;
  await closeAgentProcess(id);
  const checked = await subscriptionCheck({ id, provider: "claude", wire: "agent" });
  if (!checked.signedIn) {
    recordStatus(db, id, "signed-out", null, now());
    const error = checked.reason ?? "Claude Code finished the sign-in but still reports signed out";
    progress.emit("failed", { reason: error });
    return { outcome: "failed", error };
  }
  const at = now();
  const identity = await readClaudeAccountIdentity(id, runEnv).catch(() => null);
  recordStatus(db, id, "signed-in", null, at);
  if (identity !== null) recordAccountIdentity(db, id, identity, at);
  progress.emit("done");
  return { outcome: "ok" };
}

export function cancelSignInAccount(db: DatabaseSync, id: string): Record<string, never> {
  requireAgentRow(db, id);
  cancelClaudeLogin(id);
  return {};
}

function insertAccount(db: DatabaseSync, params: Extract<Params<"account.add">, { kind: "api-key" }>, now: string): Account {
  const already = readAccount(db, params.id);
  if (already !== null) return already;
  db.prepare(
    `INSERT INTO accounts (
      id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
    ) VALUES (?, ?, 'api-key', ?, ?, 'unknown', NULL, 'stale', NULL, NULL)`,
  ).run(params.id, params.provider, params.label, params.baseUrl ?? null);
  appendEvent(db, { type: "account", ref: params.id, createdAt: now });
  const account = readAccount(db, params.id);
  if (account === null) throw new Error("account insert did not return a row");
  return account;
}

type AccountSkip =
  | { readonly kind: "status"; readonly status: "needs-sign-in" | "unusable" | "plan-sharing-not-granted" | "signed-out" | "signed-in"; readonly error: string }
  | { readonly kind: "usage-limit"; readonly skipUntil: string; readonly error: string }
  | { readonly kind: "quota"; readonly skipUntil: string; readonly error: string };

type FailureDecision =
  | { readonly kind: "none" }
  | { readonly kind: "entry" }
  | { readonly kind: "clock" }
  | { readonly kind: "usage-limit" }
  | { readonly kind: "status"; readonly status: "needs-sign-in" | "unusable" | "plan-sharing-not-granted" | "signed-out" };

export function failureFlag(kind: string, failure: FailureClass): FailureDecision {
  if (failure.skip === "none") return { kind: "none" };
  if (failure.skip === "ten-minutes") {
    if ((kind === "chatgpt" || kind === "agent") && failure.failure === "quota") return { kind: "usage-limit" };
    return { kind: "entry" };
  }
  if (failure.skip === "until-fixed") {
    if (failure.failure === "auth") return { kind: "status", status: "needs-sign-in" };
    if (kind === "chatgpt" && failure.failure === "quota") return { kind: "status", status: "plan-sharing-not-granted" };
    if (kind === "agent") return { kind: "status", status: "signed-out" };
    return { kind: "status", status: "unusable" };
  }
  if (failure.failure === "auth") return { kind: "status", status: "needs-sign-in" };
  if (failure.failure === "quota") return { kind: "clock" };
  return { kind: "entry" };
}

export function flagSkippedAccount(db: DatabaseSync, id: string, change: AccountSkip, now: string): void {
  withTransaction(db, () => {
    const row = db.prepare("SELECT kind, status, error, skip_until FROM accounts WHERE id = ?").get(id);
    if (row === undefined) return;
    const error = clip(change.error);
    const kind = text(row, "kind");
    if (change.kind === "quota" || (change.kind === "usage-limit" && kind !== "chatgpt" && kind !== "agent")) {
      if (textOrNull(row, "skip_until") === change.skipUntil && textOrNull(row, "error") === error) return;
      db.prepare("UPDATE accounts SET skip_until = ?, error = ? WHERE id = ?").run(change.skipUntil, error, id);
    } else if (change.kind === "usage-limit") {
      if (text(row, "status") === "usage-limit-reached" && textOrNull(row, "error") === error && textOrNull(row, "skip_until") === change.skipUntil) {
        return;
      }
      db.prepare("UPDATE accounts SET status = 'usage-limit-reached', error = ?, skip_until = ? WHERE id = ?").run(error, change.skipUntil, id);
    } else {
      const status = legalStatus(kind, change.status);
      if (text(row, "status") === status && textOrNull(row, "error") === error && textOrNull(row, "skip_until") === null) return;
      db.prepare("UPDATE accounts SET status = ?, error = ?, skip_until = NULL WHERE id = ?").run(status, error, id);
    }
    appendEvent(db, { type: "account", ref: id, createdAt: now });
  });
}

export function clearExpiredUsageLimit(db: DatabaseSync, id: string, now: string): void {
  withTransaction(db, () => {
    const row = db.prepare("SELECT status, skip_until FROM accounts WHERE id = ?").get(id);
    if (row === undefined || text(row, "status") !== "usage-limit-reached") return;
    const until = textOrNull(row, "skip_until");
    if (until !== null && Date.parse(until) > Date.parse(now)) return;
    db.prepare("UPDATE accounts SET status = 'signed-in', error = NULL, skip_until = NULL WHERE id = ?").run(id);
    appendEvent(db, { type: "account", ref: id, createdAt: now });
  });
}

function recordFailure(db: DatabaseSync, id: string, kind: string, failure: FailureClass, message: string, now: string): void {
  const decision = failureFlag(kind, failure);
  if (decision.kind === "status") {
    flagSkippedAccount(db, id, { kind: "status", status: decision.status, error: message }, now);
    return;
  }
  if (decision.kind === "usage-limit") {
    flagSkippedAccount(db, id, { kind: "usage-limit", skipUntil: failure.until ?? usageLimitUntil(now), error: message }, now);
    return;
  }
  if (decision.kind === "clock") {
    const wait = failure.retryAfterSeconds !== null && Number.isFinite(failure.retryAfterSeconds) && failure.retryAfterSeconds > 0
      ? failure.retryAfterSeconds * 1000
      : USAGE_LIMIT_MS;
    flagSkippedAccount(db, id, { kind: "quota", skipUntil: new Date(Date.parse(now) + wait).toISOString(), error: message }, now);
    return;
  }
  recordStatus(db, id, undefined, message, now);
}

export function usageLimitUntil(now: string): string {
  return new Date(Date.parse(now) + USAGE_LIMIT_MS).toISOString();
}

export function recordAccountIdentity(db: DatabaseSync, id: string, identity: string, now: string): boolean {
  const cleaned = cleanIdentity(identity);
  if (cleaned === null) return false;
  return withTransaction(db, () => {
    const row = readRow(db, id);
    if (row === undefined || row.identity === cleaned) return false;
    db.prepare("UPDATE accounts SET identity = ? WHERE id = ?").run(cleaned, id);
    appendEvent(db, { type: "account", ref: id, createdAt: now });
    return true;
  });
}

function cleanIdentity(value: string | null): string | null {
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed.length >= 3 && trimmed.length <= 200 ? trimmed : null;
}

function recordStatus(db: DatabaseSync, id: string, status: string | undefined, error: string | null, now: string): void {
  withTransaction(db, () => {
    const row = readRow(db, id);
    if (row === undefined) return;
    const nextStatus = status ?? row.status;
    if (nextStatus === row.status && error === row.error) return;
    db.prepare("UPDATE accounts SET status = ?, error = ? WHERE id = ?").run(nextStatus, error, id);
    appendEvent(db, { type: "account", ref: id, createdAt: now });
  });
}

async function repairKey(secrets: SecretStore, id: string, apiKey: string): Promise<void> {
  try {
    const current = await secrets.get(id);
    if (current === null) await secrets.put(id, apiKey);
  } catch (error) {
    rethrowSeal(error);
  }
}

async function discardKey(secrets: SecretStore, id: string): Promise<void> {
  try {
    await secrets.delete(id);
  } catch (error) {
    if (error instanceof Error) return;
    throw new Error("the sealed store failed", { cause: error });
  }
}

export function lockedError(secrets: SecretStore): MethodError {
  const reason = secrets.reason();
  const mismatch = reason.includes("does not open") || reason.includes("will not overwrite");
  return new MethodError(mismatch ? "unavailable" : "no_key_source", clip(reason.length > 0 ? reason : "no sealing key"));
}

export function rethrowSeal(error: unknown): never {
  if (error instanceof MethodError) throw error;
  if (error instanceof DaemonError) {
    if (error.code === "no-key") throw new MethodError("no_key_source", clip(error.message), { cause: error });
    if (error.code === "invalid-secret" || error.code === "invalid-params") {
      throw new MethodError("invalid_params", clip(error.message), { cause: error });
    }
    throw new MethodError("unavailable", clip(error.message), { cause: error });
  }
  if (error instanceof Error) throw error;
  throw new Error("the sealed store failed", { cause: error });
}

function clip(message: string): string {
  return message.length > 2000 ? message.slice(0, 2000) : message;
}

type StoredAccount = {
  readonly id: string;
  readonly provider: string;
  readonly kind: string;
  readonly status: string;
  readonly baseUrl: string | null;
  readonly error: string | null;
  readonly skipUntil: string | null;
  readonly clientId: string | null;
  readonly subject: string | null;
  readonly identity: string | null;
  readonly bearer: boolean;
};

type SealedChatGpt = {
  readonly v: 1;
  readonly clientId: string;
  readonly subject: string;
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresAt: string;
  readonly scopes: readonly string[];
  readonly idToken: string;
  readonly idTokenIat: number;
};

async function agentAccount(
  db: DatabaseSync,
  secrets: SecretStore,
  row: StoredAccount,
): Promise<{ readonly provider: Provider; readonly account: ProviderAccount }> {
  const engine = rowEngine(row);
  if (row.status === "signed-out") throw new MethodError("unavailable", "this account is signed out");
  if (row.status === "needs-sign-in") throw new MethodError("unavailable", "this account needs sign-in");
  return { provider: agentProvider, account: await engineAccount(db, secrets, row.id, engine) };
}

async function agentAccountOf(db: DatabaseSync, secrets: SecretStore, row: StoredAccount): Promise<AgentAccount> {
  return engineAccount(db, secrets, row.id, rowEngine(row));
}

function rowEngine(row: StoredAccount): ChatEngineName {
  const engine = chatEngineName(row.provider);
  if (engine === null) throw new MethodError("unavailable", "Codex is not an engine of the agent wire");
  return engine;
}

async function engineAccount(db: DatabaseSync, secrets: SecretStore, id: string, engine: ChatEngineName): Promise<AgentAccount> {
  const acp = CHAT_ENGINES[engine].acp;
  if (acp === null) return { id, provider: engine, wire: "agent" };
  const authMethod = engineAuthMethod(db, acp, readPrimary(db));
  const env = await engineTokenEnv(secrets, acp);
  return {
    id,
    provider: engine,
    wire: "agent",
    ...(authMethod === undefined ? {} : { authMethod }),
    ...(Object.keys(env).length === 0 ? {} : { env }),
  };
}

function readRow(db: DatabaseSync, id: string): StoredAccount | undefined {
  const row = db.prepare(`SELECT ${COLUMNS} FROM accounts WHERE id = ?`).get(id);
  if (row === undefined) return undefined;
  return {
    id: text(row, "id"),
    provider: text(row, "provider"),
    kind: text(row, "kind"),
    status: text(row, "status"),
    baseUrl: textOrNull(row, "base_url"),
    error: textOrNull(row, "error"),
    skipUntil: textOrNull(row, "skip_until"),
    clientId: textOrNull(row, "client_id"),
    subject: textOrNull(row, "subject"),
    identity: cleanIdentity(textOrNull(row, "identity")),
    bearer: textOrNull(row, "auth") === "bearer",
  };
}

function toAccount(db: DatabaseSync, row: Row, now: Date = new Date()): Account {
  const id = text(row, "id");
  const label = text(row, "label");
  const skipUntil = timeOrNull(textOrNull(row, "skip_until"), id);
  const error = textOrNull(row, "error");
  const stored = text(row, "status");
  const kind = text(row, "kind");
  const usage = readAccountUsage(db, id, now);
  const identity = cleanIdentity(textOrNull(row, "identity"));
  const known = { ...(usage === null ? {} : { usage }), ...(identity === null ? {} : { identity }) };
  if (kind === "agent") {
    const provider = AGENT_ENGINES.find((item) => item === text(row, "provider"));
    if (provider === undefined) throw new Error(`stored account ${id} has an unknown engine`);
    return { kind: "subscription", id, label, status: subscriptionStatus(stored, skipUntil, id), skipUntil, error, engine: provider, ...known };
  }
  if (kind === "chatgpt") {
    const clientId = textOrNull(row, "client_id");
    if (clientId === null || clientId.length === 0) throw new Error(`stored account ${id} has no client id`);
    return { kind: "chatgpt", id, label, status: chatgptStatus(stored, skipUntil, id), skipUntil, error, clientId, ...known };
  }
  if (kind !== "api-key") throw new Error(`stored account ${id} has an unknown kind`);
  const provider = HTTP_PROVIDERS.find((item) => item === text(row, "provider"));
  if (provider === undefined) throw new Error(`stored account ${id} has an unknown provider`);
  return { kind: "api-key", id, label, status: apiKeyStatus(stored, id), skipUntil, error, provider, baseUrl: textOrNull(row, "base_url"), ...known };
}

function apiKeyStatus(value: string, id: string): "ok" | "needs-sign-in" | "unusable" | "unknown" {
  if (value === "ok" || value === "needs-sign-in" || value === "unusable" || value === "unknown") return value;
  throw new Error(`stored account ${id} has an unknown status`);
}

function subscriptionStatus(value: string, skipUntil: string | null, id: string): "signed-out" | "signed-in" | "needs-sign-in" | "usage-limit-reached" {
  if (value === "usage-limit-reached") {
    if (skipUntil !== null && Date.parse(skipUntil) > Date.now()) return "usage-limit-reached";
    return "signed-in";
  }
  if (value === "signed-in" || value === "ok") return "signed-in";
  if (value === "needs-sign-in") return "needs-sign-in";
  if (value === "signed-out" || value === "unknown" || value === "unusable") return "signed-out";
  throw new Error(`stored account ${id} has an unknown status`);
}

function chatgptStatus(value: string, skipUntil: string | null, id: string): "signed-out" | "signed-in" | "needs-sign-in" | "plan-sharing-not-granted" | "usage-limit-reached" {
  if (value === "usage-limit-reached") {
    if (skipUntil !== null && Date.parse(skipUntil) > Date.now()) return "usage-limit-reached";
    return "signed-in";
  }
  if (value === "signed-out") return "signed-out";
  if (value === "signed-in" || value === "ok" || value === "unknown") return "signed-in";
  if (value === "needs-sign-in") return "needs-sign-in";
  if (value === "plan-sharing-not-granted" || value === "unusable") return "plan-sharing-not-granted";
  throw new Error(`stored account ${id} has an unknown status`);
}

function legalStatus(kind: string, status: string): string {
  if (kind === "chatgpt") {
    if (
      status === "signed-out" ||
      status === "signed-in" ||
      status === "needs-sign-in" ||
      status === "plan-sharing-not-granted" ||
      status === "usage-limit-reached"
    ) {
      return status;
    }
    if (status === "unusable") return "plan-sharing-not-granted";
    return "needs-sign-in";
  }
  if (kind === "agent") {
    if (status === "signed-out" || status === "signed-in" || status === "needs-sign-in" || status === "usage-limit-reached") return status;
    if (status === "ok") return "signed-in";
    return "signed-out";
  }
  if (status === "ok" || status === "needs-sign-in" || status === "unusable" || status === "unknown") return status;
  return "unusable";
}

function timeOrNull(value: string | null, id: string): string | null {
  if (value === null) return null;
  const parsed = parse(timestamp, value);
  if (!parsed.ok) throw new Error(`stored account ${id} has a bad skip-until`);
  return parsed.value;
}

async function addSubscription(
  db: DatabaseSync,
  secrets: SecretStore,
  params: Extract<Params<"account.add">, { kind: "subscription" }>,
  now: string,
  runEnv?: NodeJS.ProcessEnv,
): Promise<Account> {
  const engine = chatEngineName(params.engine);
  if (engine === null) throw new MethodError("unavailable", "Codex is not an engine of the agent wire");
  const { ownId, label } = CHAT_ENGINES[engine];
  if (ownId !== null && params.id !== ownId) throw new MethodError("invalid_params", `the ${label} account id is ${ownId}`);
  const existing = readRow(db, params.id);
  if (existing !== undefined) {
    if (existing.kind !== "agent" || existing.provider !== engine) {
      throw new MethodError("conflict", "the account id is already used");
    }
    const account = readAccount(db, params.id);
    if (account === null) throw new MethodError("not_found", `no account ${params.id}`);
    return account;
  }
  const home = accountHome(engine);
  const ownHome = home !== null && home.path(params.id) !== null && sharedLoginTaken(db, engine, params.id) && !home.has(params.id) ? home : null;
  if (ownHome !== null && engine === "antigravity") await requireAntigravityGeminiDir(runEnv);
  if (ownHome !== null) await ownHome.create(params.id);
  try {
    withTransaction(db, () => {
      db.prepare(
        `INSERT INTO accounts (
          id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
        ) VALUES (?, ?, 'agent', ?, NULL, 'signed-out', NULL, 'stale', NULL, NULL)`,
      ).run(params.id, engine, params.label);
    });
  } catch (error) {
    if (ownHome !== null) await ownHome.remove(params.id);
    throw error;
  }
  const { signedIn } = await subscriptionCheck(await engineAccount(db, secrets, params.id, engine));
  const status = signedIn ? "signed-in" : "signed-out";
  const identity = signedIn ? await accountIdentity(engine, params.id, runEnv).catch(() => null) : null;
  withTransaction(db, () => {
    if (status !== "signed-out" || identity !== null) {
      db.prepare("UPDATE accounts SET status = ?, identity = COALESCE(?, identity) WHERE id = ?").run(status, identity, params.id);
    }
    appendEvent(db, { type: "account", ref: params.id, createdAt: now });
  });
  const account = readAccount(db, params.id);
  if (account === null) throw new Error("account insert did not return a row");
  return account;
}

async function requireAntigravityGeminiDir(runEnv: NodeJS.ProcessEnv | undefined): Promise<void> {
  const result = await engineRunner(runEnv ?? process.env)(ENGINES.antigravity, ["acp", "--help"]);
  if (result.checked !== undefined || result.code === null) return;
  if (result.stdout.includes("--gemini-dir") || (result.stderr ?? "").includes("--gemini-dir")) return;
  throw new MethodError("unavailable", "This agy version has no --gemini-dir option. Update agy, then add the account again.");
}

type AccountHome = {
  readonly path: (accountId: string) => string | null;
  readonly has: (accountId: string) => boolean;
  readonly create: (accountId: string) => Promise<void>;
  readonly remove: (accountId: string) => Promise<void>;
};

function accountHome(engine: ChatEngineName): AccountHome | null {
  if (engine === "claude") {
    return { path: claudeHomePath, has: hasClaudeHome, create: createClaudeHome, remove: removeClaudeHome };
  }
  if (engine === "antigravity") {
    return { path: antigravityHomePath, has: hasAntigravityHome, create: createAntigravityHome, remove: removeAntigravityHome };
  }
  return null;
}

function sharedLoginTaken(db: DatabaseSync, engine: ChatEngineName, id: string): boolean {
  const home = accountHome(engine);
  if (home === null) return false;
  const rows = db.prepare("SELECT id FROM accounts WHERE kind = 'agent' AND provider = ? AND id <> ?").all(engine, id);
  return rows.some((row) => !home.has(text(row, "id")));
}

async function accountIdentity(engine: ChatEngineName, id: string, runEnv?: NodeJS.ProcessEnv): Promise<string | null> {
  if (engine === "claude") return readClaudeAccountIdentity(id, runEnv);
  if (engine === "antigravity") return readAntigravityAccountIdentity(id, runEnv);
  return null;
}

export type AccountLog = (level: "info" | "error", event: string, fields: Readonly<Record<string, string>>) => void;

async function subscriptionCheck(account: AgentAccount): Promise<{ readonly signedIn: boolean; readonly reason?: string }> {
  try {
    const signedIn = signInReader !== null ? await signInReader(account.id) : await subscriptionSignIn(account);
    return { signedIn };
  } catch (error) {
    if (error instanceof AgentError && error.stopReason === "timeout") return { signedIn: false, reason: error.message };
    const detail = error instanceof Error && error.message.length > 0 ? error.message : "it did not start";
    return { signedIn: false, reason: clip(`${CHAT_ENGINES[account.provider].label} could not check the sign-in: ${detail}`) };
  }
}

export function chatAccountAwaitsSignIn(db: DatabaseSync, engine: string): boolean {
  const name = chatEngineName(engine);
  const chat = name === null ? null : CHAT_ENGINES[name];
  if (chat === null) return false;
  if (chat.ownId === null) return chat.name === "antigravity" && !hasAgentAccount(db, "antigravity");
  const row = readRow(db, chat.ownId);
  if (row === undefined) return true;
  return row.kind === "agent" && row.provider === chat.name && (row.status === "signed-out" || row.status === "needs-sign-in");
}

function hasAgentAccount(db: DatabaseSync, engine: ChatEngineName): boolean {
  return db.prepare("SELECT 1 FROM accounts WHERE kind = 'agent' AND provider = ? LIMIT 1").get(engine) !== undefined;
}

export function syncDefaultClaudeSignIn(db: DatabaseSync, signedIn: boolean, now: string): void {
  const from = signedIn ? "signed-out" : "signed-in";
  const rows = db.prepare("SELECT id FROM accounts WHERE kind = 'agent' AND provider = 'claude' AND status = ?").all(from);
  for (const row of rows) {
    const id = text(row, "id");
    if (!hasClaudeHome(id)) recordStatus(db, id, signedIn ? "signed-in" : "signed-out", null, now);
  }
}

export function syncAntigravitySignIns(
  db: DatabaseSync,
  signedIn: boolean | null,
  identity: string | null,
  env: NodeJS.ProcessEnv,
  now: string,
): void {
  const rows = db
    .prepare("SELECT id, status FROM accounts WHERE kind = 'agent' AND provider = 'antigravity' AND status IN ('signed-in', 'signed-out') ORDER BY id")
    .all();
  const at = Date.parse(now);
  for (const row of rows) {
    const id = text(row, "id");
    const status = text(row, "status");
    let next: "signed-in" | "signed-out" | null = null;
    let email = identity;
    if (hasAntigravityHome(id)) {
      const auth = readAntigravityAccountAuth(id, env, Number.isFinite(at) ? at : Date.now());
      next = auth.state;
      email = auth.identity;
    } else if (signedIn !== null) {
      next = signedIn ? "signed-in" : "signed-out";
    }
    if (next === null) continue;
    if (next !== status) recordStatus(db, id, next, null, now);
    if (email !== null) recordAccountIdentity(db, id, email, now);
  }
}

export function resolveAntigravitySignInAccount(db: DatabaseSync, requested?: string): string {
  const shared = engineTokenId("antigravity");
  if (requested !== undefined) {
    const row = readRow(db, requested);
    if (row === undefined) {
      if (requested === shared) return sharedAntigravityAccount(db) ?? shared;
      throw new MethodError("not_found", `no account ${requested}`);
    }
    if (row.kind !== "agent" || row.provider !== "antigravity") {
      throw new MethodError("invalid_params", `${requested} is not an Antigravity account`);
    }
    return requested;
  }
  const row = db
    .prepare(
      "SELECT id FROM accounts WHERE kind = 'agent' AND provider = 'antigravity' AND status IN ('signed-out', 'needs-sign-in') ORDER BY rowid DESC LIMIT 1",
    )
    .get();
  if (row !== undefined) return text(row, "id");
  return sharedAntigravityAccount(db) ?? shared;
}

function sharedAntigravityAccount(db: DatabaseSync): string | null {
  const rows = db.prepare("SELECT id FROM accounts WHERE kind = 'agent' AND provider = 'antigravity' ORDER BY rowid ASC").all();
  for (const row of rows) {
    const id = text(row, "id");
    if (!hasAntigravityHome(id)) return id;
  }
  return null;
}

export async function noteEngineSignedIn(db: DatabaseSync, engine: string, now: string, accountId?: string): Promise<string | null> {
  const name = chatEngineName(engine);
  const chat = name === null ? null : CHAT_ENGINES[name];
  if (chat === null) return null;
  const id = accountId ?? chat.ownId ?? (chat.name === "antigravity" ? engineTokenId("antigravity") : null);
  if (id === null) return null;
  await closeAgentProcess(id);
  withTransaction(db, () => {
    const row = readRow(db, id);
    if (row !== undefined && (row.kind !== "agent" || row.provider !== chat.name)) return;
    if (row === undefined) {
      if (chat.name === "antigravity") {
        if (hasAgentAccount(db, "antigravity")) return;
        if (accountId !== undefined && accountId !== engineTokenId("antigravity")) return;
      }
      db.prepare(
        `INSERT INTO accounts (
          id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
        ) VALUES (?, ?, 'agent', ?, NULL, 'signed-in', NULL, 'stale', NULL, NULL)`,
      ).run(id, chat.name, chat.label);
      appendEvent(db, { type: "account", ref: id, createdAt: now });
      return;
    }
    if (row.status === "signed-in" && row.error === null) return;
    db.prepare("UPDATE accounts SET status = 'signed-in', error = NULL WHERE id = ?").run(id);
    appendEvent(db, { type: "account", ref: id, createdAt: now });
  });
  return id;
}

async function signOutChatGpt(db: DatabaseSync, secrets: SecretStore, id: string, now: string): Promise<Record<string, never>> {
  try {
    await secrets.delete(id);
  } catch (error) {
    rethrowSeal(error);
  }
  clearAccountUsage(db, id);
  withTransaction(db, () => {
    const row = readRow(db, id);
    if (row === undefined || row.kind !== "chatgpt") return;
    if (row.status !== "signed-out" || row.error !== null || row.skipUntil !== null) {
      db.prepare("UPDATE accounts SET status = 'signed-out', error = NULL, skip_until = NULL WHERE id = ?").run(id);
      appendEvent(db, { type: "account", ref: id, createdAt: now });
    }
    commitModelList(db, id, { state: "failed", error: "signed out", models: [] }, now);
  });
  syncTaskModels(db, now);
  return {};
}

async function addChatGpt(
  db: DatabaseSync,
  secrets: SecretStore,
  params: Extract<Params<"account.add">, { kind: "chatgpt" }>,
  now: string,
  fetchImpl: FetchLike,
): Promise<Account> {
  if (params.clientId === DYNAMIC_AGENT_CLIENT) {
    throw new MethodError("invalid_params", "the registration sentinel is not a client id");
  }
  let claims: IdTokenClaims;
  try {
    const keys = await loadIssuerKeys(fetchImpl, CHATGPT_ISSUER);
    claims = verifyIdToken(params.idToken, {
      keys,
      issuer: CHATGPT_ISSUER,
      audience: params.clientId,
      now: new Date(now),
    });
  } catch (error) {
    throw idTokenError(error);
  }
  if (!params.scopes.includes(CHATGPT_SHARING_SCOPE)) {
    throw new MethodError("invalid_params", "the plan was not shared");
  }
  const existing = readRow(db, params.id);
  if (existing !== undefined) {
    if (existing.kind !== "chatgpt" || existing.subject !== claims.sub) {
      throw new MethodError("conflict", "the account id is already used");
    }
    const seal = await readSeal(secrets, params.id);
    if (seal !== undefined && seal.subject !== claims.sub) {
      throw new MethodError("conflict", "the account id is already used");
    }
    if (seal !== undefined && claims.iat <= seal.idTokenIat) {
      const account = readAccount(db, params.id);
      if (account === null) throw new MethodError("not_found", `no account ${params.id}`);
      return account;
    }
    await writeSeal(secrets, params.id, sealOf(params, claims));
    return replaceChatGpt(db, existing, params.clientId, claims.sub, now);
  }
  if (secrets.locked()) throw lockedError(secrets);
  await writeSeal(secrets, params.id, sealOf(params, claims));
  try {
    return withTransaction(db, () => insertChatGpt(db, params, claims.sub, now));
  } catch (error) {
    const stored = readAccount(db, params.id);
    if (stored !== null && stored.kind === "chatgpt") return stored;
    await discardKey(secrets, params.id);
    throw error;
  }
}

function insertChatGpt(
  db: DatabaseSync,
  params: Extract<Params<"account.add">, { kind: "chatgpt" }>,
  subject: string,
  now: string,
): Account {
  const already = readAccount(db, params.id);
  if (already !== null) {
    if (already.kind !== "chatgpt") throw new MethodError("conflict", "the account id is already used");
    return already;
  }
  db.prepare(
    `INSERT INTO accounts (
      id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error, client_id, subject
    ) VALUES (?, 'openai', 'chatgpt', ?, NULL, 'signed-in', NULL, 'stale', NULL, NULL, ?, ?)`,
  ).run(params.id, params.label, params.clientId, subject);
  appendEvent(db, { type: "account", ref: params.id, createdAt: now });
  const account = readAccount(db, params.id);
  if (account === null) throw new Error("account insert did not return a row");
  return account;
}

function replaceChatGpt(db: DatabaseSync, existing: StoredAccount, clientId: string, subject: string, now: string): Account {
  const reset =
    existing.status === "signed-out" ||
    existing.status === "needs-sign-in" ||
    existing.status === "plan-sharing-not-granted" ||
    existing.status === "usage-limit-reached" ||
    existing.status === "unusable" ||
    existing.status === "unknown";
  const status = reset ? "signed-in" : existing.status;
  const error = reset ? null : existing.error;
  withTransaction(db, () => {
    db.prepare(
      `UPDATE accounts
       SET client_id = ?, subject = ?, status = ?, error = ?,
           skip_until = CASE WHEN ? THEN NULL ELSE skip_until END
       WHERE id = ?`,
    ).run(clientId, subject, status, error, reset ? 1 : 0, existing.id);
    if (status !== existing.status || error !== existing.error || clientId !== existing.clientId) {
      appendEvent(db, { type: "account", ref: existing.id, createdAt: now });
    }
  });
  const account = readAccount(db, existing.id);
  if (account === null) throw new Error("account update did not return a row");
  return account;
}

async function chatgptProviderAccount(
  db: DatabaseSync,
  secrets: SecretStore,
  row: StoredAccount,
  options: { readonly fetch?: FetchLike; readonly now?: Date } | undefined,
): Promise<{ readonly provider: Provider; readonly account: ProviderAccount }> {
  if (row.provider !== "openai") throw new MethodError("unavailable", "this account has no adapter yet");
  if (secrets.locked()) throw lockedError(secrets);
  const fetchImpl = options?.fetch ?? fetch;
  const now = options?.now ?? new Date();
  return afterRefresh(row.id, () => loadChatGptAccount(db, secrets, row.id, fetchImpl, now));
}

async function loadChatGptAccount(
  db: DatabaseSync,
  secrets: SecretStore,
  id: string,
  fetchImpl: FetchLike,
  now: Date,
): Promise<{ readonly provider: Provider; readonly account: ProviderAccount }> {
  const row = readRow(db, id);
  if (row === undefined) throw new MethodError("not_found", `no account ${id}`);
  if (row.kind !== "chatgpt" || row.provider !== "openai") {
    throw new MethodError("unavailable", "this account has no adapter yet");
  }
  const presented = chatgptStatus(row.status, row.skipUntil, id);
  if (presented === "signed-out") throw new MethodError("unavailable", "this account is signed out");
  if (presented === "needs-sign-in") throw new MethodError("unavailable", "this account needs sign-in");
  if (presented === "plan-sharing-not-granted") throw new MethodError("unavailable", "plan sharing was not granted");
  if (presented === "usage-limit-reached") throw new MethodError("unavailable", "the usage limit was reached");
  const seal = await readSeal(secrets, id);
  if (seal === undefined) throw new MethodError("unavailable", "this account has no credential");
  const expiresAt = Date.parse(seal.expiresAt);
  if (Number.isFinite(expiresAt) && expiresAt - now.getTime() > REFRESH_WINDOW_MS) return planAccount(id, seal.accessToken);
  return renewSeal(db, secrets, id, seal, fetchImpl, now);
}

export async function renewRejectedChatGpt(
  db: DatabaseSync,
  secrets: SecretStore,
  id: string,
  rejectedToken: string,
  options?: { readonly fetch?: FetchLike; readonly now?: Date },
): Promise<boolean> {
  const row = readRow(db, id);
  if (row === undefined || row.kind !== "chatgpt" || secrets.locked()) return false;
  const fetchImpl = options?.fetch ?? fetch;
  const now = options?.now ?? new Date();
  return afterRefresh(id, async () => {
    const seal = await readSeal(secrets, id);
    if (seal === undefined) return false;
    if (seal.accessToken !== rejectedToken) return true;
    try {
      const renewed = await renewSeal(db, secrets, id, seal, fetchImpl, now);
      return isHttpAccount(renewed.account) && renewed.account.apiKey !== rejectedToken;
    } catch {
      return false;
    }
  });
}

async function renewSeal(
  db: DatabaseSync,
  secrets: SecretStore,
  id: string,
  seal: SealedChatGpt,
  fetchImpl: FetchLike,
  now: Date,
): Promise<{ readonly provider: Provider; readonly account: ProviderAccount }> {
  try {
    const refreshed = await refreshChatGpt(
      { clientId: seal.clientId, refreshToken: seal.refreshToken },
      { fetch: fetchImpl, issuer: CHATGPT_ISSUER, now },
    );
    const next: SealedChatGpt = {
      ...seal,
      accessToken: refreshed.accessToken,
      refreshToken: refreshed.refreshToken,
      expiresAt: refreshed.expiresAt,
      scopes: [...refreshed.scopes],
    };
    await writeSeal(secrets, id, next);
    return planAccount(id, next.accessToken);
  } catch (error) {
    if (error instanceof ChatGptRefreshError && error.final) {
      recordStatus(db, id, "needs-sign-in", clip(error.message), now.toISOString());
      throw new MethodError("unavailable", "this account needs sign-in", { cause: error });
    }
    if (error instanceof ChatGptRefreshError && error.code === "invalid_client") {
      recordStatus(db, id, "plan-sharing-not-granted", clip(error.message), now.toISOString());
      throw new MethodError("unavailable", "the ChatGPT client configuration is unusable", { cause: error });
    }
    return planAccount(id, seal.accessToken);
  }
}

function planAccount(id: string, apiKey: string): { readonly provider: Provider; readonly account: ProviderAccount } {
  return {
    provider: providerFor("responses"),
    account: {
      id,
      provider: "openai",
      wire: "responses",
      baseUrl: DEFAULT_BASE_URL.openai,
      apiKey,
      plan: true,
    },
  };
}

function afterRefresh<T>(id: string, work: () => Promise<T>): Promise<T> {
  const previous = refreshTail.get(id) ?? Promise.resolve();
  const run = previous.then(work, work);
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  refreshTail.set(id, settled);
  void settled.then(() => {
    if (refreshTail.get(id) === settled) refreshTail.delete(id);
  });
  return run;
}

function sealOf(params: Extract<Params<"account.add">, { kind: "chatgpt" }>, claims: IdTokenClaims): SealedChatGpt {
  return {
    v: 1,
    clientId: params.clientId,
    subject: claims.sub,
    accessToken: params.accessToken,
    refreshToken: params.refreshToken,
    expiresAt: params.expiresAt,
    scopes: [...params.scopes],
    idToken: params.idToken,
    idTokenIat: claims.iat,
  };
}

async function writeSeal(secrets: SecretStore, id: string, seal: SealedChatGpt): Promise<void> {
  try {
    await secrets.put(id, JSON.stringify(seal));
  } catch (error) {
    rethrowSeal(error);
  }
}

async function readSeal(secrets: SecretStore, id: string): Promise<SealedChatGpt | undefined> {
  if (secrets.locked()) throw lockedError(secrets);
  let raw: string | null;
  try {
    raw = await secrets.get(id);
  } catch (error) {
    rethrowSeal(error);
  }
  if (raw === null) return undefined;
  return parseSeal(raw);
}

function parseSeal(raw: string): SealedChatGpt | undefined {
  let value: unknown;
  try {
    value = JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
  if (!isRecord(value) || value.v !== 1) return undefined;
  const scopes = value.scopes;
  if (
    typeof value.clientId !== "string" ||
    typeof value.subject !== "string" ||
    typeof value.accessToken !== "string" ||
    typeof value.refreshToken !== "string" ||
    typeof value.expiresAt !== "string" ||
    typeof value.idToken !== "string" ||
    typeof value.idTokenIat !== "number" ||
    !Number.isFinite(value.idTokenIat) ||
    !Array.isArray(scopes) ||
    scopes.some((scope) => typeof scope !== "string")
  ) {
    return undefined;
  }
  return {
    v: 1,
    clientId: value.clientId,
    subject: value.subject,
    accessToken: value.accessToken,
    refreshToken: value.refreshToken,
    expiresAt: value.expiresAt,
    scopes: scopes.filter((scope): scope is string => typeof scope === "string"),
    idToken: value.idToken,
    idTokenIat: value.idTokenIat,
  };
}

function idTokenError(error: unknown): MethodError {
  if (error instanceof OAuthError || error instanceof ChatGptSignInError) {
    return new MethodError("invalid_params", clip(error.message), { cause: error });
  }
  return new MethodError("invalid_params", "the ID token is not valid", { cause: error });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
