import { randomUUID } from "node:crypto";
import { HOOK_KINDS, type Hook } from "@chaeyn/classify-protocol";
import { UsageError } from "../daemon/errors.js";
import { passphraseFromText, promptPassphrase, readStdin } from "../secrets/passphrase.js";
import { callMethod } from "./client.js";
import type { CliResult, RunOptions } from "./run.js";

type HookKind = Hook["kind"];

export type HookArgs =
  | { readonly action: "ls"; readonly bot?: string }
  | {
      readonly action: "add";
      readonly id?: string;
      readonly bot: string;
      readonly name: string;
      readonly kind: HookKind;
      readonly prompt: string;
      readonly events?: readonly string[];
      readonly enabled?: boolean;
      readonly secretStdin: boolean;
    }
  | {
      readonly action: "set";
      readonly id: string;
      readonly name?: string;
      readonly prompt?: string;
      readonly enabled?: boolean;
      readonly events?: readonly string[];
    }
  | { readonly action: "rm"; readonly id: string };

export const HOOK_USAGE = `  hook ls [--bot <id>]                 list hooks
  hook add --bot <id> --name <name> --kind generic|github|slack --prompt <text>
                                       [--event <name>]... [--id <id>] [--enabled true|false] [--secret-stdin]
  hook set <id> [--name <name>] [--prompt <text>] [--enabled true|false]
                                       [--event <name>]... [--all-events]
  hook rm <id>                         remove a hook and its secret
`;

const FLAGS = ["--bot", "--name", "--prompt", "--id", "--kind", "--event", "--enabled"] as const;

type Bag = {
  bot?: string;
  name?: string;
  kind?: HookKind;
  prompt?: string;
  id?: string;
  enabled?: boolean;
  events: string[];
  allEvents: boolean;
  secretStdin: boolean;
  positionals: string[];
};

export function parseHookArgs(argv: readonly string[]): HookArgs {
  const [action, ...rest] = argv;
  if (action === "ls") return parseLs(rest);
  if (action === "add") return parseAdd(rest);
  if (action === "set") return parseSet(rest);
  if (action === "rm") return parseRm(rest);
  throw new UsageError("usage: classify hook ls | add | set | rm");
}

export async function runHook(args: HookArgs, socketPath: string, options: RunOptions): Promise<CliResult> {
  switch (args.action) {
    case "ls": {
      const listed = await callMethod(
        socketPath,
        "hook.list",
        args.bot === undefined ? {} : { bot: args.bot },
        undefined,
        options.env,
      );
      return { exitCode: 0, stdout: formatHooks(listed.hooks), stderr: "" };
    }
    case "add": {
      const secret = args.secretStdin ? await readSecret(options) : undefined;
      const added = await callMethod(
        socketPath,
        "hook.create",
        {
          id: args.id ?? randomUUID(),
          bot: args.bot,
          name: args.name,
          kind: args.kind,
          prompt: args.prompt,
          ...(args.events === undefined ? {} : { events: [...args.events] }),
          ...(args.enabled === undefined ? {} : { enabled: args.enabled }),
          ...(secret === undefined ? {} : { secret }),
        },
        undefined,
        options.env,
      );
      return { exitCode: 0, stdout: formatAdded(added.hook.id, added.path, added.secret), stderr: "" };
    }
    case "set": {
      const updated = await callMethod(
        socketPath,
        "hook.update",
        {
          id: args.id,
          key: randomUUID(),
          ...(args.name === undefined ? {} : { name: args.name }),
          ...(args.prompt === undefined ? {} : { prompt: args.prompt }),
          ...(args.enabled === undefined ? {} : { enabled: args.enabled }),
          ...(args.events === undefined ? {} : { events: [...args.events] }),
        },
        undefined,
        options.env,
      );
      return { exitCode: 0, stdout: `updated ${updated.id}\n`, stderr: "" };
    }
    case "rm":
      await callMethod(socketPath, "hook.delete", { id: args.id, key: randomUUID() }, undefined, options.env);
      return { exitCode: 0, stdout: `removed ${args.id}\n`, stderr: "" };
  }
}

function parseLs(argv: readonly string[]): HookArgs {
  const bag = parseFlags(argv);
  const extra =
    bag.positionals.length > 0 ||
    bag.name !== undefined ||
    bag.kind !== undefined ||
    bag.prompt !== undefined ||
    bag.id !== undefined ||
    bag.enabled !== undefined ||
    bag.events.length > 0 ||
    bag.allEvents ||
    bag.secretStdin;
  if (extra) throw new UsageError("hook ls takes only --bot");
  return bag.bot === undefined ? { action: "ls" } : { action: "ls", bot: bag.bot };
}

function parseAdd(argv: readonly string[]): HookArgs {
  const bag = parseFlags(argv);
  if (bag.positionals.length > 0) throw new UsageError("hook add takes no positional arguments");
  if (bag.allEvents) throw new UsageError("hook add takes every event unless --event is given");
  if (bag.bot === undefined || bag.name === undefined || bag.kind === undefined || bag.prompt === undefined) {
    throw new UsageError("hook add needs --bot, --name, --kind, and --prompt");
  }
  if (bag.kind === "slack" && !bag.secretStdin) {
    throw new UsageError("a slack hook needs --secret-stdin: Slack issues the signing secret");
  }
  if (bag.kind !== "slack" && bag.secretStdin) {
    throw new UsageError(`--secret-stdin is for --kind slack: the server makes the secret of a ${bag.kind} hook`);
  }
  return {
    action: "add",
    bot: bag.bot,
    name: bag.name,
    kind: bag.kind,
    prompt: bag.prompt,
    secretStdin: bag.secretStdin,
    ...(bag.id === undefined ? {} : { id: bag.id }),
    ...(bag.events.length === 0 ? {} : { events: bag.events }),
    ...(bag.enabled === undefined ? {} : { enabled: bag.enabled }),
  };
}

