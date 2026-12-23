import { randomUUID } from "node:crypto";
import { SOUL_CAP, SOUL_HEADINGS, SOUL_SECTIONS, type SoulChange, type SoulSection } from "@chaeyn/classify-protocol";
import { UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";
import type { CliResult, RunOptions } from "./run.js";

export type SoulArgs =
  | { readonly action: "show"; readonly bot?: string }
  | { readonly action: "history"; readonly bot?: string }
  | { readonly action: "set"; readonly section: SoulSection; readonly text: string }
  | { readonly action: "revert"; readonly bot: string; readonly change: string }
  | { readonly action: "approve" | "deny"; readonly bot: string; readonly change: string };

export const SOUL_USAGE = `  soul [show] [--bot <id>]             show a bot's SOUL (spec 0055)
  soul set <section> <text>            replace a section of your own SOUL (in a bot turn);
                                       section: ${SOUL_SECTIONS.join(", ")}
  soul history [--bot <id>]            list SOUL changes, newest first
  soul revert <bot> <change>           undo an applied SOUL change
  soul approve|deny <bot> <change>     decide a SOUL change that waits for approval
`;

export function parseSoulArgs(argv: readonly string[]): SoulArgs {
  const [first, ...rest] = argv;
  if (first === undefined || first === "show" || first === "--bot" || first.startsWith("--bot=")) {
    const bot = botFlag(first === "show" ? rest : argv, "soul show");
    return bot === undefined ? { action: "show" } : { action: "show", bot };
  }
  if (first === "history") {
    const bot = botFlag(rest, "soul history");
    return bot === undefined ? { action: "history" } : { action: "history", bot };
  }
  if (first === "set") {
    const [name, ...words] = rest;
    const section = SOUL_SECTIONS.find((item) => item === name);
    if (section === undefined) throw new UsageError(`usage: classify soul set <section> <text>; section is one of ${SOUL_SECTIONS.join(", ")}`);
    const text = words.join(" ").trim();
    if (Buffer.byteLength(text, "utf8") > SOUL_CAP) throw new UsageError(`the text is over ${String(SOUL_CAP)} bytes`);
    return { action: "set", section, text };
  }
  if (first === "revert" || first === "approve" || first === "deny") {
    const [bot, change, ...extra] = rest;
    if (bot === undefined || change === undefined || extra.length > 0 || bot.startsWith("-") || change.startsWith("-")) {
      throw new UsageError(`usage: classify soul ${first} <bot> <change>`);
    }
    return { action: first, bot, change };
  }
  throw new UsageError(`unknown soul command ${first}`);
}

export async function runSoul(args: SoulArgs, socketPath: string, options: RunOptions): Promise<CliResult> {
  const env = options.env;
  switch (args.action) {
    case "show": {
      const soul = await callMethod(socketPath, "bot.soul.get", args.bot === undefined ? {} : { id: args.bot }, undefined, env);
      return { exitCode: 0, stdout: `${soul.text.trimEnd()}\n\n${String(soul.bytes)} of ${String(soul.cap)} bytes\n`, stderr: "" };
    }
    case "history": {
      const listed = await callMethod(socketPath, "bot.soul.history", args.bot === undefined ? {} : { id: args.bot }, undefined, env);
      return { exitCode: 0, stdout: formatChanges(listed.changes), stderr: "" };
    }
    case "set": {
      const { change } = await callMethod(
        socketPath,
        "bot.soul.update",
        { section: args.section, text: args.text, key: randomUUID() },
        undefined,
        env,
      );
      const heading = SOUL_HEADINGS[change.section];
      const line = change.status === "pending" ? `${heading} waits for the person's approval (${change.id})` : `${heading} updated (${change.id})`;
      return { exitCode: 0, stdout: `${line}\n`, stderr: "" };
    }
    case "revert": {
      const { change } = await callMethod(socketPath, "bot.soul.revert", { id: args.bot, change: args.change, key: randomUUID() }, undefined, env);
      return { exitCode: 0, stdout: `reverted ${SOUL_HEADINGS[change.section]} (${change.id})\n`, stderr: "" };
    }
    case "approve":
    case "deny": {
      const { change } = await callMethod(
        socketPath,
        "bot.soul.resolve",
        { id: args.bot, change: args.change, decision: args.action, key: randomUUID() },
        undefined,
        env,
      );
      return { exitCode: 0, stdout: `${SOUL_HEADINGS[change.section]}: ${change.status}\n`, stderr: "" };
    }
  }
}

function formatChanges(changes: readonly SoulChange[]): string {
  if (changes.length === 0) return "no SOUL changes\n";
  return changes
    .map((change) => `${change.id}  ${change.createdAt}  ${SOUL_HEADINGS[change.section]}  ${change.source}  ${change.status}  ${oneLine(change.after)}\n`)
    .join("");
}

function oneLine(value: string): string {
  const line = value.replace(/\s+/g, " ").trim();
  if (line.length === 0) return "(empty)";
  return line.length <= 60 ? line : `${line.slice(0, 59)}…`;
}

function botFlag(argv: readonly string[], usage: string): string | undefined {
  if (argv.length === 0) return undefined;
  const [token, next, ...extra] = argv;
  if (token !== undefined && token.startsWith("--bot=") && next === undefined) {
    const value = token.slice("--bot=".length);
    if (value.length > 0) return value;
  }
  if (token === "--bot" && next !== undefined && next.length > 0 && !next.startsWith("-") && extra.length === 0) return next;
  throw new UsageError(`usage: classify ${usage} [--bot <id>]`);
}
