import { homedir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Account, Worker } from "@chaeyn/classify-protocol";
import { listAccounts, providerAccountFor, readAccount } from "../accounts/accounts.js";
import {
  approveClaudeApiKey,
  claudeAccountEnv,
  claudeHomePath,
  createClaudeHome,
  hasClaudeHome,
  prepareClaudeHome,
} from "../accounts/claude-homes.js";
import { readAccountUsage } from "../accounts/usage.js";
import { installEnabledClaudePlugins } from "../accounts/claude-plugins.js";
import { workerEngineName } from "../engines/followers.js";
import { backgroundTarget, resolveWorkerModel } from "../models/tasks.js";
import { MethodError } from "../protocol/errors.js";
import { claudeLimitFromUsage, claudeUsageLeft } from "../providers/agent/usage.js";
import { isHttpAccount } from "../providers/index.js";
import type { SecretStore } from "../secrets/store.js";

type ClaudeAccount = Extract<Account, { kind: "subscription" }> & { readonly engine: "claude" };
type ApiKeyAccount = Extract<Account, { kind: "api-key" }>;

export const ACCOUNT_ON_PRIMARY = "A Worker with an account runs on the main device for now, where the account folders are.";
const CLAUDE_CODE_ACCOUNT_ENV_UNSET: readonly string[] = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
];

export function workerAccountEnv(worker: Pick<Worker, "account">): Readonly<Record<string, string>> {
  return worker.account === undefined ? {} : claudeAccountEnv(worker.account);
}

export function claudeAccountFor(db: DatabaseSync, engine: string | null | undefined, id: string): ClaudeAccount {
  if (workerEngineName(engine ?? null) !== "claude") {
    throw new MethodError("invalid_params", "an account goes only to a Claude Code Worker");
  }
  const account = readAccount(db, id);
  if (account === null) throw new MethodError("not_found", `no account ${id}`);
  if (account.kind !== "subscription" || account.engine !== "claude") {
    throw new MethodError("invalid_params", `${account.label} is not a Claude subscription`);
  }
  return { ...account, engine: "claude" };
}

export function claudeLaunchAccountFor(
  db: DatabaseSync,
  engine: string | null | undefined,
  id: string,
): ClaudeAccount | ApiKeyAccount {
  if (workerEngineName(engine ?? null) !== "claude") {
    throw new MethodError("invalid_params", "an account goes only to a Claude Code Worker");
  }
  const account = readAccount(db, id);
  if (account === null) throw new MethodError("not_found", `no account ${id}`);
  if (account.kind === "subscription" && account.engine === "claude") return { ...account, engine: "claude" };
  if (account.kind === "api-key" && account.provider === "anthropic") return account;
  throw new MethodError("invalid_params", `${account.label} is not a Claude subscription or an Anthropic API key account`);
}

interface WorkerLaunchAccountEnv {
  readonly env: Readonly<Record<string, string>>;
  readonly envUnset?: readonly string[];
}

export async function workerLaunchEnv(
  host: {
    readonly db: DatabaseSync;
    readonly secrets: SecretStore;
    readonly runEnv: NodeJS.ProcessEnv;
    readonly log?: (level: "info" | "error", event: string, fields: Readonly<Record<string, string>>) => void;
  },
  worker: Pick<Worker, "account" | "model" | "engine">,
): Promise<WorkerLaunchAccountEnv> {
  if (worker.account === undefined) return { env: {} };
  const account = readAccount(host.db, worker.account);
  if (account === null || account.kind !== "api-key") return { env: workerAccountEnv(worker) };
  if (account.provider !== "anthropic" || workerEngineName(worker.engine) !== "claude") {
    return { env: workerAccountEnv(worker) };
  }
  const loaded = await providerAccountFor(host.db, host.secrets, account.id);
  if (!isHttpAccount(loaded.account)) throw new MethodError("unavailable", "this account has no API key");
  const credential = loaded.account;
  await prepareApiKeyClaudeHome(host, account.id, credential.apiKey);
  const env: Record<string, string> = { ...workerAccountEnv(worker) };
  if (account.baseUrl !== null) env["ANTHROPIC_BASE_URL"] = account.baseUrl.replace(/\/v1\/?$/, "");
  env[credential.bearer === true ? "ANTHROPIC_AUTH_TOKEN" : "ANTHROPIC_API_KEY"] = credential.apiKey;
  const model = resolveWorkerModel(host.db, worker.model, account.id);
  if (model !== null && model !== undefined) {
    const fast = backgroundTarget(host.db);
    const small = fast !== null && fast.account === account.id ? fast.model : model;
    env["ANTHROPIC_DEFAULT_HAIKU_MODEL"] = small;
    env["ANTHROPIC_DEFAULT_SONNET_MODEL"] = model;
    env["ANTHROPIC_DEFAULT_OPUS_MODEL"] = model;
    env["ANTHROPIC_SMALL_FAST_MODEL"] = small;
  }
  return { env, envUnset: CLAUDE_CODE_ACCOUNT_ENV_UNSET };
}

async function prepareApiKeyClaudeHome(
  host: {
    readonly runEnv: NodeJS.ProcessEnv;
    readonly log?: (level: "info" | "error", event: string, fields: Readonly<Record<string, string>>) => void;
  },
  accountId: string,
  apiKey: string,
): Promise<void> {
  try {
    if (claudeHomePath(accountId) === null) throw new Error("Claude account folders are not set up");
    if (!hasClaudeHome(accountId)) await createClaudeHome(accountId);
    const own = host.runEnv["CLAUDE_CONFIG_DIR"];
    const home = host.runEnv["HOME"];
    const fallback = home === undefined || home === "" ? homedir() : home;
    await prepareClaudeHome(accountId, own === undefined || own === "" ? join(fallback, ".claude") : own);
    await installEnabledClaudePlugins(accountId, host.runEnv, host.log);
    await approveClaudeApiKey(accountId, apiKey);
  } catch (error) {
    host.log?.("error", "claude-home-prepare", {
      account: accountId,
      problem: error instanceof Error ? error.message : String(error),
    });
    throw new MethodError("unavailable", "Classify could not prepare this account's Claude folder.");
  }
}

export function claudeAccounts(db: DatabaseSync): ClaudeAccount[] {
  return listAccounts(db).accounts.flatMap((account) =>
    account.kind === "subscription" && account.engine === "claude" ? [{ ...account, engine: "claude" as const }] : [],
  );
}

export function workerClaudeAccount(db: DatabaseSync, worker: Pick<Worker, "account">): ClaudeAccount | null {
  const accounts = claudeAccounts(db);
  if (worker.account !== undefined) return accounts.find((account) => account.id === worker.account) ?? null;
  return accounts.find((account) => !hasClaudeHome(account.id)) ?? null;
}

export function roomiestClaudeAccount(db: DatabaseSync, now: Date, except: string | null): ClaudeAccount | null {
  const ranked = claudeAccounts(db).flatMap((account) => {
    if (account.id === except || account.status !== "signed-in") return [];
    const usage = readAccountUsage(db, account.id, now);
    if (claudeLimitFromUsage(usage, now) !== null) return [];
    return [{ account, left: claudeUsageLeft(usage) ?? -1 }];
  });
  ranked.sort((a, b) => b.left - a.left);
  return ranked[0]?.account ?? null;
}