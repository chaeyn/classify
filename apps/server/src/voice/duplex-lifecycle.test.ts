import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { VoiceDuplexSettings } from "@chaeyn/classify-protocol";
import { duplexLeasePath, readDuplexLease, writeDuplexLease } from "./duplex-lease.js";
import type { DuplexHookResult, DuplexHookKind, RunDuplexHookOptions } from "./duplex-hooks.js";
import {
  DUPLEX_MESSAGES,
  createDuplexLifecycle,
  type DuplexLifecycle,
  type DuplexLifecycleOptions,
  type DuplexProgress,
  type DuplexSpeechEngine,
} from "./duplex-lifecycle.js";

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function folder(): string {
  const path = mkdtempSync(join(tmpdir(), "classify-duplex-lifecycle-"));
  folders.push(path);
  return path;
}

const HOOKS: VoiceDuplexSettings = { acquire: ["acquire"], health: ["health"], release: ["release"] };

interface World {
  readonly dir: string;
  readonly lifecycle: DuplexLifecycle;
  readonly calls: string[];
  readonly hookOptions: RunDuplexHookOptions[];
  readonly engineStops: number;
  setHook: (kind: DuplexHookKind, handler: (options: RunDuplexHookOptions) => Promise<DuplexHookResult>) => void;
  setHooks: (hooks: VoiceDuplexSettings) => void;
}

function ok(ms = 1): DuplexHookResult {
  return { outcome: "ready", exitCode: 0, message: null, ms };
}

function result(outcome: DuplexHookResult["outcome"], exitCode: number | null, message: string | null = null): DuplexHookResult {
  return { outcome, exitCode, message, ms: 1 };
}

function world(
  options: Omit<Partial<DuplexLifecycleOptions>, "hooks" | "installed"> & {
    hooks?: VoiceDuplexSettings;
    installed?: boolean;
    engineStop?: () => Promise<void>;
    enginePid?: number;
    dir?: string;
  } = {},
): World {
  const dir = options.dir ?? folder();
  let hooks = options.hooks ?? HOOKS;
  const calls: string[] = [];
  const hookOptions: RunDuplexHookOptions[] = [];
  const handlers = new Map<DuplexHookKind, (options: RunDuplexHookOptions) => Promise<DuplexHookResult>>();
  const state = { engineStops: 0 };
  const engine: DuplexSpeechEngine = {
    push: () => Promise.resolve([]),
    stop: () => {
      state.engineStops += 1;
      return options.engineStop === undefined ? Promise.resolve() : options.engineStop();
    },
    ...(options.enginePid === undefined ? {} : { pid: () => options.enginePid as number }),
  };
  const lifecycle = createDuplexLifecycle({
    dataDir: dir,
    env: {},
    hooks: () => hooks,
    installed: () => Promise.resolve(options.installed ?? true),
    startEngine:
      options.startEngine ??
      ((card) => {
        calls.push(`engine:${card}`);
        return Promise.resolve(engine);
      }),
    runHook: (hookOptions) => {
      const kind = hookOptions.kind;
      hookOptionsList.push(hookOptions);
      calls.push(kind);
      const handler = handlers.get(kind);
      if (handler !== undefined) return handler(hookOptions);
      return Promise.resolve(ok());
    },
    ...(options.notify === undefined ? {} : { notify: options.notify }),
    ...(options.startTimeoutMs === undefined ? {} : { startTimeoutMs: options.startTimeoutMs }),
    ...(options.prepareTimeoutMs === undefined ? {} : { prepareTimeoutMs: options.prepareTimeoutMs }),
    ...(options.hookTimeoutMs === undefined ? {} : { hookTimeoutMs: options.hookTimeoutMs }),
    ...(options.orphanTimeoutMs === undefined ? {} : { orphanTimeoutMs: options.orphanTimeoutMs }),
    ...(options.orphanStartTime === undefined ? {} : { orphanStartTime: options.orphanStartTime }),
    ...(options.orphanAlive === undefined ? {} : { orphanAlive: options.orphanAlive }),
    ...(options.orphanKill === undefined ? {} : { orphanKill: options.orphanKill }),
    ...(options.sleep === undefined ? {} : { sleep: options.sleep }),
  });
  const hookOptionsList = hookOptions;
  return {
    dir,
    lifecycle,
    calls,
    hookOptions: hookOptionsList,
    get engineStops() {
      return state.engineStops;
    },
    setHook(kind, handler) {
      handlers.set(kind, handler);
    },
    setHooks(next) {
      hooks = next;
    },
  };
}

