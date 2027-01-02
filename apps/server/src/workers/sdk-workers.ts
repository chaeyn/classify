import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Account, PermissionMode, Worker } from "@chaeyn/classify-protocol";
import { providerAccountFor, readAccount } from "../accounts/accounts.js";
import { costDelta } from "../accounts/spend.js";
import { recordModelUsage } from "../usage/model-usage.js";
import { agentsReady } from "../agents/detect.js";
import { requestApproval } from "../approvals/store.js";
import { issueWorkerToken, TURN_TOKEN_ENV } from "../approvals/token.js";
import { readBot } from "../bots/bots.js";
import { ensureScratchDir, scratchName } from "../daemon/paths.js";
import { text } from "../db/rows.js";
import { CLAUDE_SDK_ENGINE, claudeMainRoute, claudeWorkerRoute, isSdkWorkerEngine } from "../engines/claude-route.js";
import { CLAUDE_ENGINE } from "../engines/claude.js";
import { sdkConfigDir, sdkRunEnv, startSdkWorker, SdkUnavailable, type AskTool, type SdkApi, type SdkCredential } from "../engines/claude-sdk.js";
import { workerEngineName } from "../engines/followers.js";
import { lentNamesOf, readLent } from "../envsettings/env-settings.js";
import { resolveChainEntry, resolveWorkerModel } from "../models/tasks.js";
import { requireWorkerDevice } from "./joined.js";
import { MethodError } from "../protocol/errors.js";
import { isHttpAccount } from "../providers/index.js";
import { redactStoredText } from "../tools/redact.js";
import { ACP_RESTART_PROGRESS, adoptLiveAgent, endLiveAgent } from "./acp-workers.js";
import type { WorkerHost, WorkerPlace } from "./launch.js";
import { promptWithWorkerHint } from "./worker-hint.js";
import { planPstackLaunch, pstackStartFailure } from "./pstack.js";
import { FINISHED_WORKER_STATUSES, readWorker, settleWorker, type WorkerPatch } from "./workers.js";

const PROGRESS_MAX = 4000;
const RUN_PREFIX = "sdk-";
const FORCE_CLI_ENGINE = "claude-code";
const SDK_RESUME_PROMPT = "Continue the task where you left off.";
const ENDED_CAPABILITIES: Worker["capabilities"] = ["rerun"];

type ApiKeyAccount = Extract<Account, { kind: "api-key" }>;

let sdkOverride: SdkApi | null = null;

export function setWorkerSdk(next: SdkApi | null): void {
  sdkOverride = next;
}

type SdkRoute = { readonly engine: typeof CLAUDE_SDK_ENGINE; readonly account: string } | null;

export function routeClaudeWorker(
  db: DatabaseSync,
  input: { readonly engine?: string | null | undefined; readonly account?: string | undefined; readonly bot?: string | null | undefined },
): SdkRoute {
  const engine = input.engine ?? null;
  if (engine === FORCE_CLI_ENGINE) return null;
  if (!isSdkWorkerEngine(engine) && workerEngineName(engine) !== "claude") return null;
  const id = input.account ?? botAccountId(db, input.bot ?? null);
  if (id === null) return null;
  const account = readAccount(db, id);
  if (account === null) return null;
  const route = claudeWorkerRoute({ kind: account.kind, provider: providerOf(account) }, false);
  return route === "sdk" ? { engine: CLAUDE_SDK_ENGINE, account: account.id } : null;
}

function providerOf(account: Account): string {
  if (account.kind === "api-key") return account.provider;
  return account.kind === "subscription" ? account.engine : "chatgpt";
}

function botAccountId(db: DatabaseSync, botId: string | null): string | null {
  if (botId === null || botId === "") return null;
  const entry = readBot(db, botId)?.chain[0];
  if (entry === undefined) return null;
  return resolveChainEntry(db, entry)?.account ?? null;
}

export function sdkApiKeyAccount(db: DatabaseSync, id: string): ApiKeyAccount {
  const account = readAccount(db, id);
  if (account === null) throw new MethodError("not_found", `no account ${id}`);
  if (account.kind !== "api-key" || claudeMainRoute({ kind: account.kind, provider: account.provider }) !== "sdk") {
    throw new MethodError("invalid_params", `${account.label} is not an Anthropic API key account`);
  }
  return account;
}

