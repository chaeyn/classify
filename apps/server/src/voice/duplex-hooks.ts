import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { array, parse, string, type VoiceDuplexSettings } from "@chaeyn/classify-protocol";
import { text } from "../db/rows.js";

export type DuplexHookKind = "acquire" | "health" | "release";

const DUPLEX_HOOK_EXIT_READY = 0;
const DUPLEX_HOOK_EXIT_BUSY = 10;
const DUPLEX_HOOK_OUTPUT_LIMIT = 65_536;
const DUPLEX_HOOK_STOP_GRACE_MS = 500;
const DUPLEX_HOOK_TIMEOUT_MS: Readonly<Record<DuplexHookKind, number>> = {
  health: 5_000,
  acquire: 180_000,
  release: 60_000,
};
const DUPLEX_HOOK_KEYS: Readonly<Record<DuplexHookKind, string>> = {
  acquire: "voice.duplex.acquire",
  health: "voice.duplex.health",
  release: "voice.duplex.release",
};

type DuplexHookOutcome = "ready" | "busy" | "failed";

export interface DuplexHookResult {
  readonly outcome: DuplexHookOutcome;
  readonly exitCode: number | null;
  readonly message: string | null;
  readonly ms: number;
}

export function readDuplexSettings(db: DatabaseSync): VoiceDuplexSettings {
  const values: Record<string, readonly string[] | null> = {};
  for (const kind of ["acquire", "health", "release"] as const) {
    const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(DUPLEX_HOOK_KEYS[kind]);
    if (row === undefined) {
      values[kind] = null;
      continue;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text(row, "value")) as unknown;
    } catch {
      raw = null;
    }
    const parsed = parse(voiceDuplexValue, raw);
    values[kind] = parsed.ok ? parsed.value : null;
  }
  return { acquire: values["acquire"] ?? null, health: values["health"] ?? null, release: values["release"] ?? null };
}

export function duplexHooksComplete(settings: VoiceDuplexSettings): boolean {
  return settings.acquire !== null && settings.health !== null && settings.release !== null;
}

export function writeDuplexSettings(db: DatabaseSync, patch: Partial<VoiceDuplexSettings>): boolean {
  const current = readDuplexSettings(db);
  let changed = false;
  for (const kind of ["acquire", "health", "release"] as const) {
    if (patch[kind] === undefined) continue;
    const next = patch[kind] ?? null;
    if (JSON.stringify(next) === JSON.stringify(current[kind])) continue;
    if (next === null) db.prepare("DELETE FROM settings WHERE key = ?").run(DUPLEX_HOOK_KEYS[kind]);
    else {
      db.prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      ).run(DUPLEX_HOOK_KEYS[kind], JSON.stringify(next));
    }
    changed = true;
  }
  return changed;
}

const voiceDuplexValue = array(string({ min: 1, max: 1024 }), { min: 1, max: 64 });

