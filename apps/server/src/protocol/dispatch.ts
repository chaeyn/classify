import { searchMessages } from "../conversations/search.js";
import type { DatabaseSync } from "node:sqlite";
import { ANTIGRAVITY_ACCOUNTS_FEATURE, BOT_TURN_EVAL_FEATURE, DSH_WORKER_FEATURE, EVENT_NAMES, MEMORY_AGENT_MCP_FEATURE, MEMORY_CONSOLIDATION_FEATURE, MEMORY_DOCUMENTS_FEATURE, MEMORY_EXTERNAL_SYNC_FEATURE, MEMORY_HISTORY_FEATURE, MEMORY_SOURCE_KINDS_FEATURE, MESSAGE_COMMENTS_FEATURE, MIN_DESKTOP_VERSION, MODEL_APPLY_FEATURE, MODEL_METADATA_FEATURE, MODEL_ONLY_CHAIN_FEATURE, SEND_LATENCY_FEATURE, TEAM_BOT_RECORD_FEATURE, TERMINAL_APP_ONLY_FEATURE, VOICE_CALL_DUPLEX_FEATURE, VOICE_CALL_FEATURE, VOICE_CALL_TEAM_FEATURE, WORKER_PSTACK_FEATURE, isAppDeviceRequest, type MethodName, type Params, type RequestFrame, type ResponseFrame, type Result } from "@chaeyn/classify-protocol";
import { resumeQueuedUpdate, updateJoinedDevices } from "../devices/update.js";
import { serverVersion } from "../release/version.js";
import type { SelfUpdate } from "../release/update.js";
import { addAccount, listAccounts, removeAccount, renameAccount, testAccount, type AccountLog } from "../accounts/accounts.js";
import { installAgent, signIn, signInCancel, signInCode, signInWait, signInWithKey } from "../accounts/sign-in-methods.js";
import { createBot, deleteBot, deletedWithKey, listBots, readBot, readConversation, updateBot, updateConversationSettings } from "../bots/bots.js";
import {
  botApplyResult,
  botLabel,
  botUpdateSummary,
  guardBotApply,
  guardBotCreate,
  guardBotDelete,
  guardBotUpdate,
  guardTeamDelete,
  guardTeamUpdate,
  recordBotChanges,
  rememberBotApply,
  teamLabel,
  teamUpdateSummary,
  type AppliedBotChange,
} from "../bots/changes.js";
import { deliverBotMessage } from "../bots/message.js";
import { declineHandoff, findBot, handOff, registerHandoffs } from "../conversations/handoff.js";
import { BOT_TEMPLATES, botStart } from "../bots/templates.js";
import { createRoutine, deleteRoutine, listRoutinesFor, updateRoutine } from "../routines/routines.js";
import { noteSchedule, runRoutine } from "../routines/scheduler.js";
import { addTodo, listTodos, removeTodo, setTodo } from "../todos/todos.js";
import { cancelWake, createWake, greetNewBot, listWakes } from "../wakes/wakes.js";
import { botHookSecrets, createHook, deleteHook, listHooksFor, updateHook } from "../hooks/hooks.js";
import {
  dismissWorker,
  finishWorker,
  listWorkersFor,
  markConversationWorkersSeen,
  readWorkerInbox,
  updateWorker,
} from "../workers/workers.js";
import { rerunWorkerNow, startWorkerNow, steerWorkerNow, stopBotWorkers, stopWorkerNow } from "../workers/launch.js";
import { clearWorkerDefault, listWorkerDefaults, setWorkerDefault } from "../workers/defaults.js";
import { switchWorkerAccount } from "../workers/switch.js";
import { armAdapter, setAdapterKey, syncAdapters } from "../workers/adapters.js";
import { deleteBotFile, listBotFiles, provisionBotFolder, readBotFile, removeBotFolder, writeBotFile } from "../bots/files.js";
import { readProfile, writeProfile } from "../bots/profile.js";
import { draftSoul, inBackground, type FastHost } from "../bots/soul-fast.js";
import { readSoul, resolveSoul, revertSoul, soulHistory, updateSoul } from "../bots/soul.js";
import { answerRoute, holdRoute, undoRoute } from "../conversations/route.js";
import { proposeConnectCard, resolveConnectCards } from "../connectors/card.js";
import { answerElicitation, listElicitations } from "../connectors/elicitation.js";
import { rebindJoinedConnectors } from "../connectors/rebind.js";
import {
  addConnection,
  addConnector,
  listConnectors,
  readConnector,
  removeConnection,
  removeConnector,
  testConnection,
  updateConnection,
  updateConnector,
  type McpClient,
} from "../connectors/connectors.js";
import { gateBot, noteBotChange } from "../approvals/gate.js";
import { callConnectorFromShell } from "../tools/shell-connector.js";
import { assertRunBinding, finishRunApproval } from "../approvals/run.js";
import { editApproval } from "../approvals/edit.js";
import { listApprovals, resolveApprovalResult } from "../approvals/store.js";
import { claimEvalJob, createEvalJob, decideEvalJob, readEvalJob } from "../eval/jobs.js";
import { launchEvalRun } from "../eval/runner.js";
import { postConversation } from "../approvals/post.js";
import { readConversationPage } from "../conversations/messages.js";
import { clearQuick, continueInMain, openQuick } from "../quick/quick.js";
import { listArtifacts } from "../media/artifact-list.js";
import { mediaSize } from "../media/size.js";
import { cancelPlan } from "../conversations/team-plan.js";
import { handoffTeamPost, rerouteTeamPost, sendPost } from "../conversations/team-route.js";
import { readTeamRouteLog } from "../conversations/team-route-log.js";
import {
  readInspectConversations,
  readInspectLogs,
  readInspectQueue,
  readInspectThread,
  readInspectTurns,
  readInspectWorker,
} from "../inspect/reads.js";
import { readTypesafe, removeTypesafe, setTypesafe, testTypesafe } from "../conversations/typesafe.js";
import { createTeam, deleteTeam, teamDeletedWithKey, updateTeam } from "../conversations/teams.js";
import { changeTeamMemory, readTeamMemory, removeTeamFolder } from "../memory/team.js";
import { changeTeamRouting, readTeamRouting } from "../memory/team-routing.js";
import { diagnoseMemory } from "../memory/diagnose.js";
import { addMemorySource, listMemorySources, removeMemorySource, setMemorySource, syncMemorySources } from "../memory/external-service.js";
import { addMemoryExport, listMemoryExports, removeMemoryExport, runMemoryExports } from "../memory/export-service.js";
import {
  memoryConsolidationStatus,
  readMemoryConsolidationLog,
  runMemoryConsolidationMethod,
  undoMemoryConsolidation,
} from "../memory/consolidate-service.js";
import { getMemoryDocument, saveMemoryDocument } from "../memory/document.js";
import { memoryHistory } from "../memory/history.js";
import { memoryAgentEndpoint } from "../memory/mcp-tools.js";
import { memorySearch, memoryTree } from "../memory/search.js";
import { getMemorySettings, updateMemorySettings } from "../memory/settings-service.js";
import { memorySourceRead, memorySourceTree } from "../memory/source-browse.js";
import { memorySourceProviders } from "../memory/providers.js";
import type { ExternalWorld } from "../memory/external-scan.js";
import {
  approveMemory,
  correctMemory,
  listMemory,
  memoryStatus,
  readMemory,
  recallMemory,
  rejectMemory,
  reindexMemory,
  restoreMemory,
  retireMemory,
  saveMemory,
} from "../memory/service.js";
import { reactToMessage } from "../conversations/reactions.js";
import { editQueued, moveQueued, readQueue, removeQueued } from "../conversations/queue.js";
import { markRead } from "../conversations/read.js";
import { dismissCatchUp, readCatchUp } from "../conversations/catch-up.js";
import { markReplySuggestion, readReplySuggestion, resetReplySuggestions } from "../conversations/reply-suggest.js";
import { displayCode, type PairingCodes } from "../devices/pairing.js";
import { applyReport, primaryCapacity, refreshSshCapacity, sshCapacityProbe, type CapacityProbe } from "../devices/capacity.js";
import { retirePreviousJoin } from "../devices/replacement.js";
import { listMachines, recordMachineId, revokeMachine, stopMachineDaemon } from "../devices/machines.js";
import { addSshDevice, listDevices, readDevice, recordDeviceRequests, recordDeviceVersion, renameDevice, revokeDevice } from "../devices/devices.js";
import { deviceAsks } from "../join/ask.js";
import { clearPin, listPins, setPin } from "../devices/pins.js";
import { applyAgentReport, connectAgent, disconnectAgent, listAgentsFor } from "../agents/agents.js";
import { computerGrant, computerStatus } from "../computer/methods.js";
import { seedMacConnection } from "../computer/seed.js";
import { agentsReady, refreshOwnAgents } from "../agents/detect.js";
import { refreshSshAgents } from "../agents/ssh.js";
import { listRuns, startRun, stopRun } from "../runs/runs.js";
import type { TicketStore } from "../terminal/tickets.js";
import { cancelExec } from "../exec/registry.js";
import { newTerminal } from "../terminal/new.js";
import { openTerminal, openTerminalState } from "../terminal/open.js";
import { deviceExec } from "../exec/device-exec.js";
import {
  editConversation,
  retryConversation,
  sendQueuedNow,
  startTurn,
  stopConversation,
  type ProviderSource,
} from "../loop/engine.js";
import { noteAccountAdded, refreshModels } from "../models/refresh.js";
import { answerSecret } from "../conversations/secret-card.js";
import { listEnvSettings } from "../envsettings/env-settings.js";
import { orderWebSearch, readWebSearch, removeWebSearch, setWebSearch } from "../websearch/store.js";
import { listModelAccounts } from "../models/store.js";
import { applyModels } from "../models/apply.js";
import { Cancelled, safeMessage, type FetchLike } from "../providers/index.js";
import { closeAgentConversations } from "../providers/agent/index.js";
import { catalogPlugins, installPlugin, removePlugin } from "../plugins/install.js";
import { readSettings, updateSettings } from "../settings/settings.js";
import { backupStatus, setBackupSchedule, type DeviceOf } from "../backup/schedule.js";
import { queryCollection } from "../documents/collections.js";
import { listUsage, usageAccountsChanged, usageChanged } from "../usage/list.js";
import type { UsageDeps } from "../usage/read.js";
import { readTokenUsage } from "../usage/tokens.js";
import { backlinksFor, searchDocuments } from "../documents/search.js";
import { documentImport } from "../documents/import/core.js";
import type { VaultHost } from "../vault/host.js";
import { linkAllBotMemory, vaultCall, vaultHost } from "../vault/service.js";
import { addMcpToken, listMcpTokens, removeMcpToken } from "../vault/mcp/tokens.js";
import { documentStore } from "../documents/store.js";
import { loadYjs } from "../lazy/yjs.js";
import { readPrefs, setAppearance, setGroups, setHidden, setPins, setTeams } from "../prefs/prefs.js";
import { listEvidence } from "../skills/evidence.js";
import { approveProposal, listProposals, readLoop, reflectNow, rejectProposal, setLoop, listSkillLibrary } from "../skills/loop.js";
import { skillLoopHost } from "../skills/host.js";
import type { SecretStore } from "../secrets/store.js";
import type { SpawnPty } from "../terminal/attach.js";
import { newestSeq, withTransaction } from "../db/database.js";
import { grokBotExportSkillText } from "../import/agents/grok-bot-bundle.js";
import { runImportMethod } from "../import/agents/run.js";
import {
  designerApply,
  designerDismiss,
  designerEnsure,
  designerForget,
  designerRecommend,
  designerSources,
  designerWeeklyGet,
  designerWeeklySet,
} from "../designer/methods.js";
import type { UploadStore } from "../import/agents/upload.js";
import type { FreeBytes } from "../media/store.js";
import type { MediaUploads } from "../media/uploads.js";
import { connectInfoOf, type ConnectService } from "../connect/keys.js";
import { startMove } from "../primary/move.js";
import { checkWithTarget } from "../primary/target-check.js";
import type { BundleOffer, CarryTargets } from "../primary/carry.js";
import { noTailnet, type Tailnet } from "../primary/tailnet.js";
import type { MoveLock } from "../primary/lock.js";
import type { DialReach } from "../primary/dial.js";
import {
  callDesktopSession,
  listDesktopSessions,
  removeDesktopSession,
  startDesktopSession,
  stopDesktopSession,
} from "../desktop/handlers.js";
import type { CommandRunner } from "../desktop/runner.js";
import { findOnAnyDevice, pullFromAnyDevice, pushToAnyDevice, readOnAnyDevice } from "../devices/work-methods.js";
import type { Voice } from "../voice/sessions.js";
import type { VoiceCalls } from "../voice/call.js";
import type { DuplexLifecycle } from "../voice/duplex-lifecycle.js";
import type { PushSender } from "../push/sender.js";
import { dropPushToken, registerPush } from "../push/tokens.js";
import { writeExternal, writeTtsVoice } from "../voice/settings.js";
import { MethodError } from "./errors.js";
import { PSTACK_ENGINE_LIST, PSTACK_PRIMARY_ONLY, PSTACK_VERSION } from "../pstack/pstack.js";
import { historyConversation, quickToolRefused, QUICK_REFUSAL } from "../quick/context.js";
import { runWebSearch } from "../websearch/search.js";
import { searchHistory } from "../tools/history.js";
import { runConnectorTool } from "../tools/connector.js";
import type { Hub, Subscriber } from "./hub.js";
import type { SendLatencyHandle } from "./send-latency.js";
import type { QuietGc } from "../daemon/quiet-gc.js";

