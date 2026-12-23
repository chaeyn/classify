import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { botTeams, parse, type BotAppearance, type BotTeam, type ClientPrefs } from "@chaeyn/classify-protocol";
import { UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";

export type PrefsArgs =
  | { readonly action: "get" }
  | { readonly action: "pin"; readonly bot: string }
  | { readonly action: "unpin"; readonly bot: string }
  | { readonly action: "pins"; readonly bots: readonly string[] }
  | { readonly action: "hidden.list" }
  | { readonly action: "hidden.set"; readonly bots: readonly string[] }
  | { readonly action: "teams"; readonly source: { readonly json: string } | { readonly file: string } }
  | {
      readonly action: "appearance";
      readonly bot: string;
      readonly avatarId?: string;
      readonly colorSlot?: number;
      readonly displayName?: string;
      readonly clear: boolean;
    };

export const PREFS_USAGE = `  prefs get                            print pinned bots, hidden bots, teams, and bot appearance
  prefs pin <bot> | unpin <bot>        pin a bot at the end, or unpin it
  prefs pins [<bot> ...]               replace the pinned bots in this order; none clears
  prefs hidden ls                      print the hidden bots in order
  prefs hidden set [<bot> ...]         replace the hidden bots in this order; none clears
  prefs teams --json <json> | --file <path>
                                       replace the teams with a JSON array
  prefs appearance <bot> [--avatar <id>] [--color <slot>] [--name <text>] | --clear
                                       set or clear a bot's icon, colour, and display name
`;

const TEAMS_USAGE = "usage: classify prefs teams --json <json> | --file <path>";
const APPEARANCE_USAGE = "usage: classify prefs appearance <bot> [--avatar <id>] [--color <slot>] [--name <text>] | --clear";

export function parsePrefsArgs(argv: readonly string[]): PrefsArgs {
  const [action, ...rest] = argv;
  if (action === "get") {
    if (rest.length > 0) throw new UsageError("prefs get takes no arguments");
    return { action };
  }
  if (action === "pin" || action === "unpin") {
    const [bot, ...extra] = rest;
    if (bot === undefined || bot.startsWith("-") || extra.length > 0) throw new UsageError(`usage: classify prefs ${action} <bot>`);
    return { action, bot };
  }
  if (action === "pins") {
    if (rest.some((bot) => bot.startsWith("-"))) throw new UsageError("usage: classify prefs pins [<bot> ...]");
    return { action, bots: rest };
  }
  if (action === "hidden") return parseHidden(rest);
  if (action === "teams" || action === "groups") return parseTeams(rest);
  if (action === "appearance") return parseAppearance(rest);
  throw new UsageError("usage: classify prefs get | pin | unpin | pins | hidden | teams | appearance");
}

export async function runPrefs(args: PrefsArgs, socketPath: string, env?: NodeJS.ProcessEnv): Promise<string> {
  if (args.action === "get") return formatPrefs(await callMethod(socketPath, "prefs.get", {}, undefined, env));
  if (args.action === "pins") return setPins(args.bots, socketPath, env);
  if (args.action === "hidden.list") return formatHidden((await callMethod(socketPath, "prefs.get", {}, undefined, env)).hidden ?? []);
  if (args.action === "hidden.set") return setHidden(args.bots, socketPath, env);
  if (args.action === "pin" || args.action === "unpin") {
    const current = (await callMethod(socketPath, "prefs.get", {}, undefined, env)).pins;
    const rest = current.filter((bot) => bot !== args.bot);
    return setPins(args.action === "pin" ? [...rest, args.bot] : rest, socketPath, env);
  }
  if (args.action === "teams") {
    const teams = await readTeams(args.source);
    const result = await callMethod(socketPath, "prefs.teams.set", { teams, key: randomUUID() }, undefined, env);
    return formatTeams(result.teams);
  }
  const appearance = await callMethod(
    socketPath,
    "prefs.appearance.set",
    {
      bot: args.bot,
      key: randomUUID(),
      ...(args.avatarId === undefined ? {} : { avatarId: args.avatarId }),
      ...(args.colorSlot === undefined ? {} : { colorSlot: args.colorSlot }),
      ...(args.displayName === undefined ? {} : { displayName: args.displayName }),
    },
    undefined,
    env,
  );
  return `${formatAppearance(appearance)}\n`;
}

async function setPins(bots: readonly string[], socketPath: string, env?: NodeJS.ProcessEnv): Promise<string> {
  const result = await callMethod(socketPath, "prefs.pins.set", { pins: [...bots], key: randomUUID() }, undefined, env);
  return formatPins(result.pins);
}

async function setHidden(bots: readonly string[], socketPath: string, env?: NodeJS.ProcessEnv): Promise<string> {
  const result = await callMethod(socketPath, "prefs.hidden.set", { hidden: [...bots], key: randomUUID() }, undefined, env);
  return formatHidden(result.hidden);
}

function parseHidden(argv: readonly string[]): PrefsArgs {
  if (argv.length === 0 || (argv.length === 1 && argv[0] === "ls")) return { action: "hidden.list" };
  const [verb, ...bots] = argv;
  if (verb !== "set" || bots.some((bot) => bot.startsWith("-"))) {
    throw new UsageError("usage: classify prefs hidden ls | set [<bot> ...]");
  }
  return { action: "hidden.set", bots };
}

async function readTeams(source: { readonly json: string } | { readonly file: string }): Promise<readonly BotTeam[]> {
  const raw = "json" in source ? source.json : await readFile(source.file, "utf8");
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new UsageError("prefs teams needs a JSON array");
  }
  const parsed = parse(botTeams, value);
  if (!parsed.ok) {
    const issue = parsed.issues[0];
    throw new UsageError(issue === undefined ? "prefs teams needs a JSON array" : `teams${issue.path}: ${issue.message}`);
  }
  return parsed.value;
}

