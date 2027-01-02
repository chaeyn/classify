import type { VoiceDuplexSettings } from "@chaeyn/classify-protocol";
import { readDuplexLease, removeDuplexLease, writeDuplexLease, type DuplexLease } from "./duplex-lease.js";
import {
  duplexHooksComplete,
  runDuplexHook,
  type DuplexHookKind,
  type DuplexHookResult,
  type RunDuplexHookOptions,
} from "./duplex-hooks.js";
import { processAlive, processStartTime } from "./process-start.js";

const DUPLEX_START_TIMEOUT_MS = 120_000;
const DUPLEX_PREPARE_TIMEOUT_MS = 240_000;
const DUPLEX_ORPHAN_TIMEOUT_MS = 5_000;
const ORPHAN_POLL_MS = 50;
const DUPLEX_NOTICE_RELEASE_FAILED = "duplex_release_failed";

export const DUPLEX_MESSAGES = {
  notConfigured: "Duplex call mode is not configured.",
  notInstalled: "The duplex speech model is not installed.",
  busy: "Another local model is busy.",
  alreadyRunning: "A duplex call is already running.",
  starting: "A duplex call is starting.",
  healthFailed: "The duplex health check failed.",
  startFailed: "The duplex speech model could not start.",
  runtimeFailed: "The duplex speech model stopped.",
  releaseFailed: "The previous duplex call could not be released. Duplex call mode is disabled until release succeeds.",
  disabled: "Duplex call mode is disabled after a failed release.",
} as const;

type DuplexReason =
  | "not_configured"
  | "not_installed"
  | "disabled"
  | "release_failed"
  | "busy"
  | "starting"
  | "health_failed"
  | "start_failed"
  | "runtime_failed";

export interface DuplexStatus {
  readonly available: boolean;
  readonly reason: DuplexReason | null;
  readonly message: string | null;
}

export interface DuplexOutputFrame {
  readonly audio: Uint8Array;
  readonly text: string;
}

export interface DuplexSpeechEngine {
  push(audio: Uint8Array): Promise<readonly DuplexOutputFrame[]>;
  stop(): Promise<void>;
  pid?(): number | null;
}

export type DuplexPrepareResult =
  | { readonly ok: true; readonly leaseId: string; readonly engine: DuplexSpeechEngine }
  | { readonly ok: false; readonly reason: DuplexReason | null; readonly message: string; readonly cancelled?: true };

export interface DuplexProgress {
  readonly phase: "checking" | "acquiring" | "loading" | "ready" | "failed";
  readonly reason?: string | null;
}

export interface DuplexLifecycleOptions {
  readonly dataDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly hooks: () => VoiceDuplexSettings;
  readonly installed: () => Promise<boolean>;
  readonly startEngine: (
    card: string,
    signal: AbortSignal,
    onSpawn?: (pid: number) => Promise<void>,
  ) => Promise<DuplexSpeechEngine>;
  readonly notify?: (code: string) => void;
  readonly log?: (level: "info" | "error", event: string, fields: Record<string, string>) => void;
  readonly now?: () => Date;
  readonly pid?: () => number;
  readonly runHook?: (options: RunDuplexHookOptions) => Promise<DuplexHookResult>;
  readonly hookTimeoutMs?: Partial<Record<DuplexHookKind, number>>;
  readonly startTimeoutMs?: number;
  readonly prepareTimeoutMs?: number;
  readonly orphanTimeoutMs?: number;
  readonly orphanStartTime?: (pid: number) => Promise<string | null>;
  readonly orphanAlive?: (pid: number) => boolean;
  readonly orphanKill?: (pid: number, signal: NodeJS.Signals) => void;
  readonly sleep?: (ms: number) => Promise<void>;
}

