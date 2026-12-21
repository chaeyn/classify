import { randomUUID } from "node:crypto";
import { UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";
import { deviceIdFor } from "./device-ref.js";

export const COMPUTER_USAGE = `  computer status <device>             cua-driver, Accessibility, and Screen Recording on a Mac
  computer grant <device>              open the cua-driver permission prompts on that Mac
`;

export type ComputerArgs = { readonly action: "status" | "grant"; readonly device: string };

export function parseComputerArgs(argv: readonly string[]): ComputerArgs {
  const [action, device, ...rest] = argv;
  if ((action !== "status" && action !== "grant") || device === undefined || device.startsWith("-") || rest.length > 0) {
    throw new UsageError("usage: classify computer status <device> | classify computer grant <device>");
  }
  return { action, device };
}

export async function runComputer(args: ComputerArgs, socketPath: string, env?: NodeJS.ProcessEnv): Promise<string> {
  const device = await deviceIdFor(socketPath, env, args.device);
  if (args.action === "grant") {
    const granted = await callMethod(socketPath, "computer.grant", { device, key: randomUUID() }, undefined, env);
    return `${granted.text}\n`;
  }
  const status = await callMethod(socketPath, "computer.status", { device }, undefined, env);
  const lines = [
    `cua-driver ${status.installed ? (status.version ?? "unknown") : "not installed"}`,
    `accessibility ${status.accessibility}`,
    `screen recording ${status.screenRecording}`,
  ];
  if (status.reason !== null) lines.push(status.reason);
  return `${lines.join("\n")}\n`;
}