export interface Services {
  readonly vault?: VaultHost;
  readonly db: DatabaseSync;
  readonly hub: Hub;
  readonly pairing: PairingCodes;
  readonly secrets: SecretStore;
  readonly fetch: FetchLike;
  readonly mcp: McpClient;
  readonly now: () => Date;
  readonly dataDir: string;
  readonly connect?: ConnectService;
  readonly runEnv: NodeJS.ProcessEnv;
  readonly tickets: TicketStore;
  readonly move: MoveLock;
  readonly carry?: {
    readonly targets: CarryTargets;
    readonly bundle: BundleOffer;
    readonly port: () => number;
    readonly retire: () => void;
    readonly dial?: DialReach;
    readonly tailnet: () => Promise<Tailnet | null>;
  };
  readonly mediaLimitBytes?: number;
  readonly mediaPartBytes?: number;
  readonly mediaFreeBytes?: FreeBytes;
  readonly mediaUploads?: MediaUploads;
  readonly uploads?: UploadStore;
  readonly importUploadLimitBytes?: number;
  readonly loadPty?: () => Promise<SpawnPty>;
  readonly loadProvider?: ProviderSource;
  readonly log?: AccountLog;
  readonly deviceOf?: DeviceOf;
  readonly probeCapacity?: CapacityProbe;
  readonly usage?: UsageDeps;
  readonly desktopRun?: CommandRunner;
  readonly platform?: NodeJS.Platform;
  readonly selfUpdate?: SelfUpdate;
  readonly voice?: Voice;
  readonly voiceCalls?: VoiceCalls;
  readonly voiceDuplex?: DuplexLifecycle;
  readonly push?: PushSender;
  readonly quiet?: QuietGc;
  readonly localWorld?: ExternalWorld;
  readonly listener?: { readonly host: string; readonly port: () => number };
}

export type Caller =
  | { readonly kind: "local" }
  | { readonly kind: "device"; readonly id: string; readonly connection?: Subscriber; readonly latency?: SendLatencyHandle }
  | {
      readonly kind: "bot";
      readonly botId: string;
      readonly conversationId: string;
      readonly turnId: string;
      readonly orchestrator: boolean;
      readonly workerId?: string;
    };

type Handler<M extends MethodName> = (
  services: Services,
  caller: Caller,
  params: Params<M>,
) => Result<M> | Promise<Result<M>>;

function atSeq<T extends object>(db: DatabaseSync, read: () => T): T & { eventSeq: number } {
  return withTransaction(db, () => ({ ...read(), eventSeq: newestSeq(db) }));
}

registerHandoffs();

async function linkNewBotMemory(services: Services, botId: string): Promise<void> {
  if (services.vault === undefined) return;
  try {
    await linkAllBotMemory(services, await services.vault.current(), botId);
  } catch (error) {
    services.log?.("error", "bot memory", { message: error instanceof Error ? error.message : "the memory was not linked" });
  }
}

function fastHost(services: Services): FastHost {
  return {
    db: services.db,
    hub: services.hub,
    secrets: services.secrets,
    fetch: services.fetch,
    now: services.now,
    dataDir: services.dataDir,
    ...(services.loadProvider === undefined ? {} : { loadProvider: services.loadProvider }),
    ...(services.quiet === undefined ? {} : { quiet: services.quiet }),
    ...(services.vault === undefined ? {} : { vault: services.vault }),
  };
}

async function deleteBotOperation(services: Services, caller: Caller, params: Params<"bot.delete">): Promise<void> {
  const { db, secrets, now, dataDir } = services;
  const forgetHookSecrets = botHookSecrets({ db, secrets }, params.id);
  await stopBotWorkers(services, caller, params.id);
  const droppedTeams = deleteBot(db, params.id, now().toISOString(), params.key);
  await closeAgentConversations({ bot: params.id }, "bot deleted");
  await forgetHookSecrets();
  await removeBotFolder(dataDir, params.id);
  await Promise.all(droppedTeams.map((teamId) => removeTeamFolder(dataDir, teamId)));
}

