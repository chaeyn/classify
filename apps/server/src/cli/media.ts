import type { Result } from "@chaeyn/classify-protocol";
import { UsageError } from "../daemon/errors.js";
import { sizeText } from "../media/store.js";
import { callMethod } from "./client.js";

export const MEDIA_COMMAND_USAGE = "  media size                           print how much stored media takes\n";

export type MediaCommand = { readonly command: "media" };

export function parseMediaCommand(argv: readonly string[]): MediaCommand {
  if (argv.length === 1 && argv[0] === "size") return { command: "media" };
  throw new UsageError("usage: classify media size");
}

export async function runMediaSize(socketPath: string, env?: NodeJS.ProcessEnv): Promise<string> {
  return formatMediaSize(await callMethod(socketPath, "media.size", {}, undefined, env));
}

export function formatMediaSize(result: Result<"media.size">): string {
  const noun = result.files === 1 ? "file" : "files";
  return `${String(result.files)} ${noun}, ${sizeText(result.bytes)}\n`;
}
