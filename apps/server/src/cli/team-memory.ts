import { randomUUID } from "node:crypto";
import { FeatureMissingError, type Params, type Result, type TeamMemoryRule } from "@chaeyn/classify-protocol";
import { DaemonError, UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";

export type TeamMemoryArgs =
  | { readonly action: "ls"; readonly team?: string }
  | { readonly action: "add"; readonly text: string; readonly team?: string }
  | { readonly action: "edit"; readonly old: string; readonly text: string; readonly team?: string }
  | { readonly action: "rm"; readonly old: string; readonly team?: string };

export const TEAM_MEMORY_USAGE = `  team memory ls [--team <id>]         show the team's rules
  team memory add <rule> [--team <id>]
                                       add a team rule
  team memory edit --old <text> <rule> [--team <id>]
                                       change a team rule
  team memory rm --old <text> [--team <id>]
                                       remove a team rule
`;

const COMMAND_USAGE = "usage: classify team memory ls | add | edit | rm";
const LS_USAGE = "usage: classify team memory ls [--team <id>]";
const ADD_USAGE = "usage: classify team memory add <rule> [--team <id>]";
const EDIT_USAGE = "usage: classify team memory edit --old <text> <rule> [--team <id>]";
const RM_USAGE = "usage: classify team memory rm --old <text> [--team <id>]";

export function parseTeamMemoryArgs(argv: readonly string[]): TeamMemoryArgs {
  const [action, ...rest] = argv;
  if (action === "ls") {
    const flags = readFlags(rest, LS_USAGE, false);
    if (flags.old !== undefined || flags.words.length > 0) throw new UsageError(LS_USAGE);
    return { action: "ls", ...(flags.team === undefined ? {} : { team: flags.team }) };
  }
  if (action === "add") {
    const flags = readFlags(rest, ADD_USAGE, false);
    const text = flags.words.join(" ").trim();
    if (text.length === 0) throw new UsageError(ADD_USAGE);
    return { action: "add", text, ...(flags.team === undefined ? {} : { team: flags.team }) };
  }
  if (action === "edit") {
    const flags = readFlags(rest, EDIT_USAGE, true);
    const text = flags.words.join(" ").trim();
    if (flags.old === undefined || text.length === 0) throw new UsageError(EDIT_USAGE);
    return {
      action: "edit",
      old: flags.old,
      text,
      ...(flags.team === undefined ? {} : { team: flags.team }),
    };
  }
  if (action === "rm") {
    const flags = readFlags(rest, RM_USAGE, true);
    if (flags.old === undefined || flags.words.length > 0) throw new UsageError(RM_USAGE);
    return { action: "rm", old: flags.old, ...(flags.team === undefined ? {} : { team: flags.team }) };
  }
  throw new UsageError(COMMAND_USAGE);
}

export async function runTeamMemory(args: TeamMemoryArgs, socketPath: string, env?: NodeJS.ProcessEnv): Promise<string> {
  if (args.action === "ls") {
    const read = await memoryCall(
      socketPath,
      "team.memory.read",
      args.team === undefined ? {} : { team: args.team },
      env,
    );
    return formatTeamRules(read.rules, read.tokens, read.cap);
  }
  const key = randomUUID();
  const result =
    args.action === "add"
      ? await memoryCall(
          socketPath,
          "team.memory.change",
          { op: "add", key, text: args.text, ...(args.team === undefined ? {} : { team: args.team }) },
          env,
        )
      : args.action === "edit"
        ? await memoryCall(
            socketPath,
            "team.memory.change",
            { op: "edit", key, old: args.old, text: args.text, ...(args.team === undefined ? {} : { team: args.team }) },
            env,
          )
        : await memoryCall(
            socketPath,
            "team.memory.change",
            { op: "remove", key, old: args.old, ...(args.team === undefined ? {} : { team: args.team }) },
            env,
          );
  return formatTeamRules(result.rules, result.tokens, result.cap);
}

function formatTeamRules(rules: readonly TeamMemoryRule[], tokens: number, cap: number): string {
  const lines = rules.map((rule) => `- ${rule.text}${rule.date === null ? "" : ` (as of ${rule.date})`}\n`);
  return `${lines.join("")}${lines.length === 0 ? "no rules\n" : ""}${String(tokens)} of ${String(cap)} tokens\n`;
}

async function memoryCall<M extends "team.memory.read" | "team.memory.change">(
  socketPath: string,
  method: M,
  params: Params<M>,
  env: NodeJS.ProcessEnv | undefined,
): Promise<Result<M>> {
  try {
    return await callMethod(socketPath, method, params, undefined, env);
  } catch (error) {
    if (error instanceof DaemonError && error.code === "unknown_method") {
      throw new FeatureMissingError({ side: "server", feature: method });
    }
    throw error;
  }
}

interface Flags {
  readonly team?: string;
  readonly old?: string;
  readonly words: readonly string[];
}

function readFlags(argv: readonly string[], usage: string, allowOld: boolean): Flags {
  let team: string | undefined;
  let old: string | undefined;
  const words: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--team" || token === "--old") {
      if (token === "--old" && !allowOld) throw new UsageError(usage);
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("-")) throw new UsageError(usage);
      index += 1;
      if (token === "--team") {
        if (team !== undefined) throw new UsageError(usage);
        team = value;
      } else {
        if (old !== undefined) throw new UsageError(usage);
        old = value;
      }
      continue;
    }
    if (token.startsWith("-")) throw new UsageError(usage);
    words.push(token);
  }
  return {
    ...(team === undefined ? {} : { team }),
    ...(old === undefined ? {} : { old }),
    words,
  };
}
