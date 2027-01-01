import type { ExecResult } from "@chaeyn/classify-protocol";
import { shellQuote, type Tmux } from "@chaeyn/classify-runner";
import { MethodError } from "../protocol/errors.js";
import type { ExecHost, ShellRun } from "./host.js";
import { tailOf } from "./output.js";
import { NO_FOLDER_EXIT, NO_FOLDER_MARK, NOT_FOUND_EXIT, NOT_FOUND_MARK, STDIN_FAILED_MARK, STDIN_LARGE_MARK, execScript, pipedScript } from "./script.js";

const EXEC_SESSION = "maru-exec";
const PANE_TAIL_LINES = 200;

const PANE_TIMEOUT_HINT = ". The person did not answer in the terminal. Ask them in chat instead of opening the terminal again.";
const POLL_MS = 500;
const CHECK_TIMEOUT_MS = 15_000;

export interface ExecRequest {
  readonly exec: string;
  readonly command: readonly string[];
  readonly cwd: string | null;
  readonly timeoutMs: number;
  readonly stdinFrom: string | null;
  readonly signal?: AbortSignal;
}

interface PaneOptions {
  readonly onTarget: (tmux: string) => void;
  readonly pollMs?: number;
  readonly wait?: (ms: number) => Promise<void>;
  readonly clock?: () => number;
}

export async function execOnce(host: ExecHost, request: ExecRequest): Promise<ExecResult> {
  const ran = await host.run(execScript(request.command, request.cwd, "run"), request.timeoutMs, request.signal);
  if (request.signal?.aborted === true) throw new MethodError("unavailable", "the command was cancelled");
  if (ran.timedOut) throw timedOut(request.timeoutMs);
  refuseSetup(ran, request);
  return { exitCode: ran.code, stdout: tailOf(ran.stdout), stderr: tailOf(ran.stderr) };
}

export async function execPiped(host: ExecHost, request: ExecRequest): Promise<ExecResult> {
  const source = request.stdinFrom ?? "";
  const ran = await host.run(pipedScript(request.command, request.cwd, source), request.timeoutMs, request.signal);
  if (request.signal?.aborted === true) throw new MethodError("unavailable", "the command was cancelled");
  if (ran.timedOut) throw timedOut(request.timeoutMs);
  refuseSetup(ran, request);
  if (ran.stderr.includes(STDIN_LARGE_MARK)) {
    throw new MethodError("invalid_params", "the --stdin-from value is larger than 8 MiB");
  }
  if (ran.stderr.includes(STDIN_FAILED_MARK)) {
    throw new MethodError("unavailable", `the --stdin-from command failed, so the command did not run`);
  }
  return { exitCode: ran.code, stdout: tailOf(ran.stdout), stderr: tailOf(ran.stderr) };
}

export async function execInteractive(host: ExecHost, request: ExecRequest, options: PaneOptions): Promise<ExecResult> {
  const checked = await host.run(execScript(request.command, request.cwd, "check"), CHECK_TIMEOUT_MS, request.signal);
  if (aborted(request.signal)) throw new MethodError("unavailable", "the command was cancelled");
  if (checked.timedOut) throw new MethodError("unavailable", "the device did not answer in time");
  refuseSetup(checked, request);
  const marker = `maru-exec-${request.exec}`;
  const target = await openWindow(host.tmux);
  try {
    await tmuxStep(host.tmux, ["set-option", "-w", "-t", target, "remain-on-exit", "on"]);
    await host.tmux(["set-option", "-w", "-t", target, "remain-on-exit-format", ""]);
    await tmuxStep(host.tmux, ["set-option", "-w", "-t", target, "allow-rename", "on"]);
    await tmuxStep(host.tmux, ["set-option", "-w", "-t", target, "alternate-screen", "off"]);
    if (aborted(request.signal)) throw new MethodError("unavailable", "the command was cancelled");
    options.onTarget(target);
    const paneArgs = host.paneCommand(supervisedScript(request, marker));
    await tmuxStep(host.tmux, ["respawn-pane", "-k", "-t", target, ...paneArgs]);
    const exitCode = await waitForExit(host.tmux, target, request, options, marker);
    const captured = await host.tmux(["capture-pane", "-p", "-J", "-t", target, "-S", `-${String(PANE_TAIL_LINES)}`]);
    const tail = captured.ok ? captured.stdout.replace(/\s+$/, "") + "\n" : "";
    return { exitCode, stdout: tailOf(tail), stderr: "" };
  } finally {
    await host.tmux(["kill-window", "-t", target]);
  }
}

