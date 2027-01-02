import { createServer } from "node:http";
import { homedir } from "node:os";
import { connectInfo, DEVICE_FILES_FEATURE, parse, parsePairingLink, PROTOCOL_VERSION, type EventFrame, type MovedTo, type Reach } from "@chaeyn/classify-protocol";
import { PATH_CUTOVER } from "@chaeyn/classify-protocol/connect";
import { readMachineId, startSshForward, type SpawnPty, type SshForward } from "@chaeyn/classify-runner";
import { migrate, openDatabase } from "../db/database.js";
import { SCHEMA_VERSION } from "../db/schema.js";
import { loadConfig } from "../daemon/config.js";
import { DaemonError } from "../daemon/errors.js";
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
} from "../daemon/listen.js";
import { createLogger, type Logger } from "../daemon/log.js";
import { runEnvOf } from "../daemon/run-env.js";
import { readLocalCapacity, type CapacityReading } from "../devices/capacity.js";
import {
  DEFAULT_HOST,
  assertDataDirAllowed,
  assertLoopbackHost,
  assertSocketPathLength,
  dataPaths,
  type DataPaths,
} from "../daemon/paths.js";
import type { DaemonStatus } from "../daemon/status.js";
import { secretsFile, type SecretStore } from "../secrets/store.js";
import {
  cloudflareAccessFromEnv,
  cloudflareAccessHeaderProvider,
  readCloudflareAccessSync,
  writeCloudflareAccess,
} from "./cloudflare-access.js";
import { fileExists, joinReaches, readDeviceKey, readDeviceNoiseKey, readJoin, withKeyReach, writeJoin, type JoinRecord } from "./files.js";
import { pairJoined, saveJoined } from "./enrol.js";
import { SettingsCache } from "./cache.js";
import { handleJoinedHttp } from "./http.js";
import { PrimaryLink } from "./link.js";
import { createDeviceRequests, pingHandler, type DeviceRequestHandlers } from "./requests.js";
import { parseJoinReach, parsePrimary, reachText } from "./primary.js";
import { answerMoved, movedTo } from "./moved.js";
import { startCopyExpiry } from "../primary/back.js";
import { checkReach } from "../primary/dial.js";
import { runCommand } from "../secrets/command.js";
import { moveRecordFile, readMoveRecord } from "../primary/record.js";
import { reportMachine, startCapacityReports, type ReportTimer } from "./report.js";
import { joinedSecretStore } from "./secrets.js";
import {
  countDeviceWorkers,
  startWorkerWatch,
  workerEventHandlers,
  type WorkerWatch,
  type WorkerWatchTimer,
} from "./worker-events.js";
import { acpRequestHandlers, closeJoinedAcp, settleRestartedAcpWorkers } from "./acp-requests.js";
import { workerRequestHandlers } from "./worker-requests.js";
import { reapStaleWorkerServers } from "../workers/launch.js";
import { deviceWorkHandlers } from "./work-requests.js";
import { memorySourceHandlers } from "./memory-source.js";
import { memoryExportHandlers } from "./memory-export.js";
import { createMacICloud, icloudRequestHandlers } from "../icloud-mac/device.js";
import { createIphoneDevice, iphoneRequestHandlers } from "../iphone/device.js";
import { computerRequestHandlers, createMacComputer } from "../computer/device.js";
import { desktopRequestHandlers } from "./desktop-requests.js";
import type { McpClient } from "../connectors/connectors.js";
import type { CommandRunner } from "../desktop/runner.js";
import { terminalRequestHandlers } from "./terminal-requests.js";
import { execRequestHandlers } from "../exec/requests.js";
import { reportOwnAgents } from "./agents.js";
import { importFilesHandler } from "../import/agents/remote.js";
import { usageRequestHandlers } from "../usage/device.js";
import { createJoinWriter, type JoinWriter } from "./join-write.js";
import { systemSelfUpdate, type SelfUpdate } from "../release/update.js";
import { serverVersion } from "../release/version.js";
import { dialKeyReach } from "../connect/dial.js";
import { startLocalBridge, type LocalBridge } from "../connect/bridge.js";
import { startDirectPath, type DirectPath } from "../connect/webrtc.js";

const SEQ_WRITE_MS = 1_000;

