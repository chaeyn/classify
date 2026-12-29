import { randomUUID } from "node:crypto";
import { FeatureMissingError, type BotApplyChange, type Conversation, type TeamRoute, type TeamRouteLogRow } from "@chaeyn/classify-protocol";
import { DaemonError, UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";
import {
  parseTeamMemoryArgs,
  runTeamMemory,
  TEAM_MEMORY_USAGE,
  type TeamMemoryArgs,
} from "./team-memory.js";
import {
  parseTeamRoutingArgs,
  runTeamRouting,
  TEAM_ROUTING_USAGE,
  type TeamRoutingArgs,
} from "./team-routing.js";

export type TeamArgs =
  | {
      readonly action: "add";
      readonly id: string;
      readonly title: string;
      readonly coordinator: string;
      readonly members: readonly string[];
    }
  | {
      readonly action: "set";
      readonly id: string;
      readonly title?: string;
      readonly coordinator?: string;
      readonly members?: readonly string[];
    }
  | { readonly action: "rm"; readonly ids: readonly string[] }
  | { readonly action: "reroute"; readonly post: string; readonly bot: string }
  | { readonly action: "handoff"; readonly bot: string }
  | { readonly action: "plan-cancel"; readonly post: string }
  | {
      readonly action: "route-log";
      readonly since?: string;
      readonly format: "text" | "json" | "jsonl";
    }
  | { readonly action: "memory"; readonly memory: TeamMemoryArgs }
  | { readonly action: "routing"; readonly routing: TeamRoutingArgs };

export const TEAM_USAGE = `  team add <id> --title <title> --coordinator <bot> --member <bot> [--member <bot> ...]
                                       add a team
  team set <id> [--title <title>] [--coordinator <bot>] [--member <bot> ...]
                                       change a team
  team rm <id> [<id> ...]              delete teams; several ids share one approval card
  team reroute <post> <bot>            let another member answer a team post
  team handoff <bot>                   hand the team post you answer to another member
  team plan cancel <post>              cancel the running or paused team plan for a post
  team route-log [--since <date>] [--json|--jsonl]
                                       print stored team routing decisions
${TEAM_MEMORY_USAGE}${TEAM_ROUTING_USAGE}`;

const ADD_USAGE = "usage: classify team add <id> --title <title> --coordinator <bot> --member <bot>";
const SET_USAGE = "usage: classify team set <id> [--title <title>] [--coordinator <bot>] [--member <bot>]";
const RM_USAGE = "usage: classify team rm <id> [<id> ...]";
const REROUTE_USAGE = "usage: classify team reroute <post> <bot>";
const HANDOFF_USAGE = "usage: classify team handoff <bot>";
const PLAN_CANCEL_USAGE = "usage: classify team plan cancel <post>";
const ROUTE_LOG_USAGE = "usage: classify team route-log [--since <date>] [--json | --jsonl]";

export function parseTeamArgs(argv: readonly string[]): TeamArgs {
  const [action, ...rest] = argv;
  if (action === "add") return parseAdd(rest);
  if (action === "set") return parseSet(rest);
  if (action === "rm") return parseRm(rest);
  if (action === "reroute") return parseReroute(rest);
  if (action === "handoff") return parseHandoff(rest);
  if (action === "plan") return parsePlan(rest);
  if (action === "route-log") return parseRouteLog(rest);
  if (action === "memory") return { action: "memory", memory: parseTeamMemoryArgs(rest) };
  if (action === "routing") return { action: "routing", routing: parseTeamRoutingArgs(rest) };
  throw new UsageError("usage: classify team add | set | rm | reroute | handoff | plan cancel | route-log | memory | routing");
}

export async function runTeam(args: TeamArgs, socketPath: string, env?: NodeJS.ProcessEnv): Promise<string> {
  if (args.action === "memory") return runTeamMemory(args.memory, socketPath, env);
  if (args.action === "routing") return runTeamRouting(args.routing, socketPath, env);
  if (args.action === "add") {
    const conversation = await callMethod(
      socketPath,
      "team.create",
      {
        id: args.id,
        title: args.title,
        coordinator: args.coordinator,
        members: dedupe([args.coordinator, ...args.members]),
      },
      undefined,
      env,
    );
    return formatTeam(conversation);
  }
  if (args.action === "set") {
    const conversation = await callMethod(
      socketPath,
      "team.update",
      {
        id: args.id,
        key: randomUUID(),
        ...(args.title === undefined ? {} : { title: args.title }),
        ...(args.coordinator === undefined ? {} : { coordinator: args.coordinator }),
        ...(args.members === undefined ? {} : { members: args.members }),
      },
      undefined,
      env,
    );
    return formatTeam(conversation);
  }
  if (args.action === "reroute") {
    const route = await callMethod(socketPath, "team.reroute", { post: args.post, bot: args.bot, key: randomUUID() }, undefined, env);
    return formatRoute(route);
  }
  if (args.action === "handoff") {
    const route = await callMethod(socketPath, "team.handoff", { bot: args.bot, key: randomUUID() }, undefined, env).catch(
      (error: unknown) => {
        if (error instanceof DaemonError && error.code === "unknown_method") {
          throw new FeatureMissingError({ side: "server", feature: "team.handoff" });
        }
        throw error;
      },
    );
    return formatRoute(route);
  }
  if (args.action === "plan-cancel") {
    await callMethod(socketPath, "team.plan.cancel", { post: args.post, key: randomUUID() }, undefined, env).catch(
      (error: unknown) => {
        if (error instanceof DaemonError && error.code === "unknown_method") {
          throw new FeatureMissingError({ side: "server", feature: "team.plan.cancel" });
        }
        throw error;
      },
    );
    return `cancelled ${args.post}\n`;
  }
  if (args.action === "route-log") {
    const { rows } = await callMethod(
      socketPath,
      "team.routeLog",
      args.since === undefined ? {} : { since: args.since },
      undefined,
      env,
    ).catch((error: unknown) => {
      if (error instanceof DaemonError && error.code === "unknown_method") {
        throw new FeatureMissingError({ side: "server", feature: "team.routeLog" });
      }
      throw error;
    });
    return formatRouteLog(rows, args.format);
  }
  if (args.ids.length === 1) {
    const id = args.ids[0] ?? "";
    await callMethod(socketPath, "team.delete", { id, key: randomUUID() }, undefined, env);
    return `removed ${id}\n`;
  }
  const changes: readonly BotApplyChange[] = args.ids.map((id) => ({ method: "team.delete", id }));
  try {
    const result = await callMethod(socketPath, "bot.apply", { key: randomUUID(), changes }, undefined, env);
    return result.applied
      .map((entry) => (entry.method === "team.update" ? `updated ${entry.id}\n` : `removed ${entry.id}\n`))
      .join("");
  } catch (error) {
    if (error instanceof DaemonError && error.code === "unknown_method") {
      throw new FeatureMissingError({ side: "server", feature: "bot.apply" });
    }
    throw error;
  }
}

function parseAdd(argv: readonly string[]): TeamArgs {
  const flags = readFlags(argv, ADD_USAGE);
  if (flags.id === undefined || flags.extra.length > 0 || flags.title === undefined || flags.coordinator === undefined) {
    throw new UsageError(ADD_USAGE);
  }
  if (flags.member === undefined || flags.member.length === 0) throw new UsageError(ADD_USAGE);
  return { action: "add", id: flags.id, title: flags.title, coordinator: flags.coordinator, members: flags.member };
}

function parseSet(argv: readonly string[]): TeamArgs {
  const flags = readFlags(argv, SET_USAGE);
  if (flags.id === undefined || flags.extra.length > 0) throw new UsageError(SET_USAGE);
  const members =
    flags.member === undefined
      ? undefined
      : flags.coordinator === undefined
        ? dedupe(flags.member)
        : dedupe([flags.coordinator, ...flags.member]);
  return {
    action: "set",
    id: flags.id,
    ...(flags.title === undefined ? {} : { title: flags.title }),
    ...(flags.coordinator === undefined ? {} : { coordinator: flags.coordinator }),
    ...(members === undefined ? {} : { members }),
  };
}

function parseRm(argv: readonly string[]): TeamArgs {
  if (argv.length === 0 || argv.some((id) => id.startsWith("-"))) throw new UsageError(RM_USAGE);
  return { action: "rm", ids: argv };
}

function parseReroute(argv: readonly string[]): TeamArgs {
  const [post, bot, ...extra] = argv;
  if (post === undefined || bot === undefined || post.startsWith("-") || bot.startsWith("-") || extra.length > 0) {
    throw new UsageError(REROUTE_USAGE);
  }
  return { action: "reroute", post, bot };
}

function parseHandoff(argv: readonly string[]): TeamArgs {
  const [bot, ...extra] = argv;
  if (bot === undefined || bot.startsWith("-") || extra.length > 0) throw new UsageError(HANDOFF_USAGE);
  return { action: "handoff", bot };
}

function parsePlan(argv: readonly string[]): TeamArgs {
  const [sub, post, ...extra] = argv;
  if (sub !== "cancel" || post === undefined || post.startsWith("-") || extra.length > 0) {
    throw new UsageError(PLAN_CANCEL_USAGE);
  }
  return { action: "plan-cancel", post };
}

function parseRouteLog(argv: readonly string[]): TeamArgs {
  let since: string | undefined;
  let format: "text" | "json" | "jsonl" = "text";
  let sawFormat = false;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--since") {
      const value = argv[index + 1];
      if (value === undefined || since !== undefined) throw new UsageError(ROUTE_LOG_USAGE);
      index += 1;
      since = parseSince(value, ROUTE_LOG_USAGE);
      continue;
    }
    if (token === "--json" || token === "--jsonl") {
      if (sawFormat) throw new UsageError(ROUTE_LOG_USAGE);
      sawFormat = true;
      format = token === "--json" ? "json" : "jsonl";
      continue;
    }
    throw new UsageError(ROUTE_LOG_USAGE);
  }
  return { action: "route-log", ...(since === undefined ? {} : { since }), format };
}