async function deleteTeamOperation(services: Services, params: Params<"team.delete">): Promise<boolean> {
  const { db, dataDir } = services;
  const deleted = deleteTeam(db, params);
  void closeAgentConversations({ conversation: params.id }, "conversation deleted");
  await removeTeamFolder(dataDir, params.id);
  return deleted;
}

const HANDLERS: { readonly [M in MethodName]?: Handler<M> } = {
  "bot.list": ({ db }) => atSeq(db, () => listBots(db)),
  "bot.create": async (services, caller, params) => {
    const { db, now, dataDir } = services;
    if (caller.kind === "bot") guardBotCreate(db, caller, params);
    const existed = readBot(db, params.id) !== null;
    const start = botStart(params);
    const bot = createBot(db, start.params, now().toISOString());
    await provisionBotFolder(dataDir, bot.id, bot.name, start.instructions);
    await linkNewBotMemory(services, bot.id);
    if (start.instructions !== undefined) inBackground(draftSoul(fastHost(services), bot.id));
    if (params.greet === true) greetNewBot(services, bot.id, params.greetingLanguage);
    if (caller.kind === "bot" && !existed) {
      recordBotChanges(services, caller, [{ method: "bot.create", summary: `created bot ${botLabel(db, bot.id)}` }]);
    }
    return bot;
  },
  "bot.templates": () => ({ templates: [...BOT_TEMPLATES] }),
  "bot.update": (services, caller, params) => {
    const { db, now } = services;
    if (caller.kind === "bot") guardBotUpdate(db, caller, params);
    const before = readBot(db, params.id);
    const bot = updateBot(db, params, now().toISOString());
    if (params.checkIn !== undefined) noteSchedule(db);
    void closeAgentConversations({ bot: params.id }, "bot changed");
    if (caller.kind === "bot") {
      const summary = botUpdateSummary(db, before, bot);
      if (summary !== null) recordBotChanges(services, caller, [{ method: "bot.update", summary }]);
    }
    return bot;
  },
  "bot.delete": async (services, caller, params) => {
    const { db } = services;
    if (deletedWithKey(db, params.key, params.id)) return {};
    if (caller.kind === "bot") guardBotDelete(db, caller, params);
    const label = botLabel(db, params.id);
    await deleteBotOperation(services, caller, params);
    if (caller.kind === "bot") {
      recordBotChanges(services, caller, [{ method: "bot.delete", summary: `deleted bot ${label}` }]);
    }
    return {};
  },
  "bot.apply": async (services, caller, params) => {
    const { db, now } = services;
    const prior = botApplyResult(db, params.key);
    if (prior !== null) return prior;
    if (caller.kind === "bot") guardBotApply(db, caller, params.changes);
    const applied: Array<Result<"bot.apply">["applied"][number]> = [];
    const notices: AppliedBotChange[] = [];
    for (const [index, change] of params.changes.entries()) {
      const key = `${params.key}:${String(index)}`;
      if (change.method === "bot.delete") {
        const deleteParams: Params<"bot.delete"> = { id: change.id, key };
        if (!deletedWithKey(db, key, change.id)) {
          if (caller.kind === "bot") guardBotDelete(db, caller, deleteParams);
          const label = botLabel(db, change.id);
          await deleteBotOperation(services, caller, deleteParams);
          notices.push({ method: "bot.delete", summary: `deleted bot ${label}` });
        }
        applied.push({ method: "bot.delete", id: change.id });
        continue;
      }
      if (change.method === "team.delete") {
        const deleteParams: Params<"team.delete"> = { id: change.id, key };
        if (!teamDeletedWithKey(db, key, change.id)) {
          if (caller.kind === "bot") guardTeamDelete(db, caller, deleteParams);
          const label = teamLabel(db, change.id);
          const deleted = await deleteTeamOperation(services, deleteParams);
          if (deleted) notices.push({ method: "team.delete", summary: `deleted team ${label}` });
        }
        applied.push({ method: "team.delete", id: change.id });
        continue;
      }
      const updateParams: Params<"team.update"> = {
        id: change.id,
        key,
        ...(change.title === undefined ? {} : { title: change.title }),
        ...(change.coordinator === undefined ? {} : { coordinator: change.coordinator }),
        ...(change.members === undefined ? {} : { members: [...change.members] }),
      };
      if (caller.kind === "bot") guardTeamUpdate(db, caller, updateParams);
      const before = readConversation(db, change.id);
      const after = updateTeam(db, updateParams, now().toISOString());
      const summary = teamUpdateSummary(db, before, after);
      if (summary !== null) notices.push({ method: "team.update", summary });
      applied.push({ method: "team.update", id: change.id, team: after });
    }
    const result: Result<"bot.apply"> = { applied };
    rememberBotApply(db, params.key, result);
    if (caller.kind === "bot") recordBotChanges(services, caller, notices);
    return result;
  },
  "bot.message": (services, caller, params) => {
    const urgent = params.urgent === true;
    if (params.handoff === "send") return handOff(services, caller, params.bot, params.text, urgent);
    if (params.handoff === "skip") return declineHandoff(services, caller, params.bot, params.text);
    return deliverBotMessage(services, {
      caller,
      bot: findBot(services.db, params.bot)?.id ?? params.bot,
      ...(params.require === undefined ? {} : { require: params.require }),
      text: params.text,
      key: params.key,
      urgent,
      ...(params.from === undefined ? {} : { from: params.from }),
    });
  },
  "bot.files.list": async ({ db, dataDir }, _caller, params) => {
    requireBot(db, params.bot);
    return { files: await listBotFiles(dataDir, params.bot, params.dir) };
  },
  "bot.files.read": async ({ db, dataDir }, _caller, params) => {
    requireBot(db, params.bot);
    return readBotFile(dataDir, params.bot, params.path);
  },
  "bot.files.write": async ({ db, dataDir }, _caller, params) => {
    requireBot(db, params.bot);
    return writeBotFile(dataDir, params.bot, params.path, params.text, params.baseModifiedAt);
  },
  "bot.files.delete": async ({ db, dataDir }, _caller, params) => {
    requireBot(db, params.bot);
    await deleteBotFile(dataDir, params.bot, params.path);
    return {};
  },
  "bot.soul.get": (services, caller, params) => readSoul(services, soulBot(caller, params.id)),
  "bot.soul.update": async (services, caller, params) => ({ change: await updateSoul(services, caller, params) }),
  "bot.soul.history": (services, caller, params) => ({ changes: soulHistory(services, soulBot(caller, params.id), params.limit) }),
  "bot.soul.revert": async (services, caller, params) => ({ change: await revertSoul(services, caller, params) }),
  "bot.soul.resolve": async (services, caller, params) => ({ change: await resolveSoul(services, caller, params) }),
  "handoff.answer": (services, caller, params) => answerRoute(services, personOnly(caller, params)),
  "handoff.hold": (services, caller, params) => holdRoute(services, personOnly(caller, params)),
  "handoff.undo": (services, caller, params) => undoRoute(services, personOnly(caller, params)),
  "profile.read": ({ dataDir }) => readProfile(dataDir),
  "profile.write": ({ dataDir }, _caller, params) => writeProfile(dataDir, params),
  "device.list": async ({ db, dataDir, now }) => {
    const primary = await primaryCapacity(db, dataDir, now());
    return atSeq(db, () => ({ devices: listDevices(db, primary) }));
  },
  "device.add": async (services, _caller, params) => {
    if (params.kind === "ssh") {
      const device = await addSshDevice(services.db, params, services.now().toISOString(), services.dataDir, services.runEnv);
      void refreshSshAgents(services, device.id, undefined, { firstTimeOnly: true });
      return { kind: "ssh", device };
    }
    const pending = services.pairing.issue(params.name, params.kind, params.key);
    const issued = { code: displayCode(pending.code), expiresAt: new Date(pending.expiresAt).toISOString() };
    if (params.kind === "joined") return { kind: "joined", ...issued };
    return { kind: "client", ...issued };
  },
  "device.rename": ({ db, now }, _caller, params) => renameDevice(db, params, now().toISOString()),
  "device.revoke": ({ db, hub, now, voiceCalls }, caller, params) => {
    revokeDevice(db, params.id, actorOf(caller), now().toISOString());
    voiceCalls?.endDevice(params.id);
    hub.disconnect(params.id);
    return {};
  },
  "machine.list": async (services, _caller, params) => {
    const { db, hub, dataDir, now, runEnv } = services;
    if (params.refresh === true) {
      const probe = services.probeCapacity ?? sshCapacityProbe(dataDir, runEnv);
      await refreshSshCapacity(db, now, probe, { force: true });
    }
    const primary = await primaryCapacity(db, dataDir, now());
    return atSeq(db, () => ({ machines: listMachines(db, (device) => hub.connected(device), primary) }));
  },
  "machine.report": async (services, caller, params) => {
    if (caller.kind !== "device") throw new MethodError("forbidden", "machine.report runs for a connected device");
    const now = services.now().toISOString();
    recordMachineId(services.db, caller.id, params.machineId, params.version, now);
    if (params.previousSignature !== undefined) {
      retirePreviousJoin(services.db, caller.id, params.previousSignature, (id) => services.hub.connected(id), actorOf(caller), now);
    }
    const outcome = await rebindJoinedConnectors(services, caller.id, params.machineId).catch((error: unknown) => {
      services.log?.("error", "connector-rebind", {
        device: caller.id,
        message: error instanceof Error ? error.message : "connector rebind failed",
      });
      return null;
    });
    if (outcome !== null) void outcome.reconnect;
    return {};
  },
  "machine.revoke": ({ db, hub, now }, caller, params) => {
    for (const id of revokeMachine(db, params.id, actorOf(caller), now().toISOString())) hub.disconnect(id);
    return {};
  },
  "machine.daemon.stop": ({ db, hub, now }, caller, params) => {
    for (const id of stopMachineDaemon(db, params.id, actorOf(caller), now().toISOString())) hub.disconnect(id);
    return {};
  },
  "device.report": ({ db, now }, caller, params) => {
    if (caller.kind !== "device") throw new MethodError("forbidden", "only a joined device reports its own capacity");
    applyReport(db, caller.id, params, now());
    return {};
  },
  "device.exec": (services, caller, params) => deviceExec(services, caller, params),
  "device.exec.skip": ({ db }, caller, params) => {
    if (caller.kind === "bot") throw new MethodError("forbidden", "only the person can skip a terminal step");
    if (!cancelExec(db, params.exec, { by: "skip" })) throw new MethodError("not_found", "no command is waiting in a terminal under that id");
    return {};
  },
  "device.find": (services, caller, params) => findOnAnyDevice(services, caller, params),
  "device.read": (services, caller, params) => readOnAnyDevice(services, caller, params),
  "device.pull": (services, caller, params) => pullFromAnyDevice(services, caller, params),
  "device.push": (services, caller, params) => pushToAnyDevice(services, caller, params),
  "pin.list": ({ db }) => atSeq(db, () => ({ pins: listPins(db) })),
  "pin.set": ({ db, now }, _caller, params) => setPin(db, params, now().toISOString()),
  "pin.clear": ({ db, now }, _caller, params) => clearPin(db, params, now().toISOString()),
  "agent.list": async (services, _caller, params) => {
    if (params.refresh === true) await Promise.all([refreshOwnAgents(services), refreshSshAgents(services, params.device)]);
    else await agentsReady(services);
    return atSeq(services.db, () => ({ agents: listAgentsFor(services.db, params) }));
  },
  "agent.connect": async (services, _caller, params) => {
    await agentsReady(services);
    const agent = connectAgent(services.db, params, services.now().toISOString());
    usageChanged(services);
    return agent;
  },
  "agent.disconnect": async (services, _caller, params) => {
    await agentsReady(services);
    const agent = disconnectAgent(services.db, params, services.now().toISOString());
    usageChanged(services);
    return agent;
  },
  "agent.install": (services, _caller, params) => installAgent(services, params),
  "agent.report": async (services, caller, params) => {
    const { db, now } = services;
    if (caller.kind !== "device" || readDevice(db, caller.id)?.kind !== "joined") {
      throw new MethodError("forbidden", "agent.report runs for a joined device");
    }
    const agents = applyAgentReport(db, caller.id, params.agents, now().toISOString(), params.unread);
    await seedMacConnection(services, caller.id, agents).catch((error: unknown) => {
      services.log?.("error", "mac connection", { message: error instanceof Error ? error.message : "the Mac connection was not added" });
    });
    return { agents };
  },
  "features.report": ({ db, now }, caller, params) => {
    if (caller.kind !== "device") throw new MethodError("forbidden", "features.report runs for a connected device");
    if (params.deviceRequests !== undefined) {
      const kind = readDevice(db, caller.id)?.kind;
      if (kind === "client") {
        for (const name of params.deviceRequests) {
          if (!isAppDeviceRequest(name)) {
            throw new MethodError("forbidden", `a client device does not answer ${name}`);
          }
        }
      } else if (kind !== "joined") {
        throw new MethodError("forbidden", "deviceRequests come from a joined device or the app");
      }
      deviceAsks(db).advertise(caller.id, params.deviceRequests);
      recordDeviceRequests(db, caller.id, params.deviceRequests);
    }
    if (params.version !== undefined) {
      if (readDevice(db, caller.id)?.kind !== "joined") {
        throw new MethodError("forbidden", "version comes from a joined device");
      }
      recordDeviceVersion(db, caller.id, params.version, now().toISOString());
      resumeQueuedUpdate(db, caller.id);
    }
    if (params.events !== undefined && caller.connection !== undefined) {
      caller.connection.events = new Set(params.events);
    }
    return {};
  },
  "run.list": (services, _caller, params) => listRuns(services, params),
  "run.start": (services, caller, params) => startRun(services, actorOf(caller), params),
  "run.stop": (services, caller, params) => stopRun(services, actorOf(caller), params),
  "terminal.open": (services, caller, params) => openTerminal(services, caller, params),
  "terminal.openState": (services, caller, params) => openTerminalState(services, caller, params),
  "terminal.new": (services, caller, params) => newTerminal(services, caller, params),
  "account.list": ({ db }) => atSeq(db, () => listAccounts(db)),
  "account.add": async (services, _caller, params) => {
    const account = await addAccount(services.db, services.secrets, params, services.now().toISOString(), services.fetch, services.runEnv);
    noteAccountAdded(services, account.id);
    usageAccountsChanged(services.db);
    return account;
  },
  "account.remove": async ({ db, secrets, now }, _caller, params) => {
    const result = await removeAccount(db, secrets, params.id, now().toISOString());
    usageAccountsChanged(db);
    return result;
  },
  "account.rename": ({ db, now }, _caller, params) => {
    const account = renameAccount(db, params.id, params.label, now().toISOString());
    usageAccountsChanged(db);
    return account;
  },
  "account.test": async (services, _caller, params) => {
    const result = await testAccount(services.db, services.secrets, services.fetch, params.id, services.now().toISOString(), services.log, services.runEnv);
    if (result.outcome === "ok") noteAccountAdded(services, params.id);
    return result;
  },
  "account.signIn": (services, _caller, params) => signIn(services, params),
  "account.signIn.code": (services, _caller, params) => signInCode(services, params),
  "account.signIn.wait": (services, _caller, params) => signInWait(services, params),
  "account.signIn.key": (services, _caller, params) => signInWithKey(services, params),
  "account.signIn.cancel": (services, _caller, params) => signInCancel(services, params),
  "websearch.get": ({ db, now }) => readWebSearch(db, now()),
  "websearch.set": (services, _caller, params) => setWebSearch(services, params),
  "websearch.remove": (services, _caller, params) => removeWebSearch(services, params.provider),
  "websearch.order": ({ db, now }, _caller, params) => orderWebSearch(db, params.providers, now()),
  "web.search": async (services, caller, params) => {
    if (caller.kind !== "bot") throw new MethodError("forbidden", "web.search runs inside a bot turn");
    if (quickToolRefused("web_search", { query: params.query })) throw new MethodError("forbidden", QUICK_REFUSAL);
    const outcome = await runWebSearch({ db: services.db, secrets: services.secrets, fetch: services.fetch, now: services.now }, params);
    return { status: outcome.status === "failed" ? "failed" : "done", text: outcome.text };
  },
  "history.search": (services, caller, params) => {
    if (caller.kind !== "bot") throw new MethodError("forbidden", "history.search runs inside a bot turn");
    if (quickToolRefused("history", { query: params.query })) throw new MethodError("forbidden", QUICK_REFUSAL);
    const conversation = historyConversation(services.db, caller.conversationId);
    const outcome = searchHistory(services.db, conversation, params.query, params.limit ?? 5, services.dataDir);
    return { status: outcome.status === "done" ? "done" : "failed", text: outcome.text };
  },
  "typesafe.get": (services) => readTypesafe(services),
  "typesafe.set": (services, _caller, params) => setTypesafe(services, params.apiKey),
  "typesafe.test": (services) => testTypesafe(services),
  "typesafe.remove": (services) => removeTypesafe(services),
  "voice.status": (services, caller) => voiceConfigOf(services, caller).voice.status(),
  "voice.stt.open": (services, caller, params) => {
    const { voice, connection } = voiceOf(services, caller);
    return voice.open(connection, params.language);
  },
  "voice.stt.push": (services, caller, params) => {
    const { voice, connection } = voiceOf(services, caller);
    voice.push(connection, params.session, Buffer.from(params.audio, "base64"));
    return {};
  },
  "voice.stt.close": (services, caller, params) => {
    const { voice, connection } = voiceOf(services, caller);
    return voice.close(connection, params.session);
  },
  "voice.tts.open": (services, caller, params) => {
    const { voice, connection } = voiceOf(services, caller);
    return voice.speakOpen(connection, params.text);
  },
  "voice.tts.read": (services, caller, params) => {
    const { voice, connection } = voiceOf(services, caller);
    return voice.speakRead(connection, params.session);
  },
  "voice.tts.cancel": (services, caller, params) => {
    const { voice, connection } = voiceOf(services, caller);
    voice.speakCancel(connection, params.session);
    return {};
  },
  "voice.gpu.set": async (services, caller, params) => {
    const { voice } = voiceConfigOf(services, caller);
    await writeExternal(services.db, services.secrets, params);
    return voice.status();
  },
  "voice.external.set": async (services, caller, params) => {
    const { voice } = voiceConfigOf(services, caller);
    await writeExternal(services.db, services.secrets, params);
    return voice.status();
  },
  "voice.install": (services, caller, params) => voiceConfigOf(services, caller).voice.install(params.target ?? "builtin"),
  "voice.tts.voice.set": (services, caller, params) => {
    const { voice } = voiceConfigOf(services, caller);
    writeTtsVoice(services.db, params.voice);
    return voice.status();
  },
  "voice.stt.cancel": (services, caller, params) => {
    const { voice, connection } = voiceOf(services, caller);
    voice.cancel(connection, params.session);
    return {};
  },
  "voice.call.open": (services, caller, params) => {
    const { calls, device } = voiceCallsOf(services, caller);
    return calls.open(device, params);
  },
  "voice.call.interrupt": (services, caller, params) => {
    const { calls, device } = voiceCallsOf(services, caller);
    calls.interrupt(device, params.call, params.turn);
    return {};
  },
  "voice.call.close": (services, caller, params) => {
    const { calls, device } = voiceCallsOf(services, caller);
    calls.closeCall(device, params.call);
    return {};
  },
  "voice.call.duplex.status": async (services, caller) => {
    if (caller.kind !== "device" || caller.connection === undefined) {
      throw new MethodError("forbidden", "only a paired device uses voice calls");
    }
    if (services.voiceDuplex === undefined) {
      throw new MethodError("unavailable", "duplex call mode is not available on this server");
    }
    return services.voiceDuplex.status();
  },
  "model.list": ({ db, now }, _caller, params) => {
    const at = now();
    return atSeq(db, () => listModelAccounts(db, at, params.account));
  },
  "model.refresh": (services, _caller, params) => refreshModels(services, params.key, params.account),
  "model.apply": ({ db, now }, caller, params) => {
    refuseUnlessPerson(db, caller, "apply model changes");
    const result = applyModels(db, params, now().toISOString());
    if (result.scope === "bots") {
      for (const bot of result.bots) void closeAgentConversations({ bot: bot.id }, "bot changed");
    }
    return result;
  },
  "skill.list": ({ db, dataDir }) => ({ skills: listSkillLibrary(db, dataDir) }),
  "skill.evidence.list": ({ db }, _caller, params) => ({ evidence: listEvidence(db, params) }),
  "skill.reflect": (services, _caller, params) => reflectNow(skillLoopHost(services), params),
  "skill.proposal.list": ({ db }, _caller, params) => ({ proposals: listProposals(db, params) }),
  "skill.proposal.approve": (services, caller, params) => approveProposal(services, params, actorOf(caller)),
  "skill.proposal.reject": (services, caller, params) => rejectProposal(services, params, actorOf(caller)),
  "skill.loop.get": ({ db }) => readLoop(db),
  "skill.loop.set": ({ db, now }, _caller, params) => {
    const loop = setLoop(db, params, now().toISOString());
    noteSchedule(db);
    return loop;
  },
  "settings.get": ({ db }) => atSeq(db, () => readSettings(db)),
  "settings.update": ({ db, now }, caller, params) => {
    if (params.voiceDuplex !== undefined) {
      refuseUnlessPerson(db, caller, "set duplex call hooks");
      if (caller.kind !== "local" && caller.kind !== "device") {
        throw new MethodError("forbidden", "only the person can set duplex call hooks");
      }
      if (params.confirm !== "full-access") {
        throw new MethodError("confirmation_required", "Setting duplex call hooks needs confirm: full-access.");
      }
    }
    return updateSettings(db, params, now().toISOString());
  },
  "prefs.get": ({ db }) => atSeq(db, () => readPrefs(db)),
  "prefs.pins.set": ({ db, now }, _caller, params) => setPins(db, params, now().toISOString()),
  "prefs.hidden.set": ({ db, now }, _caller, params) => setHidden(db, params, now().toISOString()),
  "prefs.teams.set": ({ db, now }, _caller, params) => setTeams(db, params, now().toISOString()),
  "prefs.groups.set": ({ db, now }, _caller, params) => setGroups(db, params, now().toISOString()),
  "prefs.appearance.set": ({ db, now }, _caller, params) => setAppearance(db, params, now().toISOString()),
  "conversation.read": (services, caller, params) => readConversationPage(services.db, params, caller.kind === "bot"),
  "artifact.list": ({ db }, _caller, params) => listArtifacts(db, params),
  "conversation.send": async (services, caller, params) => {
    const host = caller.kind === "device" && caller.latency !== undefined ? { ...services, sendLatency: caller.latency } : services;
    const result = await sendPost(host, params);
    markConversationWorkersSeen(services.db, params.conversation, services.now().toISOString());
    return result;
  },
  "quick.open": (services, _caller, params) => openQuick(services, params),
  "quick.clear": (services, _caller, params) => clearQuick(services, params),
  "quick.continue": (services, _caller, params) => continueInMain(services, params),
  "conversation.post": (services, caller, params) => postConversation(services, caller, params),
  "secret.answer": (services, caller, params) => answerSecret(services, caller, params),
  "conversation.stop": (services, _caller, params) => stopConversation(services, params),
  "conversation.retry": (services, _caller, params) => retryConversation(services, params),
  "conversation.edit": (services, _caller, params) => editConversation(services, params),
  "conversation.queue.list": ({ db }, _caller, params) => readQueue(db, params),
  "conversation.queue.edit": ({ db, now }, _caller, params) => editQueued(db, params, now().toISOString()),
  "conversation.queue.remove": ({ db, now }, _caller, params) => removeQueued(db, params, now().toISOString()),
  "conversation.queue.move": ({ db, now }, _caller, params) => moveQueued(db, params, now().toISOString()),
  "conversation.queue.sendNow": (services, _caller, params) => sendQueuedNow(services, params),
  "conversation.settings": ({ db, now }, _caller, params) => updateConversationSettings(db, params, now().toISOString()),
  "conversation.markRead": ({ db }, _caller, params) => markRead(db, params),
  "conversation.catchUp": (services, caller, params) => {
    refuseUnlessPerson(services.db, caller, "read a catch-up");
    return readCatchUp(services, params);
  },
  "conversation.catchUp.dismiss": ({ db, now }, caller, params) => {
    refuseUnlessPerson(db, caller, "dismiss a catch-up");
    return dismissCatchUp(db, params, now());
  },
  "conversation.suggestReply": (services, caller, params) => {
    refuseUnlessPerson(services.db, caller, "read a reply suggestion");
    return readReplySuggestion(services, params);
  },
  "conversation.suggestReply.mark": ({ db, now }, caller, params) => {
    refuseUnlessPerson(db, caller, "mark a reply suggestion");
    return markReplySuggestion(db, params, now().toISOString());
  },
  "conversation.suggestReply.reset": ({ db, now }, caller, params) => {
    refuseUnlessPerson(db, caller, "reset reply suggestions");
    return resetReplySuggestions(db, params, now().toISOString());
  },
  "team.create": async (services, caller, params) => {
    const { db, now, dataDir } = services;
    const existed = readConversation(db, params.id) !== null;
    if (!existed) await removeTeamFolder(dataDir, params.id);
    const conversation = createTeam(db, params, now().toISOString());
    if (caller.kind === "bot" && !existed) {
      recordBotChanges(services, caller, [{ method: "team.create", summary: `created team ${teamLabel(db, conversation.id)}` }]);
    }
    return conversation;
  },
  "team.update": (services, caller, params) => {
    const { db, now } = services;
    if (caller.kind === "bot") guardTeamUpdate(db, caller, params);
    const before = readConversation(db, params.id);
    const conversation = updateTeam(db, params, now().toISOString());
    if (caller.kind === "bot") {
      const summary = teamUpdateSummary(db, before, conversation);
      if (summary !== null) recordBotChanges(services, caller, [{ method: "team.update", summary }]);
    }
    return conversation;
  },
  "team.delete": async (services, caller, params) => {
    const { db } = services;
    if (caller.kind === "bot" && !teamDeletedWithKey(db, params.key, params.id)) {
      guardTeamDelete(db, caller, params);
    }
    const label = teamLabel(db, params.id);
    const deleted = await deleteTeamOperation(services, params);
    if (caller.kind === "bot" && deleted) {
      recordBotChanges(services, caller, [{ method: "team.delete", summary: `deleted team ${label}` }]);
    }
    return {};
  },
  "team.reroute": (services, caller, params) => rerouteTeamPost(services, params, caller),
  "team.handoff": (services, caller, params) => handoffTeamPost(services, caller, params),
  "team.plan.cancel": (services, caller, params) => cancelPlan(services, caller, params),
  "team.routeLog": ({ db }, _caller, params) => ({ rows: readTeamRouteLog(db, params.since) }),
  "inspect.turns": ({ db, now }, caller, params) => readInspectTurns(db, caller, params, now()),
  "inspect.queue": ({ db, now }, caller, params) => readInspectQueue(db, caller, params, now()),
  "inspect.conversations": ({ db }, caller, params) => readInspectConversations(db, caller, params),
  "inspect.thread": ({ db }, caller, params) => readInspectThread(db, caller, params),
  "inspect.worker": ({ db, now }, caller, params) => readInspectWorker(db, caller, params, now()),
  "inspect.logs": ({ db, dataDir }, caller, params) => readInspectLogs(db, dataDir, caller, params),
  "team.memory.read": (services, caller, params) => readTeamMemory(services, caller, params),
  "team.memory.change": (services, caller, params) => changeTeamMemory(services, caller, params),
  "team.routing.read": (services, caller, params) => readTeamRouting(services, caller, params),
  "team.routing.change": (services, caller, params) => changeTeamRouting(services, caller, params),
  "memory.list": (services, caller, params) => listMemory(services, caller, params),
  "memory.status": (services, caller) => memoryStatus(services, caller),
  "memory.read": (services, caller, params) => readMemory(services, caller, params),
  "memory.save": (services, caller, params) => saveMemory(services, caller, params),
  "memory.correct": (services, caller, params) => correctMemory(services, caller, params),
  "memory.approve": (services, caller, params) => approveMemory(services, caller, params),
  "memory.reject": (services, caller, params) => rejectMemory(services, caller, params),
  "memory.retire": (services, caller, params) => retireMemory(services, caller, params),
  "memory.restore": (services, caller, params) => restoreMemory(services, caller, params),
  "memory.reindex": (services, caller) => reindexMemory(services, caller),
  "memory.recall": (services, caller, params) => recallMemory(services, caller, params),
  "memory.diagnose": (services, caller, params) => diagnoseMemory(services, caller, params),
  "memory.source.add": (services, caller, params) => addMemorySource(services, caller, params),
  "memory.source.list": (services, caller) => listMemorySources(services, caller),
  "memory.source.remove": (services, caller, params) => removeMemorySource(services, caller, params),
  "memory.source.sync": (services, caller, params) => syncMemorySources(services, caller, params),
  "memory.export.add": (services, caller, params) => addMemoryExport(services, caller, params),
  "memory.export.list": (services, caller) => listMemoryExports(services, caller),
  "memory.export.run": (services, caller, params) => runMemoryExports(services, caller, params),
  "memory.export.remove": (services, caller, params) => removeMemoryExport(services, caller, params),
  "memory.consolidate.run": (services, caller, params) => runMemoryConsolidationMethod(services, caller, params),
  "memory.consolidate.status": (services, caller) => memoryConsolidationStatus(services, caller),
  "memory.consolidate.log": (services, caller, params) => readMemoryConsolidationLog(services, caller, params),
  "memory.consolidate.undo": (services, caller, params) => undoMemoryConsolidation(services, caller, params),
  "memory.tree": (services, caller) => memoryTree(services, caller),
  "memory.search": (services, caller, params) => memorySearch(services, caller, params),
  "memory.document.get": (services, caller, params) => getMemoryDocument(services, caller, params),
  "memory.document.save": (services, caller, params) => saveMemoryDocument(services, caller, params),
  "memory.source.set": (services, caller, params) => setMemorySource(services, caller, params),
  "memory.source.providers": (services, caller, params) => memorySourceProviders(services, caller, params),
  "memory.source.tree": (services, caller, params) => memorySourceTree(services, caller, params),
  "memory.source.read": (services, caller, params) => memorySourceRead(services, caller, params),
  "memory.history": (services, caller, params) => memoryHistory(services, caller, params),
  "memory.settings.get": (services, caller) => getMemorySettings(services, caller),
  "memory.settings.update": (services, caller, params) => updateMemorySettings(services, caller, params),
  "memory.agent.endpoint": (services, caller) => memoryAgentEndpoint(services, caller),
  "message.react": ({ db, now }, caller, params) => reactToMessage(db, caller, params, now().toISOString()),
  "routine.list": ({ db }, caller, params) => listRoutinesFor(db, caller, params.bot),
  "routine.create": ({ db, now }, caller, params) => createRoutine(db, caller, params, now()),
  "routine.update": ({ db, now }, caller, params) => updateRoutine(db, caller, params, now()),
  "routine.delete": ({ db, now }, caller, params) => {
    deleteRoutine(db, caller, params, now());
    return {};
  },
  "routine.run": (services, caller, params) => runRoutine(services, caller, params),
  "hook.list": ({ db }, caller, params) => listHooksFor(db, caller, params.bot),
  "hook.create": ({ db, secrets, now }, caller, params) => createHook({ db, secrets }, caller, params, now()),
  "hook.update": ({ db, now }, caller, params) => updateHook(db, caller, params, now()),
  "hook.delete": async ({ db, secrets, now }, caller, params) => {
    await deleteHook({ db, secrets }, caller, params, now());
    return {};
  },
  "wake.list": ({ db }, caller, params) => listWakes(db, caller, params.bot),
  "wake.create": ({ db, now }, caller, params) => {
    const wake = createWake(db, caller, params, now());
    noteSchedule(db);
    return wake;
  },
  "wake.cancel": ({ db }, caller, params) => {
    cancelWake(db, caller, params);
    noteSchedule(db);
    return {};
  },
  "todo.list": ({ db, now }, _caller, params) => listTodos(db, params, now()),
  "todo.add": ({ db, now }, _caller, params) => addTodo(db, params, now()),
  "todo.set": ({ db, now }, _caller, params) => setTodo(db, params, now()),
  "todo.remove": ({ db }, _caller, params) => removeTodo(db, params),
  "env.list": ({ db }, caller, params) => {
    if (caller.kind === "bot" && params.bot !== undefined && params.bot !== caller.botId) {
      throw new MethodError("forbidden", "a bot may list only its own env settings");
    }
    const bot = caller.kind === "bot" ? caller.botId : params.bot;
    if (bot === undefined) throw new MethodError("invalid_params", "env.list needs a bot");
    return listEnvSettings(db, bot);
  },
  "worker.list": ({ db }, caller, params) => listWorkersFor(db, caller, params.bot, params.finishedBefore, params.team),
  "worker.default.list": ({ db }) => atSeq(db, () => ({ defaults: listWorkerDefaults(db) })),
  "worker.default.set": ({ db, now }, _caller, params) => setWorkerDefault(db, params, now().toISOString()),
  "worker.default.clear": ({ db }, _caller, params) => clearWorkerDefault(db, params),
  "worker.start": async (services, caller, params) => {
    const worker = await startWorkerNow(services, caller, params);
    if (params.adapter === undefined) return worker;
    return armAdapter(services, worker.id, params.adapter);
  },
  "worker.update": (services, caller, params) => updateWorker(services, caller, params),
  "worker.finish": (services, caller, params) => finishWorker(services, caller, params),
  "worker.inbox": ({ db }, caller, params) => readWorkerInbox(db, caller, params.id),
  "worker.steer": async (services, caller, params) => {
    await steerWorkerNow(services, caller, params);
    return {};
  },
  "worker.stop": async (services, caller, params) => {
    await stopWorkerNow(services, caller, params);
    return {};
  },
  "worker.rerun": async (services, caller, params) => {
    const worker = await rerunWorkerNow(services, caller, params);
    await syncAdapters(services);
    return worker;
  },
  "worker.dismiss": (services, caller, params) => dismissWorker(services, caller, params),
  "worker.switch": (services, caller, params) => switchWorkerAccount(services, caller, params),
  "adapter.key.set": (services, _caller, params) => setAdapterKey(services, params.name, params.apiKey),
  "approval.list": (services) => ({ approvals: listApprovals(services.db, services.hub, services.now().toISOString()) }),
  "approval.resolve": async (services, caller, params) => {
    refuseUnlessPerson(services.db, caller, "answer an approval");
    if (params.decision === "allow-once") assertRunBinding(services.db, params.id);
    const result = resolveApprovalResult(
      services.db,
      services.hub,
      params.id,
      params.decision,
      decidedByOf(caller),
      actorOf(caller),
      services.now().toISOString(),
    );
    if (result.applied && result.approval.kind === "run" && params.decision === "allow-once") {
      await finishRunApproval(services, result.approval);
    }
    return result.approval;
  },
  "approval.edit": async (services, caller, params) => {
    refuseUnlessPerson(services.db, caller, "edit an approval");
    return editApproval(services, caller, params);
  },
  "eval.botTurn.request": (services, caller, params) => createEvalJob(services, caller, params),
  "eval.botTurn.decide": (services, caller, params) => decideEvalJob(services, caller, params),
  "eval.botTurn.run": (services, caller, params) => {
    const job = claimEvalJob(services, caller, params);
    launchEvalRun(services, job.id);
    return job;
  },
  "eval.botTurn.get": (services, caller, params) => readEvalJob(services, caller, params),
  "elicitation.list": (services, caller) => {
    refuseUnlessPerson(services.db, caller, "read confirmation requests");
    return { elicitations: listElicitations(services.db, services.hub, services.now().toISOString()) };
  },
  "elicitation.answer": (services, caller, params) => {
    refuseUnlessPerson(services.db, caller, "answer a confirmation request");
    return answerElicitation(services.db, services.hub, params, decidedByOf(caller), services.now().toISOString());
  },
  "push.register": ({ db, now }, caller, params) => {
    registerPush(db, pushDevice(db, caller), params, now().toISOString());
    return {};
  },
  "push.unregister": ({ db }, caller) => {
    dropPushToken(db, pushDevice(db, caller));
    return {};
  },
  "push.viewing": ({ db }, caller, params) => {
    pushDevice(db, caller);
    if (caller.kind === "device" && caller.connection !== undefined) caller.connection.viewing = params.conversation;
    return {};
  },
  "push.activity": ({ db, now }, caller, params) => {
    pushDevice(db, caller);
    if (caller.kind === "device" && caller.connection !== undefined) {
      caller.connection.desktop = { active: params.active, at: now().getTime() };
    }
    return {};
  },
  "connector.list": ({ db }) => listConnectors(db),
  "connector.add": ({ db, now }, _caller, params) => addConnector(db, params, now().toISOString()),
  "connector.update": ({ db, mcp, now }, _caller, params) => updateConnector(db, params, now().toISOString(), mcp),
  "connector.remove": ({ db, hub, secrets, mcp, dataDir, now }, _caller, params) =>
    removeConnector(db, secrets, params.id, now().toISOString(), mcp, dataDir, hub),
  "connector.call": (services, caller, params) => callConnectorFromShell(services, caller, params),
  "connector.search": async (services, caller, params) => {
    if (caller.kind !== "bot") throw new MethodError("forbidden", "connector.search runs inside a bot turn");
    if (quickToolRefused("connector_search", {})) throw new MethodError("forbidden", QUICK_REFUSAL);
    const outcome = await runConnectorTool({ db: services.db }, "connector_search", params);
    return { status: outcome.status === "done" ? "done" : "failed", text: outcome.text };
  },
  "connector.propose": ({ db, now }, caller, params) => {
    if (caller.kind !== "bot") throw new MethodError("forbidden", "connector.propose runs inside a bot turn");
    return proposeConnectCard(db, caller, params.connector, params.label ?? null, now().toISOString());
  },
  "connection.add": async (services, _caller, params) => {
    const now = services.now().toISOString();
    const added = await addConnection(services.db, services.secrets, params, now, {
      fetch: services.fetch,
      mcp: services.mcp,
    });
    const plugin = readConnector(services.db, added.connector)?.plugin ?? null;
    const continuations = resolveConnectCards(
      services.db,
      { id: added.id, connector: added.connector, label: added.label, plugin },
      now,
    );
    for (const continuation of continuations) {
      startTurn(services, {
        conversationId: continuation.conversationId,
        trigger: "connect",
        prompt: continuation.prompt,
      });
    }
    return added;
  },
  "connection.update": ({ db, now }, _caller, params) => updateConnection(db, params, now().toISOString()),
  "connection.remove": ({ db, hub, secrets, mcp, dataDir, now }, _caller, params) =>
    removeConnection(db, secrets, params.id, now().toISOString(), mcp, dataDir, hub),
  "connection.test": ({ db, secrets, mcp, fetch, now }, _caller, params) =>
    testConnection(db, secrets, mcp, params.id, now().toISOString(), fetch),
  "plugin.catalog": ({ db }, _caller, params) => catalogPlugins(db, params.query ?? ""),
  "plugin.install": ({ db, dataDir, now }, caller, params) =>
    installPlugin(db, dataDir, params, now().toISOString(), actorOf(caller)),
  "plugin.remove": ({ db, hub, secrets, mcp, dataDir, now }, caller, params) =>
    removePlugin(db, secrets, dataDir, params.id, now().toISOString(), actorOf(caller), mcp, hub),
  "primary.check": ({ db, now, secrets, move, dataDir, carry }, _caller, params) =>
    checkWithTarget(
      {
        db,
        now,
        secretsLocked: secrets.locked(),
        moving: move.refusal(),
        dataDir,
        secrets,
        targets: carry?.targets ?? null,
        port: carry?.port() ?? 0,
        tailnet: carry?.tailnet ?? noTailnet,
      },
      params,
    ),
  "primary.move": (services, caller, params) => startMove(services, actorOf(caller), params),
  "primary.status": ({ move }) => ({ move: move.current() }),
  "primary.release": ({ move }, caller, params) => {
    if (caller.kind !== "device") throw new MethodError("forbidden", "only the source of the move may release it");
    return { move: move.release(params.move, caller.id) };
  },
  "primary.abandon": ({ move }, caller, params) => {
    if (caller.kind !== "device") throw new MethodError("forbidden", "only the source of the move may tell this device to stand down");
    return { move: move.abandon(params.move, caller.id) };
  },
  "import.upload.start": (services, _caller, params) => {
    if (services.uploads === undefined) throw new MethodError("unavailable", "import upload is not available");
    return services.uploads.start(params.source);
  },
  "import.run": (services, caller, params) => runImportMethod(services, actorOf(caller), params),
  "import.exportSkill": () => ({ text: grokBotExportSkillText() }),
  "designer.ensure": (services) => designerEnsure(services),
  "designer.recommend": (services, caller, params) => designerRecommend(services, caller, params),
  "designer.apply": (services, caller, params) => designerApply(services, caller, params),
  "designer.dismiss": (services, caller, params) => designerDismiss(services, caller, params),
  "designer.sources": (services) => designerSources(services),
  "designer.forget": (services, _caller, params) => designerForget(services, params),
  "designer.weekly.get": (services) => designerWeeklyGet(services),
  "designer.weekly.set": (services, caller, params) => designerWeeklySet(services, caller, params),
  "message.search": ({ db }, caller, params) => {
    if (caller.kind === "bot") throw new MethodError("forbidden", "only the person searches past conversations");
    return searchMessages(db, params);
  },
  "document.list": async ({ db, now, hub }) => {
    await loadYjs();
    return documentStore(db, now, hub).list();
  },
  "document.create": async ({ db, now, hub }, caller, params) => {
    await loadYjs();
    return documentStore(db, now, hub).create(params, caller);
  },
  "document.sync": async ({ db, now, hub }, _caller, params) => {
    await loadYjs();
    return documentStore(db, now, hub).sync(params);
  },
  "document.push": async ({ db, now, hub }, caller, params) => {
    await loadYjs();
    return documentStore(db, now, hub).push(params, caller);
  },
  "document.open": async ({ db, now, hub }, caller, params) => {
    await loadYjs();
    return documentStore(db, now, hub).open(params, caller);
  },
  "document.close": async ({ db, now, hub }, caller, params) => {
    await loadYjs();
    return documentStore(db, now, hub).closeDocument(params, caller);
  },
  "collection.query": ({ db }, _caller, params) => queryCollection(db, params),
  "document.search": ({ db }, _caller, params) => searchDocuments(db, params),
  "document.backlinks": ({ db }, _caller, params) => backlinksFor(db, params.id),
  "backup.status": (services) => backupStatus(services),
  "backup.schedule": (services, _caller, params) => setBackupSchedule(services, params),
  "usage.list": (services, _caller, params) => listUsage(services, params),
  "usage.tokens": ({ db, now }, _caller, params) => readTokenUsage(db, params.since, now()),
  "media.size": ({ db }) => mediaSize(db),
  "document.move": async ({ db, now, hub }, caller, params) => {
    await loadYjs();
    return documentStore(db, now, hub).move(params, caller);
  },
  "document.trash": async ({ db, now, hub }, caller, params) => {
    await loadYjs();
    return documentStore(db, now, hub).trash(params, caller);
  },
  "document.restore": async ({ db, now, hub }, caller, params) => {
    await loadYjs();
    return documentStore(db, now, hub).restore(params, caller);
  },
  "document.revisions": async ({ db, now, hub }, _caller, params) => {
    await loadYjs();
    return documentStore(db, now, hub).revisions(params);
  },
  "document.revert": async ({ db, now, hub }, caller, params) => {
    await loadYjs();
    return documentStore(db, now, hub).revert(params, caller);
  },
  "mcp.token.list": ({ db }, caller) => {
    refuseMcpTokenCaller(caller);
    return listMcpTokens(db);
  },
  "mcp.token.add": ({ db, now }, caller, params) => {
    refuseMcpTokenCaller(caller);
    return addMcpToken(db, now().toISOString(), params.name, params.readOnly === true, params.key, actorOf(caller));
  },
  "mcp.token.remove": ({ db, now }, caller, params) => {
    refuseMcpTokenCaller(caller);
    removeMcpToken(db, now().toISOString(), params.id, params.key, actorOf(caller));
    return {};
  },
  "vault.status": (services) => vaultHost(services).status(),
  "vault.use": (services, _caller, params) => vaultHost(services).use(params.path, params.initGit === true, params.bring === true),
  "vault.embeddings": (services, _caller, params) => vaultHost(services).embeddings(params.url, params.url === null ? null : (params.model ?? null)),
  "vault.call": (services, _caller, params) => vaultCall(services, params),
  "document.import": async ({ db, now, hub, dataDir }, _caller, params) => {
    await loadYjs();
    return documentImport(db, dataDir, now, hub, params);
  },
  "app.version": (services) => ({
    version: serverVersion(),
    minDesktop: MIN_DESKTOP_VERSION,
    features: ["hello", MODEL_ONLY_CHAIN_FEATURE, MODEL_METADATA_FEATURE, MODEL_APPLY_FEATURE, ANTIGRAVITY_ACCOUNTS_FEATURE, TEAM_BOT_RECORD_FEATURE, MEMORY_EXTERNAL_SYNC_FEATURE, MEMORY_CONSOLIDATION_FEATURE, MESSAGE_COMMENTS_FEATURE, MEMORY_SOURCE_KINDS_FEATURE, MEMORY_DOCUMENTS_FEATURE, MEMORY_HISTORY_FEATURE, MEMORY_AGENT_MCP_FEATURE, SEND_LATENCY_FEATURE, TERMINAL_APP_ONLY_FEATURE, ...(services.voiceCalls === undefined ? [] : [VOICE_CALL_FEATURE, VOICE_CALL_TEAM_FEATURE]), ...(services.voiceDuplex === undefined ? [] : [VOICE_CALL_DUPLEX_FEATURE]), WORKER_PSTACK_FEATURE, BOT_TURN_EVAL_FEATURE, DSH_WORKER_FEATURE, ...Object.keys(HANDLERS)],
    events: [...EVENT_NAMES],
    pstack: { engines: [...PSTACK_ENGINE_LIST], primaryOnly: PSTACK_PRIMARY_ONLY, version: PSTACK_VERSION },
  }),
  "connect.info": async ({ connect }) => {
    if (connect === undefined) throw new MethodError("unavailable", "connect is not available on this server");
    return connectInfoOf(connect.identity, await connect.relays());
  },
  "server.update": ({ db, selfUpdate }, caller, params) => {
    refuseUnlessPerson(db, caller);
    if (selfUpdate === undefined) throw new MethodError("unavailable", "this server cannot update itself");
    return selfUpdate(params.version);
  },
  "devices.update": ({ db }, caller, params) => {
    refuseUnlessPerson(db, caller);
    return updateJoinedDevices(db, params);
  },
  "desktop.list": (services) => listDesktopSessions(services),
  "desktop.start": (services, _caller, params) => startDesktopSession(services, params),
  "desktop.stop": (services, _caller, params) => stopDesktopSession(services, params),
  "desktop.remove": (services, _caller, params) => removeDesktopSession(services, params),
  "desktop.call": (services, caller, params) => callDesktopSession(services, caller, params),
  "computer.status": (services, _caller, params) => computerStatus(services, params),
  "computer.grant": (services, _caller, params) => computerGrant(services, params),
};

