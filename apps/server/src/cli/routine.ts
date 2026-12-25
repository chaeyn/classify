import { randomUUID } from "node:crypto";
import { TASK_TIERS, type Routine, type Schedule, type TaskTierName } from "@chaeyn/classify-protocol";
import { UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";
import type { CliResult, RunOptions } from "./run.js";

export type RoutineArgs =
  | { readonly action: "ls"; readonly bot?: string }
  | {
      readonly action: "add";
      readonly id?: string;
      readonly bot: string;
      readonly name: string;
      readonly prompt: string;
      readonly enabled?: boolean;
      readonly schedule: Schedule;
      readonly tier?: TaskTierName | null;
      readonly precheck?: string | null;
    }
  | {
      readonly action: "edit";
      readonly id: string;
      readonly name?: string;
      readonly prompt?: string;
      readonly enabled?: boolean;
      readonly schedule?: Schedule;
      readonly tier?: TaskTierName | null;
      readonly precheck?: string | null;
    }
  | { readonly action: "rm"; readonly id: string }
  | { readonly action: "run"; readonly id: string };

export const ROUTINE_USAGE = `  routine ls [--bot <id>]          list routines
  routine add --bot <id> --name <name> --prompt <text>
                                       (--every <minutes> | --once <iso> | --days <list> --at <HH:MM> [--at <HH:MM>]... --tz <zone>)
                                       [--id <id>] [--enabled true|false] [--tier <tier> | --no-tier]
                                       [--precheck <shell command> | --no-precheck]
  routine edit <id> [--name <name>] [--prompt <text>] [--enabled true|false] [--tier <tier> | --no-tier]
                                       [--precheck <shell command> | --no-precheck]
                                       [--every <minutes> | --once <iso> | --days <list> --at <HH:MM> [--at <HH:MM>]... --tz <zone>]
  routine rm <id>                      remove a routine
  routine run <id>                     run a routine now
`;

const DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

type Clock = { hour: number; minute: number };

type Bag = {
  bot?: string;
  name?: string;
  prompt?: string;
  id?: string;
  enabled?: boolean;
  every?: number;
  once?: string;
  days?: number[];
  tz?: string;
  times: Clock[];
  weekly: boolean;
  positionals: string[];
  tier?: TaskTierName | null;
  precheck?: string | null;
};

export function parseRoutineArgs(argv: readonly string[]): RoutineArgs {
  const [action, ...rest] = argv;
  if (action === "ls") return parseLs(rest);
  if (action === "add") return parseAdd(rest);
  if (action === "edit") return parseEdit(rest);
  if (action === "rm") return parseRm(rest);
  if (action === "run") return parseRun(rest);
  throw new UsageError("usage: classify routine ls | add | edit | rm | run");
}

export async function runRoutine(args: RoutineArgs, socketPath: string, options: RunOptions): Promise<CliResult> {
  switch (args.action) {
    case "ls": {
      const listed = await callMethod(
        socketPath,
        "routine.list",
        args.bot === undefined ? {} : { bot: args.bot },
        undefined,
        options.env,
      );
      return { exitCode: 0, stdout: formatRoutines(listed.routines), stderr: "" };
    }
    case "add": {
      const added = await callMethod(
        socketPath,
        "routine.create",
        {
          id: args.id ?? randomUUID(),
          bot: args.bot,
          name: args.name,
          prompt: args.prompt,
          schedule: args.schedule,
          ...(args.enabled === undefined ? {} : { enabled: args.enabled }),
          ...(args.tier === undefined ? {} : { tier: args.tier }),
          ...(args.precheck === undefined ? {} : { precheck: args.precheck }),
        },
        undefined,
        options.env,
      );
      return { exitCode: 0, stdout: `added ${added.id}\n`, stderr: "" };
    }
    case "edit": {
      const updated = await callMethod(
        socketPath,
        "routine.update",
        {
          id: args.id,
          key: randomUUID(),
          ...(args.name === undefined ? {} : { name: args.name }),
          ...(args.prompt === undefined ? {} : { prompt: args.prompt }),
          ...(args.enabled === undefined ? {} : { enabled: args.enabled }),
          ...(args.schedule === undefined ? {} : { schedule: args.schedule }),
          ...(args.tier === undefined ? {} : { tier: args.tier }),
          ...(args.precheck === undefined ? {} : { precheck: args.precheck }),
        },
        undefined,
        options.env,
      );
      return { exitCode: 0, stdout: `updated ${updated.id}\n`, stderr: "" };
    }
    case "rm":
      await callMethod(socketPath, "routine.delete", { id: args.id, key: randomUUID() }, undefined, options.env);
      return { exitCode: 0, stdout: `removed ${args.id}\n`, stderr: "" };
    case "run":
      await callMethod(socketPath, "routine.run", { id: args.id, key: randomUUID() }, undefined, options.env);
      return { exitCode: 0, stdout: `ran ${args.id}\n`, stderr: "" };
  }
}

function parseLs(argv: readonly string[]): RoutineArgs {
  const bag = parseFlags(argv, false);
  const extra =
    bag.positionals.length > 0 ||
    bag.name !== undefined ||
    bag.prompt !== undefined ||
    bag.id !== undefined ||
    bag.enabled !== undefined ||
    bag.tier !== undefined ||
    bag.precheck !== undefined ||
    bag.every !== undefined ||
    bag.once !== undefined ||
    bag.weekly;
  if (extra) throw new UsageError("routine ls takes only --bot");
  return bag.bot === undefined ? { action: "ls" } : { action: "ls", bot: bag.bot };
}

function parseAdd(argv: readonly string[]): RoutineArgs {
  const bag = parseFlags(argv, true);
  const schedule = scheduleOf(bag);
  if (bag.positionals.length > 0) throw new UsageError("routine add takes no positional arguments");
  if (bag.bot === undefined || bag.name === undefined || bag.prompt === undefined || schedule === undefined) {
    throw new UsageError(
      "routine add needs --bot, --name, --prompt, and one schedule: --every <minutes>, --once <iso>, or --days <list> --at <HH:MM> --tz <zone>",
    );
  }
  return {
    action: "add",
    bot: bag.bot,
    name: bag.name,
    prompt: bag.prompt,
    schedule,
    ...(bag.id === undefined ? {} : { id: bag.id }),
    ...(bag.enabled === undefined ? {} : { enabled: bag.enabled }),
    ...(bag.tier === undefined ? {} : { tier: bag.tier }),
    ...(bag.precheck === undefined ? {} : { precheck: bag.precheck }),
  };
}

function parseEdit(argv: readonly string[]): RoutineArgs {
  const bag = parseFlags(argv, true);
  if (bag.id !== undefined) throw new UsageError("routine edit does not take --id");
  if (bag.bot !== undefined) throw new UsageError("routine edit does not take --bot");
  const schedule = scheduleOf(bag);
  const [id, ...extraIds] = bag.positionals;
  if (id === undefined || extraIds.length > 0) throw new UsageError("usage: classify routine edit <id>");
  return {
    action: "edit",
    id,
    ...(bag.name === undefined ? {} : { name: bag.name }),
    ...(bag.prompt === undefined ? {} : { prompt: bag.prompt }),
    ...(bag.enabled === undefined ? {} : { enabled: bag.enabled }),
    ...(schedule === undefined ? {} : { schedule }),
    ...(bag.tier === undefined ? {} : { tier: bag.tier }),
    ...(bag.precheck === undefined ? {} : { precheck: bag.precheck }),
  };
}

function parseRm(argv: readonly string[]): RoutineArgs {
  if (argv.some((token) => token.startsWith("-"))) throw new UsageError("usage: classify routine rm <id>");
  const [id, ...extra] = argv;
  if (id === undefined || id.length === 0 || extra.length > 0) throw new UsageError("usage: classify routine rm <id>");
  return { action: "rm", id };
}

function parseRun(argv: readonly string[]): RoutineArgs {
  if (argv.some((token) => token.startsWith("-"))) throw new UsageError("usage: classify routine run <id>");
  const [id, ...extra] = argv;
  if (id === undefined || id.length === 0 || extra.length > 0) throw new UsageError("usage: classify routine run <id>");
  return { action: "run", id };
}

function scheduleOf(bag: Bag): Schedule | undefined {
  const forms = [bag.every !== undefined, bag.once !== undefined, bag.weekly].filter(Boolean).length;
  if (forms > 1) throw new UsageError("pass one schedule: --every, --once, or --days --at --tz");
  if (!bag.weekly) {
    if (bag.every !== undefined) return { kind: "every", minutes: bag.every };
    if (bag.once !== undefined) return { kind: "once", at: bag.once };
    return undefined;
  }
  if (bag.days === undefined || bag.times.length === 0 || bag.tz === undefined) {
    throw new UsageError("a weekly schedule needs --days, --at, and --tz");
  }
  return { kind: "weekly", days: bag.days, times: bag.times, tz: bag.tz };
}

function parseFlags(argv: readonly string[], scheduleHint: boolean): Bag {
  const bag: Bag = { times: [], weekly: false, positionals: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--bot" || token.startsWith("--bot=")) {
      const read = readOption(argv, index, "--bot");
      bag.bot = single(bag.bot, "--bot", read.value);
      index = read.index;
      continue;
    }
    if (token === "--name" || token.startsWith("--name=")) {
      const read = readOption(argv, index, "--name");
      bag.name = single(bag.name, "--name", read.value);
      index = read.index;
      continue;
    }
    if (token === "--prompt" || token.startsWith("--prompt=")) {
      const read = readOption(argv, index, "--prompt");
      bag.prompt = single(bag.prompt, "--prompt", read.value);
      index = read.index;
      continue;
    }
    if (token === "--id" || token.startsWith("--id=")) {
      const read = readOption(argv, index, "--id");
      bag.id = single(bag.id, "--id", read.value);
      index = read.index;
      continue;
    }
    if (token === "--tier" || token.startsWith("--tier=")) {
      const read = readOption(argv, index, "--tier");
      if (bag.tier !== undefined) throw new UsageError("repeat --tier");
      bag.tier = tierOf(read.value);
      index = read.index;
      continue;
    }
    if (token === "--no-tier") {
      if (bag.tier !== undefined) throw new UsageError("--tier and --no-tier cannot be combined");
      bag.tier = null;
      continue;
    }
    if (token === "--precheck" || token.startsWith("--precheck=")) {
      const read = readOption(argv, index, "--precheck");
      if (bag.precheck !== undefined) throw new UsageError("repeat --precheck");
      bag.precheck = read.value;
      index = read.index;
      continue;
    }
    if (token === "--no-precheck") {
      if (bag.precheck !== undefined) throw new UsageError("--precheck and --no-precheck cannot be combined");
      bag.precheck = null;
      continue;
    }
    if (token === "--enabled" || token.startsWith("--enabled=")) {
      const read = readOption(argv, index, "--enabled");
      if (bag.enabled !== undefined) throw new UsageError("repeat --enabled");
      bag.enabled = parseEnabled(read.value);
      index = read.index;
      continue;
    }
    if (token === "--every" || token.startsWith("--every=")) {
      const read = readOption(argv, index, "--every");
      if (bag.every !== undefined) throw new UsageError("repeat --every");
      bag.every = parseEvery(read.value);
      index = read.index;
      continue;
    }
    if (token === "--once" || token.startsWith("--once=")) {
      const read = readOption(argv, index, "--once");
      if (bag.once !== undefined) throw new UsageError("repeat --once");
      bag.once = parseOnce(read.value);
      index = read.index;
      continue;
    }
    if (token === "--days" || token.startsWith("--days=")) {
      const read = readOption(argv, index, "--days");
      if (bag.days !== undefined) throw new UsageError("repeat --days");
      bag.days = parseDays(read.value);
      bag.weekly = true;
      index = read.index;
      continue;
    }
    if (token === "--at" || token.startsWith("--at=")) {
      const read = readOption(argv, index, "--at");
      bag.times.push(parseAt(read.value, bag.times));
      bag.weekly = true;
      index = read.index;
      continue;
    }
    if (token === "--tz" || token.startsWith("--tz=")) {
      const read = readOption(argv, index, "--tz");
      bag.tz = single(bag.tz, "--tz", read.value);
      bag.weekly = true;
      index = read.index;
      continue;
    }
    if (token.startsWith("-")) {
      throw new UsageError(
        scheduleHint ? `unknown flag ${token}; schedule flags are --every, --once, --days, --at, and --tz` : `unknown option ${token}`,
      );
    }
    bag.positionals.push(token);
  }
  return bag;
}

