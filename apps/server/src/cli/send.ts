import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { MESSAGE_ATTACHMENTS_MAX } from "@chaeyn/classify-protocol";
import { DaemonError, UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";
import { missingTurnToken } from "./turn-token.js";
import type { CliResult } from "./run.js";

export type SendArgs =
  | { readonly text: string; readonly post: "message" | "progress" | "quiet" }
  | { readonly text: string; readonly post: "file"; readonly files: readonly [string, ...string[]] };

export const SEND_USAGE = `  send [--file <path>]... [--progress | --quiet] [text]
                                       post into the bot's own conversation
`;

const SEVERAL_FILES_NEED_NEWER_SERVER =
  "This needs a newer Classify Server to send several files in one message. Update Classify, or send each file with its own classify send.";

export function parseSendArgs(argv: readonly string[]): SendArgs {
  const files: string[] = [];
  let progress = false;
  let quiet = false;
  const words: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--progress") {
      progress = true;
      continue;
    }
    if (token === "--quiet") {
      quiet = true;
      continue;
    }
    if (token === "--file" || token.startsWith("--file=")) {
      const value = token === "--file" ? argv[index + 1] : token.slice("--file=".length);
      if (token === "--file") index += 1;
      if (value === undefined || value.length === 0 || value.startsWith("-")) {
        throw new UsageError("usage: classify send --file <path>");
      }
      files.push(value);
      continue;
    }
    if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
    words.push(token);
  }
  if (progress && quiet) throw new UsageError("--progress and --quiet cannot be combined");
  const [first, ...rest] = files;
  if (first !== undefined && quiet) throw new UsageError("--file cannot be combined with --quiet");
  if (first !== undefined && progress) throw new UsageError("--file cannot be combined with --progress");
  if (files.length > MESSAGE_ATTACHMENTS_MAX) {
    throw new UsageError(`at most ${String(MESSAGE_ATTACHMENTS_MAX)} files in one message`);
  }
  const text = words.join(" ");
  if (quiet) return { text, post: "quiet" };
  if (first !== undefined) return { text, post: "file", files: [first, ...rest] };
  if (text.length === 0) throw new UsageError("usage: classify send [--file <path>]... [--progress | --quiet] <text>");
  return { text, post: progress ? "progress" : "message" };
}

export async function runSend(
  args: SendArgs,
  socketPath: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
): Promise<CliResult> {
  const missing = missingTurnToken(env, "classify send");
  if (missing !== null) return missing;
  const paths = args.post === "file" ? args.files.map((file) => resolve(cwd, file)) : [];
  const [only, ...more] = paths;
  const result = await callMethod(
    socketPath,
    "conversation.post",
    {
      id: randomUUID(),
      text: args.text,
      key: randomUUID(),
      post: args.post,
      ...(only === undefined ? {} : more.length === 0 ? { file: only } : { files: paths }),
    },
    undefined,
    env,
  ).catch((error: unknown) => {
    if (more.length > 0 && error instanceof DaemonError && error.code === "invalid_params" && error.message.includes("unknown field")) {
      throw new DaemonError(error.code, SEVERAL_FILES_NEED_NEWER_SERVER);
    }
    throw error;
  });
  if (result.message === null) return { exitCode: 0, stdout: "", stderr: "" };
  return { exitCode: 0, stdout: `${result.message}\n`, stderr: "" };
}
