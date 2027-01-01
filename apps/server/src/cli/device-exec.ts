import { DEVICE_WAIT_MAX_SECONDS, EXEC_INTERACTIVE_TIMEOUT_DEFAULT_S, EXEC_TIMEOUT_MAX_S } from "@chaeyn/classify-protocol";
import { UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";
import { deviceIdFor } from "./device-ref.js";
import type { CliResult } from "./run.js";

export interface DeviceExecArgs {
  readonly action: "exec";
  readonly device: string;
  readonly command: readonly string[];
  readonly cwd?: string;
  readonly timeout?: number;
  readonly stdinFrom?: string;
  readonly waitSeconds?: number;
  readonly interactive: boolean;
}

export const DEVICE_EXEC_USAGE = `  device exec <device> [--cwd <dir>] [--timeout <s>] [--stdin-from <command or file>] [--wait <s>] [--interactive] -- <command…>
                                       run a command on a device; --stdin-from pipes a file or a
                                       command on that device into it, and that value is never printed;
                                       --interactive opens a terminal in the Classify app on that
                                       device for the person to answer in; the app must be connected there
`;

const USAGE = "usage: classify device exec <device> [--cwd <dir>] [--timeout <s>] [--stdin-from <command or file>] [--wait <s>] [--interactive] -- <command…>";

const ANSWER_GRACE_MS = 60_000;

export function parseDeviceExecArgs(argv: readonly string[]): DeviceExecArgs {
  const split = argv.indexOf("--");
  if (split === -1) throw new UsageError(USAGE);
  const command = argv.slice(split + 1);
  if (command.length === 0) throw new UsageError(USAGE);
  let device: string | undefined;
  let cwd: string | undefined;
  let timeout: number | undefined;
  let stdinFrom: string | undefined;
  let waitSeconds: number | undefined;
  let interactive = false;
  const options = argv.slice(0, split);
  for (let index = 0; index < options.length; index += 1) {
    const token = options[index] ?? "";
    if (token === "--interactive") {
      interactive = true;
    } else if (token === "--cwd" || token === "--timeout" || token === "--stdin-from" || token === "--wait") {
      const value = options[index + 1];
      index += 1;
      if (value === undefined || value.length === 0) throw new UsageError(`${token} needs a value`);
      if (token === "--cwd") cwd = value;
      else if (token === "--stdin-from") stdinFrom = value;
      else if (token === "--wait") waitSeconds = waitOf(value);
      else timeout = timeoutOf(value);
    } else if (token.startsWith("-")) {
      throw new UsageError(`unknown option ${token}`);
    } else if (device === undefined) {
      device = token;
    } else {
      throw new UsageError(`unexpected argument ${token}; put the command after --`);
    }
  }
  if (device === undefined) throw new UsageError(USAGE);
  return {
    action: "exec",
    device,
    command,
    interactive,
    ...(cwd === undefined ? {} : { cwd }),
    ...(timeout === undefined ? {} : { timeout }),
    ...(stdinFrom === undefined ? {} : { stdinFrom }),
    ...(waitSeconds === undefined ? {} : { waitSeconds }),
  };
}

function waitOf(value: string): number {
  const seconds = Number(value);
  if (!/^\d+$/.test(value) || seconds < 1 || seconds > DEVICE_WAIT_MAX_SECONDS) {
    throw new UsageError(`--wait is a whole number of seconds from 1 to ${String(DEVICE_WAIT_MAX_SECONDS)}`);
  }
  return seconds;
}

function timeoutOf(value: string): number {
  const seconds = Number(value);
  if (!/^\d+$/.test(value) || seconds < 1 || seconds > EXEC_TIMEOUT_MAX_S) {
    throw new UsageError(`--timeout is a whole number of seconds from 1 to ${String(EXEC_TIMEOUT_MAX_S)}`);
  }
  return seconds;
}

export async function runDeviceExec(args: DeviceExecArgs, socketPath: string, env: NodeJS.ProcessEnv): Promise<CliResult> {
  const device = await deviceIdFor(socketPath, env, args.device);
  const waitS = (args.timeout ?? (args.interactive ? EXEC_INTERACTIVE_TIMEOUT_DEFAULT_S : 60)) + (args.waitSeconds ?? 0);
  const result = await callMethod(
    socketPath,
    "device.exec",
    {
      device,
      command: args.command,
      ...(args.cwd === undefined ? {} : { cwd: args.cwd }),
      ...(args.timeout === undefined ? {} : { timeout: args.timeout }),
      ...(args.stdinFrom === undefined ? {} : { stdinFrom: args.stdinFrom }),
      ...(args.waitSeconds === undefined ? {} : { waitSeconds: args.waitSeconds }),
      ...(args.interactive ? { interactive: true } : {}),
    },
    waitS * 1000 + ANSWER_GRACE_MS,
    env,
  );
  return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr };
}
