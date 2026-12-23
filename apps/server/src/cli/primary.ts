import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline/promises";
import type { Move, MoveSignIn, Reach, Result } from "@chaeyn/classify-protocol";
import { dirname } from "node:path";
import { DaemonError, UsageError } from "../daemon/errors.js";
import { moveRecordFile, readMoveRecord, toMove } from "../primary/record.js";
import { DEFAULT_PORT } from "../daemon/paths.js";
import { callMethod } from "./client.js";
import { deviceIdFor } from "./device-ref.js";

const CHECK_TIMEOUT_MS = 60_000;
const POLL_MS = 1000;

export type PrimaryArgs =
  | {
      readonly action: "check";
      readonly device: string;
      readonly reach?: Reach;
    }
  | {
      readonly action: "move";
      readonly device: string;
      readonly reach?: Reach;
      readonly withoutSecrets: boolean;
      readonly yes: boolean;
    }
  | { readonly action: "status" }
  | PrimaryHostArgs;

export type PrimaryHostArgs =
  | { readonly action: "prepare"; readonly move: string | null }
  | { readonly action: "retire" }
  | { readonly action: "back"; readonly yes: boolean }
  | { readonly action: "forget"; readonly yes: boolean }
  | { readonly action: "follow"; readonly reach: Reach }
  | {
      readonly action: "receive";
      readonly move: string;
      readonly from: string;
    };

interface PrimaryOutput {
  readonly exitCode: number;
  readonly stdout: string;
}

export const PRIMARY_USAGE = `  primary check <device> [--reach <url>|ssh:<host>[:<port>]]   what stops moving the main device there
  primary move <device> [--reach <reach>] [--without-secrets] [--yes]   make that device the main device
  primary status                       the move in progress or the last one
  primary follow <reach>               on a joined device: follow the main device that moved
  primary back [--yes]                 on the old main device: make it the main device again
  primary forget [--yes]               on the old main device: delete its copy and its old sealing key
`;

const MOVE_USAGE =
  "usage: classify primary move <device> [--reach <reach>] [--without-secrets] [--yes]";

export function parsePrimaryArgs(argv: readonly string[]): PrimaryArgs {
  const [action, ...rest] = argv;
  if (action === "status") {
    if (rest.length > 0)
      throw new UsageError("primary status takes no arguments");
    return { action };
  }
  if (action === "move") return parseMove(rest);
  if (action === "prepare") return parsePrepare(rest);
  if (action === "receive") return parseReceive(rest);
  if (action === "retire") {
    if (rest.length > 0)
      throw new UsageError("primary retire takes no arguments");
    return { action };
  }
  if (action === "back" || action === "forget") {
    if (rest.length > 1 || (rest.length === 1 && rest[0] !== "--yes"))
      throw new UsageError(`usage: classify primary ${action} [--yes]`);
    return { action, yes: rest[0] === "--yes" };
  }
  if (action === "follow") {
    const [value, ...extra] = rest;
    if (value === undefined || extra.length > 0)
      throw new UsageError(
        "usage: classify primary follow <url>|ssh:<host>[:<port>]",
      );
    return { action, reach: parseReach(value) };
  }
  if (action !== "check")
    throw new UsageError(
      "usage: classify primary check | move | status | follow | back | forget",
    );
  const [device, flag, value, ...extra] = rest;
  if (device === undefined || device.startsWith("--"))
    throw new UsageError(
      "usage: classify primary check <device> [--reach <reach>]",
    );
  if (flag === undefined) return { action, device };
  if (flag !== "--reach" || value === undefined || extra.length > 0) {
    throw new UsageError(
      "usage: classify primary check <device> [--reach <reach>]",
    );
  }
  return { action, device, reach: parseReach(value) };
}

