import { randomUUID } from "node:crypto";
import type { Run } from "@chaeyn/classify-protocol";
import { UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";

const CALL_TIMEOUT_MS = 60_000;

export type RunArgs =
  | { readonly action: "ls"; readonly device?: string }
  | {
      readonly action: "start";
      readonly device?: string;
      readonly folder: string;
      readonly engine: "claude-code" | "cursor";
      readonly prompt: string;
      readonly notify?: boolean;
    }
  | { readonly action: "stop"; readonly device?: string; readonly id: string };

export const RUN_USAGE = `  run ls [--device <id>]               list runs
  run start [--device <id>] --folder <path> --engine claude-code|cursor --prompt <text> [--notify true|false]
  run stop [--device <id>] <run-id>    stop a run
`;

export function parseRunArgs(argv: readonly string[]): RunArgs {
  const [action, ...rest] = argv;
  if (action === "ls") return parseLs(rest);
  if (action === "start") return parseStart(rest);
  if (action === "stop") return parseStop(rest);
  throw new UsageError("usage: classify run ls | start | stop");
}

export async function runRuns(args: RunArgs, socketPath: string, env?: NodeJS.ProcessEnv): Promise<string> {
  if (args.action === "ls") {
    const listed = await callMethod(
      socketPath,
      "run.list",
      args.device === undefined ? {} : { device: args.device },
      CALL_TIMEOUT_MS,
      env,
    );
    return formatRuns(listed.runs, listed.problems);
  }
  const device = args.device ?? (await primaryDevice(socketPath, env));
  if (args.action === "start") {
    const started = await callMethod(
      socketPath,
      "run.start",
      {
        device,
        folder: args.folder,
        prompt: args.prompt,
        engine: args.engine,
        key: randomUUID(),
        ...(args.notify === undefined ? {} : { notify: args.notify }),
      },
      CALL_TIMEOUT_MS,
      env,
    );
    return `started ${started.run.id}\n`;
  }
  const stopped = await callMethod(
    socketPath,
    "run.stop",
    { device, id: args.id, key: randomUUID() },
    CALL_TIMEOUT_MS,
    env,
  );
  return `stopped ${stopped.run.id}\n`;
}

function parseLs(argv: readonly string[]): RunArgs {
  const bag = parseFlags(argv, ["device"]);
  if (bag.positionals.length > 0) throw new UsageError("usage: classify run ls [--device <id>]");
  return bag.device === undefined ? { action: "ls" } : { action: "ls", device: bag.device };
}

function parseStart(argv: readonly string[]): RunArgs {
  const bag = parseFlags(argv, ["device", "folder", "engine", "prompt", "notify"]);
  if (bag.positionals.length > 0) throw new UsageError("run start takes no positional arguments");
  if (bag.folder === undefined || bag.engine === undefined || bag.prompt === undefined) {
    throw new UsageError("run start needs --folder, --engine, and --prompt");
  }
  const engine = engineOf(bag.engine);
  const start: RunArgs = {
    action: "start",
    folder: bag.folder,
    engine,
    prompt: bag.prompt,
    ...(bag.device === undefined ? {} : { device: bag.device }),
    ...(bag.notify === undefined ? {} : { notify: notifyOf(bag.notify) }),
  };
  return start;
}

function parseStop(argv: readonly string[]): RunArgs {
  const bag = parseFlags(argv, ["device"]);
  const [id, ...extra] = bag.positionals;
  if (id === undefined || extra.length > 0) throw new UsageError("usage: classify run stop [--device <id>] <run-id>");
  return bag.device === undefined ? { action: "stop", id } : { action: "stop", id, device: bag.device };
}

async function primaryDevice(socketPath: string, env: NodeJS.ProcessEnv | undefined): Promise<string> {
  const { devices } = await callMethod(socketPath, "device.list", {}, undefined, env);
  const primary = devices.find((device) => device.kind === "primary" && !device.revoked);
  if (primary === undefined) throw new Error("no main device");
  return primary.id;
}

function formatRuns(
  runs: readonly Run[],
  problems: readonly { readonly device: string; readonly problem: string }[] | undefined,
): string {
  const lines = runs.map((run) => `${run.id}  ${run.state}  ${run.engine ?? "-"}  ${run.device}  ${run.name}`);
  const extra = (problems ?? []).map((item) => `problem  ${item.device}  ${item.problem}`);
  const all = [...lines, ...extra];
  if (all.length === 0) return "no runs\n";
  return `${all.join("\n")}\n`;
}

interface Bag {
  device?: string;
  folder?: string;
  engine?: string;
  prompt?: string;
  notify?: string;
  positionals: string[];
}

function parseFlags(argv: readonly string[], allowed: readonly string[]): Bag {
  const bag: Bag = { positionals: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (!token.startsWith("-")) {
      bag.positionals.push(token);
      continue;
    }
    const read = flagOf(token);
    if (read === null || !allowed.includes(read.name)) throw new UsageError(`unknown option ${read?.flag ?? token}`);
    const value = take(argv, index, read.flag, read.inline);
    index = value.index;
    assign(bag, read.name, value.value);
  }
  return bag;
}

function flagOf(token: string): { readonly name: string; readonly flag: string; readonly inline: string | null } | null {
  const known = ["--device", "--folder", "--engine", "--prompt", "--notify"];
  for (const flag of known) {
    if (token === flag) return { name: flag.slice(2), flag, inline: null };
    const prefix = `${flag}=`;
    if (token.startsWith(prefix)) return { name: flag.slice(2), flag, inline: token.slice(prefix.length) };
  }
  return null;
}

function take(
  argv: readonly string[],
  index: number,
  flag: string,
  inline: string | null,
): { readonly value: string; readonly index: number } {
  if (inline !== null) {
    if (inline.length === 0) throw new UsageError(`missing value for ${flag}`);
    return { value: inline, index };
  }
  const next = argv[index + 1];
  if (next === undefined || next.startsWith("-")) throw new UsageError(`missing value for ${flag}`);
  return { value: next, index: index + 1 };
}

function assign(bag: Bag, name: string, value: string): void {
  if (value.length === 0) throw new UsageError(`missing value for --${name}`);
  if (name === "device") bag.device = single(bag.device, "--device", value);
  else if (name === "folder") bag.folder = single(bag.folder, "--folder", value);
  else if (name === "engine") bag.engine = single(bag.engine, "--engine", value);
  else if (name === "prompt") bag.prompt = single(bag.prompt, "--prompt", value);
  else if (name === "notify") bag.notify = single(bag.notify, "--notify", value);
  else throw new UsageError(`unknown option --${name}`);
}

function single(current: string | undefined, flag: string, value: string): string {
  if (current !== undefined) throw new UsageError(`repeat ${flag}`);
  return value;
}

function engineOf(value: string): "claude-code" | "cursor" {
  if (value === "claude-code" || value === "cursor") return value;
  throw new UsageError("--engine must be claude-code or cursor");
}

function notifyOf(value: string): boolean {
  if (value === "true") return true;
  if (value === "false") return false;
  throw new UsageError("--notify must be true or false");
}
