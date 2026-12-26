import { DaemonError } from "../daemon/errors.js";
import { dataPaths } from "../daemon/paths.js";
import { prepareArrival, probeTarget } from "../primary/target.js";
import { receiveBundle, type TargetService } from "../primary/receive.js";
import { forgetCopy, goBack } from "../primary/back.js";
import { followPrimary } from "../primary/follow.js";
import { moveRecordFile, readMoveRecord } from "../primary/record.js";
import { retireSource } from "../primary/retire.js";
import { readStdin } from "../secrets/passphrase.js";
import { LAUNCHD_LABEL, SYSTEMD_UNIT } from "../service/install.js";
import { runCommand, type CommandRunner } from "../secrets/command.js";
import { fetchStatus } from "./client.js";
import { askOnce, type PrimaryHostArgs } from "./primary.js";

const WAIT_MS = 30_000;

interface PrimaryHostOptions {
  readonly dataDir: string;
  readonly home: string;
  readonly env: NodeJS.ProcessEnv;
  readonly ask?: (question: string) => Promise<boolean>;
  readonly platform: NodeJS.Platform;
  readonly stdinText?: string;
  readonly run?: CommandRunner;
  readonly uid?: number;
  readonly installService: () => Promise<readonly string[]>;
}

export async function runPrimaryHost(
  args: PrimaryHostArgs,
  options: PrimaryHostOptions,
): Promise<{ readonly exitCode: number; readonly stdout: string }> {
  const run = options.run ?? runCommand;
  const probe = { dataDir: options.dataDir, platform: options.platform, run };
  if (args.action === "retire") {
    const joined = await retireSource({
      dataDir: options.dataDir,
      service: targetService(options, run),
    });
    return {
      exitCode: 0,
      stdout: `This computer is now a joined device of ${joined.primary}.\n`,
    };
  }
  if (args.action === "back") {
    const ask = options.ask ?? askOnce;
    const record = readMoveRecord(moveRecordFile(options.dataDir));
    const question = `Make this computer the main device again? Its copy is as of ${record?.startedAt ?? "the move"}. Everything done on ${record?.target.name ?? "the new main device"} since then is lost. [y/N] `;
    if (!args.yes && !(await ask(question)))
      return { exitCode: 1, stdout: "Not moved back.\n" };
    const reverted = await goBack({
      dataDir: options.dataDir,
      service: targetService(options, run),
      confirm: args.yes ? () => Promise.resolve(true) : ask,
      env: options.env,
    });
    return {
      exitCode: 0,
      stdout: `This computer is the main device again. ${reverted.target.name} stopped acting as one.\n`,
    };
  }
  if (args.action === "forget") {
    const ask = options.ask ?? askOnce;
    if (
      !args.yes &&
      !(await ask(
        "Delete the copy of the old main device and its sealing key? Go back is then no longer possible. [y/N] ",
      ))
    )
      return { exitCode: 1, stdout: "Kept the copy.\n" };
    await forgetCopy({
      dataDir: options.dataDir,
      sealingKey: {
        platform: options.platform,
        home: options.home,
        env: options.env,
        run,
      },
      actor: "local",
    });
    return { exitCode: 0, stdout: "Deleted the copy and its sealing key.\n" };
  }
  if (args.action === "follow") {
    const primary = await followPrimary({
      dataDir: options.dataDir,
      reach: args.reach,
      service: targetService(options, run),
      env: options.env,
    });
    return { exitCode: 0, stdout: `This device now follows ${primary}.\n` };
  }
  if (args.action === "prepare") {
    const facts =
      args.move === null
        ? await probeTarget(probe)
        : await prepareArrival(probe);
    return { exitCode: 0, stdout: `${JSON.stringify(facts)}\n` };
  }
  const token = (options.stdinText ?? (await readStdin())).trim();
  if (token.length === 0)
    throw new DaemonError(
      "refused",
      "receive reads the bundle token on standard input",
    );
  const warnings: string[] = [];
  const arrival = await receiveBundle({
    dataDir: options.dataDir,
    move: args.move,
    from: args.from,
    token,
    env: options.env,
    service: targetService(options, run, warnings),
  });
  return {
    exitCode: 0,
    stdout: `Received move ${arrival.move.id}. This device holds the copy until the hand-over.\n${warnings.map((line) => `warning: ${line}\n`).join("")}`,
  };
}

function targetService(
  options: PrimaryHostOptions,
  run: CommandRunner,
  warnings: string[] = [],
): TargetService {
  const socket = dataPaths(options.dataDir).socketPath;
  return {
    stop: async () => {
      if (!(await answers(socket))) return;
      if (options.platform === "linux")
        await run("systemctl", ["--user", "stop", SYSTEMD_UNIT]);
      if (options.platform === "darwin")
        await run("launchctl", [
          "bootout",
          `gui/${String(options.uid ?? process.getuid?.() ?? 0)}/${LAUNCHD_LABEL}`,
        ]);
      await waitUntil(async () => !(await answers(socket)));
    },
    start: async () => {
      warnings.push(...(await options.installService()));
      await waitUntil(() => answers(socket));
    },
  };
}

async function answers(socket: string): Promise<boolean> {
  try {
    await fetchStatus(socket);
    return true;
  } catch (error) {
    if (error instanceof DaemonError && error.code === "unreachable")
      return false;
    throw error;
  }
}

async function waitUntil(done: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  while (!(await done())) {
    if (Date.now() > deadline)
      throw new DaemonError(
        "unavailable",
        "Classify Server did not answer in time",
      );
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}
