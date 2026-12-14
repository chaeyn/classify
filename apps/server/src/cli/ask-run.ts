import { randomUUID } from "node:crypto";
import type { RunRequest } from "@chaeyn/maru-protocol";
import { TURN_TOKEN_ENV } from "../approvals/constants.js";
import { NEEDS_RUN, RunCommandError, prepareRun } from "../conversations/run-command.js";
import { UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";
import { deviceIdFor } from "./device-ref.js";
import type { CliResult } from "./run.js";

export function isRunRequest(args: { readonly question?: string; readonly command?: string }): args is RunRequest {
  return typeof args.command === "string";
}

export function parseRunAsk(argv: readonly string[]): RunRequest {
  if (argv.some((token) => token === "--option" || token.startsWith("--option="))) {
    throw new UsageError("maru ask --run cannot be combined with --option");
  }
  let command: string | undefined;
  let device: string | undefined;
  const words: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--run" || token.startsWith("--run=")) {
      if (command !== undefined) throw new UsageError("maru ask --run was given twice");
      const inline = token.startsWith("--run=");
      const value = inline ? token.slice("--run=".length) : argv[index + 1];
      if (!inline) index += 1;
      if (value === undefined || value.length === 0) throw new UsageError(NEEDS_RUN);
      command = value;
      continue;
    }
    if (token === "--device") {
      const value = argv[index + 1];
      index += 1;
      if (value === undefined || value.length === 0 || device !== undefined) throw new UsageError("maru ask --run takes one --device <device>");
      device = value;
      continue;
    }
    if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
    words.push(token);
  }
  if (command === undefined) throw new UsageError(NEEDS_RUN);
  try {
    const prepared = prepareRun(command, words.join(" "));
    const run = { command: prepared.command, reason: prepared.reason };
    return device === undefined ? run : { ...run, device };
  } catch (error) {
    if (error instanceof RunCommandError) throw new UsageError(error.message);
    throw error;
  }
}

async function runOf(args: RunRequest, socketPath: string, env: NodeJS.ProcessEnv): Promise<RunRequest> {
  const run = { command: args.command, reason: args.reason };
  if (args.device === undefined) return run;
  return { ...run, device: await deviceIdFor(socketPath, env, args.device) };
}

export async function runAskRun(args: RunRequest, socketPath: string, env: NodeJS.ProcessEnv): Promise<CliResult> {
  const token = env[TURN_TOKEN_ENV];
  if (typeof token !== "string" || token.length === 0) {
    return { exitCode: 1, stdout: "", stderr: "maru: maru ask runs inside a bot turn\n" };
  }
  await callMethod(
    socketPath,
    "conversation.post",
    { id: randomUUID(), text: "", key: randomUUID(), post: "run", run: await runOf(args, socketPath, env) },
    undefined,
    env,
  );
  return {
    exitCode: 0,
    stdout: "Posted. The person runs it; the output arrives as their next message. End this turn now.\n",
    stderr: "",
  };
}
