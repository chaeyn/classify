import { createHash } from "node:crypto";
import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { VoiceBuiltinState } from "@chaeyn/maru-protocol";
import type { AccountLog } from "../accounts/accounts.js";
import type { FetchLike } from "../providers/types.js";
import { NANO_DIR, RUNTIME_DIR, type Pinned } from "./pinned.js";
import { run } from "./program.js";

const UNPACK_TIMEOUT_MS = 600_000;
const RETIRED = ["sherpa-onnx", "supertonic"] as const;

interface InstallerOptions {
  readonly dataDir: string;
  readonly files: readonly Pinned[] | null;
  readonly fetch?: FetchLike;
  readonly env?: NodeJS.ProcessEnv;
  readonly log?: AccountLog;
  readonly prepare?: () => Promise<void>;
}

export interface Installer {
  state(): Promise<VoiceBuiltinState>;
  installed(folders?: readonly string[]): Promise<boolean>;
  start(): Promise<void>;
}

type Running = { readonly phase: "idle" } | { readonly phase: "installing"; done: number; total: number } | { readonly phase: "failed"; readonly error: string };

export function voiceDir(dataDir: string): string {
  return join(dataDir, "voice");
}

export function createInstaller(options: InstallerOptions): Installer {
  const root = voiceDir(options.dataDir);
  const record = join(root, "builtin.json");
  const fetchFn = options.fetch ?? globalThis.fetch;
  let running: Running = { phase: "idle" };
  let current: Promise<void> | null = null;

  const doneDigests = async (): Promise<Set<string>> => {
    try {
      const parsed = JSON.parse(await readFile(record, "utf8")) as { done?: unknown };
      return new Set(Array.isArray(parsed.done) ? parsed.done.filter((item): item is string => typeof item === "string") : []);
    } catch {
      return new Set();
    }
  };

  const markDone = async (done: Set<string>): Promise<void> => {
    const next = `${record}.next`;
    await writeFile(next, JSON.stringify({ done: [...done] }));
    await rename(next, record);
  };

  const installed = async (folders?: readonly string[]): Promise<boolean> => {
    if (options.files === null) return false;
    const done = await doneDigests();
    const needed = folders === undefined ? options.files : options.files.filter((file) => folders.includes(file.to.split("/")[0] ?? ""));
    return needed.every((file) => done.has(file.digest.hex));
  };

  const fetchOne = async (file: Pinned, partial: string, progress: Extract<Running, { phase: "installing" }>): Promise<void> => {
    const response = await fetchFn(file.url);
    if (!response.ok || response.body === null) throw new Error(`${file.name}: the download answered ${String(response.status)}`);
    const hash = createHash(file.digest.algorithm);
    const handle = await open(partial, "w");
    let bytes = 0;
    try {
      for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
        bytes += chunk.byteLength;
        if (bytes > file.bytes) throw new Error(`${file.name}: the download is larger than expected`);
        hash.update(chunk);
        await handle.write(chunk);
        progress.done += chunk.byteLength;
      }
    } finally {
      await handle.close();
    }
    if (bytes !== file.bytes) throw new Error(`${file.name}: the download ended early`);
    if (hash.digest("hex") !== file.digest.hex) throw new Error(`${file.name}: checksum mismatch`);
  };

  const place = async (file: Pinned, partial: string, scratch: string): Promise<void> => {
    const target = join(root, file.to);
    await mkdir(dirname(target), { recursive: true });
    await rm(target, { recursive: true, force: true });
    if (file.unpack === undefined) {
      await rename(partial, target);
      return;
    }
    const unpacked = join(scratch, `${file.name.replaceAll(/[^A-Za-z0-9.-]/g, "-")}.d`);
    await mkdir(unpacked);
    await run("tar", "tar", ["-xf", partial, "-C", unpacked, `--strip-components=${String(file.unpack.strip)}`, ...(file.unpack.members ?? [])], {
      env: options.env ?? process.env,
      timeoutMs: UNPACK_TIMEOUT_MS,
      signal: new AbortController().signal,
    });
    await rename(unpacked, target);
    await rm(partial, { force: true });
  };

  const install = async (files: readonly Pinned[], progress: Extract<Running, { phase: "installing" }>): Promise<void> => {
    const done = await doneDigests();
    const todo = files.filter((file) => !done.has(file.digest.hex));
    progress.total = todo.reduce((sum, file) => sum + file.bytes, 0);
    const scratch = join(root, ".partial");
    await rm(scratch, { recursive: true, force: true });
    await mkdir(scratch, { recursive: true });
    await Promise.all(RETIRED.map((folder) => rm(join(root, folder), { recursive: true, force: true })));
    try {
      for (const [index, file] of todo.entries()) {
        const partial = join(scratch, String(index));
        await fetchOne(file, partial, progress);
        await place(file, partial, scratch);
        done.add(file.digest.hex);
        await markDone(done);
        options.log?.("info", "voice-install", { file: file.name, bytes: String(file.bytes) });
      }
      const speech = todo.some(
        (file) => file.to.startsWith(`${NANO_DIR}/`) || file.to.startsWith(`${RUNTIME_DIR}/`),
      );
      if (speech && options.prepare !== undefined && (await installed([NANO_DIR, RUNTIME_DIR]))) {
        try {
          await options.prepare();
        } catch (error) {
          options.log?.("error", "voice-install", {
            step: "prepare",
            outcome: "failed",
            message: (error instanceof Error ? error.message : String(error)).slice(0, 200),
          });
        }
      }
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  };

  return {
    installed,

    async state() {
      if (options.files === null) return { phase: "unsupported" };
      if (running.phase === "installing") return { phase: "installing", done: running.done, total: running.total };
      if (await installed()) return { phase: "installed" };
      if (running.phase === "failed") return { phase: "failed", error: running.error };
      return { phase: "missing" };
    },

    start() {
      const files = options.files;
      if (files === null || current !== null) return current ?? Promise.resolve();
      const progress = { phase: "installing" as const, done: 0, total: 0 };
      running = progress;
      current = install(files, progress)
        .then(
          () => {
            running = { phase: "idle" };
          },
          (error: unknown) => {
            const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
            running = { phase: "failed", error: message.length > 0 ? message : "the install failed" };
            options.log?.("error", "voice-install", { outcome: "failed" });
          },
        )
        .finally(() => {
          current = null;
        });
      return current;
    },
  };
}