describe("duplex lifecycle status", () => {
  it("reports not configured, not installed, release pending, and available in order", async () => {
    const w = world({ hooks: { acquire: null, health: ["health"], release: ["release"] } });
    await expect(w.lifecycle.status()).resolves.toEqual({
      available: false,
      reason: "not_configured",
      message: "Duplex call mode is not configured.",
    });
    w.setHooks(HOOKS);
    const missing = world({ installed: false });
    await expect(missing.lifecycle.status()).resolves.toMatchObject({ available: false, reason: "not_installed" });
    const available = world();
    await expect(available.lifecycle.status()).resolves.toEqual({ available: true, reason: null, message: null });
    const pending = world();
    await writeDuplexLease(pending.dir, { callId: "call-old", deviceId: "dev-1", pid: 1, startedAt: "2026-01-02T03:04:05.000Z", notice: "Release failed." });
    await expect(pending.lifecycle.status()).resolves.toEqual({ available: false, reason: "release_failed", message: "Release failed." });
  });
});

describe("duplex lifecycle prepare and release", () => {
  it("writes the lease before acquire, reports progress, and releases once", async () => {
    const w = world();
    let leaseDuringAcquire: unknown = null;
    w.setHook("acquire", (hook) => {
      leaseDuringAcquire = readFileSync(join(w.dir, "voice", "duplex-lease.json"), "utf8");
      expect(hook.command).toEqual(["acquire"]);
      expect(hook.leaseId).toBe("call-1");
      return Promise.resolve(ok());
    });
    const progress: DuplexProgress[] = [];
    const signal = new AbortController().signal;
    const prepared = await w.lifecycle.prepare("call-1", "dev-1", "the card", signal, (entry) => progress.push(entry));
    expect(prepared.ok).toBe(true);
    expect(typeof leaseDuringAcquire).toBe("string");
    expect(JSON.parse(String(leaseDuringAcquire))).toMatchObject({ callId: "call-1", deviceId: "dev-1" });
    expect(progress.map((entry) => entry.phase)).toEqual(["checking", "acquiring", "loading", "ready"]);
    expect(w.calls).toEqual(["health", "acquire", "engine:the card"]);
    expect(w.hookOptions.map((entry) => entry.kind)).toEqual(["health", "acquire"]);
    await expect(w.lifecycle.status()).resolves.toMatchObject({ available: false, reason: "busy" });
    const busy = await w.lifecycle.prepare("call-2", "dev-2", "card", signal);
    expect(busy).toMatchObject({ ok: false, reason: "busy" });
    const released = await w.lifecycle.release("call-1");
    expect(released).toEqual({ ok: true, message: null });
    expect(w.calls).toContain("release");
    expect(w.engineStops).toBe(1);
    await expect(readDuplexLease(w.dir)).resolves.toBeNull();
    const again = await w.lifecycle.release("call-1");
    expect(again).toEqual({ ok: true, message: null });
    expect(w.calls.filter((entry) => entry === "release")).toHaveLength(1);
  });

  it("does not write the lease or run acquire when health reports busy", async () => {
    const w = world();
    w.setHook("health", () => Promise.resolve(result("busy", 10)));
    const prepared = await w.lifecycle.prepare("call-1", "dev-1", "card", new AbortController().signal);
    expect(prepared).toEqual({ ok: false, reason: "busy", message: "Another local model is busy." });
    expect(w.calls).toEqual(["health"]);
    await expect(readDuplexLease(w.dir)).resolves.toBeNull();
  });

  it("drops the lease without release when acquire reports busy", async () => {
    const w = world();
    w.setHook("acquire", () => Promise.resolve(result("busy", 10)));
    const prepared = await w.lifecycle.prepare("call-1", "dev-1", "card", new AbortController().signal);
    expect(prepared).toMatchObject({ ok: false, reason: "busy" });
    expect(w.calls).toEqual(["health", "acquire"]);
    await expect(readDuplexLease(w.dir)).resolves.toBeNull();
  });

  it("runs release to clean up when acquire fails", async () => {
    const w = world();
    w.setHook("acquire", () => Promise.resolve(result("failed", 1, "boom")));
    const prepared = await w.lifecycle.prepare("call-1", "dev-1", "card", new AbortController().signal);
    expect(prepared).toMatchObject({ ok: false, reason: "start_failed" });
    expect(w.calls).toEqual(["health", "acquire", "release"]);
    await expect(readDuplexLease(w.dir)).resolves.toBeNull();
  });

  it("runs release when the speech model fails or times out to start", async () => {
    const failed = world({
      startEngine: () => Promise.reject(new Error("load failed")),
    });
    await expect(failed.lifecycle.prepare("call-1", "dev-1", "card", new AbortController().signal)).resolves.toMatchObject({
      ok: false,
      reason: "start_failed",
    });
    expect(failed.calls).toContain("release");
    await expect(readDuplexLease(failed.dir)).resolves.toBeNull();
    const slow = world({
      startTimeoutMs: 20,
      startEngine: (_card, signal) =>
        new Promise<DuplexSpeechEngine>((_resolve, reject) => {
          signal.addEventListener(
            "abort",
            () => {
              reject(new Error("cancelled"));
            },
            { once: true },
          );
        }),
    });
    await expect(slow.lifecycle.prepare("call-1", "dev-1", "card", new AbortController().signal)).resolves.toMatchObject({
      ok: false,
      reason: "start_failed",
    });
    expect(slow.calls).toContain("release");
    await expect(readDuplexLease(slow.dir)).resolves.toBeNull();
  });

  it("cancels acquire and releases the lease when the call closes during prepare", async () => {
    const w = world();
    let aborted = false;
    w.setHook("acquire", (hook) =>
      new Promise<DuplexHookResult>((resolve) => {
        hook.signal?.addEventListener(
          "abort",
          () => {
            aborted = true;
            resolve(result("failed", null, "cancelled"));
          },
          { once: true },
        );
      }),
    );
    const controller = new AbortController();
    const pending = w.lifecycle.prepare("call-1", "dev-1", "card", controller.signal);
    await expect.poll(() => w.calls.includes("acquire")).toBe(true);
    await expect(readDuplexLease(w.dir)).resolves.toMatchObject({ callId: "call-1" });
    controller.abort();
    const prepared = await pending;
    expect(prepared).toEqual({ ok: false, reason: null, message: "", cancelled: true });
    expect(aborted).toBe(true);
    expect(w.calls).toContain("release");
    await expect(readDuplexLease(w.dir)).resolves.toBeNull();
  });

  it("stops the whole prepare phase at its total time limit", async () => {
    const w = world({ prepareTimeoutMs: 40 });
    w.setHook(
      "acquire",
      (hook) =>
        new Promise<DuplexHookResult>((resolve) => {
          hook.signal?.addEventListener(
            "abort",
            () => {
              resolve(result("failed", null, "cancelled"));
            },
            { once: true },
          );
        }),
    );
    const prepared = await w.lifecycle.prepare("call-1", "dev-1", "card", new AbortController().signal);
    expect(prepared).toMatchObject({ ok: false, reason: "start_failed" });
    expect(w.calls).toContain("release");
    await expect(readDuplexLease(w.dir)).resolves.toBeNull();
  });

  it("keeps the lease and disables the mode when release fails, then retries on the next prepare", async () => {
    const w = world();
    let failRelease = true;
    w.setHook("release", () => Promise.resolve(failRelease ? result("failed", 1, "restore failed") : ok()));
    const first = await w.lifecycle.prepare("call-1", "dev-1", "card", new AbortController().signal);
    expect(first.ok).toBe(true);
    const released = await w.lifecycle.release("call-1");
    expect(released).toEqual({ ok: false, message: "The previous duplex call could not be released. Duplex call mode is disabled until release succeeds." });
    const lease = await readDuplexLease(w.dir);
    expect(lease).toMatchObject({ callId: "call-1" });
    await expect(w.lifecycle.status()).resolves.toMatchObject({ available: false, reason: "release_failed", message: released.message });
    failRelease = false;
    w.calls.length = 0;
    const retried = await w.lifecycle.prepare("call-2", "dev-1", "card", new AbortController().signal);
    expect(retried.ok).toBe(true);
    expect(w.calls.slice(0, 2)).toEqual(["release", "health"]);
    await w.lifecycle.release("call-2");
  });

  it("recovers a persisted lease on startup and keeps it when release fails", async () => {
    const w = world();
    await writeDuplexLease(w.dir, { callId: "call-old", deviceId: "dev-1", pid: 1, startedAt: "2026-01-02T03:04:05.000Z" });
    await w.lifecycle.recover();
    expect(w.calls).toContain("release");
    await expect(readDuplexLease(w.dir)).resolves.toBeNull();
    const failed = world();
    failed.setHook("release", () => Promise.resolve(result("failed", 1)));
    await writeDuplexLease(failed.dir, { callId: "call-old", deviceId: "dev-1", pid: 1, startedAt: "2026-01-02T03:04:05.000Z" });
    await failed.lifecycle.recover();
    const kept = await readDuplexLease(failed.dir);
    expect(kept?.callId).toBe("call-old");
    expect(typeof kept?.notice).toBe("string");
  });

  it("releases the active lease on shutdown", async () => {
    const w = world();
    await w.lifecycle.prepare("call-1", "dev-1", "card", new AbortController().signal);
    await w.lifecycle.shutdown();
    expect(w.calls).toContain("release");
    await expect(readDuplexLease(w.dir)).resolves.toBeNull();
  });
});

