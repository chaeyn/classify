import { randomUUID } from "node:crypto";
import { EXEC_TIMEOUT_DEFAULT_S, type Device } from "@chaeyn/classify-protocol";
import { writeAudit } from "../approvals/audit.js";
import { writeRunOutcome } from "../conversations/run-card.js";
import { cardOutput, deviceCommandArgv, presentOutput } from "../conversations/run-command.js";
import { withTransaction } from "../db/database.js";
import { deviceAsks } from "../join/ask.js";
import { sendConversation, type LoopHost } from "../loop/engine.js";
import { MethodError } from "../protocol/errors.js";
import { NoTerminalError, openTerminalForPerson } from "../terminal/new.js";
import { redactStoredText } from "../tools/redact.js";
import { requireExecDevice, type ExecServices } from "./device-exec.js";
import { localHost, sshHost } from "./host.js";
import { NO_NEW_PRIVILEGES, gainsPrivileges } from "./privilege.js";
import { execOnce, type ExecRequest } from "./run.js";

type DeviceRunHost = LoopHost & ExecServices;

const DIRECT_TIMEOUT_MS = EXEC_TIMEOUT_DEFAULT_S * 1000;
const ASK_GRACE_MS = 30_000;

interface DeviceRunCard {
  readonly id: string;
  readonly conversation: string;
  readonly command: string;
}

export async function runCardOnDevice(host: DeviceRunHost, card: DeviceRunCard, deviceId: string): Promise<void> {
  let exitCode = 1;
  let output: string;
  let action = "open a terminal";
  try {
    const device = requireExecDevice(host.db, deviceId);
    const command = deviceCommandArgv(card.command);
    try {
      const opened = await openTerminalForPerson(host, device, { folder: "~", command });
      exitCode = 0;
      output =
        opened === "app"
          ? `Opened in Classify Terminal on ${device.name}.`
          : `No Classify app is connected on ${device.name}; opened in its system terminal.`;
      audit(host, card, deviceId, opened === "app" ? "opened app" : "opened os");
    } catch (error) {
      if (!(error instanceof NoTerminalError)) throw error;
      action = "run the command";
      const ran = await runDirect(host, device, command);
      exitCode = ran.exitCode;
      output = presentOutput(ran.stdout, ran.stderr);
      audit(host, card, deviceId, `ran direct exit ${String(exitCode)}`);
    }
  } catch (error) {
    output = `Could not ${action}: ${error instanceof Error ? error.message : "it failed"}`;
    audit(host, card, deviceId, error instanceof MethodError ? `error ${error.code}` : "error internal");
  }
  settleRunCard(host, card, exitCode, output);
}

async function runDirect(
  host: DeviceRunHost,
  device: Device,
  command: readonly string[],
): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }> {
  if (gainsPrivileges(command)) throw new MethodError("invalid_params", NO_NEW_PRIVILEGES);
  const request: ExecRequest = {
    exec: randomUUID(),
    command,
    cwd: "~",
    timeoutMs: DIRECT_TIMEOUT_MS,
    stdinFrom: null,
  };
  if (device.kind === "joined") {
    return deviceAsks(host.db).ask(
      device.id,
      "device.exec",
      {
        exec: request.exec,
        command: request.command,
        cwd: request.cwd,
        timeoutMs: request.timeoutMs,
        interactive: false,
      },
      { timeoutMs: request.timeoutMs + ASK_GRACE_MS },
    );
  }
  const execHost =
    device.kind === "ssh" ? sshHost(device.sshAlias, host.dataDir, host.runEnv) : await localHost(host.runEnv);
  return execOnce(execHost, request);
}

export function settleRunCard(
  host: LoopHost,
  card: { readonly id: string; readonly conversation: string },
  exitCode: number,
  output: string,
): void {
  const finished = { exitCode, output: cardOutput(output), result: randomUUID() };
  const outcome = exitCode === 0 ? { by: "ran" as const, ...finished } : { by: "failed" as const, ...finished };
  withTransaction(host.db, () => {
    writeRunOutcome(host.db, card.id, outcome, host.now().toISOString());
  });
  try {
    sendConversation(host, { conversation: card.conversation, id: finished.result, text: output, runResult: card.id });
  } catch {} // oxlint-disable-line no-empty
  host.hub.flush();
}

function audit(host: DeviceRunHost, card: DeviceRunCard, deviceId: string, outcome: string): void {
  const command = redactStoredText(card.command).slice(0, 200);
  writeAudit(host.db, host.now().toISOString(), `approval:${card.id}`, "device.exec", `${deviceId} ${command} ${outcome}`);
}
