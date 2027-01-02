import { randomUUID } from "node:crypto";
import { formatPairingLink, type Device, type Machine, type Pin } from "@chaeyn/classify-protocol";
import { UsageError } from "../daemon/errors.js";
import { resolveDataDir } from "../daemon/paths.js";
import { describeCapacity, readLocalCapacity } from "../devices/capacity-reading.js";
import { callMethod } from "./client.js";
import { deviceIdFor } from "./device-ref.js";
import { DEVICE_EXEC_USAGE, parseDeviceExecArgs, type DeviceExecArgs } from "./device-exec.js";
import { DEVICE_WORK_USAGE, isDeviceWorkAction, parseDeviceWorkArgs, runDeviceWork, type DeviceWorkArgs, type DeviceWorkIo } from "./device-work.js";

export type DeviceArgs =
  | { readonly action: "pair"; readonly name: string; readonly kind: "client" | "joined" }
  | { readonly action: "add"; readonly name: string; readonly host: string }
  | { readonly action: "ls" }
  | { readonly action: "rename"; readonly id: string; readonly name: string }
  | { readonly action: "revoke"; readonly id: string }
  | { readonly action: "machines" }
  | { readonly action: "revoke-machine" | "stop-daemon"; readonly id: string }
  | { readonly action: "skip"; readonly exec: string }
  | { readonly action: "report" }
  | { readonly action: "pin-ls" }
  | { readonly action: "pin-set"; readonly scope: Pin["scope"]; readonly target: string; readonly device: string }
  | { readonly action: "pin-clear"; readonly scope: Pin["scope"]; readonly target: string }
  | DeviceExecArgs
  | DeviceWorkArgs;

const PIN_SET_USAGE = "usage: classify device pin set (--bot <id> | --workspace <folder>) <device>";
const PIN_CLEAR_USAGE = "usage: classify device pin clear (--bot <id> | --workspace <folder>)";

export const DEVICE_USAGE = `  device pair <name> [--joined]        print a one-time pairing code and link (ten minutes)
  device add <name> <host>             add an ssh device and probe it
  device ls                            list paired devices
  device rename <id> <name>            rename a device
  device revoke <id>                   revoke a device and disconnect it
  device machines                      list machines: the app and the daemon of one computer on one line
  device revoke-machine <id>           revoke the app and the daemon of one machine
  device stop-daemon <id>              stop only the daemon of one machine, the app stays paired
  device skip <exec>                   cancel a command that waits for the person in a terminal
  device report                        on a joined device: send its cores, load and memory now
  device pin ls                        list the standing pins
  device pin set (--bot <id> | --workspace <folder>) <device>
                                       run a bot's or a folder's work on one device
  device pin clear (--bot <id> | --workspace <folder>)
                                       remove a standing pin
${DEVICE_EXEC_USAGE}${DEVICE_WORK_USAGE}`;