export interface RunDuplexHookOptions {
  readonly kind: DuplexHookKind;
  readonly command: readonly string[];
  readonly dataDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly leaseId: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export function runDuplexHook(options: RunDuplexHookOptions): Promise<DuplexHookResult> {
  const started = performance.now();
  const failed = (message: string, exitCode: number | null): DuplexHookResult => ({
    outcome: "failed",
    exitCode,
    message,
    ms: Math.round(performance.now() - started),
  });
  const [executable, ...args] = options.command;
  if (executable === undefined) return Promise.resolve(failed("the hook command is empty", null));
  const timeoutMs = options.timeoutMs ?? DUPLEX_HOOK_TIMEOUT_MS[options.kind];
  const scratch = join(options.dataDir, "voice", ".hooks");
  return mkdir(scratch, { recursive: true }).then(
    () =>
      new Promise<DuplexHookResult>((resolve) => {
        let settled = false;
        let timedOut = false;
        let stopping = false;
        const timerRef: { value: NodeJS.Timeout | undefined } = { value: undefined };
        const killRef: { value: NodeJS.Timeout | undefined } = { value: undefined };
        let stopTree = (): void => undefined;
        let stderrTail = "";
        const env: NodeJS.ProcessEnv = {
          PATH: options.env["PATH"] ?? process.env["PATH"] ?? "",
          HOME: options.env["HOME"] ?? "",
          LANG: options.env["LANG"] ?? "C.UTF-8",
          TMPDIR: options.env["TMPDIR"] ?? scratch,
          CLASSIFY_DUPLEX_LEASE_ID: options.leaseId,
          CLASSIFY_DUPLEX_DATA_DIR: options.dataDir,
        };
        let child;
        try {
          child = spawn(executable, args, {
            cwd: scratch,
            env,
            stdio: ["ignore", "pipe", "pipe"],
            shell: false,
            detached: process.platform !== "win32",
          });
        } catch (error) {
          resolve(failed(`the hook could not start: ${error instanceof Error ? error.message.slice(0, 200) : "spawn error"}`, null));
          return;
        }
        const finish = (exitCode: number | null, signal: NodeJS.Signals | null, error?: Error): void => {
          if (settled) return;
          settled = true;
          if (timerRef.value !== undefined) clearTimeout(timerRef.value);
          if (killRef.value !== undefined) clearTimeout(killRef.value);
          options.signal?.removeEventListener("abort", stopTree);
          if (options.signal?.aborted === true) {
            resolve(failed("the hook was cancelled", exitCode));
            return;
          }
          if (timedOut) {
            resolve(failed(`the hook took longer than ${String(Math.ceil(timeoutMs / 1000))} seconds`, exitCode));
            return;
          }
          if (error !== undefined) {
            resolve(failed(`the hook could not start: ${error.message.slice(0, 200)}`, exitCode));
            return;
          }
          if (signal !== null) {
            resolve(failed(`the hook was stopped by ${signal}`, exitCode));
            return;
          }
          const ms = Math.round(performance.now() - started);
          if (exitCode === DUPLEX_HOOK_EXIT_READY) {
            resolve({ outcome: "ready", exitCode, message: null, ms });
            return;
          }
          if (exitCode === DUPLEX_HOOK_EXIT_BUSY) {
            resolve({ outcome: "busy", exitCode, message: null, ms });
            return;
          }
          const last = stderrTail.trim().split("\n").at(-1)?.trim() ?? "";
          let printable = "";
          for (const char of last) {
            const code = char.charCodeAt(0);
            printable += code < 32 || code === 127 ? " " : char;
          }
          const clean = printable.slice(0, 200);
          const detail = clean.length > 0 ? `: ${clean}` : "";
          resolve({
            outcome: "failed",
            exitCode,
            message: exitCode === null ? "the hook stopped" : `the hook exited with code ${String(exitCode)}${detail}`,
            ms,
          });
        };
        const signalTree = (signal: NodeJS.Signals): void => {
          const group = child.pid;
          if (group !== undefined && process.platform !== "win32") {
            try {
              process.kill(-group, signal);
              return;
            } catch {} // oxlint-disable-line no-empty
          }
          try {
            child.kill(signal);
          } catch {} // oxlint-disable-line no-empty
        };
        stopTree = (): void => {
          if (stopping) return;
          stopping = true;
          signalTree("SIGTERM");
          killRef.value = setTimeout(() => {
            signalTree("SIGKILL");
          }, DUPLEX_HOOK_STOP_GRACE_MS);
          killRef.value.unref();
        };
        options.signal?.addEventListener("abort", stopTree, { once: true });
        timerRef.value = setTimeout(() => {
          timedOut = true;
          stopTree();
        }, timeoutMs);
        timerRef.value.unref();
        child.stdout.resume();
        child.stderr.setEncoding("utf8");
        child.stderr.on("data", (chunk: string) => {
          stderrTail = (stderrTail + chunk).slice(-DUPLEX_HOOK_OUTPUT_LIMIT);
        });
        child.on("error", (error) => {
          finish(null, null, error);
        });
        child.on("close", (code, signal) => {
          finish(code, signal);
        });
      }),
    () => failed("the hook scratch folder could not be created", null),
  );
}
