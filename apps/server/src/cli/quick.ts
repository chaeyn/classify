import { randomUUID } from "node:crypto";
import { UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";

export type QuickArgs =
  | { readonly action: "open"; readonly bot: string }
  | { readonly action: "clear"; readonly bot: string }
  | { readonly action: "continue"; readonly conversation: string; readonly message: string };

export const QUICK_USAGE = `  quick open <bot>                     open the bot's quick chat and print its conversation id
  quick clear <bot>                    delete the bot's quick chat now
  quick continue <conversation> <message>
                                       copy a quick chat question and its answer into the main chat
`;

const USAGE = "usage: classify quick open <bot> | clear <bot> | continue <conversation> <message>";

export function parseQuickArgs(argv: readonly string[]): QuickArgs {
  const [action, first, second, ...extra] = argv;
  const plain = (value: string | undefined): value is string => value !== undefined && value.length > 0 && !value.startsWith("-");
  if ((action === "open" || action === "clear") && plain(first) && second === undefined) return { action, bot: first };
  if (action === "continue" && plain(first) && plain(second) && extra.length === 0) {
    return { action, conversation: first, message: second };
  }
  throw new UsageError(USAGE);
}

export async function runQuick(args: QuickArgs, socketPath: string, env?: NodeJS.ProcessEnv): Promise<string> {
  if (args.action === "open") {
    const opened = await callMethod(socketPath, "quick.open", { bot: args.bot }, undefined, env);
    return `${opened.conversation.id} expires ${opened.expiresAt}\n`;
  }
  if (args.action === "clear") {
    await callMethod(socketPath, "quick.clear", { bot: args.bot }, undefined, env);
    return `cleared ${args.bot}\n`;
  }
  const sent = await callMethod(
    socketPath,
    "quick.continue",
    { conversation: args.conversation, message: args.message, id: randomUUID() },
    undefined,
    env,
  );
  return `${sent.message}\n`;
}
