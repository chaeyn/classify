import { UsageError } from "../daemon/errors.js";
import { TerminalCommandError, terminalCommandLine, terminalFolder } from "../terminal/command.js";
import { callMethod } from "./client.js";
import { deviceIdFor } from "./device-ref.js";

const CALL_TIMEOUT_MS = 60_000;
const NEW_TERMINAL_TIMEOUT_MS = 30_000;
const VALUE_FLAGS = ["--run", "--device", "--worker"] as const;

type TerminalTarget =
  | { readonly kind: "run"; readonly device: string; readonly id: string }
  | { readonly kind: "worker"; readonly id: string };

export type TerminalArgs =
  | {
      readonly action: "open";
      readonly mode: "watch" | "control";
      readonly target: TerminalTarget;
      readonly state: boolean;
    }
  | {
      readonly action: "new";
      readonly device: string;
      readonly folder: string;
      readonly command: readonly string[];
    };

export const TERMINAL_USAGE = `  terminal open (--run <id> --device <id> | --worker <id>) [--control] [--state]
                                       print a terminal path and its expiry
  terminal new --device <id> [--folder <path>] -- <cmd> <args…>
                                       ask the person, then open a terminal tab in the Classify
                                       app or the device's terminal; no shell operators, no sudo
`;

const USAGE_LINE =
  "usage: classify terminal open (--run <id> --device <id> | --worker <id>) [--control] [--state]";
const NEW_USAGE_LINE = "usage: classify terminal new --device <id> [--folder <path>] -- <cmd> <args…>";

export function parseTerminalArgs(argv: readonly string[]): TerminalArgs {
  const [action, ...rest] = argv;
  if (action === "new") return parseNew(rest);
  if (action !== "open") throw new UsageError(USAGE_LINE);
  const flags = readFlags(rest);
  const mode = flags.control ? "control" : "watch";
  if (flags.worker !== undefined) {
    if (flags.run !== undefined || flags.device !== undefined) throw new UsageError(USAGE_LINE);
    return { action: "open", mode, target: { kind: "worker", id: flags.worker }, state: flags.state };
  }
  if (flags.run === undefined || flags.device === undefined) throw new UsageError(USAGE_LINE);
  return {
    action: "open",
    mode,
    target: { kind: "run", device: flags.device, id: flags.run },
    state: flags.state,
  };
}

function parseNew(argv: readonly string[]): TerminalArgs {
  const split = argv.indexOf("--");
  if (split === -1) throw new UsageError(NEW_USAGE_LINE);
  const command = argv.slice(split + 1);
  if (command.length === 0) throw new UsageError(NEW_USAGE_LINE);
  let device: string | undefined;
  let folder = "~";
  const options = argv.slice(0, split);
  for (let index = 0; index < options.length; index += 1) {
    const token = options[index] ?? "";
    const inline = token.startsWith("--device=")
      ? ["--device", token.slice("--device=".length)] as const
      : token.startsWith("--folder=")
        ? ["--folder", token.slice("--folder=".length)] as const
        : null;
    if (inline !== null) {
      const [flag, value] = inline;
      if (value.length === 0) throw new UsageError(`missing value for ${flag}`);
      if (flag === "--device") {
        if (device !== undefined) throw new UsageError("repeat --device");
        device = value;
      } else {
        folder = value;
      }
      continue;
    }
    if (token === "--device" || token === "--folder") {
      const value = options[index + 1];
      index += 1;
      if (value === undefined || value.length === 0) throw new UsageError(`missing value for ${token}`);
      if (token === "--device") {
        if (device !== undefined) throw new UsageError("repeat --device");
        device = value;
      } else {
        folder = value;
      }
      continue;
    }
    if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
    throw new UsageError(NEW_USAGE_LINE);
  }
  if (device === undefined) throw new UsageError(NEW_USAGE_LINE);
  try {
    terminalCommandLine(command);
    return {
      action: "new",
      device,
      folder: terminalFolder(folder),
      command: [...command],
    };
  } catch (error) {
    if (error instanceof TerminalCommandError) throw new UsageError(error.message);
    throw error;
  }
}

export async function runTerminal(
  args: TerminalArgs,
  socketPath: string,
  env?: NodeJS.ProcessEnv,
): Promise<string> {
  if (args.action === "new") {
    terminalCommandLine(args.command);
    const device = await deviceIdFor(socketPath, env, args.device);
    const opened = await callMethod(
      socketPath,
      "terminal.new",
      { device, folder: args.folder, command: args.command },
      NEW_TERMINAL_TIMEOUT_MS,
      env,
    );
    return opened.opened === "app"
      ? `Opened in Classify Terminal on ${args.device}.\n`
      : `Opened in the system terminal on ${args.device}.\n`;
  }
  const opened = await callMethod(
    socketPath,
    args.state ? "terminal.openState" : "terminal.open",
    { target: args.target, mode: args.mode },
    CALL_TIMEOUT_MS,
    env,
  );
  return `${opened.path}\n${opened.expiresAt}\n`;
}

interface FlagBag {
  control: boolean;
  state: boolean;
  device?: string;
  run?: string;
  worker?: string;
}

function readFlags(argv: readonly string[]): FlagBag {
  const bag: FlagBag = { control: false, state: false };
  let index = 0;
  while (index < argv.length) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--control") {
      if (bag.control) throw new UsageError("--control was given twice");
      bag.control = true;
      index += 1;
      continue;
    }
    if (token === "--state") {
      if (bag.state) throw new UsageError("--state was given twice");
      bag.state = true;
      index += 1;
      continue;
    }
    const flag = flagOf(token);
    if (flag === null) throw new UsageError(USAGE_LINE);
    const inline = token.startsWith(`${flag}=`) ? token.slice(flag.length + 1) : undefined;
    const value = inline ?? argv[index + 1];
    if (value === undefined || value.length === 0 || value.startsWith("-")) {
      throw new UsageError(`missing value for ${flag}`);
    }
    assign(bag, flag, value);
    index += inline === undefined ? 2 : 1;
  }
  return bag;
}

function flagOf(token: string): (typeof VALUE_FLAGS)[number] | null {
  for (const flag of VALUE_FLAGS) {
    if (token === flag || token.startsWith(`${flag}=`)) return flag;
  }
  return null;
}

function assign(bag: FlagBag, flag: (typeof VALUE_FLAGS)[number], value: string): void {
  if (flag === "--run") bag.run = single(bag.run, flag, value);
  else if (flag === "--device") bag.device = single(bag.device, flag, value);
  else bag.worker = single(bag.worker, flag, value);
}

function single(current: string | undefined, flag: string, value: string): string {
  if (current !== undefined) throw new UsageError(`repeat ${flag}`);
  return value;
}
