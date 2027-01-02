import { join } from "node:path";
import { createServer, type Server as HttpServer } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { PROTOCOL_VERSION, type EventFrame } from "@chaeyn/classify-protocol";
import { readMachineId } from "@chaeyn/classify-runner";
import { closeSignIns } from "../accounts/sign-in.js";
import { createMcpClient } from "../connectors/client.js";
import { replaceCachedTools, type McpClient } from "../connectors/connectors.js";
import { migrate, newestSeq, openDatabase } from "../db/database.js";
import { arrivalFile, importArrivedSecrets } from "../primary/arrival.js";
import { BundleOffer, type CarryTargets } from "../primary/carry.js";
import type { DialReach } from "../primary/dial.js";
import { handOver } from "../primary/handover.js";
import { MoveLock } from "../primary/lock.js";
import { handOverSource } from "../primary/move.js";
import { startRetire } from "../primary/retire.js";
import { sshCarryTargets } from "../primary/ssh-carry.js";
import { readTailnet, type Tailnet } from "../primary/tailnet.js";
import { runCommand } from "../secrets/command.js";
import { moveRecordFile, toMove } from "../primary/record.js";
import {
  interruptRunningTurns,
  resumeAfterRestart,
  setToolRunner,
  sweepAnsweredQueuedTurns,
  unavailableTool,
  type ProviderSource,
  type StoredToolCall,
  type ToolOutcome,
} from "../loop/engine.js";
import { startPstackGuidance } from "../pstack/guidance.js";
import { ensureShippedSkills } from "../skills/skills.js";
import { interruptEvalJobs } from "../eval/jobs.js";
import { stopEvalRuns } from "../eval/runner.js";
import { updateInstalledCatalogPlugins } from "../plugins/update.js";
import { installToolRunner } from "../tools/run.js";
import { SCHEMA_VERSION } from "../db/schema.js";
import { startCapacitySweep, type CapacityProbe } from "../devices/capacity.js";
import { refreshSshAgents } from "../agents/ssh.js";
import { readPrimary, registerPrimary } from "../devices/devices.js";
import { recordPrimaryMachineId } from "../devices/machines.js";
import { PairingCodes } from "../devices/pairing.js";
import { startBackupSchedule, type DeviceOf } from "../backup/schedule.js";
import { startUsage } from "../usage/list.js";
import { startDailyJob } from "../daily/daily.js";
import { startDesktopIdleLoop } from "../desktop/lifecycle.js";
import { createConnectorRecovery } from "../connectors/recover.js";
import { remoteDesktop } from "../desktop/remote.js";
import { spawnRunner, type CommandRunner } from "../desktop/runner.js";
import { ensureDesktopConnection, seedDesktopPlugin } from "../desktop/seed.js";
import { seedDocumentsPlugin } from "../vault/mcp/seed.js";
import { VaultHost } from "../vault/host.js";
import { linkAllBotMemory } from "../vault/service.js";
import { ingestStep } from "../vault/ingest.js";
import { queryRewriter } from "../vault/rewrite.js";
import { SEARCH_LIMITS, vaultTaskModel } from "../vault/task-model.js";
import { integrateStep } from "../vault/integrate.js";
import { startTidyJob } from "../vault/tidy.js";
import { startVectorJob } from "../vault/vectors.js";
import { migrateGoogleSplit } from "../plugins/migrate-google.js";
import { migrateLegacyPlugins } from "../plugins/migrate-renames.js";
import { closeDocumentStore } from "../documents/store.js";
import { engineGuardActive, settleEngineLookups } from "../engines/resolve.js";
import { startManifestRefresh } from "../models/manifest.js";
import { noteSecretsUnlocked, startModelMaintenance } from "../models/refresh.js";
import { noteSchedule, startScheduler } from "../routines/scheduler.js";
import { startQuickSweep } from "../quick/store.js";
import { skillLoopJob } from "../skills/loop.js";
import { designerWeeklyJob } from "../designer/weekly.js";
import { routeExpiryJob } from "../conversations/route.js";
import { teamPlanExpiryJob } from "../conversations/team-plan.js";
import { readSettings } from "../settings/settings.js";
import { skillLoopHost } from "../skills/host.js";
import { createSkillReflector } from "../skills/reflector.js";
import { importAllLegacyBotMemories } from "../memory/legacy-sync.js";
import { startExternalSyncJob, syncExternalSourcesForDevice } from "../memory/external-sync.js";
import { startExportJob } from "../memory/export-job.js";
import { startMemoryConsolidationJob } from "../memory/consolidate.js";
import { runExportTargetsForDevice } from "../memory/export-service.js";
import { startHooks } from "../hooks/runs.js";
import { createWorkerWatcher } from "../workers/launch.js";
import { pullWorkerEvents } from "../workers/joined-events.js";
import { createMacICloud } from "../icloud-mac/device.js";
import { withMacICloud } from "../icloud-mac/route.js";
import { createIphoneDevice } from "../iphone/device.js";
import { withIphoneDevice } from "../iphone/route.js";
import { createMacComputer } from "../computer/device.js";
import { withMacComputer } from "../computer/route.js";
import { deviceAsks } from "../join/ask.js";
import type { Services } from "../protocol/dispatch.js";
import type { FetchLike } from "../providers/index.js";
import { closeAgentProcesses, removeStaleSdkSessions, setAgentLog } from "../providers/agent/index.js";
import { Hub, startEventTrim, type Subscriber } from "../protocol/hub.js";
import { APPLE_ORIGINS, createApnsClient, type ApnsOrigins } from "../push/apns.js";
import { createPushSender } from "../push/sender.js";
import { stopAdapters, syncAdapters } from "../workers/adapters.js";
import { loadConfig } from "./config.js";
import { HOST_ID_FILENAME, readOrCreateHostId } from "./host-id.js";
import { DaemonError } from "./errors.js";
import type { Keychain } from "../secrets/keychain.js";
import { openSecretStore, secretsFile, type SecretStore } from "../secrets/store.js";
import { handleHttp } from "./http.js";
import { startJoinedDaemon } from "../join/daemon.js";
import type { ReportTimer } from "../join/report.js";
import { fileExists, joinFile } from "../join/files.js";
import {
  armExitDeadline,
  assertListenPort,
  boundPort,
  closeQuietly,
  closeServer,
  ensureLayout,
  ignoreClientErrors,
  listenTcp,
  listenUnix,
  prepareSocket,
  unlinkIfPresent,
  writeStderr,
} from "./listen.js";
import { createLogger, type Logger } from "./log.js";
import { loadOrCreateServerIdentity, type ServerIdentity } from "../connect/keys.js";
import { startRelayLinks, type RelayHub } from "../connect/relay.js";
import { acceptConnect } from "../connect/accept.js";
import { ConnectSessionRegistry } from "../connect/sessions.js";
import { readRelays } from "../connect/relays.js";
import { runEnvOf } from "./run-env.js";
import { createUploadStore, removeUploadRoot } from "../import/agents/upload.js";
import { clearMediaTemp, type FreeBytes } from "../media/store.js";
import { createMediaUploads } from "../media/uploads.js";
import { createTicketStore } from "../terminal/tickets.js";
import { attachTerminals, loadNodePty, type SpawnPty } from "../terminal/attach.js";
import {
  DEFAULT_HOST,
  assertDataDirAllowed,
  assertLoopbackHost,
  assertSocketPathLength,
  dataPaths,
  type DataPaths,
} from "./paths.js";
import { setAntigravityHomesRoot } from "../accounts/antigravity-homes.js";
import { setClaudeHomesRoot } from "../accounts/claude-homes.js";
import { setAdapterRoot } from "../providers/agent/adapter.js";
import type { DaemonStatus } from "./status.js";
import { createQuietGc, type QuietGc } from "./quiet-gc.js";
import { startMemoryLog, type MemoryCounts, type MemoryLog } from "./memory-log.js";
import { openTerminalEmulators } from "../terminal/screen.js";
import { openDocumentCount } from "../documents/store.js";
import { storedMessageCacheBytes, storedMessageCacheCount } from "../conversations/messages.js";
import { agentPoolEntries, liveAgentConversations } from "../providers/agent/pool.js";
import { sdkSessionCount } from "../providers/agent/sdk-sessions.js";
import { attachWebSocket, type WebSocketHub } from "./websocket.js";
import { releaseFeedUrl, startReleaseCheck } from "../release/check.js";
import { systemSelfUpdate } from "../release/update.js";
import { serverVersion } from "../release/version.js";
import { gpuProbe, type GpuProbe } from "../voice/gpu.js";
import { prepareGpu } from "../voice/gpu-runtime.js";
import { createInstaller } from "../voice/install.js";
import { prepareNano } from "../voice/nano.js";
import { duplexPinnedFor, gpuPinnedFor, pinnedFor, type Pinned } from "../voice/pinned.js";
import { voiceEngines } from "../voice/registry.js";
import { createVoice } from "../voice/sessions.js";
import { createVoiceCalls } from "../voice/call.js";
import { duplexCard } from "../voice/call-context.js";
import { prepareDuplex } from "../voice/duplex-runtime.js";
import { duplexEngine, type DuplexCommand } from "../voice/duplex-engine.js";
import { readDuplexSettings } from "../voice/duplex-hooks.js";
import { createDuplexLifecycle } from "../voice/duplex-lifecycle.js";
import { chosenEngines, readExternal, readExternalState, readExternalUrl, readTtsVoice, removeSonioxKey, takeNotice, writeNotice } from "../voice/settings.js";

