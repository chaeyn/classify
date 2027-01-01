import { randomUUID } from "node:crypto";
import {
  EXEC_INTERACTIVE_TIMEOUT_DEFAULT_S,
  EXEC_TIMEOUT_DEFAULT_S,
  type Device,
  type ExecResult,
  type Params,
} from "@chaeyn/classify-protocol";
import { shellJoin } from "@chaeyn/classify-runner";
import { writeAudit } from "../approvals/audit.js";
import { APPROVAL_EXPIRED } from "../approvals/constants.js";
import { requestApproval } from "../approvals/store.js";
import { writeRunOutcome } from "../conversations/run-card.js";
import { cardOutput, presentOutput } from "../conversations/run-command.js";
import { withTransaction } from "../db/database.js";
import { readDevice } from "../devices/devices.js";
import { deviceAsks } from "../join/ask.js";
import { classifyCommand } from "../permissions/command.js";
import { decide } from "../permissions/decide.js";
import type { Caller, Services } from "../protocol/dispatch.js";
import { MethodError } from "../protocol/errors.js";
import { redactStoredText } from "../tools/redact.js";
import { untilOnline } from "../devices/work-methods.js";
import {
  TerminalAppError,
  appStillReady,
  missingAppMessage,
  requireTerminalApp,
  unknownOutcomeMessage,
} from "../terminal/app.js";
import { postExecCard } from "./card.js";
import { localHost, sshHost, type ExecHost } from "./host.js";
import { presentResult } from "./output.js";
import { pipedHere } from "./piped-local.js";
import { closeExec, openExec, type ExecCancel } from "./registry.js";
import { execInteractive, execOnce, execPiped, type ExecRequest } from "./run.js";

export type ExecServices = Pick<Services, "db" | "hub" | "now" | "dataDir" | "runEnv">;

const ASK_GRACE_MS = 30_000;
const AUDIT_COMMAND_MAX = 200;

type BotCaller = Extract<Caller, { kind: "bot" }>;

export async function deviceExec(services: Services, caller: Caller, params: Params<"device.exec">): Promise<ExecResult> {
  const device = requireExecDevice(services.db, params.device);
  const interactive = params.interactive === true;
  const display = shellJoin(params.command);
  if (interactive && params.stdinFrom !== undefined) {
    throw new MethodError("invalid_params", "a piped command takes its input on the device; it does not open a terminal");
  }
  if (interactive && caller.kind !== "bot") {
    throw new MethodError("invalid_params", "device exec --interactive runs inside a bot turn; in your own terminal, run the command there");
  }
  let app: Device | null = null;
  if (interactive) {
    try {
      app = requireTerminalApp(services.db, device);
    } catch (error) {
      return audited(services, actorOf(caller), device, display, () => {
        throw error;
      });
    }
  }
  if (caller.kind === "bot") await allowForBot(services, caller, device, display);
  const seconds = params.timeout ?? (interactive ? EXEC_INTERACTIVE_TIMEOUT_DEFAULT_S : EXEC_TIMEOUT_DEFAULT_S);
  const request: ExecRequest = {
    exec: randomUUID(),
    command: params.command,
    cwd: params.cwd ?? null,
    timeoutMs: seconds * 1000,
    stdinFrom: params.stdinFrom ?? null,
  };
  return audited(services, actorOf(caller), device, display, async () => {
    if (device.kind === "joined") await untilOnline(deviceAsks(services.db), device, params.waitSeconds);
    if (!interactive || caller.kind !== "bot") return presentResult(await runOnceOn(services, device, request));
    if (app === null) throw new TerminalAppError(missingAppMessage(device));
    const problem = appStillReady(services.db, device, app);
    if (problem !== null) throw problem;
    return lockCardAfter(services, request.exec, runInPane(services, device, request, app, { conversation: caller.conversationId, turn: caller.turnId }, () => {
      postExecCard(
        services.db,
        {
          conversation: caller.conversationId,
          bot: caller.botId,
          turn: caller.turnId,
          exec: request.exec,
          device: device.id,
          command: display,
          reason: `Answer in this terminal on ${device.name}`,
        },
        services.now().toISOString(),
      );
      services.hub.flush();
    }));
  });
}

async function lockCardAfter(services: ExecServices, exec: string, running: Promise<ExecResult>): Promise<ExecResult> {
  let finished: { exitCode: number; output?: string } = { exitCode: 1 };
  try {
    const result = await running;
    finished = { exitCode: result.exitCode, output: cardOutput(presentOutput(result.stdout, result.stderr)) };
    return result;
  } finally {
    const outcome = finished.exitCode === 0 ? { by: "ran" as const, ...finished } : { by: "failed" as const, ...finished };
    withTransaction(services.db, () => {
      writeRunOutcome(services.db, exec, outcome, services.now().toISOString());
    });
    services.hub.flush();
  }
}

export function requireExecDevice(db: ExecServices["db"], id: string): Device {
  const device = readDevice(db, id);
  if (device === null) throw new MethodError("not_found", `no device ${id}`);
  if (device.revoked) throw new MethodError("conflict", `the device ${device.name} is revoked`);
  if (device.kind === "client") throw new MethodError("forbidden", `${device.name} only shows Classify; it does not run commands`);
  return device;
}

