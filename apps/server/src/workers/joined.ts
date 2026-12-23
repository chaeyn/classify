import type { DatabaseSync } from "node:sqlite";
import type { Device, PermissionMode, Worker } from "@chaeyn/classify-protocol";
import type { LaunchEngine } from "@chaeyn/classify-runner";
import { readDevice } from "../devices/devices.js";
import { deviceAsks } from "../join/ask.js";
import { MethodError } from "../protocol/errors.js";
import { requireRunnable, type Runnable } from "../runs/runs.js";

export type JoinedDevice = Extract<Device, { kind: "joined" }>;
export type WorkerDevice = Runnable | JoinedDevice;

type JoinedStart =
  | { readonly state: "running"; readonly tmux: string }
  | { readonly state: "failed"; readonly problem: string }
  | { readonly state: "offline"; readonly problem: string };

interface JoinedLaunch {
  readonly worker: string;
  readonly engine: LaunchEngine;
  readonly folder: string;
  readonly prompt: string;
  readonly env: Readonly<Record<string, string>>;
}

const NO_ANSWER = "the device started no terminal";

export function requireWorkerDevice(db: DatabaseSync, deviceId: string): WorkerDevice {
  const device = readDevice(db, deviceId);
  if (device?.kind !== "joined") return requireRunnable(db, deviceId);
  if (device.revoked) throw new MethodError("forbidden", "the device is revoked");
  return device;
}

export function joinedDeviceOf(db: DatabaseSync, worker: Pick<Worker, "device">): JoinedDevice | null {
  if (worker.device === null) return null;
  const device = readDevice(db, worker.device);
  return device?.kind === "joined" ? device : null;
}

function launchParams(request: JoinedLaunch) {
  return {
    worker: request.worker,
    engine: request.engine,
    folder: request.folder,
    prompt: request.prompt,
    env: { ...request.env },
  };
}

export async function startOnJoined(db: DatabaseSync, device: JoinedDevice, request: JoinedLaunch): Promise<JoinedStart> {
  try {
    const answer = await deviceAsks(db).ask(device.id, "worker.start", launchParams(request));
    if (answer.tmux !== null) return { state: "running", tmux: answer.tmux };
    return { state: "failed", problem: answer.problem ?? NO_ANSWER };
  } catch (error) {
    if (error instanceof MethodError && error.code === "unavailable") {
      return { state: "offline", problem: `the device ${device.name} is offline` };
    }
    throw error;
  }
}

interface JoinedResume extends JoinedLaunch {
  readonly previous: string;
}

export async function resumeOnJoined(db: DatabaseSync, device: JoinedDevice, request: JoinedResume): Promise<JoinedStart> {
  try {
    const answer = await deviceAsks(db).ask(device.id, "worker.resume", {
      ...launchParams(request),
      previous: request.previous,
    });
    if (answer.tmux !== null) return { state: "running", tmux: answer.tmux };
    return { state: "failed", problem: answer.problem ?? NO_ANSWER };
  } catch (error) {
    if (error instanceof MethodError && error.code === "unavailable") {
      if (/^This needs a newer (?:Maru|Classify)\b/.test(error.message)) return startOnJoined(db, device, request);
      return { state: "offline", problem: `the device ${device.name} is offline` };
    }
    throw error;
  }
}

export async function steerOnJoined(db: DatabaseSync, device: JoinedDevice, tmux: string, text: string): Promise<void> {
  await deviceAsks(db).ask(device.id, "worker.steer", { tmux, text });
}

export async function stopOnJoined(db: DatabaseSync, device: JoinedDevice, tmux: string): Promise<void> {
  await deviceAsks(db).ask(device.id, "worker.stop", { tmux });
}

interface JoinedAcpStart {
  readonly worker: string;
  readonly engine: string;
  readonly folder: string;
  readonly prompt: string;
  readonly mode: PermissionMode;
  readonly env: Readonly<Record<string, string>>;
  readonly authMethod?: string;
}

const NO_SESSION = "the device started no agent";

export async function startAcpOnJoined(db: DatabaseSync, device: JoinedDevice, request: JoinedAcpStart): Promise<JoinedStart> {
  try {
    const answer = await deviceAsks(db).ask(device.id, "worker.acp.start", {
      worker: request.worker,
      engine: request.engine,
      folder: request.folder,
      prompt: request.prompt,
      mode: request.mode,
      env: { ...request.env },
      ...(request.authMethod === undefined ? {} : { authMethod: request.authMethod }),
    });
    if (answer.session !== null) return { state: "running", tmux: answer.session };
    return { state: "failed", problem: (answer.problem ?? NO_SESSION).slice(0, 2000) };
  } catch (error) {
    if (error instanceof MethodError && error.code === "unavailable") {
      return { state: "offline", problem: `the device ${device.name} is offline` };
    }
    throw error;
  }
}

export async function steerAcpOnJoined(db: DatabaseSync, device: JoinedDevice, session: string, text: string): Promise<void> {
  await deviceAsks(db).ask(device.id, "worker.acp.steer", { session, text });
}

export async function stopAcpOnJoined(db: DatabaseSync, device: JoinedDevice, session: string): Promise<void> {
  await deviceAsks(db).ask(device.id, "worker.acp.stop", { session });
}
