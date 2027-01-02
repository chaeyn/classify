import { createHash } from "node:crypto";
import { mkdir, open, readdir, readFile, rename, rm, statfs, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { VoiceBuiltinState } from "@chaeyn/classify-protocol";
import type { AccountLog } from "../accounts/accounts.js";
import { ensureScratchDir } from "../daemon/paths.js";
import type { FetchLike } from "../providers/types.js";
import { NANO_DIR, RUNTIME_DIR, type Pinned } from "./pinned.js";
import { run } from "./program.js";

const UNPACK_TIMEOUT_MS = 600_000;
const RETIRED = ["sherpa-onnx", "supertonic"] as const;
const BUILTIN_RECORD = "builtin.json";
const GPU_RECORD = "gpu-tts.json";
const GPU_READY = "gpu-tts.ready";
const GPU_MIN_FREE_BYTES = 8 * 1024 ** 3;
const DUPLEX_RECORD = "duplex.json";
const DUPLEX_READY = "duplex.ready";
const DUPLEX_MIN_FREE_BYTES = 30 * 1024 ** 3;

interface GpuInstall {
  readonly files: readonly Pinned[] | null;
  readonly available: () => Promise<boolean>;
  readonly prepare?: () => Promise<void>;
  readonly freeBytes?: () => Promise<number>;
  readonly minFreeBytes?: number;
}

interface InstallerOptions {
  readonly dataDir: string;
  readonly files: readonly Pinned[] | null;
  readonly fetch?: FetchLike;
  readonly env?: NodeJS.ProcessEnv;
  readonly log?: AccountLog;
  readonly prepare?: () => Promise<void>;
  readonly gpu?: GpuInstall;
  readonly duplex?: GpuInstall;
}

export interface Installer {
  state(): Promise<VoiceBuiltinState>;
  gpuState(): Promise<VoiceBuiltinState>;
  duplexState(): Promise<VoiceBuiltinState>;
  installed(folders?: readonly string[]): Promise<boolean>;
  installedGpu(): Promise<boolean>;
  installedDuplex(): Promise<boolean>;
  start(): Promise<void>;
  startGpu(): Promise<void>;
  startDuplex(): Promise<void>;
}

type Running = { readonly phase: "idle" } | { readonly phase: "installing"; done: number; total: number } | { readonly phase: "failed"; readonly error: string };

export function voiceDir(dataDir: string): string {
  return join(dataDir, "voice");
}

export function createInstaller(options: InstallerOptions): Installer {
  const root = voiceDir(options.dataDir);
  const fetchFn = options.fetch ?? globalThis.fetch;
  let builtin: Running = { phase: "idle" };
  let builtinRun: Promise<void> | null = null;
  let gpu: Running = { phase: "idle" };
  let gpuRun: Promise<void> | null = null;
  let duplex: Running = { phase: "idle" };
  let duplexRun: Promise<void> | null = null;

  const doneDigests = async (record: string): Promise<Set<string>> => {
    try {
      const parsed = JSON.parse(await readFile(join(root, record), "utf8")) as { done?: unknown };
      return new Set(Array.isArray(parsed.done) ? parsed.done.filter((item): item is string => typeof item === "string") : []);
    } catch {
      return new Set();
    }
  };

  const markDone = async (record: string, done: Set<string>): Promise<void> => {
    const next = join(root, `${record}.next`);
    await writeFile(next, JSON.stringify({ done: [...done] }));
    await rename(next, join(root, record));
  };

  const readyValue = (files: readonly Pinned[]): string =>
    createHash("sha256")
      .update([...files.map((file) => file.digest.hex)].sort().join("\n"))
      .digest("hex");

  const markReady = async (ready: string, files: readonly Pinned[]): Promise<void> => {
    const next = join(root, `${ready}.next`);
    await writeFile(next, readyValue(files));
    await rename(next, join(root, ready));
  };

  const isReady = async (ready: string, files: readonly Pinned[]): Promise<boolean> => {
    try {
      return (await readFile(join(root, ready), "utf8")).trim() === readyValue(files);
    } catch {
      return false;
    }
  };

  const installed = async (folders?: readonly string[]): Promise<boolean> => {
    if (options.files === null) return false;
    const done = await doneDigests(BUILTIN_RECORD);
    const needed = folders === undefined ? options.files : options.files.filter((file) => folders.includes(file.to.split("/")[0] ?? ""));
    return needed.every((file) => done.has(file.digest.hex));
  };

  const installedGpu = async (): Promise<boolean> => {
    const files = options.gpu?.files ?? null;
    if (files === null) return false;
    const done = await doneDigests(GPU_RECORD);
    return files.every((file) => done.has(file.digest.hex)) && (await isReady(GPU_READY, files));
  };

  const installedDuplex = async (): Promise<boolean> => {
    const files = options.duplex?.files ?? null;
    if (files === null) return false;
    const done = await doneDigests(DUPLEX_RECORD);
    return files.every((file) => done.has(file.digest.hex)) && (await isReady(DUPLEX_READY, files));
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
    if (file.unpack === undefined) {
      await rm(target, { recursive: true, force: true });
      await rename(partial, target);
      return;
    }
    const unpacked = join(scratch, `${file.name.replaceAll(/[^A-Za-z0-9.-]/g, "-")}.d`);
    await mkdir(unpacked);
    const temp = await ensureScratchDir(options.dataDir, "voice");
    const signal = new AbortController().signal;
    if (file.unpack.zip === true) {
      await run("unzip", "unzip", ["-q", partial, "-d", unpacked], {
        env: { ...(options.env ?? process.env), TMPDIR: temp },
        cwd: temp,
        timeoutMs: UNPACK_TIMEOUT_MS,
        signal,
      });
    } else {
      await run("tar", "tar", ["-xf", partial, "-C", unpacked, `--strip-components=${String(file.unpack.strip)}`, ...(file.unpack.members ?? [])], {
        env: { ...(options.env ?? process.env), TMPDIR: temp },
        cwd: temp,
        timeoutMs: UNPACK_TIMEOUT_MS,
        signal,
      });
    }
    await mkdir(target, { recursive: true });
    for (const entry of await readdir(unpacked)) {
      await rm(join(target, entry), { recursive: true, force: true });
      await rename(join(unpacked, entry), join(target, entry));
    }
    await rm(unpacked, { recursive: true, force: true });
    await rm(partial, { force: true });
  };

  const fetchMissing = async (
    files: readonly Pinned[],
    record: string,
    scratchName: string,
    retired: readonly string[],
    progress: Extract<Running, { phase: "installing" }>,
  ): Promise<readonly Pinned[]> => {
    const done = await doneDigests(record);
    const todo = files.filter((file) => !done.has(file.digest.hex));
    progress.total = todo.reduce((sum, file) => sum + file.bytes, 0);
    const scratch = join(root, scratchName);
    await rm(scratch, { recursive: true, force: true });
    await mkdir(scratch, { recursive: true });
    await Promise.all(retired.map((folder) => rm(join(root, folder), { recursive: true, force: true })));
    try {
      for (const [index, file] of todo.entries()) {
        const partial = join(scratch, String(index));
        await fetchOne(file, partial, progress);
        await place(file, partial, scratch);
        done.add(file.digest.hex);
        await markDone(record, done);
        options.log?.("info", "voice-install", { file: file.name, bytes: String(file.bytes) });
      }
      return todo;
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  };

  const installBuiltin = async (files: readonly Pinned[], progress: Extract<Running, { phase: "installing" }>): Promise<void> => {
    const todo = await fetchMissing(files, BUILTIN_RECORD, ".partial", RETIRED, progress);
    const speech = todo.some((file) => file.to.startsWith(`${NANO_DIR}/`) || file.to.startsWith(`${RUNTIME_DIR}/`));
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
  };

  const installPack = async (
    files: readonly Pinned[],
    progress: Extract<Running, { phase: "installing" }>,
    prepare: (() => Promise<void>) | undefined,
    config: GpuInstall,
    pack: {
      readonly record: string;
      readonly ready: string;
      readonly scratch: string;
      readonly installed: () => Promise<boolean>;
      readonly minFreeBytes: number;
      readonly label: string;
    },
  ): Promise<void> => {
    if (await pack.installed()) return;
    const freeBytes =
      config.freeBytes ??
      (async () => {
        try {
          const info = await statfs(root);
          return info.bavail * info.bsize;
        } catch {
          return Number.MAX_SAFE_INTEGER;
        }
      });
    const minFreeBytes = config.minFreeBytes ?? pack.minFreeBytes;
    if ((await freeBytes()) < minFreeBytes) {
      throw new Error(`the ${pack.label} needs ${String(Math.round(minFreeBytes / 1024 ** 3))} GB of free disk space`);
    }
    await fetchMissing(files, pack.record, pack.scratch, [], progress);
    if (await isReady(pack.ready, files)) return;
    if (prepare !== undefined) await prepare();
    await markReady(pack.ready, files);
  };

  const installGpu = (files: readonly Pinned[], progress: Extract<Running, { phase: "installing" }>, prepare: (() => Promise<void>) | undefined, config: GpuInstall): Promise<void> =>
    installPack(files, progress, prepare, config, {
      record: GPU_RECORD,
      ready: GPU_READY,
      scratch: ".partial-gpu",
      installed: installedGpu,
      minFreeBytes: GPU_MIN_FREE_BYTES,
      label: "GPU text-to-speech pack",
    });

  const installDuplex = (files: readonly Pinned[], progress: Extract<Running, { phase: "installing" }>, prepare: (() => Promise<void>) | undefined, config: GpuInstall): Promise<void> =>
    installPack(files, progress, prepare, config, {
      record: DUPLEX_RECORD,
      ready: DUPLEX_READY,
      scratch: ".partial-duplex",
      installed: installedDuplex,
      minFreeBytes: DUPLEX_MIN_FREE_BYTES,
      label: "duplex speech model pack",
    });

  const failure = (error: unknown): string => {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
    return message.length > 0 ? message : "the install failed";
  };

  const packState = (config: GpuInstall | undefined, run: Running, installedPack: () => Promise<boolean>, platformError: string): Promise<VoiceBuiltinState> => {
    if (config === undefined || config.files === null) {
      return Promise.resolve({ phase: "unsupported", error: platformError });
    }
    return Promise.resolve()
      .then(() => config.available())
      .then(async (available) => {
        if (!available) {
          return { phase: "unsupported" as const, error: "No supported NVIDIA GPU was found on this machine." };
        }
        if (run.phase === "installing") return { phase: "installing" as const, done: run.done, total: run.total };
        if (await installedPack()) return { phase: "installed" as const };
        if (run.phase === "failed") return { phase: "failed" as const, error: run.error };
        return { phase: "missing" as const };
      });
  };

  return {
    installed,
    installedGpu,
    installedDuplex,

    async state() {
      if (options.files === null) return { phase: "unsupported" };
      if (builtin.phase === "installing") return { phase: "installing", done: builtin.done, total: builtin.total };
      if (await installed()) return { phase: "installed" };
      if (builtin.phase === "failed") return { phase: "failed", error: builtin.error };
      return { phase: "missing" };
    },

    gpuState() {
      return packState(options.gpu, gpu, installedGpu, "GPU text-to-speech is not supported on this platform.");
    },

    duplexState() {
      return packState(options.duplex, duplex, installedDuplex, "Duplex call mode is not supported on this platform.");
    },

    start() {
      const files = options.files;
      if (files === null || builtinRun !== null) return builtinRun ?? Promise.resolve();
      const progress = { phase: "installing" as const, done: 0, total: 0 };
      builtin = progress;
      builtinRun = installBuiltin(files, progress)
        .then(
          () => {
            builtin = { phase: "idle" };
          },
          (error: unknown) => {
            builtin = { phase: "failed", error: failure(error) };
            options.log?.("error", "voice-install", { outcome: "failed" });
          },
        )
        .finally(() => {
          builtinRun = null;
        });
      return builtinRun;
    },

    startGpu() {
      const config = options.gpu;
      if (config === undefined || config.files === null || gpuRun !== null) return gpuRun ?? Promise.resolve();
      const files = config.files;
      const progress = { phase: "installing" as const, done: 0, total: 0 };
      gpu = progress;
      gpuRun = config
        .available()
        .then((available) => {
          if (!available) {
            gpu = { phase: "idle" };
            return;
          }
          return installGpu(files, progress, config.prepare, config);
        })
        .then(
          () => {
            gpu = { phase: "idle" };
          },
          (error: unknown) => {
            gpu = { phase: "failed", error: failure(error) };
            options.log?.("error", "voice-install", { target: "gpu-tts", outcome: "failed" });
          },
        )
        .finally(() => {
          gpuRun = null;
        });
      return gpuRun;
    },

    startDuplex() {
      const config = options.duplex;
      if (config === undefined || config.files === null || duplexRun !== null) return duplexRun ?? Promise.resolve();
      const files = config.files;
      const progress = { phase: "installing" as const, done: 0, total: 0 };
      duplex = progress;
      duplexRun = config
        .available()
        .then((available) => {
          if (!available) {
            duplex = { phase: "idle" };
            return;
          }
          return installDuplex(files, progress, config.prepare, config);
        })
        .then(
          () => {
            duplex = { phase: "idle" };
          },
          (error: unknown) => {
            duplex = { phase: "failed", error: failure(error) };
            options.log?.("error", "voice-install", { target: "duplex", outcome: "failed" });
          },
        )
        .finally(() => {
          duplexRun = null;
        });
      return duplexRun;
    },
  };
}
