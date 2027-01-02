import { randomUUID } from "node:crypto";
import type { EvalJob } from "@chaeyn/classify-protocol";
import { UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";

export type EvalArgs =
  | { readonly action: "request"; readonly account: string }
  | { readonly action: "approve" | "deny"; readonly id: string }
  | { readonly action: "run"; readonly id: string; readonly account: string }
  | { readonly action: "show"; readonly id: string };

export const EVAL_USAGE = `  eval request <account>               create a pending bot-turn evaluation job for a stored OpenGateway account
  eval approve <id>                    approve a pending evaluation job as another person
  eval deny <id>                       deny a pending evaluation job
  eval run <id> <account>              start an approved job with the stored account reference
  eval show <id>                       print the sanitized job state, progress, and result
`;

function positional(argv: readonly string[], count: number, usage: string): readonly string[] {
  if (argv.length !== count || argv.some((item) => item.startsWith("-"))) throw new UsageError(usage);
  return argv;
}

export function parseEvalArgs(argv: readonly string[]): EvalArgs {
  const [action, ...rest] = argv;
  if (action === "request") {
    const [account] = positional(rest, 1, "usage: classify eval request <account>");
    return { action: "request", account: account ?? "" };
  }
  if (action === "approve" || action === "deny") {
    const [id] = positional(rest, 1, `usage: classify eval ${action} <id>`);
    return { action, id: id ?? "" };
  }
  if (action === "run") {
    const [id, account] = positional(rest, 2, "usage: classify eval run <id> <account>");
    return { action: "run", id: id ?? "", account: account ?? "" };
  }
  if (action === "show") {
    const [id] = positional(rest, 1, "usage: classify eval show <id>");
    return { action: "show", id: id ?? "" };
  }
  throw new UsageError("usage: classify eval request <account> | approve <id> | deny <id> | run <id> <account> | show <id>");
}

export async function runEval(args: EvalArgs, socketPath: string, env?: NodeJS.ProcessEnv): Promise<string> {
  let job: EvalJob;
  if (args.action === "request") {
    job = await callMethod(socketPath, "eval.botTurn.request", { account: args.account, key: randomUUID() }, undefined, env);
  } else if (args.action === "approve" || args.action === "deny") {
    job = await callMethod(socketPath, "eval.botTurn.decide", { id: args.id, decision: args.action, key: randomUUID() }, undefined, env);
  } else if (args.action === "run") {
    job = await callMethod(socketPath, "eval.botTurn.run", { id: args.id, account: args.account }, undefined, env);
  } else {
    job = await callMethod(socketPath, "eval.botTurn.get", { id: args.id }, undefined, env);
  }
  return formatEvalJob(job);
}

export function formatEvalJob(job: EvalJob): string {
  const lines = [
    `eval ${job.id}  ${job.state}  ${job.purpose}`,
    `account ${job.account}  provider ${job.provider}  model ${job.model}`,
    `budget trials ${String(job.progress.trialsUsed)}/${String(job.budget.trials)}  steps ${String(job.progress.stepsUsed)}/${String(job.budget.steps)}  probes ${String(job.progress.probesUsed)}/${String(job.budget.probes)}  auth-quota-failures ${String(job.progress.authQuotaFailures)}`,
    `created ${job.createdAt}  expires ${job.expiresAt}`,
  ];
  if (job.decidedBy !== null) lines.push(`decided by ${job.decidedBy}${job.decidedAt === null ? "" : ` at ${job.decidedAt}`}`);
  if (job.decidedBy === null && job.decidedAt !== null) lines.push(`decided at ${job.decidedAt}`);
  if (job.startedAt !== null) lines.push(`started ${job.startedAt}`);
  if (job.finishedAt !== null) lines.push(`finished ${job.finishedAt}`);
  if (job.stopReason !== null) lines.push(`stop reason ${job.stopReason}`);
  if (job.result !== null) {
    for (const condition of job.result.conditions) {
      const guides = condition.guideIdentifiers.length === 0 ? "none" : condition.guideIdentifiers.join(",");
      const cost = condition.usage.costUsd === null ? "none" : condition.usage.costUsd.toFixed(6);
      lines.push(
        `${condition.condition} ${String(condition.cases)} cases  ${String(condition.correct)}/${String(condition.trials)} correct  input ${String(condition.usage.input)}  output ${String(condition.usage.output)}  cost ${cost}  guides ${guides}`,
      );
    }
    const cost = job.result.usage.costUsd === null ? "none" : job.result.usage.costUsd.toFixed(6);
    const guides = job.result.guideIdentifiers.length === 0 ? "none" : job.result.guideIdentifiers.join(",");
    lines.push(`total input ${String(job.result.usage.input)}  output ${String(job.result.usage.output)}  cost ${cost}  guides ${guides}`);
  }
  return `${lines.join("\n")}\n`;
}
