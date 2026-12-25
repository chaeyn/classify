import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import type { Result } from "@chaeyn/classify-protocol";
import { UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const SCHEDULE_USAGE = "usage: classify backup schedule --folder <path> [--at HH:MM] [--keep <n>] | classify backup schedule --off";

export const BACKUP_USAGE = `  backup <file>                        copy the data directory to a file
  backup status                        print the scheduled backup
  backup schedule --folder <path> [--at HH:MM] [--keep <n>]
                                       copy there each day; --off turns it off
`;

export type BackupCommand =
  | { readonly command: "backup"; readonly file: string }
  | { readonly command: "backup-status" }
  | {
      readonly command: "backup-schedule";
      readonly folder?: string;
      readonly at?: string;
      readonly keep?: number;
      readonly off?: true;
    };

export function parseBackupFile(argv: readonly string[], command: "backup" | "restore"): string {
  const [file, ...extra] = argv;
  if (file === undefined || file.length === 0 || file.startsWith("-") || extra.length > 0) {
    throw new UsageError(`usage: classify ${command} <file>`);
  }
  return file;
}

export function parseBackupCommand(argv: readonly string[]): BackupCommand {
  const [first, ...rest] = argv;
  if (first === "status") {
    if (rest.length > 0) throw new UsageError("backup status takes no arguments");
    return { command: "backup-status" };
  }
  if (first === "schedule") return { command: "backup-schedule", ...parseScheduleFlags(rest) };
  return { command: "backup", file: parseBackupFile(argv, "backup") };
}

export async function runBackupStatus(socketPath: string, env?: NodeJS.ProcessEnv): Promise<string> {
  return formatBackupStatus(await callMethod(socketPath, "backup.status", {}, undefined, env));
}

export async function runBackupSchedule(
  args: Omit<Extract<BackupCommand, { command: "backup-schedule" }>, "command">,
  socketPath: string,
  env?: NodeJS.ProcessEnv,
): Promise<string> {
  const result = await callMethod(
    socketPath,
    "backup.schedule",
    {
      key: randomUUID(),
      ...(args.off === true ? { off: true } : {}),
      ...(args.folder === undefined ? {} : { folder: resolve(args.folder) }),
      ...(args.at === undefined ? {} : { at: args.at }),
      ...(args.keep === undefined ? {} : { keep: args.keep }),
    },
    undefined,
    env,
  );
  return formatSchedule(result);
}

export function formatBackupStatus(result: Result<"backup.status">): string {
  const lines: string[] = [];
  lines.push(...scheduleLines(result.schedule));
  if (result.warning !== null) lines.push(result.warning);
  if (result.run !== null) lines.push(...runLines(result.run));
  return `${lines.join("\n")}\n`;
}

function formatSchedule(result: Result<"backup.schedule">): string {
  const lines = scheduleLines(result.schedule);
  if (result.warning !== null) lines.push(result.warning);
  return `${lines.join("\n")}\n`;
}

function scheduleLines(schedule: Result<"backup.schedule">["schedule"]): string[] {
  if (schedule === null) return ["schedule: off"];
  return [
    `folder: ${schedule.folder}`,
    `at: ${schedule.at}`,
    `keep: ${String(schedule.keep)}`,
    `same disk: ${schedule.sameDisk ? "yes" : "no"}`,
  ];
}

function runLines(run: NonNullable<Result<"backup.status">["run"]>): string[] {
  const lines = [`run: ${run.finished ?? run.started}`];
  if (run.documentSeq !== null) lines.push(`document seq: ${String(run.documentSeq)}`);
  lines.push(`file: ${run.file}`);
  if (run.error !== null) lines.push(`error: ${run.error}`);
  return lines;
}

function parseScheduleFlags(argv: readonly string[]): Omit<Extract<BackupCommand, { command: "backup-schedule" }>, "command"> {
  let folder: string | undefined;
  let at: string | undefined;
  let keep: number | undefined;
  let off = false;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--off") {
      if (off) throw new UsageError("--off was given twice");
      off = true;
      continue;
    }
    if (token === "--folder" || token.startsWith("--folder=")) {
      if (folder !== undefined) throw new UsageError("--folder was given twice");
      const read = readValue(argv, index, "--folder");
      folder = read.value;
      index = read.index;
      continue;
    }
    if (token === "--at" || token.startsWith("--at=")) {
      if (at !== undefined) throw new UsageError("--at was given twice");
      const read = readValue(argv, index, "--at");
      if (!CLOCK.test(read.value)) throw new UsageError("--at is a time of day HH:MM");
      at = read.value;
      index = read.index;
      continue;
    }
    if (token === "--keep" || token.startsWith("--keep=")) {
      if (keep !== undefined) throw new UsageError("--keep was given twice");
      const read = readValue(argv, index, "--keep");
      keep = keepOf(read.value);
      index = read.index;
      continue;
    }
    throw new UsageError(SCHEDULE_USAGE);
  }
  if (off) {
    if (folder !== undefined || at !== undefined || keep !== undefined) throw new UsageError("usage: classify backup schedule --off");
    return { off: true };
  }
  if (folder === undefined) throw new UsageError(SCHEDULE_USAGE);
  return { folder, ...(at === undefined ? {} : { at }), ...(keep === undefined ? {} : { keep }) };
}

function readValue(argv: readonly string[], index: number, flag: string): { readonly value: string; readonly index: number } {
  const token = argv[index];
  const prefix = `${flag}=`;
  if (token !== undefined && token.startsWith(prefix)) {
    const value = token.slice(prefix.length);
    if (value.length === 0) throw new UsageError(SCHEDULE_USAGE);
    return { value, index };
  }
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("-")) throw new UsageError(SCHEDULE_USAGE);
  return { value, index: index + 1 };
}

function keepOf(value: string): number {
  if (!/^[1-9]\d*$/.test(value)) throw new UsageError("--keep is a number from 1 to 1000");
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 1000) throw new UsageError("--keep is a number from 1 to 1000");
  return parsed;
}