async function openWindow(tmux: Tmux): Promise<string> {
  const format = "#{session_name}:#{window_id}";
  const placeholder = ["sleep", "86400"];
  const added = await tmux(["new-window", "-d", "-P", "-F", format, "-t", `=${EXEC_SESSION}:`, ...placeholder]);
  if (added.ok) return added.stdout.trim();
  const created = await tmux(["new-session", "-d", "-P", "-F", format, "-s", EXEC_SESSION, ...placeholder]);
  if (created.ok) return created.stdout.trim();
  throw new MethodError("unavailable", `tmux could not open a window on the device: ${created.error ?? "no tmux"}`.slice(0, 2000));
}

async function tmuxStep(tmux: Tmux, args: readonly string[]): Promise<void> {
  const result = await tmux(args);
  if (!result.ok) throw new MethodError("unavailable", `tmux ${args[0] ?? ""} failed: ${result.error ?? ""}`.trim().slice(0, 2000));
}

function supervisedScript(request: ExecRequest, marker: string): string {
  const inner = execScript(request.command, request.cwd, "run");
  return [
    `/bin/sh -c ${shellQuote(inner)}`,
    "code=$?",
    `printf '\\033]2;%s:%s\\007' ${shellQuote(marker)} "$code"`,
    "exec sleep 86400",
  ].join("\n");
}

async function waitForExit(tmux: Tmux, target: string, request: ExecRequest, options: PaneOptions, marker: string): Promise<number> {
  const clock = options.clock ?? Date.now;
  const wait = options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const deadline = clock() + request.timeoutMs;
  for (;;) {
    if (request.signal?.aborted === true) throw new MethodError("unavailable", "the command was cancelled");
    const state = await tmux(["display-message", "-p", "-t", target, "#{pane_dead} #{pane_dead_status} #{pane_title}"]);
    if (!state.ok) throw new MethodError("unavailable", "the terminal closed before the command ended");
    const [dead, status, ...title] = state.stdout.trim().split(" ");
    const paneTitle = title.join(" ");
    if (paneTitle.startsWith(`${marker}:`)) return exitCodeOf(paneTitle.slice(marker.length + 1));
    if (dead === "1") return exitCodeOf(status);
    if (clock() >= deadline) throw timedOut(request.timeoutMs, PANE_TIMEOUT_HINT);
    await wait(options.pollMs ?? POLL_MS);
  }
}

function aborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function exitCodeOf(status: string | undefined): number {
  if (status === undefined || status === "") return 1;
  const code = Number(status);
  return Number.isInteger(code) && code >= 0 && code <= 255 ? code : 1;
}

function refuseSetup(ran: ShellRun, request: ExecRequest): void {
  if (ran.code === NOT_FOUND_EXIT && ran.stderr.includes(NOT_FOUND_MARK)) {
    throw new MethodError("not_found", `command not found on the device: ${request.command[0] ?? ""}`);
  }
  if (ran.code === NO_FOLDER_EXIT && ran.stderr.includes(NO_FOLDER_MARK)) {
    throw new MethodError("invalid_params", `no such folder on the device: ${request.cwd ?? ""}`);
  }
}

function timedOut(timeoutMs: number, hint = ""): MethodError {
  return new MethodError("unavailable", `the command timed out after ${String(Math.round(timeoutMs / 1000))} s and was stopped${hint}`);
}
