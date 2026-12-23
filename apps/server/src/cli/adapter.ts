import { ADAPTER_NAMES, type AdapterName } from "@chaeyn/classify-protocol";
import { UsageError } from "../daemon/errors.js";
import { readApiKey } from "./account.js";
import { callMethod } from "./client.js";
import type { CliResult, RunOptions } from "./run.js";

export type AdapterArgs =
  | { readonly action: "key-set"; readonly name: AdapterName }
  | { readonly action: "key-rm"; readonly name: AdapterName };

export const ADAPTER_USAGE = `  adapter key set <name>               read an adapter API key and seal it
  adapter key rm <name>                remove an adapter API key
`;

export function parseAdapterArgs(argv: readonly string[]): AdapterArgs {
  const [action, ...rest] = argv;
  if (action !== "key") throw new UsageError("usage: classify adapter key set <name> | classify adapter key rm <name>");
  const [sub, ...tail] = rest;
  if (sub !== "set" && sub !== "rm") {
    throw new UsageError("usage: classify adapter key set <name> | classify adapter key rm <name>");
  }
  const name = oneName(tail);
  return sub === "set" ? { action: "key-set", name } : { action: "key-rm", name };
}

export async function runAdapter(args: AdapterArgs, socketPath: string, options: RunOptions): Promise<CliResult> {
  if (args.action === "key-rm") {
    await callMethod(socketPath, "adapter.key.set", { name: args.name, apiKey: null }, undefined, options.env);
    return { exitCode: 0, stdout: `removed ${args.name}\n`, stderr: "" };
  }
  const apiKey = await readApiKey(options);
  const stored = await callMethod(socketPath, "adapter.key.set", { name: args.name, apiKey }, undefined, options.env);
  return { exitCode: 0, stdout: `stored ${stored.name}\n`, stderr: "" };
}

function oneName(argv: readonly string[]): AdapterName {
  const [name, ...extra] = argv;
  if (name === undefined || name.startsWith("-") || extra.length > 0) {
    throw new UsageError("usage: classify adapter key set <name> | classify adapter key rm <name>");
  }
  const known = ADAPTER_NAMES.find((item) => item === name);
  if (known === undefined) throw new UsageError(`unknown adapter ${name}`);
  return known;
}