function single(current: string | undefined, flag: string, value: string): string {
  if (current !== undefined) throw new UsageError(`repeat ${flag}`);
  if (value.length === 0) throw new UsageError(`missing value for ${flag}`);
  return value;
}

function tierOf(value: string): TaskTierName {
  if ((TASK_TIERS as readonly string[]).includes(value)) return value as TaskTierName;
  throw new UsageError(`--tier must be one of ${TASK_TIERS.join(", ")}`);
}

function parseEnabled(value: string): boolean {
  if (value === "true") return true;
  if (value === "false") return false;
  throw new UsageError("--enabled must be true or false");
}

function parseEvery(value: string): number {
  if (!/^[0-9]+$/.test(value)) throw new UsageError("--every must be an integer from 1 to 10080");
  const minutes = Number(value);
  if (minutes < 1 || minutes > 10080) throw new UsageError("--every must be an integer from 1 to 10080");
  return minutes;
}

function parseOnce(value: string): string {
  if (!TIMESTAMP.test(value)) throw new UsageError("--once must be an ISO 8601 date and time");
  return value;
}

function parseDays(value: string): number[] {
  const days: number[] = [];
  const seen = new Set<number>();
  for (const part of value.split(",")) {
    const day = dayNumber(part.trim());
    if (seen.has(day)) throw new UsageError("repeat day");
    seen.add(day);
    days.push(day);
  }
  return days;
}

function dayNumber(token: string): number {
  const named = DAY_NAMES.findIndex((name) => name === token);
  if (named >= 0) return named;
  if (/^[0-6]$/.test(token)) return Number(token);
  throw new UsageError(`unknown day ${token}`);
}

function parseAt(value: string, times: readonly Clock[]): Clock {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (match === null) throw new UsageError("--at must be HH:MM");
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour > 23 || minute > 59) {
    throw new UsageError("--at must be HH:MM");
  }
  if (times.some((time) => time.hour === hour && time.minute === minute)) throw new UsageError("repeat time");
  return { hour, minute };
}

function formatRoutines(routines: readonly Routine[]): string {
  if (routines.length === 0) return "";
  return `${routines
    .map(
      (item) =>
        `${item.id}  ${item.name}  ${item.enabled ? "on" : "off"}  ${item.nextRunAt ?? ""}  ${formatLastRun(item)}`,
    )
    .join("\n")}\n`;
}

function formatLastRun(routine: Routine): string {
  if (routine.lastRun === undefined) return "last -";
  return `last ${routine.lastRun.result} ${routine.lastRun.at}`;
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
