import { randomUUID } from "node:crypto";
import type { Wake } from "@chaeyn/classify-protocol";
import { UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";
import type { CliResult, RunOptions } from "./run.js";

export type LaterArgs =
  | { readonly action: "ls"; readonly bot?: string }
  | { readonly action: "rm"; readonly id: string }
  | {
      readonly action: "add";
      readonly note: string;
      readonly bot?: string;
      readonly inMinutes?: number;
      readonly at?: string;
    };

export const LATER_USAGE = `  later --in <minutes> <note>          come back to this conversation later (spec 0037)
  later --at <iso time> <note>         ... at a time; --bot <id> when the user runs it
  later ls [--bot <id>]                list waiting follow-ups
  later rm <id>                        cancel a follow-up
`;

const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

export function parseLaterArgs(argv: readonly string[]): LaterArgs {
  const [first, ...rest] = argv;
  if (first === "ls") {
    const bag = parseFlags(rest);
    if (bag.words.length > 0 || bag.inMinutes !== undefined || bag.at !== undefined) {
      throw new UsageError("later ls takes only --bot");
    }
    return bag.bot === undefined ? { action: "ls" } : { action: "ls", bot: bag.bot };
  }
  if (first === "rm") {
    const [id, ...extra] = rest;
    if (id === undefined || id.startsWith("-") || extra.length > 0) throw new UsageError("usage: classify later rm <id>");
    return { action: "rm", id };
  }
  const bag = parseFlags(argv);
  if ((bag.inMinutes === undefined) === (bag.at === undefined)) {
    throw new UsageError("usage: classify later --in <minutes> <note> | --at <iso time> <note>");
  }
  const note = bag.words.join(" ").trim();
  if (note.length === 0) throw new UsageError("usage: classify later --in <minutes> <note>: the note is missing");
  if (note.length > 1000) throw new UsageError("the note is at most 1000 characters");
  return {
    action: "add",
    note,
    ...(bag.bot === undefined ? {} : { bot: bag.bot }),
    ...(bag.inMinutes === undefined ? {} : { inMinutes: bag.inMinutes }),
    ...(bag.at === undefined ? {} : { at: bag.at }),
  };
}

export async function runLater(args: LaterArgs, socketPath: string, options: RunOptions): Promise<CliResult> {
  switch (args.action) {
    case "ls": {
      const listed = await callMethod(
        socketPath,
        "wake.list",
        args.bot === undefined ? {} : { bot: args.bot },
        undefined,
        options.env,
      );
      return { exitCode: 0, stdout: formatWakes(listed.wakes), stderr: "" };
    }
    case "rm":
      await callMethod(socketPath, "wake.cancel", { id: args.id, key: randomUUID() }, undefined, options.env);
      return { exitCode: 0, stdout: `cancelled ${args.id}\n`, stderr: "" };
    case "add": {
      const wake = await callMethod(
        socketPath,
        "wake.create",
        {
          id: randomUUID(),
          note: args.note,
          ...(args.bot === undefined ? {} : { bot: args.bot }),
          ...(args.inMinutes === undefined ? {} : { inMinutes: args.inMinutes }),
          ...(args.at === undefined ? {} : { at: args.at }),
        },
        undefined,
        options.env,
      );
      return { exitCode: 0, stdout: `${wake.id} at ${wake.dueAt}\n`, stderr: "" };
    }
  }
}

function formatWakes(wakes: readonly Wake[]): string {
  if (wakes.length === 0) return "no follow-ups\n";
  return wakes.map((wake) => `${wake.id}  ${wake.bot}  ${wake.dueAt}  ${oneLine(wake.note ?? "")}\n`).join("");
}

function oneLine(value: string): string {
  const line = value.replace(/\s+/g, " ").trim();
  return line.length <= 80 ? line : `${line.slice(0, 79)}…`;
}

interface Bag {
  bot?: string;
  inMinutes?: number;
  at?: string;
  words: string[];
}

function parseFlags(argv: readonly string[]): Bag {
  const bag: Bag = { words: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    const flag = ["--bot", "--in", "--at"].find((name) => token === name || token.startsWith(`${name}=`));
    if (flag === undefined) {
      if (token.startsWith("-") && bag.words.length === 0) throw new UsageError(`unknown option ${token}`);
      bag.words.push(token);
      continue;
    }
    const read = readOption(argv, index, flag);
    index = read.index;
    if (flag === "--bot") {
      if (bag.bot !== undefined) throw new UsageError("repeat --bot");
      bag.bot = read.value;
    } else if (flag === "--in") {
      if (bag.inMinutes !== undefined) throw new UsageError("repeat --in");
      if (!/^[0-9]+$/.test(read.value)) throw new UsageError("--in takes whole minutes");
      const minutes = Number(read.value);
      if (minutes < 1 || minutes > 43_200) throw new UsageError("--in is 1 to 43200 minutes (30 days)");
      bag.inMinutes = minutes;
    } else {
      if (bag.at !== undefined) throw new UsageError("repeat --at");
      if (!TIMESTAMP.test(read.value) || !Number.isFinite(Date.parse(read.value))) {
        throw new UsageError("--at takes an ISO time such as 2026-01-02T09:00:00Z");
      }
      bag.at = read.value;
    }
  }
  return bag;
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
  if (next === undefined || next.length === 0 || next.startsWith("--")) throw new UsageError(`missing value for ${flag}`);
  return { value: next, index: index + 1 };
}