export function parseDeviceArgs(argv: readonly string[]): DeviceArgs {
  const [action, ...rest] = argv;
  if (isDeviceWorkAction(action)) return parseDeviceWorkArgs(action, rest);
  if (action === "ls") {
    if (rest.length > 0) throw new UsageError("device ls takes no arguments");
    return { action };
  }
  if (action === "report") {
    if (rest.length > 0) throw new UsageError("device report takes no arguments");
    return { action };
  }
  if (action === "revoke") {
    const [id, ...extra] = rest;
    if (id === undefined || extra.length > 0) throw new UsageError("usage: classify device revoke <id>");
    return { action, id };
  }
  if (action === "machines") {
    if (rest.length > 0) throw new UsageError("device machines takes no arguments");
    return { action };
  }
  if (action === "revoke-machine" || action === "stop-daemon") {
    const [id, ...extra] = rest;
    if (id === undefined || extra.length > 0) throw new UsageError(`usage: classify device ${action} <id>`);
    return { action, id };
  }
  if (action === "skip") {
    const [exec, ...extra] = rest;
    if (exec === undefined || extra.length > 0) throw new UsageError("usage: classify device skip <exec>");
    return { action, exec };
  }
  if (action === "add") {
    const [name, host, ...extra] = rest;
    if (name === undefined || host === undefined || name.startsWith("-") || extra.length > 0) {
      throw new UsageError("usage: classify device add <name> <host>");
    }
    return { action, name, host };
  }
  if (action === "rename") {
    const [id, name, ...extra] = rest;
    if (id === undefined || name === undefined || name.startsWith("-") || extra.length > 0) {
      throw new UsageError("usage: classify device rename <id> <name>");
    }
    return { action, id, name };
  }
  if (action === "pair") {
    const joined = rest.includes("--joined");
    const names = rest.filter((token) => token !== "--joined");
    const [name, ...extra] = names;
    if (name === undefined || name.startsWith("-") || extra.length > 0) {
      throw new UsageError("usage: classify device pair <name> [--joined]");
    }
    return { action, name, kind: joined ? "joined" : "client" };
  }
  if (action === "pin") return parsePinArgs(rest);
  if (action === "exec") return parseDeviceExecArgs(rest);
  throw new UsageError("usage: classify device pair | add | ls | machines | rename | revoke | revoke-machine | stop-daemon | skip | report | pin | exec | find | read");
}

function parsePinArgs(argv: readonly string[]): DeviceArgs {
  const [action, ...rest] = argv;
  if (action === "ls") {
    if (rest.length > 0) throw new UsageError("device pin ls takes no arguments");
    return { action: "pin-ls" };
  }
  if (action === "set") {
    const [flag, target, device, ...extra] = rest;
    const scope = pinScope(flag);
    if (scope === null || target === undefined || device === undefined || device.startsWith("-") || extra.length > 0) {
      throw new UsageError(PIN_SET_USAGE);
    }
    return { action: "pin-set", scope, target, device };
  }
  if (action === "clear") {
    const [flag, target, ...extra] = rest;
    const scope = pinScope(flag);
    if (scope === null || target === undefined || extra.length > 0) throw new UsageError(PIN_CLEAR_USAGE);
    return { action: "pin-clear", scope, target };
  }
  throw new UsageError("usage: classify device pin ls | set | clear");
}

function pinScope(flag: string | undefined): Pin["scope"] | null {
  if (flag === "--bot") return "bot";
  if (flag === "--workspace") return "workspace";
  return null;
}