export async function dispatch(services: Services, caller: Caller, request: RequestFrame): Promise<ResponseFrame> {
  services.quiet?.activity();
  try {
    if (request.method === "hello") throw new MethodError("conflict", "hello is sent once, first");
    await gateBot(services, caller, request.method, request.params);
    services.move.assertAllows(request.method);
    const handler: Handler<MethodName> | undefined = HANDLERS[request.method];
    if (handler === undefined) throw new MethodError("unavailable", `${request.method} is not available yet`);
    const result = await handler(services, caller, request.params);
    noteBotChange(services, caller, request.method);
    if (request.method.startsWith("worker.")) void syncAdapters(services).catch(() => undefined);
    return { id: request.id, ok: true, result };
  } catch (error) {
    if (error instanceof MethodError) {
      return { id: request.id, ok: false, error: { code: error.code, message: error.message } };
    }
    if (error instanceof Cancelled) {
      return { id: request.id, ok: false, error: { code: "unavailable", message: "cancelled" } };
    }
    const raw = error instanceof Error ? error.message : "internal error";
    const message = safeMessage(raw).slice(0, 2000);
    return { id: request.id, ok: false, error: { code: "internal", message: message.length > 0 ? message : "internal error" } };
  }
}

function voiceOf(services: Services, caller: Caller): { readonly voice: Voice; readonly connection: Subscriber } {
  if (caller.kind !== "device" || caller.connection === undefined) {
    throw new MethodError("forbidden", "only a paired device uses voice");
  }
  if (services.voice === undefined) throw new MethodError("unavailable", "voice input is not available on this server");
  return { voice: services.voice, connection: caller.connection };
}