export { STOP_DEADLINE_MS } from "./listen.js";

export interface ServeOptions {
  readonly dataDir: string;
  readonly host?: string;
  readonly port?: number;
  readonly join?: string;
  readonly code?: string;
  readonly retryMs?: number;
  readonly idleMs?: number;
  readonly reportTimer?: ReportTimer;
  readonly readMachineId?: () => Promise<string | null>;
  readonly onJoinEvent?: (frame: EventFrame) => void;
  readonly home?: string;
  readonly stderr?: (line: string) => void;
  readonly pingIntervalMs?: number;
  readonly env?: NodeJS.ProcessEnv;
  readonly runEnv?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly desktopRun?: CommandRunner;
  readonly icloudRun?: CommandRunner;
  readonly iphoneRun?: CommandRunner;
  readonly keychain?: Keychain;
  readonly fetch?: FetchLike;
  readonly voiceFiles?: readonly Pinned[] | null;
  readonly voiceWorker?: string;
  readonly voiceTtsWorker?: string;
  readonly voiceGpuFiles?: readonly Pinned[] | null;
  readonly voiceGpuWorker?: { readonly command: string; readonly args: readonly string[] };
  readonly voiceGpuPrepare?: () => Promise<void>;
  readonly voiceDuplexFiles?: readonly Pinned[] | null;
  readonly voiceDuplexPrepared?: () => Promise<void>;
  readonly voiceDuplexCommand?: DuplexCommand;
  readonly voiceDuplexInstalled?: () => Promise<boolean>;
  readonly voiceDuplexStartTimeoutMs?: number;
  readonly voiceDuplexRoute?: (transcript: string) => boolean;
  readonly voiceDuplexNotice?: (language: string | null, transcript: string) => string;
  readonly gpu?: GpuProbe;
  readonly mediaLimitBytes?: number;
  readonly mediaPartBytes?: number;
  readonly mediaFreeBytes?: FreeBytes;
  readonly now?: () => Date;
  readonly importUploadLimitBytes?: number;
  readonly mcp?: McpClient;
  readonly loadProvider?: ProviderSource;
  readonly ready?: (services: Services) => void;
  readonly carryTargets?: CarryTargets;
  readonly tailnet?: () => Promise<Tailnet | null>;
  readonly retire?: () => void;
  readonly dialReach?: DialReach;
  readonly loadPty?: () => Promise<SpawnPty>;
  readonly workerWatchMs?: number;
  readonly probeCapacity?: CapacityProbe;
  readonly deviceOf?: DeviceOf;
  readonly exitProcess?: boolean;
  readonly apns?: ApnsOrigins;
  readonly memoryLogMs?: number;
}

