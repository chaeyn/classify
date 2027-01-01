import { randomUUID } from "node:crypto";
import { writeAudit } from "../approvals/audit.js";
import { readRunCard, writeRunOutcome } from "../conversations/run-card.js";
import { cardOutput, deviceCommandArgv } from "../conversations/run-command.js";
import { withTransaction } from "../db/database.js";
import { sendConversation, type LoopHost } from "../loop/engine.js";
import { MethodError } from "../protocol/errors.js";
import { TerminalAppError } from "../terminal/app.js";
import { openTerminalForPerson } from "../terminal/new.js";
import { redactStoredText } from "../tools/redact.js";
import { requireExecDevice, type ExecServices } from "./device-exec.js";

type DeviceRunHost = LoopHost & ExecServices;

interface DeviceRunCard {
  readonly id: string;
  readonly conversation: string;
  readonly command: string;
}

const running = new Set<string>();

export async function runCardOnDevice(host: DeviceRunHost, card: DeviceRunCard, deviceId: string): Promise<void> {
  if (running.has(card.id)) return;
  const existing = readRunCard(host.db, card.id);
  if (existing !== null && existing.outcome !== null) return;
  running.add(card.id);
  let exitCode = 1;
  let output: string;
  try {
    const device = requireExecDevice(host.db, deviceId);
    const command = deviceCommandArgv(card.command);
    try {
      await openTerminalForPerson(host, device, { folder: "~", command });
      exitCode = 0;
      output = `Opened in Classify Terminal on ${device.name}.`;
      audit(host, card, deviceId, "opened app");
    } catch (error) {
      if (!(error instanceof MethodError)) throw error;
      output = terminalFailureOutput(device.name, error);
      audit(host, card, deviceId, `error ${error.code}`);
    }
  } catch (error) {
    output = `Could not open a terminal: ${error instanceof Error ? error.message : "it failed"}`;
    audit(host, card, deviceId, error instanceof MethodError ? `error ${error.code}` : "error internal");
  } finally {
    running.delete(card.id);
  }
  settleRunCard(host, card, exitCode, output);
}

function terminalFailureOutput(deviceName: string, error: MethodError): string {
  if (error instanceof TerminalAppError && error.ambiguous) return error.message;
  return `Could not open a terminal on ${deviceName}: ${error.message} Nothing ran.`;
}

export function settleRunCard(
  host: LoopHost,
  card: { readonly id: string; readonly conversation: string },
  exitCode: number,
  output: string,
): void {
  const finished = { exitCode, output: cardOutput(output), result: randomUUID() };
  const outcome = exitCode === 0 ? { by: "ran" as const, ...finished } : { by: "failed" as const, ...finished };
  const wrote = withTransaction(host.db, () =>
    writeRunOutcome(host.db, card.id, outcome, host.now().toISOString()),
  );
  if (!wrote) return;
  try {
    sendConversation(host, { conversation: card.conversation, id: finished.result, text: output, runResult: card.id });
  } catch (error) {
    void error;
  }
  host.hub.flush();
}

function audit(host: DeviceRunHost, card: DeviceRunCard, deviceId: string, outcome: string): void {
  const command = redactStoredText(card.command).slice(0, 200);
  writeAudit(host.db, host.now().toISOString(), `approval:${card.id}`, "device.exec", `${deviceId} ${command} ${outcome}`);
}