export function parseSince(value: string, usage: string): string {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (day !== null) {
    const year = Number(day[1]);
    const month = Number(day[2]);
    const dateDay = Number(day[3]);
    const parsed = new Date(year, month - 1, dateDay);
    if (parsed.getFullYear() !== year || parsed.getMonth() !== month - 1 || parsed.getDate() !== dateDay) {
      throw new UsageError(usage);
    }
    return parsed.toISOString();
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw new UsageError(usage);
  return parsed.toISOString();
}

export function formatRouteLog(rows: readonly TeamRouteLogRow[], format: "text" | "json" | "jsonl"): string {
  if (format === "json") return `${JSON.stringify(rows, null, 2)}\n`;
  if (format === "jsonl") return rows.length === 0 ? "" : `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`;
  return rows
    .map((row) => {
      const roles = row.roles.map((item) => `${item.bot}:${item.role}`).join(",");
      const corrections =
        row.corrections.length === 0
          ? ""
          : ` corrections=${row.corrections.map((item) => (item.source === undefined ? item.bot : `${item.source}:${item.bot}`)).join(",")}`;
      return `${row.createdAt}  ${row.post}  ${row.conversation}  ${row.backend}  ${roles}${corrections}\n`;
    })
    .join("");
}

function formatRoute(route: TeamRoute): string {
  return route.roles.map((item) => `${item.bot}  ${item.role}\n`).join("");
}

interface Flags {
  readonly id?: string;
  readonly title?: string;
  readonly coordinator?: string;
  readonly member?: readonly string[];
  readonly extra: readonly string[];
}

function readFlags(argv: readonly string[], usage: string): Flags {
  let id: string | undefined;
  let title: string | undefined;
  let coordinator: string | undefined;
  const member: string[] = [];
  let sawMember = false;
  const extra: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--title" || token === "--coordinator" || token === "--member") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("-")) throw new UsageError(usage);
      index += 1;
      if (token === "--title") {
        if (title !== undefined) throw new UsageError(usage);
        title = value;
      } else if (token === "--coordinator") {
        if (coordinator !== undefined) throw new UsageError(usage);
        coordinator = value;
      } else {
        sawMember = true;
        member.push(value);
      }
      continue;
    }
    if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
    if (id === undefined) id = token;
    else extra.push(token);
  }
  return {
    ...(id === undefined ? {} : { id }),
    ...(title === undefined ? {} : { title }),
    ...(coordinator === undefined ? {} : { coordinator }),
    ...(sawMember ? { member } : {}),
    extra,
  };
}

function dedupe(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    unique.push(id);
  }
  return unique;
}

function formatTeam(conversation: Conversation): string {
  const lines = [`${conversation.id}  ${conversation.title ?? ""}\n`];
  for (const member of conversation.members ?? []) lines.push(`${member.bot}  ${member.role}\n`);
  return lines.join("");
}
