import { RUN_COMMAND_MAX } from "@chaeyn/classify-protocol";
import { parseAbsolutePath, shellJoin } from "@chaeyn/classify-runner";
import { gainsPrivileges } from "../exec/privilege.js";

const SHELL = /[|&;<>`$\\\r\n]/;
const MAX_ARGS = 200;
const MAX_ARG_CHARS = 8000;
const FOLDER_HINT = "Enter a folder that starts with / or ~.";

export class TerminalCommandError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TerminalCommandError";
  }
}

export function terminalFolder(raw: unknown): string {
  const folder = parseAbsolutePath(raw);
  if (folder === null) throw new TerminalCommandError(FOLDER_HINT);
  return folder;
}

export function terminalCommandLine(command: readonly string[]): string {
  if (command.length === 0) throw new TerminalCommandError("a terminal command needs a program");
  if (command.length > MAX_ARGS) {
    throw new TerminalCommandError(`a terminal command has at most ${String(MAX_ARGS)} arguments`);
  }
  for (const token of command) {
    if (token.length === 0) throw new TerminalCommandError("a terminal command argument is empty");
    if (token.length > MAX_ARG_CHARS) {
      throw new TerminalCommandError(`a terminal command argument is at most ${String(MAX_ARG_CHARS)} characters`);
    }
    if (SHELL.test(token)) {
      throw new TerminalCommandError(
        "a terminal command is one program and its arguments, with no shell operators",
      );
    }
  }
  if (gainsPrivileges(command)) {
    throw new TerminalCommandError("sudo, su, doas, and pkexec cannot run in a terminal command");
  }
  const line = shellJoin(command);
  if (line.length > RUN_COMMAND_MAX) {
    throw new TerminalCommandError(`a terminal command is at most ${String(RUN_COMMAND_MAX)} characters`);
  }
  return line;
}
