#!/usr/bin/env node
import { chmod, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, isAbsolute } from "node:path";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { convert, type Counts } from "./convert.js";
import { parseExport, type ExportFile } from "./export.js";
import { render } from "./render.js";

const MARKERS = [".classify-memory-import", ".maru-memory-import"] as const;
const DATA_DIRNAME = ".maru";

const USAGE = "usage: classify-memory-import <grok-export-dir> --out <output-dir>";

export class UsageError extends Error {
  override name = "UsageError";
}

type Args = { input: string; out: string };

function parseArgs(argv: readonly string[]): Args {
  let input: string | undefined;
  let out: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out") out = argv[++i];
    else if (a?.startsWith("--out=")) out = a.slice("--out=".length);
    else if (a?.startsWith("-")) throw new UsageError(`unknown option ${a}\n${USAGE}`);
    else if (input === undefined) input = a;
    else throw new UsageError(`unexpected argument ${String(a)}\n${USAGE}`);
  }
  if (!input || !out) throw new UsageError(USAGE);
  return { input: resolve(input), out: resolve(out) };
}

function real(path: string): string {
  let p = path;
  const rest: string[] = [];
  for (;;) {
    try {
      return join(realpathSync(p), ...rest.reverse());
    } catch {
      const parent = dirname(p);
      if (parent === p) return path;
      rest.push(basename(p));
      p = parent;
    }
  }
}

function within(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function guardPaths({ input, out }: Args, env: NodeJS.ProcessEnv, home: string): void {
  const o = real(out);
  const i = real(input);
  const override = env.MARU_HOME?.trim();
  const dataDir = real(override !== undefined && override.length > 0 ? resolve(override) : join(home, DATA_DIRNAME));
  if (within(o, dataDir)) throw new UsageError(`refusing to write inside ${dataDir}; review the output, then copy what you keep`);
  if (within(o, i) || within(i, o)) throw new UsageError("output and input folders must not contain each other");
}

async function prepareOut(out: string): Promise<void> {
  const entries = await readdir(out).catch((e: unknown) => {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  });
  if (entries && entries.length > 0) {
    if (!MARKERS.some((marker) => entries.includes(marker))) {
      throw new UsageError(`${out} is not empty and was not created by classify-memory-import`);
    }
    await rm(out, { recursive: true });
  }
  await mkdir(out, { recursive: true, mode: 0o700 });
  await chmod(out, 0o700);
  await writeFile(join(out, MARKERS[0]), "", { mode: 0o600 });
}

async function readExports(input: string): Promise<ExportFile[]> {
  if (!(await stat(input)).isDirectory()) throw new UsageError(`${input} is not a directory`);
  const names = (await readdir(input)).filter((n) => n.endsWith(".json")).sort();
  if (names.length === 0) throw new UsageError(`no .json export files in ${input}`);
  return Promise.all(
    names.map(async (name) => {
      let raw: unknown;
      try {
        raw = JSON.parse(await readFile(join(input, name), "utf8"));
      } catch {
        throw new UsageError(`${name} is not valid JSON`);
      }
      return parseExport(name, raw);
    }),
  );
}

export type RunOptions = { readonly env?: NodeJS.ProcessEnv; readonly home?: string };

export async function run(argv: readonly string[], options: RunOptions = {}): Promise<Counts> {
  const args = parseArgs(argv);
  guardPaths(args, options.env ?? process.env, options.home ?? homedir());
  const conversion = convert(await readExports(args.input));
  await prepareOut(args.out);
  for (const [path, content] of render(conversion)) {
    const target = join(args.out, path);
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await writeFile(target, content, { mode: 0o600 });
  }
  return conversion.counts;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run(process.argv.slice(2)).then(
    (counts) => {
      process.stdout.write(`${JSON.stringify(counts, null, 2)}\n`);
    },
    (e: unknown) => {
      process.stderr.write(`classify-memory-import: ${e instanceof Error ? e.message : String(e)}\n`);
      process.exitCode = e instanceof UsageError ? 2 : 1;
    },
  );
}