function voiceCallsOf(services: Services, caller: Caller): { readonly calls: VoiceCalls; readonly device: string } {
  if (caller.kind !== "device" || caller.connection === undefined) {
    throw new MethodError("forbidden", "only a paired device uses voice calls");
  }
  if (services.voiceCalls === undefined) throw new MethodError("unavailable", "voice calls are not available on this server");
  return { calls: services.voiceCalls, device: caller.id };
}

function voiceConfigOf(services: Services, caller: Caller): { readonly voice: Voice } {
  if (caller.kind !== "local" && caller.kind !== "device") {
    throw new MethodError("forbidden", "only the person changes voice settings");
  }
  if (services.voice === undefined) throw new MethodError("unavailable", "voice input is not available on this server");
  return { voice: services.voice };
}

function refuseMcpTokenCaller(caller: Caller): void {
  if (caller.kind === "bot") throw new MethodError("forbidden", "a bot cannot manage MCP tokens");
}

function refuseUnlessPerson(db: DatabaseSync, caller: Caller, action = "update Classify Server"): void {
  if (caller.kind === "local") return;
  if (caller.kind === "device" && readDevice(db, caller.id)?.kind === "client") return;
  throw new MethodError("forbidden", `only the person can ${action}`);
}

function pushDevice(db: DatabaseSync, caller: Caller): string {
  if (caller.kind === "device") {
    const device = readDevice(db, caller.id);
    if (device !== null && device.kind === "client" && !device.revoked) return device.id;
  }
  throw new MethodError("forbidden", "only a paired app gets push notifications");
}

function actorOf(caller: Caller): string {
  if (caller.kind === "local") return "local";
  if (caller.kind === "device") return `device:${caller.id}`;
  return `bot:${caller.botId}`;
}

function decidedByOf(caller: Caller): string {
  if (caller.kind === "device") return caller.id;
  if (caller.kind === "bot") return caller.botId;
  return "local";
}

function personOnly<T>(caller: Caller, params: T): T {
  if (caller.kind === "bot") throw new MethodError("forbidden", "only the person answers a hand-off");
  return params;
}

function soulBot(caller: Caller, id: string | undefined): string {
  if (id !== undefined) return id;
  if (caller.kind === "bot") return caller.botId;
  throw new MethodError("invalid_params", "name the bot");
}

function requireBot(db: Services["db"], id: string): void {
  if (readBot(db, id) === null) throw new MethodError("not_found", `no bot ${id}`);
}