export interface DuplexLifecycle {
  status(): Promise<DuplexStatus>;
  prepare(
    callId: string,
    deviceId: string,
    card: string,
    signal: AbortSignal,
    onProgress?: (progress: DuplexProgress) => void,
  ): Promise<DuplexPrepareResult>;
  release(callId?: string): Promise<{ readonly ok: boolean; readonly message: string | null }>;
  recover(): Promise<void>;
  shutdown(): Promise<void>;
}

interface ActiveDuplex {
  readonly callId: string;
  readonly deviceId: string;
  readonly lease: DuplexLease;
  readonly engine: DuplexSpeechEngine;
}

interface ReleaseResult {
  readonly ok: boolean;
  readonly message: string | null;
}

interface PrepareState {
  readonly callId: string;
  readonly abort: AbortController;
  readonly done: Promise<void>;
  readonly resolveDone: () => void;
  releaseResult: ReleaseResult | null;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

function isStopFailure(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { readonly stopFailed?: unknown }).stopFailed === true;
}

export function createDuplexLifecycle(options: DuplexLifecycleOptions): DuplexLifecycle {
  const clock = options.now ?? (() => new Date());
  const pid = options.pid ?? (() => process.pid);
  const runHook = options.runHook ?? runDuplexHook;
  const startTimeOf = options.orphanStartTime ?? processStartTime;
  const aliveOf = options.orphanAlive ?? processAlive;
  const killOf =
    options.orphanKill ??
    ((target: number, signal: NodeJS.Signals) => {
      process.kill(target, signal);
    });
  const sleep = options.sleep ?? defaultSleep;
  const orphanTimeoutMs = options.orphanTimeoutMs ?? DUPLEX_ORPHAN_TIMEOUT_MS;
  let active: ActiveDuplex | null = null;
  let preparing: PrepareState | null = null;
  let releasing: { readonly callId: string | undefined; readonly promise: Promise<ReleaseResult> } | null = null;
  const pendingReleases = new Map<string, Promise<ReleaseResult>>();

  const log = (level: "info" | "error", fields: Record<string, string>): void => {
    options.log?.(level, "voice-duplex", fields);
  };

  const hook = (kind: DuplexHookKind, command: readonly string[], leaseId: string, signal?: AbortSignal): Promise<DuplexHookResult> =>
    runHook({
      kind,
      command,
      dataDir: options.dataDir,
      env: options.env,
      leaseId,
      ...(options.hookTimeoutMs?.[kind] === undefined ? {} : { timeoutMs: options.hookTimeoutMs[kind] }),
      ...(signal === undefined ? {} : { signal }),
    });

  const fail = (reason: DuplexReason, message: string): DuplexPrepareResult => ({ ok: false, reason, message });

  async function recordReleaseFailure(lease: DuplexLease, message?: string): Promise<ReleaseResult> {
    const notice = message ?? DUPLEX_MESSAGES.releaseFailed;
    const alreadyNotified = lease.notified === true;
    await writeDuplexLease(options.dataDir, { ...lease, notice, notified: true }).catch(() => undefined);
    if (!alreadyNotified) options.notify?.(DUPLEX_NOTICE_RELEASE_FAILED);
    return { ok: false, message: notice };
  }

  async function stopOrphan(lease: DuplexLease): Promise<boolean> {
    const target = lease.workerPid;
    const expected = lease.workerStart;
    if (target === undefined || expected === undefined) return true;
    if (!aliveOf(target)) return true;
    const current = await startTimeOf(target);
    if (current === null || current !== expected) return true;
    try {
      killOf(target, "SIGKILL");
    } catch {
      if (!aliveOf(target)) return true;
    }
    const deadline = Date.now() + orphanTimeoutMs;
    while (Date.now() < deadline) {
      if (!aliveOf(target)) return true;
      const now = await startTimeOf(target);
      if (now === null || now !== expected) return true;
      await sleep(ORPHAN_POLL_MS);
    }
    return !aliveOf(target);
  }

  async function releaseLease(lease: DuplexLease, hooks: VoiceDuplexSettings, message?: string): Promise<ReleaseResult> {
    if (!(await stopOrphan(lease))) {
      log("error", { outcome: "release_failed", reason: "orphan" });
      return recordReleaseFailure(lease, message);
    }
    const command = lease.release !== undefined ? lease.release : hooks.release;
    if (command === null) {
      log("error", { outcome: "release_failed", reason: "not_configured" });
      return recordReleaseFailure(lease, message);
    }
    const result = await hook("release", command, lease.callId);
    if (result.outcome === "ready") {
      await removeDuplexLease(options.dataDir).catch(() => undefined);
      log("info", { outcome: "released", ms: String(result.ms) });
      return { ok: true, message: null };
    }
    log("error", { outcome: "release_failed", code: result.exitCode === null ? "none" : String(result.exitCode), ms: String(result.ms) });
    return recordReleaseFailure(lease, message);
  }

  function releaseOnce(lease: DuplexLease, hooks: VoiceDuplexSettings, message?: string): Promise<ReleaseResult> {
    const existing = pendingReleases.get(lease.callId);
    if (existing !== undefined) return existing;
    const promise = releaseLease(lease, hooks, message).finally(() => {
      if (pendingReleases.get(lease.callId) === promise) pendingReleases.delete(lease.callId);
    });
    pendingReleases.set(lease.callId, promise);
    return promise;
  }

  async function stopEngine(engine: DuplexSpeechEngine | null): Promise<boolean> {
    if (engine === null) return true;
    try {
      await engine.stop();
      return true;
    } catch {
      return false;
    }
  }

  async function status(): Promise<DuplexStatus> {
    if (active !== null) return { available: false, reason: "busy", message: DUPLEX_MESSAGES.alreadyRunning };
    if (preparing !== null) return { available: false, reason: "starting", message: DUPLEX_MESSAGES.starting };
    const lease = await readDuplexLease(options.dataDir);
    if (lease !== null) {
      return { available: false, reason: "release_failed", message: lease.notice ?? DUPLEX_MESSAGES.releaseFailed };
    }
    const hooks = options.hooks();
    if (!duplexHooksComplete(hooks)) {
      return { available: false, reason: "not_configured", message: DUPLEX_MESSAGES.notConfigured };
    }
    if (!(await options.installed())) {
      return { available: false, reason: "not_installed", message: DUPLEX_MESSAGES.notInstalled };
    }
    return { available: true, reason: null, message: null };
  }

  async function retryPendingRelease(hooks: VoiceDuplexSettings, onProgress?: (progress: DuplexProgress) => void): Promise<DuplexPrepareResult | null> {
    const lease = await readDuplexLease(options.dataDir);
    if (lease === null) return null;
    onProgress?.({ phase: "acquiring" });
    const released = await releaseOnce(lease, hooks);
    if (!released.ok) return fail("release_failed", released.message ?? DUPLEX_MESSAGES.releaseFailed);
    return null;
  }

  async function prepare(
    callId: string,
    deviceId: string,
    card: string,
    signal: AbortSignal,
    onProgress?: (progress: DuplexProgress) => void,
  ): Promise<DuplexPrepareResult> {
    if (active !== null) return fail("busy", DUPLEX_MESSAGES.alreadyRunning);
    if (preparing !== null) return fail("busy", DUPLEX_MESSAGES.starting);
    const hooks = options.hooks();
    if (!duplexHooksComplete(hooks)) {
      log("info", { outcome: "unavailable", reason: "not_configured" });
      return fail("not_configured", DUPLEX_MESSAGES.notConfigured);
    }
    const prepareAbort = new AbortController();
    let resolveDone: () => void = () => undefined;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    const state: PrepareState = { callId, abort: prepareAbort, done, resolveDone, releaseResult: null };
    preparing = state;
    let prepareTimedOut = false;
    const deadline = setTimeout(() => {
      prepareTimedOut = true;
      prepareAbort.abort();
    }, options.prepareTimeoutMs ?? DUPLEX_PREPARE_TIMEOUT_MS);
    deadline.unref();
    const onCallAbort = (): void => {
      prepareAbort.abort();
    };
    signal.addEventListener("abort", onCallAbort, { once: true });
    if (signal.aborted) prepareAbort.abort();
    const effective = prepareAbort.signal;
    const aborted = (): boolean => prepareAbort.signal.aborted;
    const cancelled = (): DuplexPrepareResult => ({ ok: false, reason: null, message: "", cancelled: true });
    const timedOut = (): boolean => prepareTimedOut;
    const stopped = (): DuplexPrepareResult =>
      timedOut() ? fail("start_failed", DUPLEX_MESSAGES.startFailed) : cancelled();
    try {
      const pending = await retryPendingRelease(hooks, onProgress);
      if (pending !== null) {
        const prior = await readDuplexLease(options.dataDir);
        if (aborted() && prior !== null) state.releaseResult = await releaseOnce(prior, hooks);
        return pending;
      }
      if (aborted()) return stopped();
      onProgress?.({ phase: "checking" });
      if (!(await options.installed())) {
        log("info", { outcome: "unavailable", reason: "not_installed" });
        return fail("not_installed", DUPLEX_MESSAGES.notInstalled);
      }
      if (aborted()) return stopped();
      onProgress?.({ phase: "acquiring" });
      const health = await hook("health", hooks.health as readonly string[], callId, effective);
      if (aborted()) return stopped();
      if (health.outcome === "busy") {
        log("info", { outcome: "busy", step: "health" });
        return fail("busy", DUPLEX_MESSAGES.busy);
      }
      if (health.outcome !== "ready") {
        log("error", { outcome: "health_failed", code: health.exitCode === null ? "none" : String(health.exitCode) });
        return fail("health_failed", DUPLEX_MESSAGES.healthFailed);
      }
      let recordedLease: DuplexLease = {
        callId,
        deviceId,
        pid: pid(),
        startedAt: clock().toISOString(),
        release: hooks.release,
      };
      try {
        await writeDuplexLease(options.dataDir, recordedLease);
      } catch {
        return fail("start_failed", DUPLEX_MESSAGES.startFailed);
      }
      const acquired = await hook("acquire", hooks.acquire as readonly string[], callId, effective);
      if (aborted()) {
        state.releaseResult = await releaseOnce(recordedLease, hooks);
        return stopped();
      }
      if (acquired.outcome === "busy") {
        await removeDuplexLease(options.dataDir).catch(() => undefined);
        log("info", { outcome: "busy", step: "acquire" });
        return fail("busy", DUPLEX_MESSAGES.busy);
      }
      if (acquired.outcome !== "ready") {
        log("error", { outcome: "acquire_failed", code: acquired.exitCode === null ? "none" : String(acquired.exitCode) });
        state.releaseResult = await releaseOnce(recordedLease, hooks);
        return fail("start_failed", DUPLEX_MESSAGES.startFailed);
      }
      onProgress?.({ phase: "loading" });
      const startTimeoutMs = options.startTimeoutMs ?? DUPLEX_START_TIMEOUT_MS;
      let timer: NodeJS.Timeout | undefined;
      let engine: DuplexSpeechEngine | null = null;
      const recordWorker = async (workerPid: number): Promise<void> => {
        if (recordedLease.workerPid === workerPid) return;
        const workerStart = await startTimeOf(workerPid);
        if (workerStart === null) return;
        recordedLease = { ...recordedLease, workerPid, workerStart };
        await writeDuplexLease(options.dataDir, recordedLease);
      };
      try {
        const started = await Promise.race([
          options.startEngine(card, effective, recordWorker).then((value) => {
            engine = value;
            return value;
          }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              prepareAbort.abort();
              reject(new Error("the duplex speech model took too long to start"));
            }, startTimeoutMs);
            timer.unref();
          }),
        ]);
        if (timer !== undefined) clearTimeout(timer);
        if (aborted()) {
          const stoppedOk = await stopEngine(started);
          state.releaseResult = stoppedOk ? await releaseOnce(recordedLease, hooks) : await recordReleaseFailure(recordedLease);
          return stopped();
        }
        engine = started;
      } catch (error) {
        if (timer !== undefined) clearTimeout(timer);
        log("error", { outcome: "start_failed" });
        if (isStopFailure(error)) {
          state.releaseResult = await recordReleaseFailure(recordedLease);
          return signal.aborted && !timedOut() ? cancelled() : fail("start_failed", DUPLEX_MESSAGES.startFailed);
        }
        const stoppedOk = await stopEngine(engine);
        if (!stoppedOk) {
          state.releaseResult = await recordReleaseFailure(recordedLease);
          return signal.aborted && !timedOut() ? cancelled() : fail("start_failed", DUPLEX_MESSAGES.startFailed);
        }
        state.releaseResult = await releaseOnce(recordedLease, hooks);
        return signal.aborted && !timedOut() ? cancelled() : fail("start_failed", DUPLEX_MESSAGES.startFailed);
      }
      if (recordedLease.workerPid === undefined) {
        const workerPid = engine.pid?.() ?? null;
        if (workerPid !== null) {
          try {
            await recordWorker(workerPid);
          } catch {
            const stoppedOk = await stopEngine(engine);
            state.releaseResult = stoppedOk ? await releaseOnce(recordedLease, hooks) : await recordReleaseFailure(recordedLease);
            return fail("start_failed", DUPLEX_MESSAGES.startFailed);
          }
        }
      }
      active = { callId, deviceId, lease: recordedLease, engine };
      onProgress?.({ phase: "ready" });
      log("info", { outcome: "ready" });
      return { ok: true, leaseId: callId, engine: active.engine };
    } finally {
      clearTimeout(deadline);
      signal.removeEventListener("abort", onCallAbort);
      if (preparing === state) preparing = null;
      resolveDone();
    }
  }

  async function release(callId?: string): Promise<ReleaseResult> {
    if (releasing !== null) {
      const current = releasing;
      if (current.callId === undefined || current.callId === callId) return current.promise;
      const result = await current.promise;
      if (callId === undefined && !result.ok) return result;
      return release(callId);
    }
    const task = (async (): Promise<ReleaseResult> => {
      const hooks = options.hooks();
      const state = preparing;
      if (state !== null && (callId === undefined || state.callId === callId)) {
        state.abort.abort();
        await state.done;
        if (state.releaseResult !== null) return state.releaseResult;
      }
      if (active !== null && (callId === undefined || active.callId === callId)) {
        const current = active;
        active = null;
        const stoppedOk = await stopEngine(current.engine);
        if (!stoppedOk) {
          log("error", { outcome: "release_failed", reason: "stop" });
          return recordReleaseFailure(current.lease);
        }
        return releaseOnce(current.lease, hooks);
      }
      const lease = await readDuplexLease(options.dataDir);
      if (lease === null) return { ok: true, message: null };
      if (callId !== undefined && lease.callId.length > 0 && lease.callId !== callId) return { ok: true, message: null };
      return releaseOnce(lease, hooks);
    })();
    const promise = task.finally(() => {
      releasing = null;
    });
    releasing = { callId, promise };
    return promise;
  }

  async function recover(): Promise<void> {
    const lease = await readDuplexLease(options.dataDir);
    if (lease === null) return;
    const hooks = options.hooks();
    const result = await releaseOnce(lease, hooks);
    log(result.ok ? "info" : "error", { outcome: result.ok ? "recovered" : "recover_failed" });
  }

  async function shutdown(): Promise<void> {
    await release();
  }

  return { status, prepare, release, recover, shutdown };
}
