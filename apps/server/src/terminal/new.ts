import type { Device, Params, Result } from "@chaeyn/classify-protocol";
import { APPROVAL_EXPIRED } from "../approvals/constants.js";
import { writeAudit } from "../approvals/audit.js";
import { requestApproval } from "../approvals/store.js";
import { readBot } from "../bots/bots.js";
import { requireExecDevice } from "../exec/device-exec.js";
import { classifyCommand } from "../permissions/command.js";
import { decide } from "../permissions/decide.js";
import { MethodError } from "../protocol/errors.js";
import type { Caller, Services } from "../protocol/dispatch.js";
import { redactStoredText } from "../tools/redact.js";
import { openTerminalOnApp } from "./app.js";
import { TerminalCommandError, terminalCommandLine, terminalFolder } from "./command.js";

interface TerminalOpenInput {
  readonly folder: string;
  readonly command: readonly string[];
}

type TerminalServices = Pick<Services, "db">;

const AUDIT_MAX = 500;

export async function openTerminalForPerson(
  services: TerminalServices,
  device: Device,
  input: TerminalOpenInput,
): Promise<"app"> {
  await openTerminalOnApp(services.db, device, input);
  return "app";
}

export async function newTerminal(
  services: Services,
  caller: Caller,
  params: Params<"terminal.new">,
): Promise<Result<"terminal.new">> {
  const device = requireExecDevice(services.db, params.device);
  let folder: string;
  let display: string;
  try {
    folder = terminalFolder(params.folder ?? "~");
    display = terminalCommandLine(params.command);
  } catch (error) {
    if (error instanceof TerminalCommandError) throw new MethodError("invalid_params", error.message);
    throw error;
  }
  if (caller.kind === "bot") await allowForBot(services, caller, device, folder, display);
  const actor = actorOf(caller);
  const target = `${device.id} ${redactStoredText(display)}`.slice(0, AUDIT_MAX);
  try {
    await openTerminalForPerson(services, device, { folder, command: params.command });
    writeAudit(services.db, services.now().toISOString(), actor, "terminal.new", `${target} opened app`);
    return { opened: "app" };
  } catch (error) {
    writeAudit(
      services.db,
      services.now().toISOString(),
      actor,
      "terminal.new",
      `${target} ${error instanceof MethodError ? `error ${error.code}` : "error internal"}`,
    );
    throw error;
  }
}

async function allowForBot(
  services: Services,
  caller: Extract<Caller, { kind: "bot" }>,
  device: Device,
  folder: string,
  display: string,
): Promise<void> {
  const mode = readBot(services.db, caller.botId)?.permission ?? "full";
  const { effect, alwaysAsk } = classifyCommand(display, "", "");
  const decision = decide(
    mode,
    { tool: "terminal.new", effect, contained: false, command: display, alwaysAsk, settingsChange: false, review: null, connector: null },
    { allowlist: [], orchestrator: caller.orchestrator },
  );
  if (decision === "deny") throw new MethodError("forbidden", "a bot cannot open this terminal");
  if (mode === "full" && decision === "allow") return;
  const redacted = redactStoredText(display);
  const place = folder === "~" ? "" : ` in ${folder}`;
  const answer = await requestApproval({
    db: services.db,
    hub: services.hub,
    now: services.now().toISOString(),
    botId: caller.botId,
    conversationId: caller.conversationId,
    turnId: caller.turnId,
    tool: "terminal.new",
    summary: `Open a Classify Terminal tab on ${device.name}${place}: ${redacted}`.slice(0, 200),
    detail: `Device: ${device.name}\nFolder: ${folder}\nOpens in: Classify Terminal tab\nCommand: ${redacted}`,
    actor: `bot:${caller.botId}`,
  });
  if (answer === "allow") return;
  if (answer === "expire") throw new MethodError("forbidden", APPROVAL_EXPIRED);
  throw new MethodError("forbidden", "the approval was denied");
}

function actorOf(caller: Caller): string {
  if (caller.kind === "local") return "local";
  if (caller.kind === "device") return `device:${caller.id}`;
  return `bot:${caller.botId}`;
}