export interface JoinOptions {
  readonly dataDir: string;
  readonly join: string;
  readonly code?: string;
  readonly host?: string;
  readonly port?: number;
  readonly home?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly runEnv?: NodeJS.ProcessEnv;
  readonly stderr?: (line: string) => void;
  readonly fetch?: typeof fetch;
  readonly retryMs?: number;
  readonly readMachineId?: () => Promise<string | null>;
  readonly idleMs?: number;
  readonly reportTimer?: ReportTimer;
  readonly readCapacity?: (workers: number) => CapacityReading | Promise<CapacityReading>;
  readonly watchTimer?: WorkerWatchTimer;
  readonly onJoinEvent?: (frame: EventFrame) => void;
  readonly deviceRequests?: DeviceRequestHandlers;
  readonly selfUpdate?: SelfUpdate;
  readonly loadPty?: () => Promise<SpawnPty>;
  readonly exitProcess?: boolean;
  readonly desktopRun?: CommandRunner;
  readonly desktopMcp?: McpClient;
  readonly platform?: NodeJS.Platform;
  readonly icloudRun?: CommandRunner;
  readonly iphoneRun?: CommandRunner;
}

export interface JoinedDaemon extends DaemonStatus {
  readonly secrets: SecretStore;
  status(): DaemonStatus;
  close(): Promise<void>;
}

