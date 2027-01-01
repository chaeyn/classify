import type { DatabaseSync } from "node:sqlite";
import { featureMissingText, type Device, type ErrorCode } from "@chaeyn/classify-protocol";
import { text, textOrNull } from "../db/rows.js";
import { readDevice } from "../devices/devices.js";
import { deviceAsks } from "../join/ask.js";
import { MethodError } from "../protocol/errors.js";

export type TerminalAppLookup =
  | { readonly kind: "ready"; readonly app: Device }
  | { readonly kind: "missing" }
  | { readonly kind: "unsupported"; readonly app: Device };

export class TerminalAppError extends MethodError {
  readonly ambiguous: boolean;

  constructor(message: string, options: { readonly code?: ErrorCode; readonly ambiguous?: boolean } = {}) {
    super(options.code ?? "unavailable", message);
    this.ambiguous = options.ambiguous ?? false;
  }
}

const APP_TERMINAL_ASK_MS = 30_000;

export function connectedTerminalApp(db: DatabaseSync, device: Device): TerminalAppLookup {
  if (device.kind !== "primary" && device.kind !== "joined") return { kind: "missing" };
  const row = db.prepare("SELECT machine_id FROM devices WHERE id = ?").get(device.id);
  const machineId = row === undefined ? null : textOrNull(row, "machine_id");
  if (machineId === null || machineId === "") return { kind: "missing" };
  const ids = db
    .prepare(
      `SELECT id FROM devices
       WHERE kind = 'client' AND revoked_at IS NULL AND machine_id = ?
       ORDER BY COALESCE(last_seen_at, '') DESC, COALESCE(paired_at, '') DESC, id DESC`,
    )
    .all(machineId)
    .map((entry) => text(entry, "id"));
  const asks = deviceAsks(db);
  const apps = ids
    .filter((id) => asks.appOnline(id))
    .map((id) => readDevice(db, id))
    .filter((app): app is Device => app !== null);
  const supported = apps.find((app) => asks.supports(app.id, "terminal.new"));
  if (supported !== undefined) return { kind: "ready", app: supported };
  const first = apps[0];
  if (first !== undefined) return { kind: "unsupported", app: first };
  return { kind: "missing" };
}

export function missingAppMessage(device: Device): string {
  if (device.kind === "ssh") {
    return `No Classify app is connected on ${device.name}. Classify opens terminals only in its app on the selected device, and an ssh device has no connected app. Pair the Classify app on that computer and run the command on its device instead.`;
  }
  return `No Classify app is connected on ${device.name}. Open Classify on that computer, connect it to this server, and try again.`;
}

export function unsupportedAppMessage(app: Device): string {
  return featureMissingText({ side: "device", feature: "terminal.new", deviceName: app.name });
}

export function unknownOutcomeMessage(device: Device, reason: string): string {
  return `${reason} Execution is unknown: the terminal may have opened and the command may have run. Check the Classify terminal on ${device.name} before trying again. It will not be retried automatically.`;
}

export function requireTerminalApp(db: DatabaseSync, device: Device): Device {
  const found = connectedTerminalApp(db, device);
  if (found.kind === "ready") return found.app;
  if (found.kind === "missing") throw new TerminalAppError(missingAppMessage(device));
  throw new TerminalAppError(unsupportedAppMessage(found.app));
}

export function appStillReady(db: DatabaseSync, device: Device, app: Device): TerminalAppError | null {
  const asks = deviceAsks(db);
  if (!asks.appOnline(app.id)) return new TerminalAppError(missingAppMessage(device));
  if (!asks.supports(app.id, "terminal.new")) {
    const current = readDevice(db, app.id) ?? app;
    return new TerminalAppError(unsupportedAppMessage(current));
  }
  return null;
}

export async function openTerminalOnApp(
  db: DatabaseSync,
  device: Device,
  input: { readonly folder: string; readonly command: readonly string[] },
): Promise<Device> {
  const found = connectedTerminalApp(db, device);
  if (found.kind === "missing") throw new TerminalAppError(missingAppMessage(device));
  if (found.kind === "unsupported") throw new TerminalAppError(unsupportedAppMessage(found.app));
  const app = found.app;
  try {
    await deviceAsks(db).ask(
      app.id,
      "terminal.new",
      { folder: input.folder, command: input.command },
      { timeoutMs: APP_TERMINAL_ASK_MS },
    );
  } catch (error) {
    throw classifyAskError(device, app, error);
  }
  return app;
}

function classifyAskError(device: Device, app: Device, error: unknown): TerminalAppError {
  if (!(error instanceof MethodError)) return new TerminalAppError(`Could not open a terminal on ${device.name}.`);
  if (error.message === `device ${app.id} did not answer in time`) {
    return new TerminalAppError(unknownOutcomeMessage(device, `The Classify app on ${device.name} did not answer in time.`), {
      ambiguous: true,
    });
  }
  if (error.message === `device ${app.id} disconnected` || error.message === "the ask was cancelled") {
    return new TerminalAppError(unknownOutcomeMessage(device, `The Classify app on ${device.name} disconnected before answering.`), {
      ambiguous: true,
    });
  }
  if (error.message === `device ${app.id} sent an answer this build cannot read`) {
    return new TerminalAppError(unknownOutcomeMessage(device, `The Classify app on ${device.name} sent an unreadable answer.`), {
      ambiguous: true,
    });
  }
  if (error.message === "The Classify window closed before the terminal opened.") {
    return new TerminalAppError(
      unknownOutcomeMessage(device, `The Classify app on ${device.name} closed its window before confirming the terminal.`),
      { ambiguous: true },
    );
  }
  if (error.message === `device ${app.id} is offline` || error.message.startsWith("This needs a newer Classify")) {
    return new TerminalAppError(error.message.startsWith("This needs a newer Classify") ? error.message : missingAppMessage(device));
  }
  return new TerminalAppError(error.message, { code: error.code });
}
