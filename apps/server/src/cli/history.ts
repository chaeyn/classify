import { featureMissingText } from "@chaeyn/maru-protocol";
import { TURN_TOKEN_ENV } from "../approvals/constants.js";
import { DaemonError, UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";
import type { CliResult, RunOptions } from "./run.js";

export type HistoryArgs = {
  readonly query: string;
  readonly limit?: number;
};

export const HISTORY_USAGE = `  history <query> [--limit <1-20>]
                                       search memory and chats with this person from a bot turn
`;

const HISTORY_USAGE_LINE = "usage: maru history <query> [--limit <1-20>]";

export function parseHistoryArgs(argv: readonly string[]): HistoryArgs {
  const words: string[] = [];
  let limit: number | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--limit" || token.startsWith("--limit=")) {
      if (limit !== undefined) throw new UsageError(HISTORY_USAGE_LINE);
      const read = readOption(argv, index, "--limit");
      const value = Number(read.value);
      if (!Number.isInteger(value) || value < 1 || value > 20) throw new UsageError("--limit must be a whole number from 1 to 20");
      limit = value;
      index = read.index;
      continue;
    }
    if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
    words.push(token);
  }
  const query = words.join(" ").trim();
  if (query.length === 0) throw new UsageError(HISTORY_USAGE_LINE);
  return { query, ...(limit === undefined ? {} : { limit }) };
}

export async function runHistory(args: HistoryArgs, socketPath: string, options: RunOptions): Promise<CliResult> {
  const env = options.env ?? {};
  const token = env[TURN_TOKEN_ENV];
  if (typeof token !== "string" || token.length === 0) {
    return { exitCode: 1, stdout: "", stderr: "maru: maru history runs inside a bot turn\n" };
  }
  const result = await callMethod(
    socketPath,
    "history.search",
    { query: args.query, ...(args.limit === undefined ? {} : { limit: args.limit }) },
    undefined,
    env,
  ).catch((error: unknown) => {
    if (error instanceof DaemonError && error.code === "unknown_method") {
      throw new DaemonError(error.code, featureMissingText({ side: "server", feature: "history.search" }));
    }
    throw error;
  });
  if (result.status === "done") return { exitCode: 0, stdout: `${result.text}\n`, stderr: "" };
  return { exitCode: 1, stdout: "", stderr: `maru: ${result.status}: ${result.text}\n` };
}

function readOption(argv: readonly string[], index: number, flag: string): { readonly value: string; readonly index: number } {
  const token = argv[index];
  if (token === undefined) throw new UsageError(`missing value for ${flag}`);
  const prefix = `${flag}=`;
  if (token.startsWith(prefix)) {
    const value = token.slice(prefix.length);
    if (value.length === 0) throw new UsageError(`missing value for ${flag}`);
    return { value, index };
  }
  const next = argv[index + 1];
  if (next === undefined || next.length === 0 || next.startsWith("--")) throw new UsageError(`missing value for ${flag}`);
  return { value: next, index: index + 1 };
}