export async function startJoinedDaemon(options: JoinOptions): Promise<JoinedDaemon> {
  const host = options.host ?? DEFAULT_HOST;
  assertLoopbackHost(host);
  if (options.port !== undefined) assertListenPort(options.port);
  assertDataDirAllowed(options.dataDir, options.home);
  const paths = dataPaths(options.dataDir);
  assertSocketPathLength(paths.socketPath);
  const record = await joinRecord(paths, options);
  const writer = createJoinWriter((next) => writeJoin(paths.root, next), record);
  const savedJoin = (): JoinRecord => writer.current();
  const privateKey = await readDeviceKey(paths.root, record.publicKey);
  const handedOver = readMoveRecord(moveRecordFile(paths.root));
  const moved = handedOver === null ? null : movedTo(handedOver);

  const { listenPort } = await loadConfig(paths.configPath, options.port);
  const logger = await createLogger(paths.logFile, options.stderr ?? writeStderr);
  const accessHeaders = cloudflareAccessHeaderProvider(paths.root, options.env ?? process.env, (message) => {
    logger.write("error", "join-cloudflare-access", { message });
  });
  const db = openDatabase(paths.databasePath);
  const secrets = joinedSecretStore(secretsFile(paths.root));
  const saver = seqSaver(writer, (message) => {
    logger.write("error", "join-save", { message });
  });
  let cache: SettingsCache | null = null;
  let port = listenPort;
  const selfUpdate =
    options.selfUpdate ??
    systemSelfUpdate({
      current: serverVersion,
      port: () => port,
      env: process.env,
      platform: options.platform ?? process.platform,
      workers: () => countDeviceWorkers(db),
    });
  let movedAway: MovedTo | null = null;
  let sendBinary: (data: Uint8Array) => void = () => {
    throw new Error("primary unreachable");
  };
  const requests = createDeviceRequests({
    "device.ping": pingHandler(record.device),
    "device.update": async (params) =>
      selfUpdate(params.version),
    "import.files": importFilesHandler(runEnvOf(options.runEnv ?? process.env), process.platform, paths.root),
    ...workerRequestHandlers({
      db,
      dataDir: paths.root,
      runEnv: runEnvOf(options.runEnv ?? process.env),
      log: (level, event, fields) => {
        logger.write(level, event, fields);
      },
    }),
    ...acpRequestHandlers({ db, dataDir: paths.root, runEnv: runEnvOf(options.runEnv ?? process.env) }),
    ...workerEventHandlers({ db, dataDir: paths.root, runEnv: runEnvOf(options.runEnv ?? process.env) }),
    ...terminalRequestHandlers({
      dataDir: paths.root,
      runEnv: runEnvOf(options.runEnv ?? process.env),
      ...(options.loadPty === undefined ? {} : { loadPty: options.loadPty }),
    }),
    ...execRequestHandlers({ runEnv: runEnvOf(options.runEnv ?? process.env) }),
    ...usageRequestHandlers({ runEnv: runEnvOf(options.runEnv ?? process.env), dataDir: paths.root }),
    ...deviceWorkHandlers({
      env: runEnvOf(options.runEnv ?? process.env),
      ...(options.home === undefined ? {} : { home: options.home }),
    }),
    ...memorySourceHandlers({
      env: runEnvOf(options.runEnv ?? process.env),
      platform: options.platform ?? process.platform,
      ...(options.home === undefined ? {} : { home: options.home }),
    }),
    ...memoryExportHandlers({
      env: runEnvOf(options.runEnv ?? process.env),
      ...(options.home === undefined ? {} : { home: options.home }),
    }),
    ...desktopRequestHandlers({
      dataDir: paths.root,
      ...(options.desktopRun === undefined ? {} : { run: options.desktopRun }),
      ...(options.desktopMcp === undefined ? {} : { mcp: options.desktopMcp }),
      ...(options.platform === undefined ? {} : { platform: options.platform }),
    }),
    ...icloudRequestHandlers(
      createMacICloud({
        log: (level, event, fields) => {
          logger.write(level, event, fields);
        },
        ...(options.icloudRun === undefined ? {} : { run: options.icloudRun }),
        ...(options.platform === undefined ? {} : { platform: options.platform }),
      }),
    ),
    ...iphoneRequestHandlers(
      createIphoneDevice({
        dataDir: paths.root,
        log: (level, event, fields) => {
          logger.write(level, event, fields);
        },
        ...(options.iphoneRun === undefined ? {} : { run: options.iphoneRun }),
        ...(options.platform === undefined ? {} : { platform: options.platform }),
      }),
    ),
    ...computerRequestHandlers(
      createMacComputer({
        ...(options.desktopRun === undefined ? {} : { run: options.desktopRun }),
        ...(options.platform === undefined ? {} : { platform: options.platform }),
      }),
    ),
    "primary.moved": async (params) => {
      if (params.address === null) {
        logger.write("info", "join-moved", { name: params.name });
        return {};
      }
      const next: Reach = { kind: "address", url: params.address };
      await checkReach(next, { device: record.device, privateKey }, undefined, accessHeaders);
      await writer.edit((current) => ({
        ...current,
        primary: reachText(next),
        reach: next,
        reaches: [next],
        lastSeq: link.lastSeq(),
      }));
      logger.write("info", "join-followed", { name: params.name, primary: savedJoin().primary });
      setImmediate(() => {
        link.retarget(next.url);
      });
      return {};
    },
    ...options.deviceRequests,
  });
  const reaches = joinReaches(record);
  const keyReach = reaches.find((entry): entry is Extract<Reach, { kind: "key" }> => entry.kind === "key");
  const legacyReach = reaches.find((entry) => entry.kind !== "key");
  const reach: Reach = legacyReach ?? (keyReach === undefined ? parseJoinReach(record.primary) : { kind: "address", url: "ws://127.0.0.1:0/" });
  const keySessionReach =
    keyReach !== undefined && (PATH_CUTOVER.joinedLinks || legacyReach === undefined) ? keyReach : undefined;
  let bridge: LocalBridge | null = null;
  let direct: DirectPath | null = null;
  if (keySessionReach !== undefined) {
    try {
      const noise = await readDeviceNoiseKey(paths.root);
      const session = await dialKeyReach(keySessionReach, privateKey, noise);
      bridge = await startLocalBridge(session);
      direct = startDirectPath(session, { label: `maru-joined-${record.device}` });
    } catch (error) {
      logger.write("error", "join-key-reach", {
        message: error instanceof Error ? error.message : "the key reach did not connect",
      });
      if (legacyReach === undefined) throw error;
    }
  }
  const link = new PrimaryLink({
    socketUrl: bridge?.url ?? (reach.kind === "address" ? reach.url : "ws://127.0.0.1:0/"),
    device: record.device,
    privateKey,
    lastSeq: record.lastSeq,
    headers: accessHeaders,
    log: (level, event, fields) => {
      if (fields === undefined) logger.write(level, event);
      else logger.write(level, event, fields);
    },
    onSeq: saver.note,
    onEvent: (frame) => {
      options.onJoinEvent?.(frame);
      return cache?.onFrame(frame) ?? false;
    },
    onConnected: (resumed) => {
      cache?.onConnected(resumed);
      void link
        .call("connect.info", {})
        .then((frame) => {
          if (!frame.ok) return;
          const parsed = parse(connectInfo, frame.result);
          if (!parsed.ok) return;
          const info = parsed.value;
          if (joinReaches(savedJoin()).some((reach) => reach.kind === "key" && reach.server === info.server)) return;
          void writer.edit((current) => withKeyReach(current, info));
        })
        .catch(() => undefined);
      void link
        .call("features.report", {
          deviceRequests: [...requests.names(), ...(bridge === null ? [] : [DEVICE_FILES_FEATURE])],
          version: serverVersion(),
        })
        .catch(() => undefined);
      void (options.readMachineId ?? readMachineId)()
        .then((machineId) => (machineId === null ? undefined : reportMachine(link, writer, machineId)))
        .catch(() => undefined);
      void reportOwnAgents(link, runEnvOf(options.runEnv ?? process.env), undefined, paths.root).catch(() => undefined);
      reporter.report();
    },
    onAsk: (value, send) => {
      requests.receive(value, send, (data) => {
        sendBinary(data);
      });
    },
    onBinary: (data) => {
      requests.receiveBinary(data);
    },
    onDropped: requests.dropped,
    onHalted: (_state, to) => {
      movedAway = to;
    },
    ...(options.retryMs === undefined ? {} : { retryMs: options.retryMs }),
    ...(options.idleMs === undefined ? {} : { idleMs: options.idleMs }),
  });
  sendBinary = (data) => {
    link.sendBinary(data);
  };
  const readCapacity = options.readCapacity ?? ((workers: number) => readLocalCapacity(workers, { dataDir: options.dataDir }));
  const reporter = startCapacityReports({
    read: () => readCapacity(countDeviceWorkers(db)),
    send: async (report) => {
      const frame = await link.call("device.report", report);
      if (!frame.ok) throw new Error(frame.error.message);
    },
    connected: () => link.state() === "connected",
    fail: (message) => {
      logger.write("error", "join-report", { message });
    },
    ...(options.reportTimer === undefined ? {} : { timer: options.reportTimer }),
  });
  const gate = { link, cache: () => cache, workers: () => countDeviceWorkers(db) };
  const base = {
    pid: process.pid,
    dataDir: paths.root,
    host,
    socketPath: paths.socketPath,
    protocol: PROTOCOL_VERSION,
    schemaVersion: SCHEMA_VERSION,
    startedAt: new Date().toISOString(),
  };
  const status = (): DaemonStatus => ({
    ...base,
    port,
    join: {
      primary: savedJoin().primary,
      device: savedJoin().device,
      state: link.state(),
      lastSeq: link.lastSeq(),
      ...(movedAway === null ? {} : { movedTo: movedAway.name }),
    },
  });
  const tcp = createServer(handleJoinedHttp(status, "tcp", gate));
  const unix = createServer(handleJoinedHttp(status, "unix", gate));
  ignoreClientErrors(tcp);
  ignoreClientErrors(unix);
  if (handedOver !== null && moved !== null) answerMoved(tcp, handedOver, moved);
  const stopExpiry =
    moved === null
      ? null
      : startCopyExpiry({
          dataDir: paths.root,
          sealingKey: { platform: options.platform ?? process.platform, home: options.home ?? homedir(), env: options.runEnv ?? process.env, run: runCommand },
          fail: (message) => {
            logger.write("error", "move.forget", { message });
          },
        });
  let watch: WorkerWatch | null = null;
  let forward: SshForward | null = null;
  const shutdown = async (): Promise<void> => {
    forward?.stop();
    direct?.close();
    await closeQuietly(() => bridge?.close() ?? Promise.resolve());
    stopExpiry?.();
    watch?.stop();
    await closeQuietly(() => closeJoinedAcp());
    reporter.stop();
    await closeQuietly(() => link.stop());
    await closeQuietly(() => saver.flush());
    await closeQuietly(() => closeServer(tcp));
    await closeQuietly(() => closeServer(unix));
    await closeQuietly(() => unlinkIfPresent(paths.socketPath));
    db.close();
    await closeQuietly(() => logger.close());
  };
  try {
    migrate(db);
    const runEnv = runEnvOf(options.runEnv ?? process.env);
    void reapStaleWorkerServers({ db, runEnv }).catch((error: unknown) => {
      logger.write("error", "join-worker-reap", { message: error instanceof Error ? error.message : "worker reap failed" });
    });
    settleRestartedAcpWorkers(db);
    watch = startWorkerWatch({
      db,
      dataDir: paths.root,
      runEnv,
      fail: (message) => {
        logger.write("error", "join-workers", { message });
      },
      ...(options.watchTimer === undefined ? {} : { timer: options.watchTimer }),
    });
    cache = new SettingsCache(db, link, (level, event, fields) => {
      if (fields === undefined) logger.write(level, event);
      else logger.write(level, event, fields);
    });
    await listenTcp(tcp, listenPort, host);
    port = boundPort(tcp);
    await prepareSocket(paths.socketPath);
    await listenUnix(unix, paths.socketPath);
  } catch (error) {
    await shutdown();
    throw error;
  }
  logger.write("info", "listening", { host, port, socket: paths.socketPath, pid: base.pid, primary: record.primary });
  if (bridge !== null || reach.kind === "address") link.start();
  else if (reach.kind === "ssh") forward = forwardLink(reach, link, logger);

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    armExitDeadline(options.exitProcess);
    logger.write("info", "stopping");
    await shutdown();
  };
  return { ...status(), secrets, status, close };
}

