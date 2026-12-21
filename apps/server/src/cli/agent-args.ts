import { UsageError } from "../daemon/errors.js";

export type AgentArgs =
  | { readonly action: "ls"; readonly device?: string; readonly refresh: boolean }
  | { readonly action: "report" }
  | { readonly action: "install"; readonly name: string }
  | { readonly action: "connect" | "disconnect"; readonly device: string; readonly name: string };

const LS_USAGE = "usage: classify agent ls [--device <id or name>] [--refresh]";

export const AGENT_USAGE = `  agent ls [--device <id or name>] [--refresh]
                                       list the agent CLIs of each device; --refresh looks again, ssh devices too
  agent report                         detect this device's agent CLIs and report them to the primary
  agent install <name>                 install an agent CLI on this device with its official installer
  agent connect <device> <name>        enable an agent as a Worker engine on that device
  agent disconnect <device> <name>     stop using an agent as a Worker engine on that device
`;

export function parseAgentArgs(argv: readonly string[]): AgentArgs {
  const [action, ...rest] = argv;
  if (action === "ls") return parseList(rest);
  if (action === "report") {
    if (rest.length > 0) throw new UsageError("usage: classify agent report");
    return { action };
  }
  if (action === "install") {
    const [name, ...extra] = rest;
    if (name === undefined || name.startsWith("-") || extra.length > 0) throw new UsageError("usage: classify agent install <name>");
    return { action, name };
  }
  if (action === "connect" || action === "disconnect") {
    const [device, name, ...extra] = rest;
    if (device === undefined || name === undefined || device.startsWith("-") || name.startsWith("-") || extra.length > 0) {
      throw new UsageError(`usage: classify agent ${action} <device> <name>`);
    }
    return { action, device, name };
  }
  throw new UsageError("usage: classify agent ls | report | install | connect | disconnect");
}

function parseList(argv: readonly string[]): AgentArgs {
  let device: string | undefined;
  let refresh = false;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--refresh" && !refresh) {
      refresh = true;
      continue;
    }
    const value = argv[index + 1];
    if (token !== "--device" || device !== undefined || value === undefined || value.startsWith("-")) throw new UsageError(LS_USAGE);
    device = value;
    index += 1;
  }
  return { action: "ls", refresh, ...(device === undefined ? {} : { device }) };
}
