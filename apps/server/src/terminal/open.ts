import type { Params, Result } from "@chaeyn/classify-protocol";
import { parseRunId, type TmuxTarget } from "@chaeyn/classify-runner";
import { readDevice } from "../devices/devices.js";
import type { Caller, Services } from "../protocol/dispatch.js";
import { MethodError } from "../protocol/errors.js";
import { findRecord, openSource, requireRunnable } from "../runs/runs.js";
import { readWorker } from "../workers/workers.js";
import { execGrant } from "../exec/terminal.js";
import type { TerminalGrant } from "./tickets.js";

export async function openTerminal(
  services: Services,
  caller: Caller,
  params: Params<"terminal.open">,
): Promise<Result<"terminal.open">> {
  return openWith(services, caller, params, false);
}

export async function openTerminalState(
  services: Services,
  caller: Caller,
  params: Params<"terminal.openState">,
): Promise<Result<"terminal.openState">> {
  return openWith(services, caller, params, true);
}

async function openWith(
  services: Services,
  caller: Caller,
  params: Params<"terminal.open">,
  state: boolean,
): Promise<Result<"terminal.open">> {
  const grant =
    params.target.kind === "run"
      ? await runGrant(services, caller, params.target.device, params.target.id, params.mode)
      : params.target.kind === "exec"
        ? execGrant(services.db, caller.kind === "bot", params.target.id, params.mode, actorOf(caller))
        : workerGrant(services, caller, params.target.id, params.mode);
  const { ticket, expiresAt } = services.tickets.issue(state ? { ...grant, state: true } : grant);
  return { ticket, path: "/terminal/" + ticket, expiresAt };
}

async function runGrant(
  services: Services,
  caller: Caller,
  deviceId: string,
  rawId: string,
  mode: TerminalGrant["mode"],
): Promise<TerminalGrant> {
  if (caller.kind === "bot") throw new MethodError("forbidden", "a bot cannot open a run terminal");
  const device = requireRunnable(services.db, deviceId);
  const { source } = openSource(device, services.dataDir, services.runEnv);
  const id = parseRunId(rawId);
  if (id === null) throw new MethodError("not_found", `no run ${rawId}`);
  const record = await findRecord(source, id);
  if (record === null) throw new MethodError("not_found", `no run ${id}`);
  if (record.summary.state !== "running" || record.target === null) {
    throw new MethodError("not_found", "the run has no live terminal");
  }
  return {
    mode,
    device: device.id,
    tmuxTarget: formatTarget(record.target),
    sshAlias: device.kind === "ssh" ? device.sshAlias : null,
    actor: actorOf(caller),
    joined: false,
  };
}

function workerGrant(
  services: Services,
  caller: Caller,
  id: string,
  mode: TerminalGrant["mode"],
): TerminalGrant {
  const worker = readWorker(services.db, id);
  if (worker === null) throw new MethodError("not_found", `no worker ${id}`);
  if (worker.tmux === null || !worker.capabilities.includes("terminal")) {
    throw new MethodError("forbidden", "this worker has no terminal");
  }
  if (caller.kind === "bot" && (worker.bot !== caller.botId || mode !== "watch")) {
    throw new MethodError("forbidden", "a bot may only watch its own worker terminal");
  }
  const deviceId = worker.device ?? "";
  const device = deviceId === "" ? null : readDevice(services.db, deviceId);
  return {
    mode,
    device: deviceId,
    tmuxTarget: worker.tmux,
    sshAlias: device !== null && device.kind === "ssh" ? device.sshAlias : null,
    actor: actorOf(caller),
    joined: device !== null && device.kind === "joined",
  };
}

function formatTarget(target: TmuxTarget): string {
  return `${target.session}:${target.window}`;
}

function actorOf(caller: Caller): string {
  if (caller.kind === "local") return "local";
  if (caller.kind === "device") return `device:${caller.id}`;
  return `bot:${caller.botId}`;
}