function lastSdkSession(db: DatabaseSync, worker: Pick<Worker, "transcript">): string | null {
  if (worker.transcript === null) return null;
  const row = db
    .prepare(
      `SELECT json_extract(data, '$.extra.run') AS run FROM messages
       WHERE conversation_id = ? AND json_extract(data, '$.extra.run') LIKE ?
       ORDER BY rowid DESC LIMIT 1`,
    )
    .get(worker.transcript, `${RUN_PREFIX}%`);
  if (row === undefined) return null;
  const run = text(row, "run");
  return run.startsWith(RUN_PREFIX) ? run.slice(RUN_PREFIX.length) : null;
}

type LaunchCli = (host: WorkerHost, id: string, place: WorkerPlace) => Promise<Worker>;

export async function launchSdkWorker(host: WorkerHost, worker: Worker, place: WorkerPlace, launchCli: LaunchCli): Promise<Worker> {
  const device = requireWorkerDevice(host.db, place.device);
  await agentsReady(host);
  await endLiveAgent(host.db, worker.id);
  if (device.kind !== "primary") return fallbackToCli(host, worker, place, cliFallbackReason(device.name, "runs only on the main device for now"), launchCli);
  const cut = worker.status === "stale" || worker.status === "failed" || worker.progress === ACP_RESTART_PROGRESS;
  const earlier = cut ? lastSdkSession(host.db, worker) : null;
  const plan = await planPstackLaunch({
    dataDir: host.dataDir,
    db: host.db,
    worker,
    deviceKind: device.kind,
    prompt: earlier === null ? worker.prompt : SDK_RESUME_PROMPT,
    fresh: earlier === null,
  });
  const base: WorkerPatch = {
    device: device.id,
    folder: place.folder,
    stopRequested: false,
    tmux: null,
    ...(place.reason === undefined ? {} : { placement: place.reason }),
    ...(plan.result === null ? {} : { pstack: plan.result }),
  };
  const failedBase: WorkerPatch = plan.result === null ? base : { ...base, pstack: pstackStartFailure(plan.result) };
  const known = worker.account === undefined ? null : readAccount(host.db, worker.account);
  if (known === null || known.kind !== "api-key") return settleFailed(host, worker.id, failedBase, "This Worker needs an Anthropic API key account.");
  let credential: SdkCredential;
  try {
    const loaded = await providerAccountFor(host.db, host.secrets, known.id);
    if (!isHttpAccount(loaded.account)) return settleFailed(host, worker.id, failedBase, "This account has no API key.");
    credential = loaded.account;
  } catch (error) {
    return settleFailed(host, worker.id, failedBase, error instanceof Error ? error.message : "The API key is not available.");
  }
  const home = homeOf(host);
  const folder = expandHome(place.folder, home);
  if (!existsSync(folder)) return settleFailed(host, worker.id, failedBase, `the folder ${place.folder} does not exist`);
  const config = sdkConfigDir(known.id);
  const lent = await readLent(host.db, host.secrets, lentNamesOf(host.db, worker.id));
  const scratch = await ensureScratchDir(host.dataDir, "workers", scratchName(worker.id));
  const turnToken = issueWorkerToken(
    host.db,
    { workerId: worker.id, botId: worker.bot, conversationId: worker.conversation },
    host.now().toISOString(),
  );
  const env = sdkRunEnv(host.runEnv, credential, {
    ...lent,
    ...CLAUDE_ENGINE.env,
    ...(config === null ? {} : { CLAUDE_CONFIG_DIR: config }),
    ...(known.baseUrl === null ? {} : { ANTHROPIC_BASE_URL: known.baseUrl.replace(/\/v1\/?$/, "") }),
    TMPDIR: scratch,
    [TURN_TOKEN_ENV]: turnToken,
  });
  const sessionId = randomUUID();
  const sdk = sdkOverride ?? undefined;
  const billed: { cost: number | null } = { cost: earlier === null ? null : Number.POSITIVE_INFINITY };
  try {
    const model = resolveWorkerModel(host.db, worker.model, known.id);
    const agent = await startSdkWorker({
      folder,
      prompt: promptWithWorkerHint(plan.prompt, true),
      mode: modeOf(host.db, worker.bot),
      env,
      sessionId,
      ...(plan.plugin?.kind === "claude-sdk-local-plugin" ? { plugins: [{ type: "local" as const, path: plan.plugin.path }] } : {}),
      ...(earlier === null ? {} : { resume: earlier }),
      ...(model == null ? {} : { model }),
      ask: approvalAsker(host, worker),
      onUsage: (usage, model) => {
        const cost = costDelta(billed.cost, usage.costUsd);
        billed.cost = usage.costUsd;
        const input = usage.input + usage.cacheRead + usage.cacheWrite;
        if (input + usage.output > 0 || cost > 0) {
          recordModelUsage(
            host.db,
            { kind: "worker", bot: worker.bot, conversation: worker.conversation, account: known.id, model: model ?? "", wire: "agent", at: host.now().toISOString() },
            { input, output: usage.output, cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite, costUsd: cost },
          );
        }
        host.log?.("info", "sdk-worker-usage", { worker: worker.id, account: known.id, model: model ?? "", input: String(usage.input), output: String(usage.output), costUsd: cost.toFixed(4) });
      },
      ...(sdk === undefined ? {} : { sdk }),
    });
    return adoptLiveAgent(host, worker, base, agent, "Claude Agent SDK", `${RUN_PREFIX}${earlier ?? sessionId}`);
  } catch (error) {
    return settleFailed(host, worker.id, failedBase, startProblem(error));
  }
}

