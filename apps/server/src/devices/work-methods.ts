import type { DatabaseSync } from "node:sqlite";
import type { Device, DeviceRequestName, Params, Result } from "@chaeyn/classify-protocol";
import { writeAudit } from "../approvals/audit.js";
import { APPROVAL_EXPIRED } from "../approvals/constants.js";
import { requestApproval } from "../approvals/store.js";
import { deviceAsks, type DeviceAsks } from "../join/ask.js";
import type { Caller, Services } from "../protocol/dispatch.js";
import { MethodError } from "../protocol/errors.js";
import { decide } from "../permissions/decide.js";
import { readDevice } from "./devices.js";
import { pullChunk, pushChunk } from "./transfer.js";
import { findOnDevice, readOnDevice, type WorkWorld } from "./work.js";

type WorkServices = Pick<Services, "db" | "now" | "runEnv">;
type WorkName = "device.find" | "device.read" | "device.pull" | "device.push";

const AUDIT_MAX = 500;

export function deviceOffline(device: Pick<Device, "name">): MethodError {
  return new MethodError(
    "unavailable",
    `device ${device.name} is offline. Classify must be running on it. Ask whether to wait, then run this again with --wait <seconds>.`,
  );
}

export async function findOnAnyDevice(services: WorkServices, caller: Caller, params: Params<"device.find">): Promise<Result<"device.find">> {
  const { device: id, waitSeconds, ...ask } = params;
  const device = workDevice(services.db, id);
  audit(services, caller, "device.find", device, params.glob);
  return place(services, device, waitSeconds, "device.find", ask, undefined, (world) => findOnDevice(ask, world));
}

export async function readOnAnyDevice(services: WorkServices, caller: Caller, params: Params<"device.read">): Promise<Result<"device.read">> {
  const { device: id, waitSeconds, ...ask } = params;
  const device = workDevice(services.db, id);
  audit(services, caller, "device.read", device, params.path);
  return place(services, device, waitSeconds, "device.read", ask, undefined, (world) => readOnDevice(ask, world));
}

export async function pullFromAnyDevice(services: WorkServices, caller: Caller, params: Params<"device.pull">): Promise<Result<"device.pull">> {
  const { device: id, waitSeconds, ...ask } = params;
  const device = workDevice(services.db, id);
  if (ask.offset === 0) audit(services, caller, "device.pull", device, params.path);
  return place(services, device, waitSeconds, "device.pull", ask, undefined, (world) => pullChunk(ask, world));
}

export async function pushToAnyDevice(
  services: Pick<Services, "db" | "hub" | "now" | "runEnv">,
  caller: Caller,
  params: Params<"device.push">,
): Promise<Result<"device.push">> {
  const { device: id, waitSeconds, ...ask } = params;
  const device = workDevice(services.db, id);
  if (ask.offset === 0 && ask.end !== "abort") {
    if (caller.kind === "bot") await allowPush(services, caller, device, ask.path);
    audit(services, caller, "device.push", device, params.path);
  }
  return place(services, device, waitSeconds, "device.push", ask, undefined, (world) => pushChunk(ask, world));
}

async function allowPush(
  services: Pick<Services, "db" | "hub" | "now">,
  caller: Extract<Caller, { kind: "bot" }>,
  device: Device,
  path: string,
): Promise<void> {
  const decision = decide(
    "full",
    { tool: "device.push", effect: "write", contained: false, command: null, alwaysAsk: false, settingsChange: false, review: null, connector: null },
    { allowlist: [], orchestrator: caller.orchestrator },
  );
  if (decision === "allow") return;
  if (decision === "deny") throw new MethodError("forbidden", "a bot cannot write files on a device");
  const answer = await requestApproval({
    db: services.db,
    hub: services.hub,
    now: services.now().toISOString(),
    botId: caller.botId,
    conversationId: caller.conversationId,
    turnId: caller.turnId,
    tool: "device.push",
    summary: `Copy a file to ${device.name}: ${path}`.slice(0, 200),
    detail: path,
    actor: `bot:${caller.botId}`,
  });
  if (answer === "allow") return;
  if (answer === "expire") throw new MethodError("forbidden", APPROVAL_EXPIRED);
  throw new MethodError("forbidden", "the approval was denied");
}

export async function untilOnline(asks: DeviceAsks, device: Pick<Device, "id" | "name">, waitSeconds: number | undefined): Promise<void> {
  if (asks.online(device.id)) return;
  if (waitSeconds === undefined) throw deviceOffline(device);
  const arrived = await new Promise<boolean>((settle) => {
    const timer = setTimeout(() => {
      stop();
      settle(false);
    }, waitSeconds * 1000);
    timer.unref();
    const stop = asks.onConnect((id) => {
      if (id !== device.id) return;
      clearTimeout(timer);
      stop();
      settle(true);
    });
  });
  if (!arrived) {
    throw new MethodError("unavailable", `device ${device.name} is still offline after ${String(waitSeconds)} seconds`);
  }
}

async function place<N extends WorkName & DeviceRequestName>(
  services: WorkServices,
  device: Device,
  waitSeconds: number | undefined,
  name: N,
  ask: Parameters<DeviceAsks["ask"]>[2],
  timeoutMs: number | undefined,
  here: (world: WorkWorld) => Promise<Result<N>>,
): Promise<Result<N>> {
  if (device.kind === "primary") return here({ env: services.runEnv });
  const asks = deviceAsks(services.db);
  await untilOnline(asks, device, waitSeconds);
  return asks.ask(device.id, name, ask as never, timeoutMs === undefined ? {} : { timeoutMs });
}

function workDevice(db: DatabaseSync, id: string): Device {
  const device = readDevice(db, id);
  if (device === null) throw new MethodError("not_found", `no device ${id}`);
  if (device.revoked) throw new MethodError("conflict", `the device ${device.name} is revoked`);
  if (device.kind === "primary" || device.kind === "joined") return device;
  const kind = device.kind === "ssh" ? "an ssh" : "a client";
  throw new MethodError(
    "unavailable",
    `device ${device.name} is ${kind} device. Files need Classify Server on it: run classify serve --join there.`,
  );
}

function audit(services: WorkServices, caller: Caller, action: WorkName, device: Device, what: string): void {
  writeAudit(services.db, services.now().toISOString(), actorOf(caller), action, `${device.id} ${what}`.slice(0, AUDIT_MAX));
}

function actorOf(caller: Caller): string {
  if (caller.kind === "local") return "local";
  if (caller.kind === "device") return `device:${caller.id}`;
  return `bot:${caller.botId}`;
}


