import type { TypesafeState } from "@chaeyn/classify-protocol";
import { UsageError } from "../daemon/errors.js";
import { readApiKey } from "./account.js";
import { callMethod } from "./client.js";
import type { CliResult, RunOptions } from "./run.js";

export type TypesafeArgs = { readonly action: "status" | "set" | "test" | "rm" };

export const TYPESAFE_USAGE = `  typesafe status                      show whether a TypeSafe key routes team posts with Jev
  typesafe set                         read a TypeSafe key, test it with one call, and seal it
  typesafe test                        test the stored TypeSafe key with one call
  typesafe rm                          remove the TypeSafe key; team posts route by the leader
`;

const ACTIONS = ["status", "set", "test", "rm"] as const;

export function parseTypesafeArgs(argv: readonly string[]): TypesafeArgs {
  const [action, ...rest] = argv;
  const found = ACTIONS.find((item) => item === action);
  if (found === undefined) throw new UsageError("usage: classify typesafe status | set | test | rm");
  if (rest.length > 0) {
    throw new UsageError(found === "set" ? "typesafe set reads the key from the terminal and takes no arguments" : `typesafe ${found} takes no arguments`);
  }
  return { action: found };
}

export async function runTypesafeCommand(args: TypesafeArgs, socketPath: string, options: RunOptions): Promise<CliResult> {
  const state = await callFor(args, socketPath, options);
  return { exitCode: 0, stdout: formatTypesafe(state), stderr: "" };
}

async function callFor(args: TypesafeArgs, socketPath: string, options: RunOptions): Promise<TypesafeState> {
  switch (args.action) {
    case "status":
      return callMethod(socketPath, "typesafe.get", {}, undefined, options.env);
    case "set":
      return callMethod(socketPath, "typesafe.set", { apiKey: await readApiKey(options) }, undefined, options.env);
    case "test":
      return callMethod(socketPath, "typesafe.test", {}, undefined, options.env);
    case "rm":
      return callMethod(socketPath, "typesafe.remove", {}, undefined, options.env);
  }
}

export function formatTypesafe(state: TypesafeState): string {
  if (state.status === "none") return "no TypeSafe key; team posts route by the leader. Add one with classify typesafe set\n";
  const key = state.last4 === undefined ? "" : ` (key ••••${state.last4})`;
  if (state.status === "invalid") return `TypeSafe refused the key${key}; set a new one with classify typesafe set\n`;
  const checked = state.checkedAt === undefined ? "" : `, last worked ${state.checkedAt}`;
  return `TypeSafe key set${key}${checked}; team posts route with Jev\n`;
}
