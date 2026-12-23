import { FeatureMissingError } from "@chaeyn/classify-protocol";
import { DaemonError, UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";
import type { CliResult } from "./run.js";

export const ENV_USAGE = `  env ls [--bot <id>]                  list the env setting names a bot holds, without values
`;

export type EnvArgs = { readonly action: "ls"; readonly bot?: string };

export function parseEnvArgs(argv: readonly string[]): EnvArgs {
  const [action, ...rest] = argv;
  if (action !== "ls") throw new UsageError("usage: classify env ls [--bot <id>]");
  if (rest.length === 0) return { action };
  if (rest.length === 2 && rest[0] === "--bot" && rest[1] !== undefined && rest[1].length > 0) {
    return { action, bot: rest[1] };
  }
  throw new UsageError("usage: classify env ls [--bot <id>]");
}

export async function runEnv(args: EnvArgs, socketPath: string, env: NodeJS.ProcessEnv): Promise<CliResult> {
  const listed = await callMethod(socketPath, "env.list", args.bot === undefined ? {} : { bot: args.bot }, undefined, env).catch(
    (error: unknown) => {
      if (error instanceof DaemonError && error.code === "unknown_method") {
        throw new FeatureMissingError({ side: "server", feature: "env.list" });
      }
      throw error;
    },
  );
  const names = listed.envs.map((item) => item.name);
  return { exitCode: 0, stdout: names.length === 0 ? "no env settings\n" : `${names.join("\n")}\n`, stderr: "" };
}