function parseSet(argv: readonly string[]): HookArgs {
  const bag = parseFlags(argv);
  if (bag.id !== undefined) throw new UsageError("hook set does not take --id");
  if (bag.bot !== undefined) throw new UsageError("hook set does not take --bot");
  if (bag.kind !== undefined) throw new UsageError("hook set does not take --kind: a hook keeps its kind");
  if (bag.secretStdin) throw new UsageError("hook set does not take --secret-stdin: remove the hook and add it again");
  if (bag.allEvents && bag.events.length > 0) throw new UsageError("pass --event or --all-events, not both");
  const [id, ...extraIds] = bag.positionals;
  if (id === undefined || extraIds.length > 0) throw new UsageError("usage: classify hook set <id>");
  const events = bag.allEvents ? [] : bag.events.length > 0 ? bag.events : undefined;
  return {
    action: "set",
    id,
    ...(bag.name === undefined ? {} : { name: bag.name }),
    ...(bag.prompt === undefined ? {} : { prompt: bag.prompt }),
    ...(bag.enabled === undefined ? {} : { enabled: bag.enabled }),
    ...(events === undefined ? {} : { events }),
  };
}

function parseRm(argv: readonly string[]): HookArgs {
  if (argv.some((token) => token.startsWith("-"))) throw new UsageError("usage: classify hook rm <id>");
  const [id, ...extra] = argv;
  if (id === undefined || id.length === 0 || extra.length > 0) throw new UsageError("usage: classify hook rm <id>");
  return { action: "rm", id };
}

function parseFlags(argv: readonly string[]): Bag {
  const bag: Bag = { events: [], allEvents: false, secretStdin: false, positionals: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--all-events") {
      bag.allEvents = true;
      continue;
    }
    if (token === "--secret-stdin") {
      bag.secretStdin = true;
      continue;
    }
    const flag = FLAGS.find((name) => token === name || token.startsWith(`${name}=`));
    if (flag === undefined) {
      if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
      bag.positionals.push(token);
      continue;
    }
    const read = readOption(argv, index, flag);
    index = read.index;
    if (flag === "--bot") bag.bot = single(bag.bot, flag, read.value);
    else if (flag === "--name") bag.name = single(bag.name, flag, read.value);
    else if (flag === "--prompt") bag.prompt = single(bag.prompt, flag, read.value);
    else if (flag === "--id") bag.id = single(bag.id, flag, read.value);
    else if (flag === "--kind") bag.kind = parseKind(single(bag.kind, flag, read.value));
    else if (flag === "--event") bag.events.push(parseEvent(read.value, bag.events));
    else {
      if (bag.enabled !== undefined) throw new UsageError("repeat --enabled");
      bag.enabled = parseEnabled(read.value);
    }
  }
  return bag;
}

function single(current: string | undefined, flag: string, value: string): string {
  if (current !== undefined) throw new UsageError(`repeat ${flag}`);
  return value;
}

function parseKind(value: string): HookKind {
  const kind = HOOK_KINDS.find((name) => name === value);
  if (kind === undefined) throw new UsageError("--kind must be generic, github, or slack");
  return kind;
}

function parseEvent(value: string, events: readonly string[]): string {
  if (events.includes(value)) throw new UsageError("repeat event");
  return value;
}

function parseEnabled(value: string): boolean {
  if (value === "true") return true;
  if (value === "false") return false;
  throw new UsageError("--enabled must be true or false");
}

async function readSecret(options: RunOptions): Promise<string> {
  const text =
    options.stdinText !== undefined
      ? passphraseFromText(options.stdinText)
      : process.stdin.isTTY
        ? await promptPassphrase("Signing secret: ")
        : passphraseFromText(await readStdin());
  if (text.length < 16 || text.length > 256) throw new UsageError("a signing secret is one line of 16 to 256 characters");
  return text;
}

function formatAdded(id: string, path: string, secret: string | null): string {
  const lines = [`added ${id}`, `path: ${path}`];
  if (secret === null) lines.push("The service's own signing secret is stored. It is not shown again.");
  else lines.push(`secret: ${secret}`, "The secret is shown once. Give it to the sending service now.");
  return `${lines.join("\n")}\n`;
}

function formatHooks(hooks: readonly Hook[]): string {
  if (hooks.length === 0) return "";
  return `${hooks
    .map(
      (item) =>
        `${item.id}  ${item.name}  ${item.kind}  ${item.enabled ? "on" : "off"}  ${formatEvents(item)}  ${String(item.deliveries)} delivered  ${String(item.dropped)} dropped  ${formatLastRun(item)}`,
    )
    .join("\n")}\n`;
}

function formatEvents(hook: Hook): string {
  return hook.events.length === 0 ? "all events" : hook.events.join(",");
}

function formatLastRun(hook: Hook): string {
  if (hook.lastRun === undefined) return "last -";
  return `last ${hook.lastRun.result} ${hook.lastRun.at}`;
}

function readOption(argv: readonly string[], index: number, flag: string): { readonly value: string; readonly index: number } {
  const token = argv[index];
  if (token === undefined) throw new UsageError(`missing value for ${flag}`);
  const prefix = `${flag}=`;
  if (token.startsWith(prefix)) {
    const value = token.slice(prefix.length);
    if (value.length === 0) throw new UsageError(`missing value for ${flag}`);
    return { value, index };
  }
  const next = argv[index + 1];
  if (next === undefined || next.startsWith("-")) throw new UsageError(`missing value for ${flag}`);
  return { value: next, index: index + 1 };
}
