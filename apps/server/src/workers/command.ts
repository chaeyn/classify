import type { Params } from "@chaeyn/classify-protocol";
import { MethodError } from "../protocol/errors.js";

export const COMMAND_DEFAULT_PROGRESS_FILE = ".classify-progress.md";
const COMMAND_DEFAULT_PROGRESS_EVERY_SECONDS = 10;
const COMMAND_STORED_PROMPT_MAX = 12_000;

function normalizeProgressFile(raw: string): string | null {
  if (raw.length < 1 || raw.length > 4096) return null;
  if (raw.includes("\0") || /[\r\n]/.test(raw)) return null;
  if (raw.startsWith("/")) return null;
  const parts: string[] = [];
  for (const part of raw.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  return parts.length === 0 ? null : parts.join("/");
}

export function commandStartFields(params: Params<"worker.start">): {
  readonly command: string | null;
  readonly progressFile: string | null;
  readonly progressEverySeconds: number | null;
  readonly prompt: string;
} {
  if (params.kind === "command") {
    if (params.command === undefined || params.command.length < 1 || params.command.length > 8000) {
      throw new MethodError("invalid_params", "a command Worker needs command");
    }
    for (const field of ["engine", "model", "account", "adapter", "worktree"] as const) {
      if (params[field] !== undefined) {
        throw new MethodError("invalid_params", `a command Worker takes no ${field}`);
      }
    }
    const progressFile =
      params.progressFile === undefined ? COMMAND_DEFAULT_PROGRESS_FILE : normalizeProgressFile(params.progressFile);
    if (progressFile === null) {
      throw new MethodError("invalid_params", "progressFile must be a relative path inside the Worker folder");
    }
    const every = params.progressEverySeconds ?? COMMAND_DEFAULT_PROGRESS_EVERY_SECONDS;
    if (!Number.isInteger(every) || every < 1 || every > 300) {
      throw new MethodError("invalid_params", "progressEverySeconds must be 1 to 300");
    }
    const prompt = (params.prompt ?? `Run command: ${params.command}`).slice(0, COMMAND_STORED_PROMPT_MAX);
    return { command: params.command, progressFile, progressEverySeconds: every, prompt };
  }
  if (params.command !== undefined) throw new MethodError("invalid_params", "command goes only to a command Worker");
  if (params.progressFile !== undefined) throw new MethodError("invalid_params", "progressFile goes only to a command Worker");
  if (params.progressEverySeconds !== undefined) {
    throw new MethodError("invalid_params", "progressEverySeconds goes only to a command Worker");
  }
  if (params.prompt === undefined) throw new MethodError("invalid_params", "a Worker needs a prompt");
  return { command: null, progressFile: null, progressEverySeconds: null, prompt: params.prompt.slice(0, COMMAND_STORED_PROMPT_MAX) };
}
