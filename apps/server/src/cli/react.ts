import { randomUUID } from "node:crypto";
import { UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";
import { missingTurnToken } from "./turn-token.js";
import type { CliResult } from "./run.js";

export interface ReactArgs {
  readonly message: string;
  readonly emoji: string;
}

export const REACT_USAGE = `  react <message> <emoji>             add or remove a reaction
`;

export function parseReactArgs(argv: readonly string[]): ReactArgs {
  const message = argv[0];
  const emoji = argv[1];
  if (argv.length !== 2 || message === undefined || emoji === undefined || message.length === 0 || emoji.length === 0) {
    throw new UsageError("usage: classify react <message> <emoji>");
  }
  return { message, emoji };
}

export async function runReact(args: ReactArgs, socketPath: string, env: NodeJS.ProcessEnv): Promise<CliResult> {
  const missing = missingTurnToken(env, "classify react");
  if (missing !== null) return missing;
  await callMethod(
    socketPath,
    "message.react",
    { message: args.message, emoji: args.emoji, key: randomUUID() },
    undefined,
    env,
  );
  return { exitCode: 0, stdout: "", stderr: "" };
}
