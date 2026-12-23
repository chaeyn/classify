import { RUN_CARD_OUTPUT_MAX, RUN_COMMAND_MAX, RUN_REASON_MAX } from "@chaeyn/classify-protocol";
import { approvalBinding } from "../permissions/canonical.js";
import { redactStoredText } from "../tools/redact.js";

export const RUN_OUTPUT_MAX = 4000;

export const NOT_CLASSIFY = "only a classify command can be posted on a run card";
export const NOT_PROGRAM = "a run command is one program and its arguments, with no shell operators";
export const NEEDS_RUN = "classify ask --run needs a command and a one-line reason";
export const ONE_LINE = "a reason is one line";
export const UNMATCHED_QUOTE = "a run command has an unmatched quote";
export const COMMAND_TOO_LONG = `a run command is at most ${String(RUN_COMMAND_MAX)} characters`;
const REASON_TOO_LONG = `a reason is at most ${String(RUN_REASON_MAX)} characters`;

const SHELL = /[|&;<>`$\\\r\n]/;

export class RunCommandError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RunCommandError";
  }
}

interface PreparedRun {
  readonly command: string;
  readonly reason: string;
  readonly binding: string;
}

function checkedCommand(command: string): string {
  const trimmed = command.trim();
  if (trimmed.length === 0) throw new RunCommandError(NOT_PROGRAM);
  if (trimmed.length > RUN_COMMAND_MAX) throw new RunCommandError(COMMAND_TOO_LONG);
  if (SHELL.test(trimmed)) throw new RunCommandError(NOT_PROGRAM);
  if (tokenize(trimmed).length === 0) throw new RunCommandError(NOT_PROGRAM);
  return trimmed;
}

export function isClassifyCommand(command: string): boolean {
  const argv = tokenize(checkedCommand(command));
  return argv.length >= 2 && (argv[0] === "classify" || argv[0] === "maru");
}

export function deviceCommandArgv(command: string): string[] {
  return tokenize(checkedCommand(command));
}

export function commandArgv(command: string): string[] {
  if (!isClassifyCommand(command)) throw new RunCommandError(NOT_CLASSIFY);
  return tokenize(checkedCommand(command));
}

function checkedReason(reason: string): string {
  if (reason.includes("\n") || reason.includes("\r")) throw new RunCommandError(ONE_LINE);
  const line = reason.trim();
  if (line.length === 0) throw new RunCommandError(NEEDS_RUN);
  if (line.length > RUN_REASON_MAX) throw new RunCommandError(REASON_TOO_LONG);
  return line;
}

export function runBindingOf(command: string, device?: string): string {
  const args = device === undefined ? { command } : { command, device };
  return approvalBinding({ address: "maru", tool: "run", arguments: args });
}

export function prepareRun(command: string, reason: string): PreparedRun {
  const checked = checkedCommand(command);
  return { command: checked, reason: checkedReason(reason), binding: runBindingOf(checked) };
}

export function runText(reason: string, command: string): string {
  return `${reason}\n\n${command}`;
}

export function presentOutput(stdout: string, stderr: string): string {
  const combined = stdout.length === 0 ? stderr : stderr.length === 0 ? stdout : `${stdout}\n${stderr}`;
  const redacted = redactStoredText(combined).trim();
  if (redacted.length === 0) return "(no output)";
  if (redacted.length <= RUN_OUTPUT_MAX) return redacted;
  return `${redacted.slice(0, RUN_OUTPUT_MAX)}… trimmed`;
}

export function cardOutput(output: string): string {
  if (output.length <= RUN_CARD_OUTPUT_MAX) return output;
  return `${output.slice(0, RUN_CARD_OUTPUT_MAX - 1)}…`;
}

function tokenize(command: string): string[] {
  const argv: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let quoted = false;
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index] ?? "";
    if (quote !== null) {
      if (char === quote) quote = null;
      else current += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      quoted = true;
      continue;
    }
    if (char === " " || char === "\t") {
      if (current.length > 0 || quoted) {
        argv.push(current);
        current = "";
        quoted = false;
      }
      continue;
    }
    current += char;
  }
  if (quote !== null) throw new RunCommandError(UNMATCHED_QUOTE);
  if (current.length > 0 || quoted) argv.push(current);
  return argv;
}