describe("duplex lifecycle review regressions", () => {
  it("waits for the engine process to close before running the release hook", async () => {
    let finishStop: () => void = () => undefined;
    const stopGate = new Promise<void>((resolve) => {
      finishStop = resolve;
    });
    const w = world({ engineStop: () => stopGate });
    await w.lifecycle.prepare("call-1", "dev-1", "card", new AbortController().signal);
    let settled = false;
    const releasing = w.lifecycle.release("call-1").then((value) => {
      settled = true;
      return value;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(w.calls).not.toContain("release");
    expect(settled).toBe(false);
    finishStop();
    await expect(releasing).resolves.toEqual({ ok: true, message: null });
    expect(w.calls).toContain("release");
  });

  it("keeps the lease and skips the release hook when the engine process does not stop, notifying once per lease", async () => {
    const notified: string[] = [];
    const w = world({
      engineStop: () => Promise.reject(new Error("did not stop")),
      notify: (code) => notified.push(code),
      orphanAlive: () => false,
    });
    await w.lifecycle.prepare("call-1", "dev-1", "card", new AbortController().signal);
    const released = await w.lifecycle.release("call-1");
    expect(released).toEqual({ ok: false, message: DUPLEX_MESSAGES.releaseFailed });
    expect(w.calls).not.toContain("release");
    const lease = await readDuplexLease(w.dir);
    expect(lease).toMatchObject({ notice: DUPLEX_MESSAGES.releaseFailed, notified: true });
    expect(notified).toEqual(["duplex_release_failed"]);
    w.setHook("release", () => Promise.resolve(result("failed", 1)));
    await expect(w.lifecycle.release()).resolves.toMatchObject({ ok: false });
    expect(notified).toEqual(["duplex_release_failed"]);
    await expect(w.lifecycle.status()).resolves.toMatchObject({ available: false, reason: "release_failed" });
  });

  it("uses the release argument array stored with the lease after settings change or clearing", async () => {
    const prepared = world({ engineStop: () => Promise.resolve() });
    await prepared.lifecycle.prepare("call-1", "dev-1", "card", new AbortController().signal);
    const lease = await readDuplexLease(prepared.dir);
    expect(lease?.release).toEqual(["release"]);
    expect(statSync(duplexLeasePath(prepared.dir)).mode & 0o777).toBe(0o600);
    prepared.setHooks({ acquire: ["acquire"], health: ["health"], release: ["release-new"] });
    await expect(prepared.lifecycle.release("call-1")).resolves.toEqual({ ok: true, message: null });
    const releasedHook = prepared.hookOptions.at(-1);
    expect(releasedHook?.kind).toBe("release");
    expect(releasedHook?.command).toEqual(["release"]);

    const recovered = world({ hooks: { acquire: null, health: null, release: null } });
    await writeDuplexLease(recovered.dir, {
      callId: "call-old",
      deviceId: "dev-1",
      pid: 1,
      startedAt: "2026-01-02T03:04:05.000Z",
      release: ["stored-release", "--arg"],
    });
    await recovered.lifecycle.recover();
    expect(recovered.hookOptions[0]?.command).toEqual(["stored-release", "--arg"]);
    await expect(readDuplexLease(recovered.dir)).resolves.toBeNull();
  });

  it("records the worker pid and start time in the lease and stops a matching orphan before release", async () => {
    const killed: number[] = [];
    let alive = true;
    const w = world({
      enginePid: 4242,
      orphanStartTime: (target) => Promise.resolve(target === 4242 ? "start-1" : null),
      orphanAlive: (target) => target === 4242 && alive,
      orphanKill: (target) => {
        killed.push(target);
        alive = false;
      },
      sleep: () => Promise.resolve(),
    });
    await w.lifecycle.prepare("call-1", "dev-1", "card", new AbortController().signal);
    const lease = await readDuplexLease(w.dir);
    expect(lease).toMatchObject({ workerPid: 4242, workerStart: "start-1", release: ["release"] });
    w.setHook("release", () => Promise.resolve(ok()));
    alive = true;
    await expect(w.lifecycle.recover()).resolves.toBeUndefined();
    expect(killed).toEqual([4242]);
    expect(w.calls.at(-1)).toBe("release");
    await expect(readDuplexLease(w.dir)).resolves.toBeNull();
  });

  it("does not kill an orphan whose pid was reused by a different process", async () => {
    const killed: number[] = [];
    const w = world({
      hooks: { acquire: null, health: null, release: ["release"] },
      orphanStartTime: () => Promise.resolve("different-start"),
      orphanAlive: () => true,
      orphanKill: (target) => killed.push(target),
    });
    await writeDuplexLease(w.dir, {
      callId: "call-old",
      deviceId: "dev-1",
      pid: 1,
      startedAt: "2026-01-02T03:04:05.000Z",
      release: ["release"],
      workerPid: 4242,
      workerStart: "start-1",
    });
    await w.lifecycle.recover();
    expect(killed).toEqual([]);
    expect(w.calls).toEqual(["release"]);
    await expect(readDuplexLease(w.dir)).resolves.toBeNull();
  });

  it("fails release and keeps the lease when an orphan cannot be stopped before the hook", async () => {
    const notified: string[] = [];
    const w = world({
      hooks: { acquire: null, health: null, release: ["release"] },
      orphanStartTime: () => Promise.resolve("start-1"),
      orphanAlive: () => true,
      orphanKill: () => undefined,
      orphanTimeoutMs: 10,
      sleep: () => Promise.resolve(),
      notify: (code) => notified.push(code),
    });
    await writeDuplexLease(w.dir, {
      callId: "call-old",
      deviceId: "dev-1",
      pid: 1,
      startedAt: "2026-01-02T03:04:05.000Z",
      release: ["release"],
      workerPid: 4242,
      workerStart: "start-1",
    });
    await w.lifecycle.recover();
    expect(w.calls).not.toContain("release");
    expect(notified).toEqual(["duplex_release_failed"]);
    const lease = await readDuplexLease(w.dir);
    expect(lease).toMatchObject({ callId: "call-old", notified: true });
  });

  it("aborts a running acquire and runs release once on release and shutdown", async () => {
    for (const trigger of ["release", "shutdown"] as const) {
      let acquireStarted = false;
      let acquireFinished = false;
      const w = world();
      w.setHook(
        "acquire",
        (hook) =>
          new Promise<DuplexHookResult>((resolve) => {
            acquireStarted = true;
            hook.signal?.addEventListener(
              "abort",
              () => {
                setTimeout(() => {
                  acquireFinished = true;
                  resolve(result("failed", null, "cancelled"));
                }, 15);
              },
              { once: true },
            );
          }),
      );
      w.setHook("release", () => {
        expect(acquireFinished).toBe(true);
        return Promise.resolve(ok());
      });
      const preparing = w.lifecycle.prepare("call-1", "dev-1", "card", new AbortController().signal);
      await expect.poll(() => acquireStarted).toBe(true);
      const releasing = trigger === "release" ? w.lifecycle.release("call-1") : w.lifecycle.shutdown();
      await expect(releasing).resolves.toEqual(trigger === "release" ? { ok: true, message: null } : undefined);
      expect(acquireFinished).toBe(true);
      expect(w.calls.filter((entry) => entry === "release")).toHaveLength(1);
      await expect(preparing).resolves.toMatchObject({ ok: false, cancelled: true });
      await expect(readDuplexLease(w.dir)).resolves.toBeNull();
    }
  });

  it("waits for a slow speech process stop before the release hook on release and shutdown", async () => {
    for (const trigger of ["release", "shutdown"] as const) {
      let loading = false;
      let stopStarted = false;
      let stopFinished = false;
      let releaseSawStop = false;
      let finishStop: () => void = () => undefined;
      const stopGate = new Promise<void>((resolve) => {
        finishStop = resolve;
      });
      const w = world({
        startEngine: (_card, signal, onSpawn) =>
          Promise.resolve().then(async () => {
            await onSpawn?.(4242);
            loading = true;
            await new Promise<void>((resolve) => {
              if (signal.aborted) resolve();
              else {
                signal.addEventListener(
                  "abort",
                  () => {
                    resolve();
                  },
                  { once: true },
                );
              }
            });
            return {
              push: () => Promise.resolve([]),
              stop: () => {
                stopStarted = true;
                return stopGate.then(() => {
                  stopFinished = true;
                });
              },
              pid: () => 4242,
            } satisfies DuplexSpeechEngine;
          }),
        orphanStartTime: () => Promise.resolve("start-1"),
        orphanAlive: () => false,
      });
      w.setHook("release", () => {
        releaseSawStop = stopFinished;
        return Promise.resolve(ok());
      });
      const preparing = w.lifecycle.prepare("call-1", "dev-1", "card", new AbortController().signal);
      await expect.poll(() => loading).toBe(true);
      let settled = false;
      const releasing = (trigger === "release" ? w.lifecycle.release("call-1") : w.lifecycle.shutdown()).then((value) => {
        settled = true;
        return value;
      });
      await expect.poll(() => stopStarted).toBe(true);
      expect(w.calls).not.toContain("release");
      expect(settled).toBe(false);
      finishStop();
      await expect(releasing).resolves.toEqual(trigger === "release" ? { ok: true, message: null } : undefined);
      expect(releaseSawStop).toBe(true);
      expect(w.calls.filter((entry) => entry === "release")).toHaveLength(1);
      await expect(preparing).resolves.toMatchObject({ ok: false, cancelled: true });
      await expect(readDuplexLease(w.dir)).resolves.toBeNull();
    }
  });

  it("records the worker pid and start time before the model is ready so restart recovery can stop it", async () => {
    const shared = folder();
    let loading = false;
    const first = world({
      dir: shared,
      startEngine: async (_card, signal, onSpawn) => {
        await onSpawn?.(4242);
        loading = true;
        return await new Promise<DuplexSpeechEngine>((_resolve, reject) => {
          signal.addEventListener(
            "abort",
            () => {
              reject(new Error("cancelled"));
            },
            { once: true },
          );
        });
      },
      orphanStartTime: (target) => Promise.resolve(target === 4242 ? "start-loading" : null),
      orphanAlive: () => false,
    });
    const controller = new AbortController();
    const preparing = first.lifecycle.prepare("call-1", "dev-1", "card", controller.signal);
    await expect.poll(() => loading).toBe(true);
    await expect.poll(async () => (await readDuplexLease(shared))?.workerPid).toBe(4242);
    const recorded = await readDuplexLease(shared);
    expect(recorded).toMatchObject({ workerPid: 4242, workerStart: "start-loading", release: ["release"] });

    let alive = true;
    const recoverer = world({
      dir: shared,
      hooks: { acquire: null, health: null, release: null },
      orphanStartTime: (target) => Promise.resolve(target === 4242 ? "start-loading" : null),
      orphanAlive: (target) => target === 4242 && alive,
      orphanKill: () => {
        alive = false;
      },
      sleep: () => Promise.resolve(),
    });
    await recoverer.lifecycle.recover();
    expect(alive).toBe(false);
    expect(recoverer.hookOptions.at(-1)?.command).toEqual(["release"]);
    await expect(readDuplexLease(shared)).resolves.toBeNull();
    controller.abort();
    await expect(preparing).resolves.toMatchObject({ ok: false, cancelled: true });
  });

  it("keeps the lease and skips release when a failed start reports that its process did not stop", async () => {
    const notified: string[] = [];
    const w = world({
      startEngine: () => Promise.reject(Object.assign(new Error("did not stop"), { stopFailed: true })),
      notify: (code) => notified.push(code),
      orphanAlive: () => false,
    });
    const prepared = await w.lifecycle.prepare("call-1", "dev-1", "card", new AbortController().signal);
    expect(prepared).toMatchObject({ ok: false, reason: "start_failed" });
    expect(w.calls).not.toContain("release");
    expect(notified).toEqual(["duplex_release_failed"]);
    await expect(readDuplexLease(w.dir)).resolves.toMatchObject({
      callId: "call-1",
      notified: true,
      notice: DUPLEX_MESSAGES.releaseFailed,
    });
  });

  it.each([["a named release", "call-1"], ["shutdown", null]] as const)("releases the running call with %s while another call is being released", async (_name, target) => {
    const w = world();
    const prepared = await w.lifecycle.prepare("call-1", "dev-1", "card", new AbortController().signal);
    expect(prepared.ok).toBe(true);
    const other = w.lifecycle.release("call-2");
    await (target === null ? w.lifecycle.shutdown() : w.lifecycle.release(target));
    await expect(other).resolves.toEqual({ ok: true, message: null });
    expect(w.calls.filter((call) => call === "release")).toHaveLength(1);
    expect(w.engineStops).toBe(1);
    await expect(readDuplexLease(w.dir)).resolves.toBeNull();
  });
});
