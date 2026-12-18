import { randomUUID } from "node:crypto";
import { writeAudit } from "../approvals/audit.js";
import { writeRunOutcome } from "../conversations/run-card.js";
import { cardOutput, deviceCommandArgv } from "../conversations/run-command.js";
import { withTransaction } from "../db/database.js";
import { sendConversation, type LoopHost } from "../loop/engine.js";
import { MethodError } from "../protocol/errors.js";
import { openTerminalForPerson } from "../terminal/new.js";
import { redactStoredText } from "../tools/redact.js";
import { requireExecDevice, type ExecServices } from "./device-exec.js";

type DeviceRunHost = LoopHost & ExecServices;

interface DeviceRunCard {
  readonly id: string;
  readonly conversation: string;
  readonly command: string;
}

export async function runCardOnDevice(host: DeviceRunHost, card: DeviceRunCard, deviceId: string): Promise<void> {
  let exitCode = 1;
  let output: string;
  try {
    const device = requireExecDevice(host.db, deviceId);
    const command = deviceCommandArgv(card.command);
    const opened = await openTerminalForPerson(host, device, { folder: "~", command });
    exitCode = 0;
    output =
      opened === "app"
        ? `Opened in Maru Terminal on ${device.name}.`
        : `No Maru app is connected on ${device.name}; opened in its system terminal.`;
    audit(host, card, deviceId, opened === "app" ? "opened app" : "opened os");
  } catch (error) {
    output = `Could not open a terminal: ${error instanceof Error ? error.message : "it failed"}`;
    audit(host, card, deviceId, error instanceof MethodError ? `error ${error.code}` : "error internal");
  }
  settleRunCard(host, card, exitCode, output);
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
