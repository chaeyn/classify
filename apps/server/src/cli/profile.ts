import { randomUUID } from "node:crypto";
import { UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";

export type ProfileArgs = { readonly action: "read" } | { readonly action: "write"; readonly text: string };

export const PROFILE_USAGE = `  profile read                         print the shared profile
  profile write --text <text>          replace the shared profile
`;

export function parseProfileArgs(argv: readonly string[]): ProfileArgs {
  const [action, ...rest] = argv;
  if (action === "read") {
    if (rest.length > 0) throw new UsageError("profile read takes no arguments");
    return { action };
  }
  if (action !== "write") throw new UsageError("usage: classify profile read | write");
  let text: string | undefined;
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    if (token === undefined) break;
    if (token === "--text" || token.startsWith("--text=")) {
      if (text !== undefined) throw new UsageError("--text was given twice");
      const inline = token.startsWith("--text=");
      const value = inline ? token.slice("--text=".length) : rest[index + 1];
      if (!inline) index += 1;
      if (value === undefined || value.length === 0 || (!inline && value.startsWith("-"))) {
        throw new UsageError("usage: classify profile write --text <text>");
      }
      text = value;
      continue;
    }
    throw new UsageError(`unknown option ${token}`);
  }
  if (text === undefined) throw new UsageError("usage: classify profile write --text <text>");
  return { action, text };
}

export async function runProfile(args: ProfileArgs, socketPath: string, env?: NodeJS.ProcessEnv): Promise<string> {
  if (args.action === "read") {
    const profile = await callMethod(socketPath, "profile.read", {}, undefined, env);
    if (profile.text.length === 0) return "\n";
    return profile.text.endsWith("\n") ? profile.text : `${profile.text}\n`;
  }
  await callMethod(socketPath, "profile.write", { text: args.text, key: randomUUID() }, undefined, env);
  return "wrote profile\n";
}