async function joinRecord(paths: DataPaths, options: JoinOptions): Promise<JoinRecord> {
  const existing = await readJoin(paths.root);
  if (
    existing !== null &&
    options.join === existing.primary &&
    joinReaches(existing).some((reach) => reach.kind === "key")
  ) {
    await ensureLayout(paths);
    return existing;
  }
  const link = parsePairingLink(options.join);
  const keyLink = link?.kind === "key" ? link : null;
  const asked = link === null ? parseJoinReach(options.join) : null;
  const askedText = keyLink !== null ? `key:${keyLink.server}` : asked?.kind === "ssh" ? reachText(asked) : parsePrimary(options.join).origin;
  if (existing !== null) {
    if (keyLink !== null) {
      if (joinReaches(existing).some((reach) => reach.kind === "key" && reach.server === keyLink.server)) {
        await ensureLayout(paths);
        return existing;
      }
      throw new DaemonError("refused", `this data directory joined ${existing.primary}; join another primary from a new data directory`);
    }
    if (options.code !== undefined) {
      throw new DaemonError("refused", `this data directory already joined ${existing.primary}; drop --code`);
    }
    if (existing.reach === undefined && existing.primary !== askedText) {
      throw new DaemonError("refused", `this data directory joined ${existing.primary}; join another primary from a new data directory`);
    }
    await ensureLayout(paths);
    return existing;
  }
  if ((await fileExists(secretsFile(paths.root))) || (await fileExists(paths.databasePath))) {
    throw new DaemonError("refused", "this data directory belongs to a main device; join from a new data directory");
  }
  const code = options.code ?? link?.code;
  if (code === undefined) {
    throw new DaemonError("refused", "this data directory has not joined a main device; add --code <code> from classify device pair <name> --joined");
  }
  await ensureLayout(paths);
  const fromEnv = cloudflareAccessFromEnv(options.env ?? process.env);
  const access = fromEnv.source === "env" ? fromEnv.access : readCloudflareAccessSync(paths.root);
  const paired = await pairJoined({
    join: options.join,
    code,
    fetch: options.fetch ?? globalThis.fetch,
    ...(access === undefined ? {} : { access }),
    ...(keyLink === null ? {} : { link: keyLink }),
  });
  await saveJoined(paths.root, paired);
  if (fromEnv.source === "env" && fromEnv.access !== undefined) {
    await writeCloudflareAccess(paths.root, fromEnv.access);
  }
  return paired.record;
}

