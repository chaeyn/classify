import type { DatabaseSync } from "node:sqlite";
import {
  FeatureMissingError,
  type MemoryExternalKind,
  type MemoryProviderKind,
  type MemoryProviderReason,
  type Params,
  type Result,
} from "@chaeyn/classify-protocol";
import { readDevice } from "../devices/devices.js";
import { deviceAsks, type DeviceAsks } from "../join/ask.js";
import { listAgents } from "../agents/agents.js";
import { MethodError } from "../protocol/errors.js";
import type { Caller } from "../protocol/dispatch.js";
import { memoryCallerPolicy, requireMemoryManager } from "./policy.js";
import type { ExternalDevicePort, ExternalSyncHost } from "./external-sync.js";
import type { ExternalWorld } from "./external-scan.js";
import { probeSourceProviders } from "./source-probe.js";

const PROVIDERS_TTL_MS = 60_000;
const PROVIDER_PROBE_TIMEOUT_MS = 30_000;
const KINDS: readonly MemoryExternalKind[] = ["aside", "obsidian", "folder", "file"];

interface CachedProviders {
  readonly checkedAtMs: number;
  readonly checkedAt: string;
  readonly kinds: readonly MemoryProviderKind[];
}

const cache = new WeakMap<DatabaseSync, Map<string, CachedProviders>>();

export interface ProvidersHost extends ExternalSyncHost {
  readonly localWorld?: ExternalWorld;
  readonly runEnv?: NodeJS.ProcessEnv;
}

export interface ProvidersOptions {
  readonly bypassCache?: boolean;
}

export async function providersForDevice(
  host: ExternalSyncHost & { readonly localWorld?: ExternalWorld; readonly runEnv?: NodeJS.ProcessEnv },
  device: { readonly id: string; readonly kind: string; readonly revoked: boolean; readonly name: string },
  options: ProvidersOptions = {},
): Promise<Result<"memory.source.providers">> {
  const now = host.now();
  const checkedAt = now.toISOString();
  if (device.kind !== "primary" && device.kind !== "joined") {
    throw new MethodError("invalid_params", "The source device must be the main device or a joined device.");
  }
  const cached = cachedFor(host.db, device.id);
  if (options.bypassCache !== true && cached !== undefined) {
    const age = now.getTime() - cached.checkedAtMs;
    if (age >= 0 && age < PROVIDERS_TTL_MS) {
      return { deviceId: device.id, checkedAt: cached.checkedAt, kinds: cached.kinds.map((kind) => ({ ...kind })) };
    }
  }
  const kinds = await probeDevice(host, device);
  remember(host.db, device.id, { checkedAtMs: now.getTime(), checkedAt, kinds });
  return { deviceId: device.id, checkedAt, kinds: kinds.map((kind) => ({ ...kind })) };
}

export async function memorySourceProviders(
  host: ProvidersHost,
  caller: Caller,
  params: Params<"memory.source.providers">,
): Promise<Result<"memory.source.providers">> {
  const policy = memoryCallerPolicy(host.db, caller);
  requireMemoryManager(policy, "check memory source providers");
  const device = readDevice(host.db, params.device);
  if (device === null) throw new MethodError("not_found", `no device ${params.device}`);
  if (device.revoked) throw new MethodError("conflict", `device ${params.device} is revoked`);
  return providersForDevice(host, device);
}

async function probeDevice(
  host: ExternalSyncHost & { readonly localWorld?: ExternalWorld; readonly runEnv?: NodeJS.ProcessEnv },
  device: { readonly id: string; readonly kind: string; readonly name: string },
): Promise<MemoryProviderKind[]> {
  if (device.kind === "primary") {
    const world = host.localWorld ?? { env: host.runEnv ?? process.env };
    const result = await probeSourceProviders(world);
    return normalizeKinds(result.kinds);
  }
  const port: ExternalDevicePort = host.port ?? deviceAsks(host.db);
  if (!port.online(device.id)) return offlineKinds("device_offline");
  if (port.supports(device.id, "memory.source.probe")) {
    try {
      const result = await port.ask(device.id, "memory.source.probe", {}, { timeoutMs: PROVIDER_PROBE_TIMEOUT_MS });
      return normalizeKinds(result.kinds);
    } catch (error) {
      if (error instanceof FeatureMissingError) return oldDeviceKinds(host, device.id, port);
      return offlineKinds("device_offline");
    }
  }
  return oldDeviceKinds(host, device.id, port);
}

async function oldDeviceKinds(
  host: ExternalSyncHost,
  deviceId: string,
  port: ExternalDevicePort | DeviceAsks,
): Promise<MemoryProviderKind[]> {
  let aside: MemoryProviderKind;
  if (port.supports(deviceId, "memory.aside.status")) {
    try {
      const result = await port.ask(deviceId, "memory.aside.status", {}, { timeoutMs: PROVIDER_PROBE_TIMEOUT_MS });
      aside = result.installed
        ? { kind: "aside", available: true, version: result.version ?? null, reason: null }
        : { kind: "aside", available: false, version: null, reason: "not_installed" };
    } catch {
      aside = { kind: "aside", available: false, version: null, reason: "device_offline" };
    }
  } else {
    const agent = listAgents(host.db, deviceId).find((candidate) => candidate.name === "aside");
    aside =
      agent === undefined
        ? { kind: "aside", available: false, version: null, reason: "not_installed" }
        : { kind: "aside", available: true, version: agent.version, reason: null };
  }
  return [
    aside,
    { kind: "obsidian", available: false, version: null, reason: "device_unsupported" },
    { kind: "folder", available: true, version: null, reason: null },
    { kind: "file", available: true, version: null, reason: null },
  ];
}

function offlineKinds(reason: MemoryProviderReason): MemoryProviderKind[] {
  return [
    { kind: "aside", available: false, version: null, reason },
    { kind: "obsidian", available: false, version: null, reason },
    { kind: "folder", available: true, version: null, reason: null },
    { kind: "file", available: true, version: null, reason: null },
  ];
}

function normalizeKinds(kinds: readonly MemoryProviderKind[]): MemoryProviderKind[] {
  const byKind = new Map(kinds.map((entry) => [entry.kind, entry]));
  return KINDS.map((kind) => {
    const found = byKind.get(kind);
    if (found !== undefined) return found;
    if (kind === "folder" || kind === "file") return { kind, available: true, version: null, reason: null };
    return { kind, available: false, version: null, reason: "not_installed" };
  });
}

function cachedFor(db: DatabaseSync, deviceId: string): CachedProviders | undefined {
  return cache.get(db)?.get(deviceId);
}

function remember(db: DatabaseSync, deviceId: string, entry: CachedProviders): void {
  let entries = cache.get(db);
  if (entries === undefined) {
    entries = new Map();
    cache.set(db, entries);
  }
  entries.set(deviceId, entry);
}
