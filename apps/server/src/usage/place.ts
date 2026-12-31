export const DEVICE_OFFLINE = "Device offline";

type UsageDeviceKind = "primary" | "joined" | "ssh" | "client";

export type UsageDevice = {
  readonly id: string;
  readonly name: string;
  readonly kind: UsageDeviceKind;
  readonly sshAlias: string | null;
  readonly machineId?: string | null;
  readonly online?: boolean;
  readonly lastSeenAt?: string | null;
  readonly pairedAt?: string | null;
};

export type UsageInstall = {
  readonly deviceId: string;
  readonly name: string;
  readonly signedIn: boolean | null;
  readonly connected: boolean;
  readonly identity: string | null;
};

export type UsageSeat = {
  readonly id: string;
  readonly name: string;
  readonly kind: UsageDeviceKind;
  readonly sshAlias: string | null;
  readonly identity: string | null;
};

type UsageTarget =
  | { readonly kind: "local" }
  | { readonly kind: "missing" }
  | { readonly kind: "hidden" }
  | { readonly kind: "unsigned"; readonly device: string }
  | { readonly kind: "seats"; readonly seats: readonly UsageSeat[] };

export function usageTarget(
  agent: string,
  primaryId: string | null,
  devices: readonly UsageDevice[],
  installs: readonly UsageInstall[],
): UsageTarget {
  if (installs.length === 0) return { kind: "local" };
  const eligible = representativeDevices(devices);
  const named = installs.filter((install) => install.name === agent);
  const live = new Map(eligible.map((device) => [device.id, device]));
  const rows = installs.flatMap((install) => {
    if (install.name !== agent || !install.connected) return [];
    const device = live.get(install.deviceId);
    return device === undefined ? [] : [{ install, device }];
  });
  const order = new Map(eligible.map((device, index) => [device.id, index]));
  const compare = (a: (typeof rows)[number], b: (typeof rows)[number]): number => {
    const home = Number(a.device.id !== primaryId) - Number(b.device.id !== primaryId);
    if (home !== 0) return home;
    return (order.get(a.device.id) ?? 0) - (order.get(b.device.id) ?? 0);
  };
  const seats = rows
    .filter((row) => row.install.signedIn !== false)
    .sort(compare)
    .map((row) => seatOf(row.device, row.install, primaryId));
  if (seats.length > 0) return { kind: "seats", seats };
  const firstOut = rows.sort(compare)[0];
  if (firstOut !== undefined) return { kind: "unsigned", device: firstOut.device.name };
  return named.some((install) => live.has(install.deviceId)) ? { kind: "hidden" } : { kind: "missing" };
}

function seatOf(device: UsageDevice, install: UsageInstall, primaryId: string | null): UsageSeat {
  const kind = device.id === primaryId ? "primary" : device.kind;
  return { id: device.id, name: device.name, kind, sshAlias: device.sshAlias, identity: install.identity };
}

function representativeDevices(devices: readonly UsageDevice[]): UsageDevice[] {
  const chosen = new Map<string, UsageDevice>();
  for (const device of devices) {
    if (device.kind === "client") continue;
    const key =
      device.machineId === null || device.machineId === undefined || device.machineId.length === 0
        ? device.id
        : device.machineId;
    const current = chosen.get(key);
    if (current === undefined || preferred(device, current)) chosen.set(key, device);
  }
  const selected = new Set(chosen.values());
  return devices.filter((device) => selected.has(device));
}

function preferred(device: UsageDevice, current: UsageDevice): boolean {
  const online = isOnline(device);
  const currentOnline = isOnline(current);
  if (online !== currentOnline) return online;
  const primary = device.kind === "primary";
  const currentPrimary = current.kind === "primary";
  if (primary !== currentPrimary) return primary;
  const seen = device.lastSeenAt ?? "";
  const currentSeen = current.lastSeenAt ?? "";
  if (seen !== currentSeen) return seen > currentSeen;
  const paired = device.pairedAt ?? "";
  const currentPaired = current.pairedAt ?? "";
  if (paired !== currentPaired) return paired > currentPaired;
  return device.id > current.id;
}

function isOnline(device: UsageDevice): boolean {
  return device.online === true || device.kind === "primary";
}