export interface RunningDaemon extends DaemonStatus {
  readonly secrets: SecretStore;
  close(): Promise<void>;
  dropClients?(): void;
}

interface Started {
  readonly paths: DataPaths;
  readonly host: string;
  readonly logger: Logger;
  readonly secrets: SecretStore;
  readonly db: DatabaseSync;
  readonly tcp: HttpServer;
  readonly unix: HttpServer;
  readonly sockets: WebSocketHub;
  readonly mcp: McpClient;
  readonly state: DaemonStatus;
  readonly stopModels: () => void;
  readonly stopWorkers: () => Promise<void>;
  readonly relayHub: RelayHub;
  readonly quiet: QuietGc;
  readonly memoryLog: MemoryLog;
}

export async function startDaemon(options: ServeOptions): Promise<RunningDaemon> {
  if (options.join !== undefined) return startJoinedDaemon({ ...options, join: options.join });
  if (await fileExists(joinFile(options.dataDir))) {
    throw new DaemonError("refused", "this data directory is joined to a main device; run classify serve --join <main-device>");
  }
  const host = options.host ?? DEFAULT_HOST;
  assertLoopbackHost(host);
  if (options.port !== undefined) assertListenPort(options.port);
  assertDataDirAllowed(options.dataDir, options.home);

  const paths = dataPaths(options.dataDir);
  assertSocketPathLength(paths.socketPath);
  await ensureLayout(paths);
  const identity = await loadOrCreateServerIdentity(paths.root);
  await clearMediaTemp(paths.root);
  await readOrCreateHostId(join(paths.root, HOST_ID_FILENAME));
  ensureShippedSkills(paths.root);
  setClaudeHomesRoot(paths.root);
  setAntigravityHomesRoot(paths.root);
  setAdapterRoot(paths.root);

  const started = await openListeners(options, paths, host, identity);
  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    started.stopModels();
    started.quiet.stop();
    started.memoryLog.stop();
    started.relayHub.close();
    await closeQuietly(() => started.stopWorkers());
    stopAdapters(started.db);
    closeSignIns();
    armExitDeadline(options.exitProcess);
    started.logger.write("info", "stopping");
    await closeQuietly(() => closeAgentProcesses("daemon stop"));
    setAgentLog(null);
    setClaudeHomesRoot(null);
    setAntigravityHomesRoot(null);
    setAdapterRoot(null);
    await closeQuietly(() => started.sockets.close());
    await closeQuietly(() => closeServer(started.tcp));
    await closeQuietly(() => closeServer(started.unix));
    await closeQuietly(() => unlinkIfPresent(paths.socketPath));
    setToolRunner(unavailableTool);
    await closeQuietly(() => started.mcp.close?.() ?? Promise.resolve());
    await closeQuietly(settleEngineLookups);
    stopEvalRuns(started.db);
    started.db.close();
    await closeQuietly(() => started.secrets.close());
    started.logger.write("info", "stopped");
    await started.logger.close();
  };

  return { ...started.state, secrets: started.secrets, close, dropClients: () => { started.sockets.dropClients(); } };
}

