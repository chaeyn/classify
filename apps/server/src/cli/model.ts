import { randomUUID } from "node:crypto";
import type { ModelList } from "@chaeyn/classify-protocol";
import { UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";
import type { CliResult } from "./run.js";

export type ModelArgs =
  | { readonly action: "ls"; readonly account?: string }
  | { readonly action: "refresh"; readonly account?: string };

export const MODEL_USAGE = `  model ls [id]                       list models for every account, or one
  model refresh [id]                  fetch the model list again
`;

const REFRESH_TIMEOUT_MS = 30_000;

export function parseModelArgs(argv: readonly string[]): ModelArgs {
  const [action, ...rest] = argv;
  if (action === "ls") return { action, ...optionalAccount(rest, "usage: classify model ls [id]") };
  if (action === "refresh") return { action, ...optionalAccount(rest, "usage: classify model refresh [id]") };
  throw new UsageError("usage: classify model ls [id] | refresh [id]");
}

export async function runModel(args: ModelArgs, socketPath: string, env?: NodeJS.ProcessEnv): Promise<CliResult> {
  if (args.action === "refresh") {
    await callMethod(
      socketPath,
      "model.refresh",
      args.account === undefined ? { key: randomUUID() } : { key: randomUUID(), account: args.account },
      REFRESH_TIMEOUT_MS,
      env,
    );
  }
  const listed = await callMethod(
    socketPath,
    "model.list",
    args.account === undefined ? {} : { account: args.account },
    undefined,
    env,
  );
  return { exitCode: 0, stdout: formatModelLists(listed.accounts), stderr: "" };
}

function optionalAccount(argv: readonly string[], usage: string): { readonly account?: string } {
  const [account, ...extra] = argv;
  if (account === undefined) return {};
  if (account.startsWith("-") || extra.length > 0) throw new UsageError(usage);
  return { account };
}

function formatModelLists(lists: readonly ModelList[]): string {
  if (lists.length === 0) return "no accounts\n";
  return lists.map((list) => formatModelList(list)).join("");
}

function formatModelList(list: ModelList): string {
  const detail =
    list.state === "failed" ? list.error : list.state === "stale" ? list.reason : list.fetchedAt ?? "";
  const builtIn = list.builtIn ? "  built-in" : "";
  const head = detail.length > 0 ? `${list.account}  ${list.state}  ${detail}${builtIn}` : `${list.account}  ${list.state}${builtIn}`;
  const lines = [`${head}\n`];
  for (const model of list.models) {
    const shown = model.name ?? model.label;
    lines.push(shown === null || shown === model.id ? `  ${model.id}\n` : `  ${model.id}  ${shown}\n`);
  }
  return lines.join("");
}
