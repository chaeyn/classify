import { randomUUID } from "node:crypto";
import { CHOICE_LABEL_MAX, type ChoiceRequest, type RunRequest, type SecretRequest } from "@chaeyn/maru-protocol";
import { TURN_TOKEN_ENV } from "../approvals/constants.js";
import { UsageError } from "../daemon/errors.js";
import { isRunRequest, parseRunAsk, runAskRun } from "./ask-run.js";
import { callMethod } from "./client.js";
import type { CliResult } from "./run.js";
import { parseSecretAsk, runSecretAsk } from "./secret.js";

const MIN_OPTIONS = 2;
const MAX_OPTIONS = 6;

export const ASK_USAGE = `  ask --option <label>[=<description>] --option … <question>
                                       ask the person to pick one of 2 to 6 options, then end the turn
  ask --run "<command>" "<why>"        post that maru command; Run runs it once, then end the turn
  ask --run "<command>" --device <device> "<why>"
                                       post any command; Run opens it in a terminal on that device
  ask --secret <label> --to <target> [--check <kind>] "<why>"
                                       ask the person to paste a secret into the app; it is stored
                                       at the target (account:<id>, account:<provider>/<id>,
                                       connector:<connector>/<label>:<field>, device:<device>:<path>,
                                       env:<NAME>) and never shown to you. --check validates the
                                       value before saving: anthropic-key, openai-key, google-key,
                                       xai-key, openrouter-key; a web search key
                                       (account:exa/exa, account:brave/brave, account:tavily/tavily)
                                       is always checked: exa-key, brave-key, tavily-key; an APNs
                                       key for iPhone push (account:apns/<TEAM ID>.<KEY ID>, the
                                       .p8 file) is always checked with APNs
`;

export type AskArgs = ChoiceRequest | RunRequest | SecretRequest;

export function parseAskArgs(argv: readonly string[]): AskArgs {
  if (argv.some((token) => token === "--secret")) {
    if (argv.some((token) => token.startsWith("--run") || token.startsWith("--option"))) {
      throw new UsageError("maru ask --secret cannot be combined with --run or --option");
    }
    return parseSecretAsk(argv);
  }
  if (argv.some((token) => token === "--run" || token.startsWith("--run="))) return parseRunAsk(argv);
  const options: ChoiceRequest["options"][number][] = [];
  const words: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--option" || token.startsWith("--option=")) {
      const value = token === "--option" ? argv[index + 1] : token.slice("--option=".length);
      if (token === "--option") index += 1;
      if (value === undefined) throw new UsageError("usage: maru ask --option <label>[=<description>] … <question>");
      options.push(optionOf(value));
      continue;
    }
    if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
    words.push(token);
  }
  const question = words.join(" ").trim();
  if (question.length === 0) throw new UsageError("maru ask needs a question");
  if (options.length < MIN_OPTIONS || options.length > MAX_OPTIONS) {
    throw new UsageError(`maru ask takes ${String(MIN_OPTIONS)} to ${String(MAX_OPTIONS)} options, got ${String(options.length)}`);
  }
  const labels = new Set(options.map((option) => option.label));
  if (labels.size !== options.length) throw new UsageError("each --option needs a different label");
  return { question, options };
}

function optionOf(value: string): ChoiceRequest["options"][number] {
  const split = value.indexOf("=");
  const label = (split === -1 ? value : value.slice(0, split)).trim();
  const description = split === -1 ? "" : value.slice(split + 1).trim();
  if (label.length === 0) throw new UsageError("an --option needs a label");
  if (label.length > CHOICE_LABEL_MAX) {
    throw new UsageError(`an --option label is at most ${String(CHOICE_LABEL_MAX)} characters: ${label}`);
  }
  if (description.includes("\n")) throw new UsageError("an --option description is one line");
  return description.length === 0 ? { label } : { label, description };
}

export async function runAsk(args: AskArgs, socketPath: string, env: NodeJS.ProcessEnv): Promise<CliResult> {
  if (isSecretRequest(args)) return runSecretAsk(args, socketPath, env);
  if (isRunRequest(args)) return runAskRun(args, socketPath, env);
  const token = env[TURN_TOKEN_ENV];
  if (typeof token !== "string" || token.length === 0) {
    return { exitCode: 1, stdout: "", stderr: "maru: maru ask runs inside a bot turn\n" };
  }
  await callMethod(
    socketPath,
    "conversation.post",
    { id: randomUUID(), text: "", key: randomUUID(), post: "ask", choice: args },
    undefined,
    env,
  );
  return { exitCode: 0, stdout: "Asked. The answer arrives as the person's next message; end this turn now.\n", stderr: "" };
}

function isSecretRequest(args: AskArgs): args is SecretRequest {
  return "target" in args;
}