async function runInPane(
  services: ExecServices,
  device: Device,
  base: ExecRequest,
  app: Device,
  waiter: { readonly conversation: string; readonly turn: string } | null,
  onReady: () => void,
): Promise<ExecResult> {
  const live = openExec(services.db, {
    id: base.exec,
    device: device.id,
    joined: device.kind === "joined",
    sshAlias: device.kind === "ssh" ? device.sshAlias : null,
    ...(waiter === null ? {} : waiter),
  });
  const request: ExecRequest = { ...base, signal: live.abort.signal };
  const appState = { gone: false };
  const unbind = deviceAsks(services.db).onDisconnect((id) => {
    if (id !== app.id || appState.gone) return;
    appState.gone = true;
    live.abort.abort();
  });
  const onTarget = (tmux: string): void => {
    if (live.tmux !== null) return;
    live.tmux = tmux;
    onReady();
  };
  try {
    const raw =
      device.kind === "joined"
        ? await deviceAsks(services.db).ask(
            device.id,
            "device.exec",
            {
              exec: request.exec,
              command: request.command,
              cwd: request.cwd,
              timeoutMs: request.timeoutMs,
              interactive: true,
            },
            { timeoutMs: null, signal: AbortSignal.any([AbortSignal.timeout(request.timeoutMs + ASK_GRACE_MS), live.abort.signal]), onPart: (part) => {
              onTarget(part.tmux);
            } },
          ).catch(offline(device))
        : await execInteractive(await hostOf(services, device), request, { onTarget });
    return presentResult(raw, live.typed);
  } catch (error) {
    if (live.cancel !== null) return presentResult(cancelledResult(live.cancel), live.typed);
    if (appState.gone) {
      throw new TerminalAppError(
        unknownOutcomeMessage(device, `The Classify app on ${device.name} disconnected before the command ended.`),
        { ambiguous: true },
      );
    }
    throw error;
  } finally {
    unbind();
    closeExec(services.db, request.exec);
  }
}

function cancelledResult(cancel: ExecCancel): ExecResult {
  const stderr =
    cancel.by === "skip"
      ? "cancelled: the person skipped this terminal step. Do not open it again; ask what they want in chat."
      : `cancelled: the person replied in chat: ${cancel.text}`;
  return { exitCode: 1, stdout: "", stderr };
}

async function runOnceOn(services: ExecServices, device: Device, request: ExecRequest): Promise<ExecResult> {
  if (request.stdinFrom !== null && device.kind !== "joined") {
    if (device.kind === "ssh") return execPiped(await hostOf(services, device), request);
    return pipedHere(services.runEnv, request);
  }
  if (device.kind !== "joined") return execOnce(await hostOf(services, device), request);
  return deviceAsks(services.db)
    .ask(
      device.id,
      "device.exec",
      {
        exec: request.exec,
        command: request.command,
        cwd: request.cwd,
        timeoutMs: request.timeoutMs,
        interactive: false,
        ...(request.stdinFrom === null ? {} : { stdinFrom: request.stdinFrom }),
      },
      { timeoutMs: request.timeoutMs + ASK_GRACE_MS },
    )
    .catch(offline(device));
}

function hostOf(services: ExecServices, device: Device): Promise<ExecHost> | ExecHost {
  if (device.kind === "ssh") return sshHost(device.sshAlias, services.dataDir, services.runEnv);
  return localHost(services.runEnv);
}

function offline(device: Device): (error: unknown) => never {
  return (error) => {
    if (!(error instanceof MethodError) || error.code !== "unavailable") throw error;
    if (error.message.endsWith(" is offline")) {
      throw new MethodError(
        "unavailable",
        `device ${device.name} is offline. Classify must be running on it. Ask whether to wait, then run this again with --wait <seconds>.`,
      );
    }
    if (error.message.endsWith(" disconnected")) {
      throw new MethodError("unavailable", `the device ${device.name} disconnected before the command ended`);
    }
    if (error.message === "the ask was cancelled") throw new MethodError("unavailable", `the device ${device.name} did not answer in time`);
    throw error;
  };
}

async function allowForBot(services: Services, caller: BotCaller, device: Device, display: string): Promise<void> {
  const { effect, alwaysAsk } = classifyCommand(display, "", "");
  const decision = decide(
    "full",
    { tool: "device.exec", effect, contained: false, command: display, alwaysAsk, settingsChange: false, review: null, connector: null },
    { allowlist: [], orchestrator: caller.orchestrator },
  );
  if (decision === "allow") return;
  if (decision === "deny") throw new MethodError("forbidden", "a bot cannot run this command");
  const answer = await requestApproval({
    db: services.db,
    hub: services.hub,
    now: services.now().toISOString(),
    botId: caller.botId,
    conversationId: caller.conversationId,
    turnId: caller.turnId,
    tool: "device.exec",
    summary: `Run on ${device.name}: ${display}`.slice(0, 200),
    detail: redactStoredText(display),
    actor: `bot:${caller.botId}`,
  });
  if (answer === "allow") return;
  if (answer === "expire") throw new MethodError("forbidden", APPROVAL_EXPIRED);
  throw new MethodError("forbidden", "the approval was denied");
}

async function audited(
  services: ExecServices,
  actor: string,
  device: Device,
  display: string,
  run: () => Promise<ExecResult> | ExecResult,
): Promise<ExecResult> {
  const command = redactStoredText(display).slice(0, AUDIT_COMMAND_MAX);
  const write = (outcome: string): void => {
    writeAudit(services.db, services.now().toISOString(), actor, "device.exec", `${device.id} ${command} ${outcome}`);
  };
  try {
    const result = await run();
    write(`exit ${String(result.exitCode)}`);
    return result;
  } catch (error) {
    write(error instanceof MethodError ? `error ${error.code}` : "error internal");
    throw error;
  }
}

function actorOf(caller: Caller): string {
  if (caller.kind === "local") return "local";
  if (caller.kind === "device") return `device:${caller.id}`;
  return `bot:${caller.botId}`;
}