function parseMove(argv: readonly string[]): PrimaryArgs {
  const [device, ...flags] = argv;
  if (device === undefined || device.startsWith("--"))
    throw new UsageError(MOVE_USAGE);
  let reach: Reach | undefined;
  let withoutSecrets = false;
  let yes = false;
  for (let index = 0; index < flags.length; index += 1) {
    const flag = flags[index];
    if (flag === "--without-secrets") withoutSecrets = true;
    else if (flag === "--yes") yes = true;
    else if (flag === "--reach" && flags[index + 1] !== undefined) {
      reach = parseReach(flags[index + 1] ?? "");
      index += 1;
    } else throw new UsageError(MOVE_USAGE);
  }
  return {
    action: "move",
    device,
    withoutSecrets,
    yes,
    ...(reach === undefined ? {} : { reach }),
  };
}

function parsePrepare(argv: readonly string[]): PrimaryHostArgs {
  if (argv.length === 1 && argv[0] === "--check")
    return { action: "prepare", move: null };
  if (argv.length === 2 && argv[0] === "--move" && argv[1] !== undefined)
    return { action: "prepare", move: argv[1] };
  throw new UsageError("usage: classify primary prepare --check | --move <id>");
}

function parseReceive(argv: readonly string[]): PrimaryHostArgs {
  const [moveFlag, move, fromFlag, from, ...extra] = argv;
  if (
    moveFlag !== "--move" ||
    move === undefined ||
    fromFlag !== "--from" ||
    from === undefined ||
    !/^http:\/\/127\.0\.0\.1:\d{1,5}\/move\/\S+$/.test(from) ||
    extra.length > 0
  )
    throw new UsageError(
      "usage: classify primary receive --move <id> --from http://127.0.0.1:<port>/move/<id>/bundle (the token on standard input)",
    );
  return { action: "receive", move, from };
}

export function parseReach(value: string): Reach {
  if (/^wss?:\/\/\S+$/.test(value)) return { kind: "address", url: value };
  const ssh = /^ssh:([^:\s]+)(?::(\d{1,5}))?$/.exec(value);
  const port = ssh?.[2] === undefined ? DEFAULT_PORT : Number(ssh[2]);
  if (ssh?.[1] === undefined || port < 1 || port > 65_535) {
    throw new UsageError(
      `${value} is not a reach; give a ws:// or wss:// URL, or ssh:<host>[:<port>]`,
    );
  }
  return { kind: "ssh", host: ssh[1], port };
}

export async function runPrimary(
  args: Exclude<PrimaryArgs, PrimaryHostArgs>,
  socketPath: string,
  env?: NodeJS.ProcessEnv,
  ask: (question: string) => Promise<boolean> = askOnce,
): Promise<PrimaryOutput> {
  if (args.action === "status") {
    const { move } = await callMethod(
      socketPath,
      "primary.status",
      {},
      undefined,
      env,
    );
    return { exitCode: 0, stdout: formatMove(move) };
  }
  const target = await deviceIdFor(socketPath, env, args.device);
  const reach = args.reach ?? (await defaultReach(socketPath, env, target));
  const checked = await callMethod(
    socketPath,
    "primary.check",
    { target, reach },
    CHECK_TIMEOUT_MS,
    env,
  );
  const report = formatCheck(checked);
  if (args.action === "check" || checked.blockers.length > 0)
    return { exitCode: checked.blockers.length > 0 ? 1 : 0, stdout: report };
  const withoutSecrets = args.withoutSecrets || checked.secrets.carry;
  if (
    !checked.secrets.carry &&
    !args.withoutSecrets &&
    checked.secrets.lost.length > 0
  )
    return {
      exitCode: 1,
      stdout: `${report}Run again with --without-secrets to move without them.\n`,
    };
  if (!args.yes && !(await ask(`${report}Move the main device? [y/N] `)))
    return { exitCode: 1, stdout: "Not moved.\n" };
  const started = await callMethod(
    socketPath,
    "primary.move",
    { id: randomUUID(), target, reach, withoutSecrets },
    CHECK_TIMEOUT_MS,
    env,
  );
  const ended = await waitForMove(socketPath, env, started.move);
  return {
    exitCode: ended.phase === "handed-over" ? 0 : 1,
    stdout: `${args.yes ? report : ""}${formatMove(ended)}`,
  };
}

