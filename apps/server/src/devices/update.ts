import type { DatabaseSync } from "node:sqlite";
import { compareReleaseVersions, featureMissingText, type Device, type Params, type Result } from "@chaeyn/classify-protocol";
import { deviceAsks } from "../join/ask.js";
import { MethodError } from "../protocol/errors.js";
import { busyWorkers } from "../release/update.js";
import { listDevices, readDevice, readDeviceRequests } from "./devices.js";

/** An install builds the release, so the ask gets longer than the 30 seconds a request without a part normally has. */
const DEVICE_UPDATE_ASK_MS = 10 * 60_000;
const NEEDS_NEWER = /^This needs a newer (?:Maru|Classify) on /;
const LAST_VERSION_WITHOUT_DEVICE_UPDATE = "0.2.5";

type Outcome = Result<"devices.update">["devices"][number];

function behind(installed: string | undefined, target: string): boolean {
  if (installed === undefined) return false;
  const order = compareReleaseVersions(installed, target);
  return order !== null && order < 0;
}

function recordTarget(db: DatabaseSync, id: string, version: string | null): void {
  db.prepare("UPDATE devices SET update_target = ? WHERE id = ?").run(version, id);
}

function readTarget(db: DatabaseSync, id: string): string | null {
  const row = db.prepare("SELECT update_target FROM devices WHERE id = ?").get(id);
  const value = row?.["update_target"];
  return typeof value === "string" ? value : null;
}

function cannotUpdateItself(db: DatabaseSync, device: Device): boolean {
  const listed = readDeviceRequests(db, device.id);
  if (listed !== null) return !listed.includes("device.update");
  if (device.version === undefined) return false;
  const order = compareReleaseVersions(device.version, LAST_VERSION_WITHOUT_DEVICE_UPDATE);
  return order !== null && order <= 0;
}

async function askUpdate(db: DatabaseSync, device: Device, version: string): Promise<Outcome> {
  const base = { device: device.id, name: device.name };
  try {
    const answer = await deviceAsks(db).ask(device.id, "device.update", { version }, { timeoutMs: DEVICE_UPDATE_ASK_MS });
    return { ...base, state: answer.to === answer.from ? "current" : "started" };
  } catch (error) {
    const message = error instanceof MethodError ? error.message : "the update failed";
    if (error instanceof MethodError && error.code === "unavailable" && NEEDS_NEWER.test(message)) {
      return { ...base, state: "old", message };
    }
    const workers = error instanceof MethodError && error.code === "conflict" ? busyWorkers(message) : null;
    if (workers !== null) return { ...base, state: "busy", workers, message };
    return { ...base, state: "failed", message };
  }
}

async function updateOne(db: DatabaseSync, device: Device, version: string): Promise<Outcome> {
  if (!behind(device.version, version) && device.version !== undefined) {
    return { device: device.id, name: device.name, state: "current" };
  }
  if (!deviceAsks(db).online(device.id)) {
    if (cannotUpdateItself(db, device)) {
      const message = featureMissingText({ side: "device", feature: "device.update", deviceName: device.name });
      return { device: device.id, name: device.name, state: "old", message };
    }
    recordTarget(db, device.id, version);
    return { device: device.id, name: device.name, state: "queued" };
  }
  return askUpdate(db, device, version);
}

/**
 * Sends `device.update` to every joined device that is behind `version`, all at once. A device that fails,
 * is busy, is old, or is offline never stops the others. An offline device keeps the target and gets the
 * request when it reconnects behind it.
 */
export async function updateJoinedDevices(db: DatabaseSync, params: Params<"devices.update">): Promise<Result<"devices.update">> {
  const joined = listDevices(db).filter((device) => device.kind === "joined" && !device.revoked);
  const chosen =
    params.device === undefined
      ? joined.filter((device) => behind(device.version, params.version))
      : joined.filter((device) => device.id === params.device);
  if (params.device !== undefined && chosen.length === 0) throw new MethodError("not_found", `no joined device ${params.device}`);
  return { devices: await Promise.all(chosen.map((device) => updateOne(db, device, params.version))) };
}

/** Called after a joined device reported its version and its request list: sends the recorded target when it is still behind. */
export function resumeQueuedUpdate(db: DatabaseSync, id: string): void {
  const target = readTarget(db, id);
  if (target === null) return;
  const device = readDevice(db, id);
  if (device === null || device.revoked) return;
  if (!behind(device.version, target)) {
    recordTarget(db, id, null);
    return;
  }
  void askUpdate(db, device, target);
}
