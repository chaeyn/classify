import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Device, Params, Result } from "@chaeyn/classify-protocol";
import { shellJoin, shellQuote } from "@chaeyn/classify-runner";
import { APPROVAL_EXPIRED } from "../approvals/constants.js";
import { writeAudit } from "../approvals/audit.js";
import { requestApproval } from "../approvals/store.js";
import { readBot } from "../bots/bots.js";
import { text, textOrNull } from "../db/rows.js";
import { readDevice } from "../devices/devices.js";
import { requireExecDevice } from "../exec/device-exec.js";
import { localHost, sshHost } from "../exec/host.js";
import { deviceAsks } from "../join/ask.js";
import { classifyCommand } from "../permissions/command.js";
import { decide } from "../permissions/decide.js";
import { MethodError } from "../protocol/errors.js";
import type { Caller, Services } from "../protocol/dispatch.js";
import { redactStoredText } from "../tools/redact.js";
import { TerminalCommandError, terminalCommandLine, terminalFolder } from "./command.js";

export class NoTerminalError extends MethodError {
  constructor(deviceName: string) {
    super("unavailable", `No terminal app is available on ${deviceName}. Open Classify there to use a terminal tab.`);
  }
}

type TerminalOpenOutcome = "app" | "os";

interface TerminalOpenInput {
  readonly folder: string;
  readonly command: readonly string[];
}

type TerminalServices = Pick<Services, "db" | "dataDir" | "runEnv">;

const APP_TERMINAL_ASK_MS = 30_000;
const SYSTEM_TERMINAL_TIMEOUT_MS = 15_000;
const AUDIT_MAX = 500;

const LAUNCH_SCRIPT = `content=$1
script=$(mktemp "\${TMPDIR:-/tmp}/maru-terminal.XXXXXX") || { echo 'E no-temp'; exit 0; }
printf '%s' "$content" > "$script" || { rm -f "$script"; echo 'E no-temp'; exit 0; }
chmod 700 "$script" || { rm -f "$script"; echo 'E no-temp'; exit 0; }
if [ "$(uname -s)" = Darwin ]; then
  open -a Terminal "$script" >/dev/null 2>&1 || { rm -f "$script"; echo 'E no-terminal'; exit 0; }
  echo 'O os'
  exit 0
fi
if command -v x-terminal-emulator >/dev/null 2>&1; then
  x-terminal-emulator -e /bin/sh "$script" >/dev/null 2>&1 &
  echo 'O os'
  exit 0
fi
if command -v gnome-terminal >/dev/null 2>&1; then
  gnome-terminal -- /bin/sh "$script" >/dev/null 2>&1 &
  echo 'O os'
  exit 0
fi
if command -v konsole >/dev/null 2>&1; then
  konsole -e /bin/sh "$script" >/dev/null 2>&1 &
  echo 'O os'
  exit 0
fi
if command -v xfce4-terminal >/dev/null 2>&1; then
  xfce4-terminal -x /bin/sh "$script" >/dev/null 2>&1 &
  echo 'O os'
  exit 0
fi
if command -v xterm >/dev/null 2>&1; then
  xterm -e /bin/sh "$script" >/dev/null 2>&1 &
  echo 'O os'
  exit 0
fi
rm -f "$script"
echo 'E no-terminal'
exit 0
`;

function folderExpr(folder: string): string {
  if (folder === "~") return '"$HOME"';
  if (folder.startsWith("~/")) return `"$HOME"/${shellQuote(folder.slice(2))}`;
  return shellQuote(folder);
}

function launcherFor(input: TerminalOpenInput): string {
  return [
    "#!/bin/sh",
    'rm -f -- "$0" || exit 1',
    `cd ${folderExpr(input.folder)} || exit 1`,
    shellJoin(input.command),
    'exec "${SHELL:-/bin/sh}" -l',
  ].join("\n") + "\n";
}

function connectedAppFor(db: DatabaseSync, device: Device): Device | null {
  if (device.kind !== "primary" && device.kind !== "joined") return null;
  const row = db.prepare("SELECT machine_id FROM devices WHERE id = ?").get(device.id);
  const machineId = row === undefined ? null : textOrNull(row, "machine_id");
  if (machineId === null || machineId === "") return null;
  const ids = db
    .prepare(
      `SELECT id FROM devices
       WHERE kind = 'client' AND revoked_at IS NULL AND machine_id = ?
       ORDER BY COALESCE(last_seen_at, '') DESC, COALESCE(paired_at, '') DESC, id DESC`,
    )
    .all(machineId)
    .map((entry) => text(entry, "id"));
  const asks = deviceAsks(db);
  const apps = ids
    .filter((id) => asks.appOnline(id))
    .map((id) => readDevice(db, id))
    .filter((app): app is Device => app !== null);
  if (apps.length === 0) return null;
  return apps.find((app) => asks.supports(app.id, "terminal.new")) ?? apps[0] ?? null;
}