function memoryLogInterval(options: ServeOptions): number | undefined {
  if (options.memoryLogMs !== undefined) return options.memoryLogMs;
  const raw = (options.env ?? process.env)["CLASSIFY_MEMORY_LOG_MS"];
  if (raw === undefined || !/^[0-9]+$/.test(raw)) return undefined;
  const value = Number(raw);
  return value > 0 ? value : undefined;
}

function memoryCounts(db: DatabaseSync, connectSessions: ConnectSessionRegistry): MemoryCounts {
  return {
    liveConversations: liveAgentConversations(),
    terminalEmulators: openTerminalEmulators(),
    connectSessions: connectSessions.size,
    openDocuments: openDocumentCount(db),
    poolEntries: agentPoolEntries(),
    parseCacheEntries: storedMessageCacheCount(db),
    parseCacheBytes: storedMessageCacheBytes(db),
    sdkSessions: sdkSessionCount(),
  };
}

async function openListeners(
  options: ServeOptions,
  paths: DataPaths,
  host: string,
  identity: ServerIdentity,
): Promise<Started> {
  const sink = options.stderr ?? writeStderr;
  const { listenPort } = await loadConfig(paths.configPath, options.port);
  const logger = await createLogger(paths.logFile, sink);
  const quiet = createQuietGc({
    log: (pauseMs) => {
      logger.write("info", "quiet-gc", { pauseMs: Math.round(pauseMs) });
    },
  });
  setAgentLog((level, event, fields) => {
    logger.write(level, event, fields);
  });
  let secrets: SecretStore;
  try {
    secrets = await openSecretStore({
      filePath: secretsFile(paths.root),
      env: options.env ?? process.env,
      ...(options.platform === undefined ? {} : { platform: options.platform }),
      ...(options.keychain === undefined ? {} : { keychain: options.keychain }),
      log: (level, event, fields) => {
        if (fields === undefined) logger.write(level, event);
        else logger.write(level, event, fields);
      },
    });
  } catch (error) {
    await closeQuietly(() => logger.close());
    throw error;
  }
  let db: DatabaseSync;
  try {
    db = openDatabase(paths.databasePath);
  } catch (error) {
    await closeQuietly(() => secrets.close());
    await closeQuietly(() => logger.close());
    throw error;
  }
  const state: LiveStatus = {
    pid: process.pid,
    dataDir: paths.root,
    host,
    port: listenPort,
    socketPath: paths.socketPath,
    protocol: PROTOCOL_VERSION,
    schemaVersion: SCHEMA_VERSION,
    startedAt: new Date().toISOString(),
  };
  const holder: { services?: Services } = {};
  const inner =
    options.mcp ??
    createMcpClient({
      env: options.env ?? process.env,
      dataDir: paths.root,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
      onToolsChanged(session, tools) {
        const live = holder.services;
        if (live === undefined) return;
        void replaceCachedTools(live.db, live.secrets, session, tools, live.now().toISOString()).catch(() => undefined);
      },
    });
  const icloudPlatform = options.platform ?? process.platform;
  const mcp = withMacComputer(withIphoneDevice(withMacICloud(inner, {
    db: () => db,
    asks: () => deviceAsks(db),
    local:
      icloudPlatform === "darwin"
        ? createMacICloud({
            platform: icloudPlatform,
            log: (level, event, fields) => {
              logger.write(level, event, fields);
            },
            ...(options.icloudRun === undefined ? {} : { run: options.icloudRun }),
          })
        : null,
  }), {
    db: () => db,
    asks: () => deviceAsks(db),
    local:
      icloudPlatform === "darwin" || icloudPlatform === "win32"
        ? createIphoneDevice({
            dataDir: paths.root,
            platform: icloudPlatform,
            log: (level, event, fields) => {
              logger.write(level, event, fields);
            },
            ...(options.iphoneRun === undefined ? {} : { run: options.iphoneRun }),
          })
        : null,
  }), {
    db: () => db,
    asks: () => deviceAsks(db),
    local:
      icloudPlatform === "darwin"
        ? createMacComputer({ platform: icloudPlatform, ...(options.desktopRun === undefined ? {} : { run: options.desktopRun }) })
        : null,
  });
  const runEnv = runEnvOf(options.runEnv ?? process.env);
  const now = options.now ?? (() => new Date());
  const hub = new Hub(db, { dataDir: paths.root, runEnv });
  let move: MoveLock;
  try {
    move = new MoveLock({
      file: moveRecordFile(paths.root),
      arrivalFile: arrivalFile(paths.root),
      now,
      pass: (data) => {
        if (holder.services !== undefined) hub.pass({ event: "move", seq: newestSeq(db), data });
      },
      unlocked: () => {
        noteSchedule(db);
      },
    });
  } catch (error) {
    db.close();
    await closeQuietly(() => secrets.close());
    await closeQuietly(() => logger.close());
    throw error;
  }
  const fetchFn = options.fetch ?? globalThis.fetch;
  const vault = new VaultHost({
    db,
    fetch: fetchFn,
    dataDir: paths.root,
    ...(options.home === undefined ? {} : { home: options.home }),
    env: options.env ?? process.env,
    log: (message) => {
      logger.write("error", "vault", { message });
    },
    rewrite: queryRewriter(
      () => vaultTaskModel(services, SEARCH_LIMITS),
      (message) => {
        logger.write("info", "vault search", { message });
      },
    ),
    onSwitch: (_previous, next) => linkAllBotMemory({ db, dataDir: paths.root }, next),
  });
  const platform = options.platform ?? process.platform;
  const probeGpu = options.gpu ?? gpuProbe({ platform, arch: process.arch });
  const voiceInstaller = createInstaller({
    dataDir: paths.root,
    files: options.voiceFiles === undefined ? pinnedFor(platform, process.arch) : options.voiceFiles,
    fetch: fetchFn,
    env: runEnv,
    log: (level, event, fields) => {
      logger.write(level, event, fields);
    },
    prepare: () =>
      prepareNano({
        dataDir: paths.root,
        ...(options.voiceWorker === undefined ? {} : { worker: options.voiceWorker }),
      }),
    gpu: {
      files: options.voiceGpuFiles === undefined ? gpuPinnedFor(platform, process.arch) : options.voiceGpuFiles,
      available: async () => (await probeGpu()).available,
      prepare: options.voiceGpuPrepare ?? (() => prepareGpu({ dataDir: paths.root, env: runEnv })),
    },
    duplex: {
      files: options.voiceDuplexFiles === undefined ? duplexPinnedFor(platform, process.arch) : options.voiceDuplexFiles,
      available: async () => (await probeGpu()).available,
      prepare: options.voiceDuplexPrepared ?? (() => prepareDuplex({ dataDir: paths.root, env: runEnv })),
    },
  });
  const engines = voiceEngines({
    dataDir: paths.root,
    installer: voiceInstaller,
    external: () => readExternal(db, secrets),
    ttsVoice: () => readTtsVoice(db),
    fetch: fetchFn,
    gpu: probeGpu,
    gpuInstalled: () => voiceInstaller.installedGpu(),
    ...(options.voiceWorker === undefined ? {} : { worker: options.voiceWorker }),
    ...(options.voiceTtsWorker === undefined ? {} : { ttsWorker: options.voiceTtsWorker }),
    ...(options.voiceGpuWorker === undefined ? {} : { gpuWorker: options.voiceGpuWorker }),
  });
  void removeSonioxKey(secrets);
  const push = createPushSender({
    db,
    hub,
    secrets,
    client: createApnsClient(options.apns ?? APPLE_ORIGINS),
    now,
    log: (level, event, fields) => {
      logger.write(level, event, fields);
    },
  });
  const duplexEngineFactory = duplexEngine({
    dataDir: paths.root,
    env: runEnv,
    gpu: probeGpu,
    ...(options.voiceDuplexCommand === undefined ? {} : { command: options.voiceDuplexCommand }),
    log: (level, event, fields) => {
      logger.write(level, event, fields);
    },
  });
  const duplexLifecycle = createDuplexLifecycle({
    dataDir: paths.root,
    env: runEnv,
    hooks: () => readDuplexSettings(db),
    installed: options.voiceDuplexInstalled ?? (() => voiceInstaller.installedDuplex()),
    startEngine: (card, signal, onSpawn) => duplexEngineFactory.start(card, signal, onSpawn),
    notify: (code) => {
      writeNotice(db, code);
    },
    log: (level, event, fields) => {
      logger.write(level, event, fields);
    },
    ...(options.voiceDuplexStartTimeoutMs === undefined ? {} : { startTimeoutMs: options.voiceDuplexStartTimeoutMs }),
  });
  const voiceCalls = createVoiceCalls({
    host: () => {
      if (holder.services === undefined) throw new Error("voice calls are not ready");
      return holder.services;
    },
    stt: engines.stt,
    tts: engines.tts,
    chosen: () => chosenEngines(engines, readExternalUrl(db)),
    now,
    log: (level, event, fields) => {
      logger.write(level, event, fields);
    },
    duplex: {
      lifecycle: duplexLifecycle,
      card: (host, botId, conversationId) => duplexCard(host.dataDir, host.db, botId, conversationId),
      ...(options.voiceDuplexRoute === undefined ? {} : { route: options.voiceDuplexRoute }),
      ...(options.voiceDuplexNotice === undefined ? {} : { notice: options.voiceDuplexNotice }),
    },
  });
  const services: Services = {
    vault,
    db,
    hub,
    pairing: new PairingCodes(),
    secrets,
    fetch: options.fetch ?? globalThis.fetch,
    mcp,
    now,
    dataDir: paths.root,
    connect: { identity, relays: () => readRelays(paths.root) },
    runEnv,
    localWorld: { env: runEnv, platform, ...(options.home === undefined ? {} : { home: options.home }) },
    listener: { host, port: () => state.port },
    tickets: createTicketStore(now),
    move,
    carry: {
      targets: options.carryTargets ?? sshCarryTargets(options.env ?? process.env, options.home),
      bundle: new BundleOffer(),
      port: () => state.port,
      retire:
        options.retire ??
        (() => {
          startRetire({
            dataDir: paths.root,
            platform: options.platform ?? process.platform,
            env: options.env ?? process.env,
            execPath: process.execPath,
            scriptPath: process.argv[1] ?? "",
          });
        }),
      ...(options.dialReach === undefined ? {} : { dial: options.dialReach }),
      tailnet: options.tailnet ?? (() => readTailnet(runCommand)),
    },
    uploads: createUploadStore(paths.root, now),
    mediaUploads: createMediaUploads({ db, dataDir: paths.root, now }),
    ...(options.mediaLimitBytes === undefined ? {} : { mediaLimitBytes: options.mediaLimitBytes }),
    ...(options.mediaPartBytes === undefined ? {} : { mediaPartBytes: options.mediaPartBytes }),
    ...(options.mediaFreeBytes === undefined ? {} : { mediaFreeBytes: options.mediaFreeBytes }),
    ...(options.deviceOf === undefined ? {} : { deviceOf: options.deviceOf }),
    ...(options.probeCapacity === undefined ? {} : { probeCapacity: options.probeCapacity }),
    ...(options.importUploadLimitBytes === undefined ? {} : { importUploadLimitBytes: options.importUploadLimitBytes }),
    ...(options.loadProvider === undefined ? {} : { loadProvider: options.loadProvider }),
    loadPty: options.loadPty ?? loadNodePty,
    log: (level, event, fields) => {
      logger.write(level, event, fields);
    },
    platform: options.platform ?? process.platform,
    push,
    quiet,
    ...(options.desktopRun === undefined ? {} : { desktopRun: options.desktopRun }),
    selfUpdate: systemSelfUpdate({
      current: serverVersion,
      port: () => state.port,
      env: process.env,
      platform: options.platform ?? process.platform,
    }),
    voice: createVoice({
      stt: engines.stt,
      tts: engines.tts,
      settings: async () => {
        const [builtin, external, gpuState, duplexState, info] = await Promise.all([
          voiceInstaller.state(),
          readExternalState(db, secrets),
          voiceInstaller.gpuState(),
          voiceInstaller.duplexState(),
          probeGpu(),
        ]);
        const notice = takeNotice(db);
        return {
          gpuServer: external?.url ?? null,
          builtin,
          external,
          ttsVoice: readTtsVoice(db),
          gpu: { available: info.available, name: info.name, state: gpuState },
          duplex: duplexState,
          ...(notice === null ? {} : { notice }),
        };
      },
      install: (target) => {
        void (target === "gpu-tts" ? voiceInstaller.startGpu() : target === "duplex" ? voiceInstaller.startDuplex() : voiceInstaller.start());
      },
      chosen: () => chosenEngines(engines, readExternalUrl(db)),
      onPartial: (connection, partial) => {
        hub.deliver(connection as Subscriber, {
          event: "voice.stt.partial",
          seq: newestSeq(db),
          data: partial,
        });
      },
      log: (level, event, fields) => {
        logger.write(level, event, fields);
      },
    }),
    voiceCalls,
    voiceDuplex: duplexLifecycle,
  };
  holder.services = services;
  void duplexLifecycle.recover().catch(() => undefined);
  const connectSessions = new ConnectSessionRegistry();
  const memoryInterval = memoryLogInterval(options);
  const memoryLog = startMemoryLog({
    log: logger,
    counts: () => memoryCounts(db, connectSessions),
    ...(memoryInterval === undefined ? {} : { intervalMs: memoryInterval }),
  });
  memoryLog.start();
  const relayHub = startRelayLinks({
    identity,
    readRelays: () => readRelays(paths.root),
    onLog: (level, event, fields) => {
      logger.write(level, event, fields);
    },
  });
  relayHub.onconnection = (stream, clientId) => {
    logger.write("info", "relay-client", { clientId });
    void acceptConnect(services, stream, identity, (level, event, fields) => {
      logger.write(level, event, fields);
    }, connectSessions).catch((error: unknown) => {
      logger.write("error", "connect-session", {
        clientId,
        message: error instanceof Error ? error.message : "the secure session failed",
      });
      stream.close(1011, "secure session failed");
    });
  };
  const tcp = createServer(handleHttp(() => snapshot(state), services, "tcp"));
  const unix = createServer(handleHttp(() => snapshot(state), services, "unix", async (passphrase) => {
    try {
      await secrets.unlock(passphrase);
      noteSecretsUnlocked(services);
      void syncAdapters(services).catch(() => undefined);
      return { ok: true };
    } catch (error) {
      if (error instanceof DaemonError) return { ok: false, code: error.code, message: error.message };
      return { ok: false, code: "internal", message: "unlock failed" };
    }
  }));
  ignoreClientErrors(tcp);
  ignoreClientErrors(unix);
  let sockets: WebSocketHub | undefined;
  let stopDesktopIdle: (() => void) | undefined;
  let previousRunner: ((call: StoredToolCall) => Promise<ToolOutcome>) | undefined;
  try {
    migrate(db);
    await startPstackGuidance(paths.root, (level, event, fields) => {
      logger.write(level, event, fields);
    });
    try {
      importAllLegacyBotMemories(db, paths.root, { now: services.now().toISOString() });
    } catch (error) {
      const message = error instanceof Error ? error.message : "legacy memory was not imported";
      logger.write("error", "memory import", { message });
    }
    try {
      migrateLegacyPlugins(db, paths.root);
    } catch (error) {
      const message = error instanceof Error ? error.message : "the legacy plugins were not migrated";
      logger.write("error", "plugin rename", { message });
    }
    try {
      await migrateGoogleSplit(db, paths.root, services.now().toISOString(), "local", secrets);
    } catch (error) {
      const message = error instanceof Error ? error.message : "the Google plugins were not split";
      logger.write("error", "google plugin split", { message });
    }
    registerPrimary(db, services.now().toISOString());
    try {
      const primary = readPrimary(db);
      const machineId = await (options.readMachineId ?? readMachineId)();
      if (primary !== null && machineId !== null) recordPrimaryMachineId(db, primary, machineId);
    } catch (error) {
      logger.write("error", "machine id", { message: error instanceof Error ? error.message : "the machine id was not recorded" });
    }
    try {
      await vault.current();
    } catch (error) {
      const message = error instanceof Error ? error.message : "the notes vault did not open";
      logger.write("error", "vault", { message });
    }
    try {
      seedDocumentsPlugin(db, paths.root, services.now().toISOString());
    } catch (error) {
      const message = error instanceof Error ? error.message : "the documents plugin was not installed";
      logger.write("error", "documents plugin", { message });
    }
    try {
      const seededAt = services.now().toISOString();
      seedDesktopPlugin(db, paths.root, seededAt);
      await ensureDesktopConnection(db, secrets, seededAt);
    } catch (error) {
      const message = error instanceof Error ? error.message : "the desktop plugin was not installed";
      logger.write("error", "desktop plugin", { message });
    }
    try {
      await updateInstalledCatalogPlugins(db, secrets, paths.root, services.now().toISOString(), "local", {
        mcp,
        log(message) {
          logger.write("error", "plugin update", { message });
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "catalog plugins were not updated";
      logger.write("error", "plugin update", { message });
    }
    interruptRunningTurns(db, services.now().toISOString());
    interruptEvalJobs(db, services.now().toISOString());
    await removeUploadRoot(paths.root);
    await removeStaleSdkSessions();
    previousRunner = installToolRunner({
      db,
      dataDir: paths.root,
      hub: services.hub,
      now: services.now,
      secrets,
      mcp,
      fetch: services.fetch,
      vault: () => vault.current(),
      log: (level, event, fields) => {
        logger.write(level, event, fields);
      },
    });
    sockets = attachWebSocket(tcp, logger, services, attachTerminals(services, options.loadPty ?? loadNodePty), options.pingIntervalMs);
    await listenTcp(tcp, listenPort, host);
    state.port = boundPort(tcp);
    await prepareSocket(paths.socketPath);
    await listenUnix(unix, paths.socketPath);
    logger.write("info", "listening", {
      host,
      port: state.port,
      socket: paths.socketPath,
      pid: state.pid,
    });
    quiet.start();
    await importArrival(services, logger);
    options.ready?.(services);
    finishHandOver(services, logger);
    sweepAnsweredQueuedTurns(services, services.now().toISOString());
    resumeAfterRestart(services, readSettings(db).resume !== false);
    void syncAdapters(services).catch(() => undefined);
    const maintenance = startModelMaintenance(services);
    const quickSweep = startQuickSweep(db, services.now);
    const eventTrim = startEventTrim(hub);
    push.start();
    const manifestRefresh = engineGuardActive()
      ? { stop() {} }
      : startManifestRefresh({
          dataDir: paths.root,
          fetch: (input, init) => globalThis.fetch(input, init),
          now: () => services.now(),
        });
    const releaseCheck = engineGuardActive()
      ? { stop() {} }
      : startReleaseCheck({
          fetch: (input, init) => globalThis.fetch(input, init),
          feedUrl: releaseFeedUrl(process.env),
          current: serverVersion,
          onNewer: (latest) => {
            logger.write("info", "release available", { latest, current: serverVersion() });
          },
        });
    const skills = skillLoopHost(services);
    const stopScheduler = startScheduler(
      services,
      undefined,
      [skillLoopJob(skills), routeExpiryJob(services), teamPlanExpiryJob(services), designerWeeklyJob(services)],
      () => move.refusal() !== null,
    );
    const reflector = createSkillReflector(skills);
    const stopHooks = startHooks(services);
    const stopDaily = startDailyJob(services);
    const tidy = startTidyJob({
      db,
      vault: () => vault.current(),
      now: services.now,
      steps: [ingestStep({ db, model: () => vaultTaskModel(services) }), integrateStep(() => vaultTaskModel(services))],
      paused: () => move.refusal() !== null,
      log: (message) => {
        logger.write("info", "vault tidy", { message });
      },
    });
    const vectors = startVectorJob({
      refresh: () => (move.refusal() === null ? vault.refreshVectors() : Promise.resolve(0)),
      log: (message) => {
        logger.write("info", "vault embeddings", { message });
      },
    });
    const stopBackup = startBackupSchedule({
      ...services,
      logger: {
        warn(message) {
          logger.write("error", "backup", { message });
        },
      },
    });
    const watcher = createWorkerWatcher(services, options.workerWatchMs);
    watcher.start();
    const stopWorkerEvents = deviceAsks(db).onConnect((device) => void pullWorkerEvents(services, device).catch(() => undefined));
    const externalSyncHost = {
      db,
      now: services.now,
      runEnv: services.runEnv,
      ...(services.localWorld === undefined ? {} : { localWorld: services.localWorld }),
    };
    const externalSync = startExternalSyncJob({
      ...externalSyncHost,
      log: (message) => {
        logger.write("error", "external memory sync", { message });
      },
    });
    const stopExternalSyncConnect = deviceAsks(db).onConnect((device) =>
      void syncExternalSourcesForDevice(externalSyncHost, device).catch(() => undefined),
    );
    const exportJob = startExportJob({
      ...externalSyncHost,
      log: (message) => {
        logger.write("error", "memory export", { message });
      },
    });
    const consolidationJob = startMemoryConsolidationJob({
      db,
      dataDir: paths.root,
      now: services.now,
      secrets: services.secrets,
      fetch: services.fetch,
      ...(services.loadProvider === undefined ? {} : { loadProvider: services.loadProvider }),
      log: (message) => {
        logger.write("info", "memory consolidation", { message });
      },
    });
    const exportConnectTimers = new Set<NodeJS.Timeout>();
    const stopExportConnect = deviceAsks(db).onConnect((device) => {
      const timer = setTimeout(() => {
        exportConnectTimers.delete(timer);
        void runExportTargetsForDevice(externalSyncHost, device).catch(() => undefined);
      }, 250);
      timer.unref();
      exportConnectTimers.add(timer);
    });
    const stopCapacity = startCapacitySweep(services);
    const stopUsage = startUsage(services);
    stopDesktopIdle = startDesktopIdleLoop({
      dataDir: paths.root,
      now: services.now,
      db,
      run: services.desktopRun ?? spawnRunner,
      remote: remoteDesktop(db),
    });
    void refreshSshAgents(services);
    const stopRecovery = createConnectorRecovery({ db, secrets, mcp, now, fetch: services.fetch }).start();
    return {
      paths,
      host,
      logger,
      secrets,
      db,
      tcp,
      unix,
      sockets,
      mcp,
      relayHub,
      quiet,
      memoryLog,
      state: snapshot(state),
      stopModels: () => {
        engines.nano.stop();
        engines.canora.stop();
        manifestRefresh.stop();
        releaseCheck.stop();
        maintenance.stop();
        quickSweep.stop();
        eventTrim.stop();
        push.close();
        reflector.stop();
        stopScheduler();
        stopHooks();
        stopDaily();
        tidy.stop();
        vectors.stop();
        stopBackup();
        stopCapacity();
        stopUsage();
        stopDesktopIdle?.();
        stopRecovery();
        externalSync.stop();
        stopExternalSyncConnect();
        exportJob.stop();
        consolidationJob.stop();
        stopExportConnect();
        for (const timer of exportConnectTimers) clearTimeout(timer);
        exportConnectTimers.clear();
        closeDocumentStore(db);
        move.close();
        services.uploads?.close();
        services.mediaUploads?.close();
      },
      stopWorkers: async () => {
        stopWorkerEvents();
        await watcher.stop();
        await duplexLifecycle.shutdown();
        await vault.close();
      },
    };
  } catch (error) {
    relayHub.close();
    const attached = sockets;
    if (attached !== undefined) await closeQuietly(() => attached.close());
    await closeQuietly(() => closeServer(tcp));
    await closeQuietly(() => closeServer(unix));
    await closeQuietly(() => unlinkIfPresent(paths.socketPath));
    stopDesktopIdle?.();
    push.close();
    if (previousRunner !== undefined) setToolRunner(previousRunner);
    await closeQuietly(() => vault.close());
    services.uploads?.close();
    services.mediaUploads?.close();
    await closeQuietly(() => mcp.close?.() ?? Promise.resolve());
    db.close();
    await closeQuietly(() => secrets.close());
    await closeQuietly(() => logger.close());
    throw error;
  }
}

interface LiveStatus {
  pid: number;
  dataDir: string;
  host: string;
  port: number;
  socketPath: string;
  protocol: number;
  schemaVersion: number;
  startedAt: string;
}

function finishHandOver(services: Services, logger: Logger): void {
  const record = services.move.handedOver();
  if (record === null) return;
  void handOver(handOverSource(services), toMove(record)).catch((error: unknown) => {
    logger.write("error", "move.handover", { move: record.id, message: error instanceof Error ? error.message : "failed" });
  });
}

async function importArrival(services: Services, logger: Logger): Promise<void> {
  const arrival = services.move.arrival();
  if (arrival === null) return;
  try {
    const count = await importArrivedSecrets({ dataDir: services.dataDir, arrival, secrets: services.secrets });
    if (count > 0) logger.write("info", "move.secrets", { move: arrival.move.id, count });
  } catch (error) {
    logger.write("error", "move.secrets", { move: arrival.move.id, message: error instanceof Error ? error.message : "failed" });
  }
}

function snapshot(state: LiveStatus): DaemonStatus {
  return {
    pid: state.pid,
    dataDir: state.dataDir,
    host: state.host,
    port: state.port,
    socketPath: state.socketPath,
    protocol: state.protocol,
    schemaVersion: state.schemaVersion,
    startedAt: state.startedAt,
  };
}

