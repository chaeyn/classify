import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Account, PermissionMode, Worker } from "@chaeyn/classify-protocol";
import { providerAccountFor, readAccount } from "../accounts/accounts.js";
import { acpEngine } from "../engines/acp.js";
import type { AcpEngineEntry } from "../engines/acp-engines.js";
import {
  DSH_AGENTS_HOME_ENV,
  DSH_API_KEY_ENV,
  DSH_HOME_ENV,
  DSH_PERMISSION_ENV,
  DSH_TELEMETRY_ENV,
  dshAgentsHomePath,
  dshApiForWire,
  dshModelCompat,
  dshNodeProblem,
  dshPatchYaml,
  dshPermissionMode,
  dshProviderId,
  dshReasoningEfforts,
  dshVersionProblem,
  ensureDshHome,
  writeDshPatchFile,
  type DshPatchModel,
} from "../engines/dsh.js";
import { ENGINE_INSTALL } from "../engines/install.js";
import { notInstalledText, resolveEngine } from "../engines/resolve.js";
import { engineRunner, parseVersion } from "../engines/worker.js";
import { manifestEfforts } from "../models/chat-default.js";
import { readModelChoices } from "../models/store.js";
import { resolveWorkerRun } from "../models/tasks.js";
import { MethodError } from "../protocol/errors.js";
import { defaultBaseUrl, isHttpAccount, wireForProvider } from "../providers/index.js";
import type { SecretStore } from "../secrets/store.js";

type ApiKeyAccount = Extract<Account, { kind: "api-key" }>;

const PROGRESS_MAX = 4000;

export function dshWorkerAccount(db: DatabaseSync, id: string): ApiKeyAccount {
  const account = readAccount(db, id);
  if (account === null) throw new MethodError("not_found", `no account ${id}`);
  if (account.kind !== "api-key") throw new MethodError("invalid_params", `${account.label} is not an API key account`);
  if (wireForProvider(account.provider) === undefined) {
    throw new MethodError("invalid_params", `${account.label} cannot be used by DeepSeek Harness`);
  }
  if (account.baseUrl !== null && account.baseUrl.trim().length === 0) {
    throw new MethodError("invalid_params", "an openai-compatible account needs a base URL");
  }
  if (account.baseUrl === null && defaultBaseUrl(account.provider) === undefined) {
    throw new MethodError("invalid_params", "an openai-compatible account needs a base URL");
  }
  return account;
}

export function dshPatchModels(
  db: DatabaseSync,
  accountId: string,
  api: string,
  fallbackModel: string,
): readonly DshPatchModel[] {
  const choices = readModelChoices(db, accountId) ?? [];
  const models: DshPatchModel[] = [];
  const seen = new Set<string>();
  const add = (id: string, label: string | null, efforts: readonly string[], contextWindow: number | null): void => {
    if (id.length === 0 || seen.has(id)) return;
    seen.add(id);
    const reasoning = dshReasoningEfforts(efforts);
    const compat = dshModelCompat(api, id);
    models.push({
      id,
      ...(label === null ? {} : { name: label }),
      ...(contextWindow === null ? {} : { contextWindow }),
      ...(reasoning === undefined ? {} : { reasoningEfforts: reasoning }),
      ...(compat === undefined ? {} : { compat }),
    });
  };
  for (const choice of choices) {
    add(
      choice.sourceIds[0] ?? choice.model.id,
      choice.model.label ?? choice.model.name ?? null,
      choice.model.efforts,
      choice.model.contextWindow,
    );
  }
  if (!seen.has(fallbackModel)) {
    const match = choices.find((choice) => choice.model.id === fallbackModel || choice.sourceIds.includes(fallbackModel));
    add(
      fallbackModel,
      match?.model.label ?? match?.model.name ?? null,
      match?.model.efforts ?? manifestEfforts(fallbackModel),
      match?.model.contextWindow ?? null,
    );
  }
  return models;
}

export interface DshPrepared {
  readonly account: ApiKeyAccount;
  readonly providerId: string;
  readonly model: string;
  readonly effort: string | null;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly home: string;
  readonly patchPath: string;
}

export interface DshPrepareHost {
  readonly db: DatabaseSync;
  readonly secrets: SecretStore;
  readonly dataDir: string;
  readonly runEnv: NodeJS.ProcessEnv;
}

export async function prepareDshWorker(
  host: DshPrepareHost,
  worker: Worker,
  options: {
    readonly entry: AcpEngineEntry;
    readonly mode: PermissionMode;
    readonly runId: string;
    readonly env: NodeJS.ProcessEnv;
  },
): Promise<DshPrepared> {
  if (worker.account === undefined || worker.account.length === 0) {
    throw new MethodError("invalid_params", "a DeepSeek Harness Worker needs --account with an API key account.");
  }
  const account = dshWorkerAccount(host.db, worker.account);
  const nodeProblem = dshNodeProblem(process.versions.node);
  if (nodeProblem !== null) throw new Error(nodeProblem);
  const engine = acpEngine(options.entry);
  const located = await resolveEngine(engine, options.env);
  if (!located.found) throw new Error(notInstalledText(engine, located.checked, PROGRESS_MAX));
  const versionRun = await engineRunner(options.env, host.dataDir)(engine, engine.versionArgs);
  const installedVersion = versionRun.code === 0 ? parseVersion(versionRun.stdout) : null;
  const versionProblem = dshVersionProblem(installedVersion, process.versions.node, ENGINE_INSTALL.dsh.command ?? "");
  if (versionProblem !== null) throw new Error(versionProblem);
  const loaded = await providerAccountFor(host.db, host.secrets, account.id);
  if (!isHttpAccount(loaded.account)) throw new Error("this account has no API key");
  const credential = loaded.account;
  const api = dshApiForWire(credential.wire);
  if (api === null) throw new Error(`the account wire ${credential.wire} is not supported by DeepSeek Harness`);
  const firstChoice = readModelChoices(host.db, account.id)?.[0];
  const run = worker.model === undefined ? null : resolveWorkerRun(host.db, worker.model, worker.bot, account.id);
  const model = run?.model ?? firstChoice?.sourceIds[0] ?? firstChoice?.model.id ?? null;
  if (model === null) throw new Error("A DeepSeek Harness Worker needs a model. Choose one with --model.");
  const effort = run?.effort ?? null;
  const home = await ensureDshHome(host.dataDir, { bin: located.path, env: options.env });
  const patchPath = await writeDshPatchFile(
    join(host.dataDir, "runs", options.runId),
    dshPatchYaml({
      accountId: account.id,
      wire: credential.wire,
      baseUrl: credential.baseUrl,
      models: dshPatchModels(host.db, account.id, api, model),
      model,
    }),
  );
  return {
    account,
    providerId: dshProviderId(account.id),
    model,
    effort,
    args: ["--patch", patchPath],
    env: {
      [DSH_HOME_ENV]: home,
      [DSH_AGENTS_HOME_ENV]: dshAgentsHomePath(host.dataDir),
      [DSH_PERMISSION_ENV]: dshPermissionMode(options.mode),
      [DSH_TELEMETRY_ENV]: "1",
      [DSH_API_KEY_ENV]: credential.apiKey,
    },
    home,
    patchPath,
  };
}

