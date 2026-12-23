import { randomUUID } from "node:crypto";
import type { HandoffRoute } from "@chaeyn/classify-protocol";
import { UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";
import type { CliResult, RunOptions } from "./run.js";

export type HandoffArgs =
  | { readonly action: "hand" | "keep"; readonly message: string }
  | { readonly action: "hold" | "release"; readonly message: string }
  | { readonly action: "undo"; readonly message: string; readonly bot: string };

export const HANDOFF_USAGE = `  handoff hand|keep <message>          answer a hand-off card for a message (spec 0055)
  handoff hold|release <message>       pause or restart the countdown on a hand-off card
  handoff undo <message> <bot>         take back a message handed to that bot
`;

export function parseHandoffArgs(argv: readonly string[]): HandoffArgs {
  const [action, message, bot, ...extra] = argv;
  if ((action === "hand" || action === "keep") && message !== undefined && bot === undefined && !message.startsWith("-")) {
    return { action, message };
  }
  if ((action === "hold" || action === "release") && message !== undefined && bot === undefined && !message.startsWith("-")) {
    return { action, message };
  }
  if (action === "undo" && message !== undefined && bot !== undefined && extra.length === 0 && !message.startsWith("-") && !bot.startsWith("-")) {
    return { action, message, bot };
  }
  throw new UsageError("usage: classify handoff hand|keep|hold|release <message> or classify handoff undo <message> <bot>");
}

export async function runHandoff(args: HandoffArgs, socketPath: string, options: RunOptions): Promise<CliResult> {
  const key = randomUUID();
  const result =
    args.action === "undo"
      ? await callMethod(socketPath, "handoff.undo", { message: args.message, bot: args.bot, key }, undefined, options.env)
      : args.action === "hold" || args.action === "release"
        ? await callMethod(socketPath, "handoff.hold", { message: args.message, hold: args.action === "hold", key }, undefined, options.env)
        : await callMethod(socketPath, "handoff.answer", { message: args.message, choice: args.action, key }, undefined, options.env);
  return { exitCode: 0, stdout: formatRoute(result.route), stderr: "" };
}

function formatRoute(route: HandoffRoute): string {
  const lines = route.parts.map((part) => `${part.bot}  ${part.state}  ${part.topic}\n`).join("");
  return route.expiresAt === undefined ? lines : `${lines}hands over at ${route.expiresAt} (${route.recommendation ?? "hand"})\n`;
}