async function waitForMove(
  socketPath: string,
  env: NodeJS.ProcessEnv | undefined,
  move: Move,
): Promise<Move> {
  for (let current = move; ;) {
    if (
      current.id !== move.id ||
      (current.phase !== "locked" && current.phase !== "carried")
    )
      return current;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    current = (await moveStatus(socketPath, env)) ?? current;
  }
}

async function moveStatus(
  socketPath: string,
  env: NodeJS.ProcessEnv | undefined,
): Promise<Move | null> {
  try {
    return (await callMethod(socketPath, "primary.status", {}, undefined, env))
      .move;
  } catch (error) {
    if (!(error instanceof DaemonError) || error.code !== "unreachable")
      throw error;
    const record = readMoveRecord(moveRecordFile(dirname(socketPath)));
    if (record === null) throw error;
    return toMove(record);
  }
}

export async function askOnce(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const prompt = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    return /^y(es)?$/i.test((await prompt.question(question)).trim());
  } finally {
    prompt.close();
  }
}

async function defaultReach(
  socketPath: string,
  env: NodeJS.ProcessEnv | undefined,
  id: string,
): Promise<Reach> {
  const { devices } = await callMethod(
    socketPath,
    "device.list",
    {},
    undefined,
    env,
  );
  const device = devices.find((entry) => entry.id === id);
  if (device?.kind === "ssh")
    return { kind: "ssh", host: device.sshAlias, port: DEFAULT_PORT };
  throw new UsageError(
    `give --reach for ${device?.name ?? id}: how will Classify reach it?`,
  );
}

export function formatCheck(checked: Result<"primary.check">): string {
  const lines =
    checked.blockers.length === 0
      ? ["Nothing blocks the move."]
      : ["Blockers:"];
  for (const blocker of checked.blockers)
    lines.push(`  ${blocker.on}: ${blocker.text}`);
  if (checked.notes.length > 0)
    lines.push("Notes:", ...checked.notes.map((note) => `  ${note}`));
  const folders = checked.folders ?? [];
  if (folders.length > 0)
    lines.push(
      "Folders outside the data folder (they do not move; copy each):",
      ...folders.flatMap((folder) => [
        `  ${folder.kind}: ${folder.path}`,
        `    ${folder.fix}`,
      ]),
    );
  const unreached = (checked.ssh ?? []).filter((device) => !device.reached);
  if (unreached.length > 0)
    lines.push(
      "ssh devices the target cannot reach:",
      ...unreached.flatMap((device) => [
        `  ${device.name} (${device.host}): ${device.reason ?? "no answer"}`,
        `    ${device.fix ?? ""}`,
      ]),
    );
  if (checked.signIns.length > 0)
    lines.push(
      "Sign-ins (source | target):",
      ...checked.signIns.map(formatSignIn),
    );
  if (checked.secrets.carry) lines.push("Secrets carry sealed for the target.");
  else if (checked.secrets.lost.length > 0)
    lines.push(
      "Secrets do not carry. These need their key or sign-in again after the move:",
      ...checked.secrets.lost.map((name) => `  ${name}`),
    );
  return `${lines.join("\n")}\n`;
}

function formatSignIn(row: MoveSignIn): string {
  const line = `  ${row.name}  ${side(row.source)} | ${side(row.target)}`;
  return row.signInAfter
    ? `${line}  sign in on the target after the move`
    : line;
}

function side(agent: MoveSignIn["source"]): string {
  if (agent === null) return "not installed";
  if (agent.signedIn === null) return `${agent.version}, sign-in unknown`;
  return `${agent.version}, ${agent.signedIn ? "signed in" : "not signed in"}`;
}

function formatMove(move: Move | null): string {
  if (move === null) return "No move.\n";
  const lines = [
    `move ${move.id} to ${move.target.name}: ${move.phase}`,
    `  started ${move.startedAt}`,
  ];
  if (move.handedOverAt !== null)
    lines.push(`  handed over ${move.handedOverAt}`);
  if (move.keepUntil !== null)
    lines.push(`  copy kept until ${move.keepUntil}`);
  if (move.reason !== null) lines.push(`  ${move.reason}`);
  return `${lines.join("\n")}\n`;
}