export async function openTerminalForPerson(
  services: TerminalServices,
  device: Device,
  input: TerminalOpenInput,
): Promise<TerminalOpenOutcome> {
  const app = connectedAppFor(services.db, device);
  if (app !== null) {
    await deviceAsks(services.db).ask(
      app.id,
      "terminal.new",
      { folder: input.folder, command: input.command },
      { timeoutMs: APP_TERMINAL_ASK_MS },
    );
    return "app";
  }
  const launcher = launcherFor(input);
  const ran = await runLauncher(services, device, launcher);
  if (ran.timedOut) {
    throw new MethodError("unavailable", `Opening a terminal on ${device.name} timed out`);
  }
  const lines = ran.stdout.split("\n").map((line) => line.trim());
  if (lines.includes("O os")) return "os";
  if (lines.includes("E no-folder")) {
    throw new MethodError("invalid_params", `That folder does not exist on ${device.name}.`);
  }
  if (lines.includes("E no-terminal")) {
    throw new NoTerminalError(device.name);
  }
  if (lines.includes("E no-temp")) {
    throw new MethodError("unavailable", `Could not create a terminal launcher on ${device.name}.`);
  }
  throw new MethodError("unavailable", `Could not open a terminal on ${device.name}.`);
}

async function runLauncher(
  services: TerminalServices,
  device: Device,
  launcher: string,
): Promise<{ readonly stdout: string; readonly timedOut: boolean }> {
  if (device.kind === "primary") {
    const host = await localHost(services.runEnv);
    const ran = await host.run(`set -- ${shellQuote(launcher)}\n${LAUNCH_SCRIPT}`, SYSTEM_TERMINAL_TIMEOUT_MS);
    return { stdout: ran.stdout, timedOut: ran.timedOut };
  }
  if (device.kind === "ssh") {
    const host = sshHost(device.sshAlias, services.dataDir, services.runEnv);
    const ran = await host.run(`set -- ${shellQuote(launcher)}\n${LAUNCH_SCRIPT}`, SYSTEM_TERMINAL_TIMEOUT_MS);
    return { stdout: ran.stdout, timedOut: ran.timedOut };
  }
  if (device.kind === "joined") {
    const result = await deviceAsks(services.db).ask(
      device.id,
      "device.exec",
      {
        exec: randomUUID(),
        command: ["/bin/sh", "-c", LAUNCH_SCRIPT, "maru-terminal", launcher],
        cwd: null,
        timeoutMs: SYSTEM_TERMINAL_TIMEOUT_MS,
        interactive: false,
      },
      { timeoutMs: SYSTEM_TERMINAL_TIMEOUT_MS + 30_000 },
    );
    return { stdout: result.stdout, timedOut: false };
  }
  throw new MethodError("forbidden", `${device.name} cannot open a terminal`);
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
    const opened = await openTerminalForPerson(services, device, { folder, command: params.command });
    writeAudit(
      services.db,
      services.now().toISOString(),
      actor,
      "terminal.new",
      `${target} ${opened === "app" ? "opened app" : "opened os"}`,
    );
    return { opened };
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
  const app = connectedAppFor(services.db, device) !== null;
  const summaryTarget = app ? `a Classify Terminal tab on ${device.name}` : `the system terminal on ${device.name}`;
  const place = folder === "~" ? "" : ` in ${folder}`;
  const detailTarget = app ? "Classify Terminal tab" : "system terminal";
  const answer = await requestApproval({
    db: services.db,
    hub: services.hub,
    now: services.now().toISOString(),
    botId: caller.botId,
    conversationId: caller.conversationId,
    turnId: caller.turnId,
    tool: "terminal.new",
    summary: `Open ${summaryTarget}${place}: ${redacted}`.slice(0, 200),
    detail: `Device: ${device.name}\nFolder: ${folder}\nOpens in: ${detailTarget}\nCommand: ${redacted}`,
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
