import { UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";

const CALL_TIMEOUT_MS = 60_000;
const VALUE_FLAGS = ["--run", "--device", "--worker"] as const;

export type TerminalTarget =
  | { readonly kind: "run"; readonly device: string; readonly id: string }
  | { readonly kind: "worker"; readonly id: string };

export interface TerminalArgs {
  readonly mode: "watch" | "control";
  readonly target: TerminalTarget;
  readonly state: boolean;
}

export const TERMINAL_USAGE = `  terminal open (--run <id> --device <id> | --worker <id>) [--control] [--state]
                                       print a terminal path and its expiry
`;

const USAGE_LINE =
  "usage: maru terminal open (--run <id> --device <id> | --worker <id>) [--control] [--state]";

export function parseTerminalArgs(argv: readonly string[]): TerminalArgs {
  const [action, ...rest] = argv;
  if (action !== "open") throw new UsageError(USAGE_LINE);
  const flags = readFlags(rest);
  const mode = flags.control ? "control" : "watch";
  if (flags.worker !== undefined) {
    if (flags.run !== undefined || flags.device !== undefined) throw new UsageError(USAGE_LINE);
    return { mode, target: { kind: "worker", id: flags.worker }, state: flags.state };
  }
  if (flags.run === undefined || flags.device === undefined) throw new UsageError(USAGE_LINE);
  return {
    mode,
    target: { kind: "run", device: flags.device, id: flags.run },
    state: flags.state,
  };
}

export async function runTerminal(
  args: TerminalArgs,
  socketPath: string,
  env?: NodeJS.ProcessEnv,
): Promise<string> {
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