function approvalAsker(host: WorkerHost, worker: Worker): AskTool {
  return (request) =>
    requestApproval({
      db: host.db,
      hub: host.hub,
      now: host.now().toISOString(),
      botId: worker.bot,
      conversationId: worker.conversation,
      turnId: `worker-${worker.id}`,
      tool: request.tool,
      summary: request.summary,
      detail: request.detail,
      actor: `worker:${worker.id}`,
      signal: request.signal,
    });
}

function cliFallbackReason(device: string, why: string): string {
  return `The Claude Agent SDK ${why} (${device}), so this Worker runs Claude Code in a terminal instead. Classify never puts the API key on a command line, so Claude Code uses the sign-in of ${device}.`;
}

function fallbackToCli(host: WorkerHost, worker: Worker, place: WorkerPlace, reason: string, launchCli: LaunchCli): Promise<Worker> {
  host.db.prepare("UPDATE workers SET engine = 'claude', account = NULL WHERE id = ?").run(worker.id);
  return launchCli(host, worker.id, { ...place, reason: reason.slice(0, PROGRESS_MAX) });
}

function settleFailed(host: WorkerHost, id: string, base: WorkerPatch, problem: string): Worker {
  const before = readWorker(host.db, id);
  const settled = settleWorker(host, id, {
    ...base,
    status: "failed",
    progress: redactStoredText(problem).slice(0, PROGRESS_MAX),
    capabilities: ENDED_CAPABILITIES,
  });
  if (before !== null && !FINISHED_WORKER_STATUSES.has(before.status)) host.log?.("info", "worker-end", { worker: id, signal: "agent-exit", detail: "start" });
  host.hub.flush();
  return settled;
}

function startProblem(error: unknown): string {
  if (error instanceof SdkUnavailable) return error.message;
  return `The Claude Agent SDK did not start: ${error instanceof Error ? error.message : "no answer"}`;
}

function modeOf(db: DatabaseSync, botId: string): PermissionMode {
  return readBot(db, botId)?.permission ?? "full";
}

function homeOf(host: WorkerHost): string {
  const home = host.runEnv["HOME"];
  return home === undefined || home === "" ? homedir() : home;
}

function expandHome(folder: string, home: string): string {
  if (folder === "~") return home;
  if (folder.startsWith("~/")) return join(home, folder.slice(2));
  return folder;
}
