import { randomUUID } from "node:crypto";
import { SECRET_CHECKS, SECRET_VALUE_MAX, type SecretCheck, type SecretRequest } from "@chaeyn/classify-protocol";
import { UsageError } from "../daemon/errors.js";
import { passphraseFromText, promptPassphrase, readStdin } from "../secrets/passphrase.js";
import { callMethod } from "./client.js";
import { missingTurnToken } from "./turn-token.js";
import type { CliResult, RunOptions } from "./run.js";

export const SECRET_USAGE = `  secret save <message>                read a value from stdin and answer that secret request
  secret cancel <message>              cancel that secret request
`;

export type SecretArgs = { readonly action: "save" | "cancel"; readonly message: string };

export function parseSecretArgs(argv: readonly string[]): SecretArgs {
  const [action, message, ...extra] = argv;
  if ((action !== "save" && action !== "cancel") || message === undefined || extra.length > 0) {
    throw new UsageError("usage: classify secret save|cancel <message>");
  }
  return { action, message };
}

export async function runSecret(args: SecretArgs, socketPath: string, options: RunOptions & { readonly env: NodeJS.ProcessEnv }): Promise<CliResult> {
  const key = randomUUID();
  const params =
    args.action === "cancel"
      ? { by: "cancel" as const, message: args.message, key }
      : { by: "save" as const, message: args.message, key, value: await readValue(options) };
  const card = await callMethod(socketPath, "secret.answer", params, undefined, options.env);
  const state = card.outcome?.by ?? "open";
  return { exitCode: 0, stdout: `${state}  ${card.label}  ${card.target}\n`, stderr: "" };
}

async function readValue(options: RunOptions): Promise<string> {
  const value =
    options.stdinText !== undefined
      ? passphraseFromText(options.stdinText)
      : process.stdin.isTTY
        ? await promptPassphrase("Value: ")
        : passphraseFromText(await readStdin());
  if (value.length < 1 || value.length > SECRET_VALUE_MAX) {
    throw new UsageError(`a secret is one line of 1 to ${String(SECRET_VALUE_MAX)} characters`);
  }
  return value;
}

export function parseSecretAsk(argv: readonly string[]): SecretRequest {
  let label: string | undefined;
  let target: string | undefined;
  let check: SecretCheck | undefined;
  const words: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--secret" || token === "--to" || token === "--check") {
      const value = argv[index + 1];
      index += 1;
      if (value === undefined || value.length === 0) throw new UsageError(`classify ask ${token} needs a value`);
      if (token === "--secret") {
        if (label !== undefined) throw new UsageError("classify ask --secret was given twice");
        label = value;
      } else if (token === "--check") {
        if (check !== undefined) throw new UsageError("classify ask --check was given twice");
        const kind = SECRET_CHECKS.find((item) => item === value);
        if (kind === undefined) throw new UsageError(`unknown --check ${value}; use one of ${SECRET_CHECKS.join(", ")}`);
        check = kind;
      } else {
        if (target !== undefined) throw new UsageError("classify ask --to was given twice");
        target = value;
      }
      continue;
    }
    if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
    words.push(token);
  }
  const reason = words.join(" ").trim();
  if (label === undefined || target === undefined || reason.length === 0) {
    throw new UsageError('usage: classify ask --secret <label> --to <target> "<why>"');
  }
  if (reason.includes("\n")) throw new UsageError("the reason is one line");
  return check === undefined ? { label, reason, target } : { label, reason, target, check };
}

export async function runSecretAsk(request: SecretRequest, socketPath: string, env: NodeJS.ProcessEnv): Promise<CliResult> {
  const missing = missingTurnToken(env, "classify ask");
  if (missing !== null) return missing;
  await callMethod(
    socketPath,
    "conversation.post",
    { id: randomUUID(), text: "", key: randomUUID(), post: "secret", secret: request },
    undefined,
    env,
  );
  return {
    exitCode: 0,
    stdout: "Asked. The person types the value into the app; you get only Saved or Cancelled as their next message. End this turn now.\n",
    stderr: "",
  };
}
