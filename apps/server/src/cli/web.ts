import { featureMissingText } from "@chaeyn/maru-protocol";
import { TURN_TOKEN_ENV } from "../approvals/constants.js";
import { DaemonError, UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";
import type { CliResult, RunOptions } from "./run.js";

export type WebArgs = {
  readonly query: string;
  readonly count?: number;
  readonly recency?: "day" | "week" | "month" | "year";
  readonly site?: string;
};

export const WEB_USAGE = `  web search <query> [--count <1-10>] [--recency day|week|month|year] [--site <domain>]
                                       search the web with the person's provider from a bot turn
`;

const WEB_SEARCH_USAGE = "usage: maru web search <query> [--count <1-10>] [--recency day|week|month|year] [--site <domain>]";
const RECENCIES = ["day", "week", "month", "year"] as const;

export function parseWebArgs(argv: readonly string[]): WebArgs {
  if (argv[0] !== "search") throw new UsageError("usage: maru web search <query> [--count <1-10>] [--recency day|week|month|year] [--site <domain>]");
  const words: string[] = [];
  let count: number | undefined;
  let recency: WebArgs["recency"];
  let site: string | undefined;
  for (let index = 1; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--count" || token.startsWith("--count=")) {
      if (count !== undefined) throw new UsageError(WEB_SEARCH_USAGE);
      const read = readOption(argv, index, "--count");
      const value = Number(read.value);
      if (!Number.isInteger(value) || value < 1 || value > 10) throw new UsageError("--count must be a whole number from 1 to 10");
      count = value;
      index = read.index;
      continue;
    }
    if (token === "--recency" || token.startsWith("--recency=")) {
      if (recency !== undefined) throw new UsageError(WEB_SEARCH_USAGE);
      const read = readOption(argv, index, "--recency");
      const value = RECENCIES.find((item) => item === read.value);
      if (value === undefined) throw new UsageError(`--recency must be one of ${RECENCIES.join(", ")}`);
      recency = value;
      index = read.index;
      continue;
    }
    if (token === "--site" || token.startsWith("--site=")) {
      if (site !== undefined) throw new UsageError(WEB_SEARCH_USAGE);
      const read = readOption(argv, index, "--site");
      site = read.value;
      index = read.index;
      continue;
    }
    if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
    words.push(token);
  }
  const query = words.join(" ").trim();
  if (query.length === 0) throw new UsageError(WEB_SEARCH_USAGE);
  return {
    query,
    ...(count === undefined ? {} : { count }),
    ...(recency === undefined ? {} : { recency }),
    ...(site === undefined ? {} : { site }),
  };
}

export async function runWeb(args: WebArgs, socketPath: string, options: RunOptions): Promise<CliResult> {
  const env = options.env ?? {};
  const token = env[TURN_TOKEN_ENV];
  if (typeof token !== "string" || token.length === 0) {
    return { exitCode: 1, stdout: "", stderr: "maru: maru web search runs inside a bot turn\n" };
  }
  const params = {
    query: args.query,
    ...(args.count === undefined ? {} : { count: args.count }),
    ...(args.recency === undefined ? {} : { recency: args.recency }),
    ...(args.site === undefined ? {} : { site: args.site }),
  };
  const result = await callMethod(socketPath, "web.search", params, undefined, env).catch((error: unknown) => {
    if (error instanceof DaemonError && error.code === "unknown_method") {
      throw new DaemonError(error.code, featureMissingText({ side: "server", feature: "web.search" }));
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