function forwardLink(reach: Extract<Reach, { kind: "ssh" }>, link: PrimaryLink, logger: Logger): SshForward {
  return startSshForward({
    host: reach.host,
    port: reach.port,
    onStatus: (status) => {
      if (status.kind === "down") logger.write("error", "join-forward", { message: status.reason });
      if (status.kind === "up") link.retarget(`ws://127.0.0.1:${String(status.port)}/`);
    },
  });
}

interface SeqSaver {
  readonly note: (seq: number) => void;
  readonly flush: () => Promise<void>;
}

function seqSaver(writer: JoinWriter<JoinRecord>, fail: (message: string) => void): SeqSaver {
  let saved = writer.current().lastSeq;
  let latest = saved;
  let timer: NodeJS.Timeout | null = null;
  let writing: Promise<void> = Promise.resolve();
  const write = (): Promise<void> => {
    timer = null;
    const seq = latest;
    if (seq === null || seq === saved) return writing;
    writing = writing
      .then(() => writer.saveSeq(seq))
      .then(
        () => {
          saved = seq;
        },
        (error: unknown) => {
          fail(error instanceof Error ? error.message : "write failed");
        },
      );
    return writing;
  };
  return {
    note: (seq) => {
      latest = seq;
      if (timer !== null) return;
      timer = setTimeout(() => {
        void write();
      }, SEQ_WRITE_MS);
      timer.unref();
    },
    flush: () => {
      if (timer !== null) clearTimeout(timer);
      return write();
    },
  };
}