export async function runDevice(args: DeviceArgs, socketPath: string, env?: NodeJS.ProcessEnv, io?: DeviceWorkIo): Promise<string> {
  switch (args.action) {
    case "pair": {
      const issued = await callMethod(
        socketPath,
        "device.add",
        {
          name: args.name,
          kind: args.kind,
          key: randomUUID(),
        },
        undefined,
        env,
      );
      if (issued.kind === "ssh") throw new UsageError("device pair does not add an ssh host");
      const info = await callMethod(socketPath, "connect.info", {}, undefined, env).catch(() => null);
      const relay = info?.relays[0] ?? "https://relay.maru.chaeyn.com";
      const link =
        info === null
          ? null
          : formatPairingLink({
              kind: "key",
              server: info.server,
              publicKey: info.publicKey,
              relay,
              code: issued.code,
            });
      return `code: ${issued.code}\nexpires: ${issued.expiresAt}\n${link === null ? "" : `link: ${link}\n`}`;
    }
    case "add": {
      const added = await callMethod(
        socketPath,
        "device.add",
        { kind: "ssh", name: args.name, host: args.host, key: randomUUID() },
        60_000,
        env,
      );
      if (added.kind !== "ssh") throw new UsageError("device add expected an ssh device");
      return `added ${added.device.id}\n`;
    }
    case "ls": {
      const { devices } = await callMethod(socketPath, "device.list", {}, undefined, env);
      return formatDevices(devices);
    }
    case "rename": {
      const device = await callMethod(
        socketPath,
        "device.rename",
        { id: args.id, name: args.name, key: randomUUID() },
        60_000,
        env,
      );
      return `renamed ${device.id}  ${device.name}\n`;
    }
    case "revoke":
      await callMethod(socketPath, "device.revoke", { id: args.id, key: randomUUID() }, undefined, env);
      return `revoked ${args.id}\n`;
    case "machines": {
      const { machines } = await callMethod(socketPath, "machine.list", {}, undefined, env);
      return formatMachines(machines);
    }
    case "revoke-machine":
      await callMethod(socketPath, "machine.revoke", { id: args.id, key: randomUUID() }, undefined, env);
      return `revoked ${args.id}\n`;
    case "stop-daemon":
      await callMethod(socketPath, "machine.daemon.stop", { id: args.id, key: randomUUID() }, undefined, env);
      return `stopped the daemon of ${args.id}\n`;
    case "skip":
      await callMethod(socketPath, "device.exec.skip", { exec: args.exec, key: randomUUID() }, undefined, env);
      return `skipped ${args.exec}\n`;
    case "report": {
      const report = await readLocalCapacity(0, { dataDir: resolveDataDir(env ?? process.env) });
      await callMethod(socketPath, "device.report", report, undefined, env);
      return `reported  ${describeCapacity(report)}\n`;
    }
    case "pin-ls": {
      const { pins } = await callMethod(socketPath, "pin.list", {}, undefined, env);
      return formatPins(pins);
    }
    case "pin-set": {
      const pin = await callMethod(
        socketPath,
        "pin.set",
        { scope: args.scope, target: args.target, device: await deviceIdFor(socketPath, env, args.device), key: randomUUID() },
        undefined,
        env,
      );
      return `pinned ${formatPin(pin)}`;
    }
    case "pin-clear":
      await callMethod(socketPath, "pin.clear", { scope: args.scope, target: args.target, key: randomUUID() }, undefined, env);
      return `cleared ${args.scope}  ${args.target}\n`;
    case "exec":
      throw new UsageError("classify device exec answers an exit code; run it through the classify command");
    case "find":
    case "read":
    case "pull":
    case "push":
      return runDeviceWork(args, socketPath, env, io);
  }
}

function capacityColumns(device: Device): string {
  if (device.revoked) return "";
  const state = device.state === undefined ? "" : `  ${device.state}`;
  return device.capacity === undefined ? state : `${state}  ${describeCapacity(device.capacity)}`;
}

function formatPins(pins: readonly Pin[]): string {
  if (pins.length === 0) return "no pins\n";
  return pins.map(formatPin).join("");
}

function formatPin(pin: Pin): string {
  return `${pin.scope}  ${pin.target}  ${pin.device}\n`;
}

function formatDevices(devices: readonly Device[]): string {
  if (devices.length === 0) return "no devices\n";
  return devices
    .map((device) => {
      const state = `${device.revoked ? "revoked" : `last seen ${device.lastSeenAt ?? "never"}`}${capacityColumns(device)}`;
      if (device.kind === "ssh") return `${device.id}  ssh  ${device.name}  ${device.sshAlias}  ${state}\n`;
      return `${device.id}  ${device.kind}  ${device.name}  ${state}\n`;
    })
    .join("");
}

function formatMachines(machines: readonly Machine[]): string {
  if (machines.length === 0) return "no machines\n";
  return machines
    .map((machine) => {
      const roles = [machine.app === null ? null : "app", machine.daemon === null ? null : machine.daemon.kind === "ssh" ? "ssh" : "daemon"];
      return `${machine.id}  ${machine.name}  ${roles.filter((role) => role !== null).join("+")}  ${machine.state ?? "unknown"}${machine.version === undefined ? "" : `  ${machine.version}`}\n`;
    })
    .join("");
}
