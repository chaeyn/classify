import { randomUUID } from "node:crypto";
import { FeatureMissingError, type Params, type Result, type TeamRoutingRule } from "@chaeyn/classify-protocol";
import { DaemonError, UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";

export type TeamRoutingArgs =
  | { readonly action: "ls"; readonly team?: string }
  | { readonly action: "add"; readonly bot: string; readonly about: string; readonly team?: string }
  | { readonly action: "edit"; readonly old: string; readonly bot?: string; readonly about?: string; readonly team?: string }
  | { readonly action: "rm"; readonly old: string; readonly team?: string };

export const TEAM_ROUTING_USAGE = `  team routing ls [--team <id>]        show the team's routing rules
  team routing add --bot <bot> <about> [--team <id>]
                                       add a routing rule; <about> is a phrase or comma-separated keywords
  team routing edit --old <text> [--bot <bot>] [<about>] [--team <id>]
                                       change a routing rule
  team routing rm --old <text> [--team <id>]
                                       remove a routing rule
`;

const COMMAND_USAGE = "usage: classify team routing ls | add | edit | rm";
const LS_USAGE = "usage: classify team routing ls [--team <id>]";
const ADD_USAGE = "usage: classify team routing add --bot <bot> <about> [--team <id>]";
const EDIT_USAGE = "usage: classify team routing edit --old <text> [--bot <bot>] [<about>] [--team <id>]";
const RM_USAGE = "usage: classify team routing rm --old <text> [--team <id>]";

export function parseTeamRoutingArgs(argv: readonly string[]): TeamRoutingArgs {
  const [action, ...rest] = argv;
  if (action === "ls") {
    const flags = readFlags(rest, LS_USAGE);
    if (flags.old !== undefined || flags.bot !== undefined || flags.words.length > 0) throw new UsageError(LS_USAGE);
    return { action: "ls", ...(flags.team === undefined ? {} : { team: flags.team }) };
  }
  if (action === "add") {
    const flags = readFlags(rest, ADD_USAGE);
    const about = flags.words.join(" ").trim();
    if (flags.bot === undefined || flags.old !== undefined || about.length === 0) throw new UsageError(ADD_USAGE);
    return {
      action: "add",
      bot: flags.bot,
      about,
      ...(flags.team === undefined ? {} : { team: flags.team }),
    };
  }
  if (action === "edit") {
    const flags = readFlags(rest, EDIT_USAGE);
    const about = flags.words.join(" ").trim();
    if (flags.old === undefined || (flags.bot === undefined && about.length === 0)) throw new UsageError(EDIT_USAGE);
    return {
      action: "edit",
      old: flags.old,
      ...(flags.bot === undefined ? {} : { bot: flags.bot }),
      ...(about.length === 0 ? {} : { about }),
      ...(flags.team === undefined ? {} : { team: flags.team }),
    };
  }
  if (action === "rm") {
    const flags = readFlags(rest, RM_USAGE);
    if (flags.old === undefined || flags.bot !== undefined || flags.words.length > 0) throw new UsageError(RM_USAGE);
    return { action: "rm", old: flags.old, ...(flags.team === undefined ? {} : { team: flags.team }) };
  }
  throw new UsageError(COMMAND_USAGE);
}

export async function runTeamRouting(
  args: TeamRoutingArgs,
  socketPath: string,
  env?: NodeJS.ProcessEnv,
): Promise<string> {
  if (args.action === "ls") {
    const read = await routingCall(
      socketPath,
      "team.routing.read",
      args.team === undefined ? {} : { team: args.team },
      env,
    );
    return formatRoutingRules(read.rules, read.tokens, read.cap);
  }
  const key = randomUUID();
  const team = args.team === undefined ? {} : { team: args.team };
  const result =
    args.action === "add"
      ? await routingCall(socketPath, "team.routing.change", { op: "add", key, bot: args.bot, about: args.about, ...team }, env)
      : args.action === "edit"
        ? await routingCall(
            socketPath,
            "team.routing.change",
            {
              op: "edit",
              key,
              old: args.old,
              ...(args.bot === undefined ? {} : { bot: args.bot }),
              ...(args.about === undefined ? {} : { about: args.about }),
              ...team,
            },
            env,
          )
        : await routingCall(socketPath, "team.routing.change", { op: "remove", key, old: args.old, ...team }, env);
  return formatRoutingRules(result.rules, result.tokens, result.cap);
}

function formatRoutingRules(rules: readonly TeamRoutingRule[], tokens: number, cap: number): string {
  const lines = rules.map((rule) => {
    const date = rule.date === null ? "" : ` (as of ${rule.date})`;
    const learned = rule.learned ? " learned" : "";
    const unused = rule.active ? "" : " not used";
    return `- ${rule.text}${date}${learned}${unused}\n`;
  });
  return `${lines.join("")}${lines.length === 0 ? "no rules\n" : ""}${String(tokens)} of ${String(cap)} tokens\n`;
}

async function routingCall<M extends "team.routing.read" | "team.routing.change">(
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
  readonly bot?: string;
  readonly words: readonly string[];
}

function readFlags(argv: readonly string[], usage: string): Flags {
  let team: string | undefined;
  let old: string | undefined;
  let bot: string | undefined;
  const words: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--team" || token === "--old" || token === "--bot") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("-")) throw new UsageError(usage);
      index += 1;
      if (token === "--team") {
        if (team !== undefined) throw new UsageError(usage);
        team = value;
      } else if (token === "--old") {
        if (old !== undefined) throw new UsageError(usage);
        old = value;
      } else {
        if (bot !== undefined) throw new UsageError(usage);
        bot = value;
      }
      continue;
    }
    if (token.startsWith("-")) throw new UsageError(usage);
    words.push(token);
  }
  return {
    ...(team === undefined ? {} : { team }),
    ...(old === undefined ? {} : { old }),
    ...(bot === undefined ? {} : { bot }),
    words,
  };
}