function parseTeams(argv: readonly string[]): PrefsArgs {
  const [flag, value, ...extra] = argv;
  if (value === undefined || value.length === 0 || extra.length > 0) throw new UsageError(TEAMS_USAGE);
  if (flag === "--json") return { action: "teams", source: { json: value } };
  if (flag === "--file") return { action: "teams", source: { file: value } };
  throw new UsageError(TEAMS_USAGE);
}

function parseAppearance(argv: readonly string[]): PrefsArgs {
  const [bot, ...rest] = argv;
  if (bot === undefined || bot.startsWith("-")) throw new UsageError(APPEARANCE_USAGE);
  let avatarId: string | undefined;
  let colorSlot: number | undefined;
  let displayName: string | undefined;
  let clear = false;
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    if (token === "--clear") {
      clear = true;
      continue;
    }
    const value = rest[index + 1];
    if (value === undefined) throw new UsageError(APPEARANCE_USAGE);
    index += 1;
    if (token === "--avatar" && avatarId === undefined) avatarId = value;
    else if (token === "--name" && displayName === undefined) displayName = value;
    else if (token === "--color" && colorSlot === undefined) {
      colorSlot = Number(value);
      if (!Number.isInteger(colorSlot) || colorSlot < 1) throw new UsageError("--color takes a slot number from 1");
    } else throw new UsageError(APPEARANCE_USAGE);
  }
  const fields = avatarId !== undefined || colorSlot !== undefined || displayName !== undefined;
  if (clear === fields) throw new UsageError(APPEARANCE_USAGE);
  return {
    action: "appearance",
    bot,
    clear,
    ...(avatarId === undefined ? {} : { avatarId }),
    ...(colorSlot === undefined ? {} : { colorSlot }),
    ...(displayName === undefined ? {} : { displayName }),
  };
}

function formatPrefs(clientPrefs: ClientPrefs): string {
  const appearance = clientPrefs.appearance.map((entry) => `  ${formatAppearance(entry)}\n`).join("");
  return `${formatPins(clientPrefs.pins)}${formatHidden(clientPrefs.hidden ?? [])}${formatTeams(clientPrefs.teams ?? clientPrefs.groups)}appearance:${appearance.length === 0 ? " -\n" : `\n${appearance}`}`;
}

function formatPins(pins: readonly string[]): string {
  return `pins: ${pins.length === 0 ? "-" : pins.join(", ")}\n`;
}

function formatHidden(hidden: readonly string[]): string {
  return `hidden: ${hidden.length === 0 ? "-" : hidden.join(", ")}\n`;
}

function formatTeams(teams: readonly BotTeam[]): string {
  if (teams.length === 0) return "teams: -\n";
  return `teams:\n${teams.map((team) => `  ${team.id}  ${team.name}  ${team.memberIds.join(", ")}\n`).join("")}`;
}

function formatAppearance(entry: BotAppearance): string {
  const parts = [
    entry.avatarId === undefined ? null : `avatar ${entry.avatarId}`,
    entry.colorSlot === undefined ? null : `color ${String(entry.colorSlot)}`,
    entry.displayName === undefined ? null : `name ${entry.displayName}`,
  ].filter((part) => part !== null);
  return `${entry.bot}  ${parts.length === 0 ? "default" : parts.join("  ")}`;
}
