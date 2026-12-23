import { ptyEnv, type SpawnPty } from "@chaeyn/classify-runner";
import { engineRunner, readSignIn, type WorkerEngine } from "../engines/worker.js";
import { MethodError } from "../protocol/errors.js";
import {
  cleanOutput,
  closeSignIn,
  openSignIn,
  pendingSignIn,
  releaseSignIn,
  requireEngineCommand,
  signInKey,
  waitForSignIn,
  type LoginStarter,
  type SignInOutcome,
  type SignInProgress,
  type SignInSession,
  SIGN_IN_SESSION_MS,
  SILENT_PROGRESS,
  STOPPED_TEXT,
} from "./sign-in.js";

const DEVICE_CODE_TIMEOUT_MS = 30_000;
const DEVICE_WAIT_MS = 25_000;
const PASTE_CODE_TIMEOUT_MS = 60_000;

const PTY_COLUMNS = 4096;
const PTY_ROWS = 40;
const DEVICE_URL = /https:\/\/[^\s"'<>]+?(?=[.,;:)]?\s)/;
const URL_CONTINUATION = /^[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+$/;
const USER_CODE = /(?<![A-Za-z0-9-])[A-Z0-9]{4,12}(?:-[A-Z0-9]{4,12})+(?=[.,;:)]?\s)/;
const URL_USER_CODE = /[?&]user_code=([A-Za-z0-9]{4,12}(?:-[A-Za-z0-9]{4,12})+)(?![A-Za-z0-9-])/;
const PASTED_CODE = /^[!-~]{8,2048}$/;
const PASTED_JSON_MAX = 4096;
const PASTED_JSON_SECRET_MIN = 8;
const NOT_PRINTABLE = /[^ -~]/g;
const REDACTED = "[redacted]";

export interface DeviceCodeRecipe {
  readonly engine: WorkerEngine;
  readonly args: readonly string[];
  readonly paste?: "json";
}

export interface DeviceCodeHost {
  readonly runEnv: NodeJS.ProcessEnv;
  readonly dataDir?: string;
  readonly loadPty: () => Promise<SpawnPty>;
  readonly progress?: SignInProgress;
  readonly signedIn?: () => Promise<void>;
}

type DeviceWaitOutcome = SignInOutcome | { readonly outcome: "pending" };

interface DeviceCodeStart {
  readonly url: string;
  readonly userCode?: string;
  readonly signIn: string;
}

interface PasteCodeStart {
  readonly url: string;
  readonly signIn: string;
}

const settling = new Map<string, Promise<SignInOutcome>>();

export function deviceCodeIn(output: string): { readonly url: string; readonly userCode: string } | null {
  const text = cleanOutput(output);
  const url = DEVICE_URL.exec(text)?.[0];
  if (url === undefined) return null;
  const userCode = USER_CODE.exec(text.replace(DEVICE_URL, " "))?.[0] ?? URL_USER_CODE.exec(url)?.[1];
  if (userCode === undefined) return null;
  return { url, userCode };
}

function unfoldWrappedUrl(output: string): string {
  const lines = output.split(/\r?\n|\r/);
  const merged: string[] = [];
  for (const line of lines) {
    const previous = merged.at(-1);
    if (previous !== undefined && /https:\/\/\S+$/.test(previous) && URL_CONTINUATION.test(line) && !/^https?:\/\//.test(line)) {
      merged[merged.length - 1] = previous + line;
      continue;
    }
    merged.push(line);
  }
  return merged.join("\n");
}

export function signInLinkIn(output: string): { readonly url: string } | null {
  const url = DEVICE_URL.exec(unfoldWrappedUrl(cleanOutput(output)))?.[0];
  return url === undefined ? null : { url };
}

export function signInFailureLine(output: string): string {
  const lines = cleanOutput(output)
    .split(/\r?\n|\r/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !isUrlLine(line));
  return (lines.at(-1) ?? "").slice(0, 500);
}

function isUrlLine(line: string): boolean {
  return /^https:\/\//.test(line) || (line.length > 180 && line.includes("https://"));
}

export function signInFailed(error: string): SignInOutcome {
  return { outcome: "failed", error };
}

export function failedWith(progress: SignInProgress, error: string): SignInOutcome {
  progress.emit("failed", { reason: error });
  return signInFailed(error);
}

export async function confirmSignedIn(
  engine: WorkerEngine,
  runEnv: NodeJS.ProcessEnv,
  progress: SignInProgress = SILENT_PROGRESS,
  signedIn?: () => Promise<void>,
  dataDir?: string,
): Promise<SignInOutcome> {
  progress.emit("verifying");
  const problem = engine.signInArgs === null ? null : signInProblem(engine, await readSignIn(engine, engineRunner(runEnv, dataDir)));
  if (problem !== null) return failedWith(progress, problem);
  await signedIn?.().catch(() => undefined);
  progress.emit("done");
  return { outcome: "ok" };
}

function signInProblem(engine: WorkerEngine, state: "signed-in" | "signed-out" | "unknown"): string | null {
  if (state === "signed-in") return null;
  const command = [engine.bin, ...(engine.signInArgs ?? [])].join(" ");
  return `${engine.label} finished the sign-in but ${command} does not report a sign-in`;
}

export function startDeviceCodeLogin(host: DeviceCodeHost, recipe: DeviceCodeRecipe, deviceId: string): Promise<DeviceCodeStart> {
  return reportStart(host, recipe, async (progress) => {
    const { session, found } = await openPtyLogin(host, recipe, deviceId, progress, deviceCodeIn);
    progress.emit("waiting-for-browser", found);
    settling.set(session.key, settleDeviceLogin(host, recipe, session));
    return { ...found, signIn: progress.id };
  });
}

export function startPasteCodeLogin(host: DeviceCodeHost, recipe: DeviceCodeRecipe, deviceId: string): Promise<PasteCodeStart> {
  return reportStart(host, recipe, async (progress) => {
    const { found } = await openPtyLogin(host, recipe, deviceId, progress, signInLinkIn);
    progress.emit("waiting-for-code", found);
    return { ...found, signIn: progress.id };
  });
}

async function reportStart<T>(host: DeviceCodeHost, recipe: DeviceCodeRecipe, open: (progress: SignInProgress) => Promise<T>): Promise<T> {
  const progress = host.progress ?? SILENT_PROGRESS;
  progress.emit("preparing");
  try {
    return await open(progress);
  } catch (error) {
    progress.emit("failed", { reason: error instanceof Error ? error.message : `${recipe.engine.label} sign-in did not start` });
    throw error;
  }
}

async function openPtyLogin<T>(
  host: DeviceCodeHost,
  recipe: DeviceCodeRecipe,
  deviceId: string,
  progress: SignInProgress,
  scrape: (output: string) => T | null,
): Promise<{ readonly session: SignInSession; readonly found: T }> {
  const label = recipe.engine.label;
  const command = await requireEngineCommand(recipe.engine, host.runEnv);
  const spawnPty = await loadSpawnPty(host, label);
  let session: SignInSession;
  try {
    session = openSignIn(recipeKey(recipe, deviceId), ptyStarter(spawnPty, command.path, recipe.args, ptyEnv(command.env)), progress);
  } catch {
    throw new MethodError("unavailable", `${label} sign-in did not start`);
  }
  await waitForSignIn(session, () => session.exited || scrape(session.output) !== null, DEVICE_CODE_TIMEOUT_MS);
  const found = scrape(session.output);
  if (found !== null && !session.exited && session.stopped === null) return { session, found };
  releaseSignIn(session);
  const detail = signInFailureLine(session.output);
  throw new MethodError("unavailable", detail.length > 0 ? `${label} sign-in did not start: ${detail}` : `${label} sign-in did not start`);
}

async function settleDeviceLogin(host: DeviceCodeHost, recipe: DeviceCodeRecipe, session: SignInSession): Promise<SignInOutcome> {
  await waitForSignIn(session, () => session.exited || session.stopped !== null, SIGN_IN_SESSION_MS);
  if (session.stopped !== null) return signInFailed(STOPPED_TEXT[session.stopped]);
  if (!session.exited) {
    releaseSignIn(session, "timeout");
    return signInFailed(STOPPED_TEXT.timeout);
  }
  releaseSignIn(session);
  if (session.exitCode !== 0) {
    const detail = signInFailureLine(session.output);
    return failedWith(session.progress, detail.length > 0 ? detail : `the ${recipe.engine.label} sign-in failed`);
  }
  return confirmSignedIn(recipe.engine, host.runEnv, session.progress, host.signedIn, host.dataDir);
}

export async function waitDeviceCodeLogin(recipe: DeviceCodeRecipe, deviceId: string, waitMs = DEVICE_WAIT_MS): Promise<DeviceWaitOutcome> {
  const key = recipeKey(recipe, deviceId);
  const outcome = settling.get(key);
  if (outcome === undefined) return signInFailed(`no ${recipe.engine.label} sign-in is open for this device; start again`);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pending = new Promise<{ readonly outcome: "pending" }>((resolve) => {
    timer = setTimeout(() => {
      resolve({ outcome: "pending" });
    }, waitMs);
  });
  const result = await Promise.race([outcome, pending]);
  clearTimeout(timer);
  if (result.outcome === "pending") return result;
  if (settling.get(key) === outcome) settling.delete(key);
  return result;
}

export async function finishPasteCodeLogin(
  recipe: DeviceCodeRecipe,
  deviceId: string,
  code: string,
  signedIn?: () => Promise<void>,
): Promise<SignInOutcome> {
  const label = recipe.engine.label;
  const session = pendingSignIn(recipeKey(recipe, deviceId));
  if (session === undefined || session.exited) {
    closeSignIn(recipeKey(recipe, deviceId));
    return signInFailed(`no ${label} sign-in is open for this device; start again`);
  }
  const pasted = pastedLine(recipe, code);
  if (pasted === null) return signInFailed(recipe.paste === "json" ? "that is not the sign-in JSON; copy the entire JSON response" : "that is not a sign-in code");
  const before = session.output.length;
  session.progress.emit("verifying");
  session.handle.write(`${pasted}\r`);
  const exited = await waitForSignIn(session, () => session.exited || session.stopped !== null, PASTE_CODE_TIMEOUT_MS);
  if (session.stopped !== null) return signInFailed(STOPPED_TEXT[session.stopped]);
  if (exited && session.exitCode === 0) {
    releaseSignIn(session);
    await signedIn?.().catch(() => undefined);
    session.progress.emit("done");
    return { outcome: "ok" };
  }
  const detail = redact(exited ? signInFailureLine(session.output.slice(before)) : `${label} did not answer in time`, pastedSecrets(recipe, pasted));
  const outcome = failedWith(session.progress, detail.length > 0 ? detail : `the ${label} sign-in failed`);
  releaseSignIn(session);
  return outcome;
}

function pastedLine(recipe: DeviceCodeRecipe, code: string): string | null {
  if (recipe.paste === "json") return jsonLine(code);
  const pasted = code.trim();
  return PASTED_CODE.test(pasted) ? pasted : null;
}

function jsonObject(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function jsonLine(text: string): string | null {
  const parsed = jsonObject(text);
  if (parsed === null) return null;
  const line = JSON.stringify(parsed).replace(NOT_PRINTABLE, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`);
  return line.length > PASTED_JSON_MAX ? null : line;
}

function redact(text: string, secrets: readonly string[]): string {
  return secrets.reduce((clean, secret) => clean.split(secret).join(REDACTED), text);
}

function pastedSecrets(recipe: DeviceCodeRecipe, pasted: string): readonly string[] {
  if (recipe.paste === "json") return [pasted, ...jsonSecrets(pasted)];
  if (!URL.canParse(pasted)) return [pasted];
  const code = new URL(pasted).searchParams.get("code");
  return code === null || code.length === 0 ? [pasted] : [pasted, code, encodeURIComponent(code)];
}

function jsonSecrets(line: string): readonly string[] {
  return Object.values(jsonObject(line) ?? {})
    .filter((value): value is string => typeof value === "string" && value.length >= PASTED_JSON_SECRET_MIN)
    .sort((a, b) => b.length - a.length);
}

export function cancelDeviceCodeLogin(recipe: DeviceCodeRecipe, deviceId: string): void {
  closeSignIn(recipeKey(recipe, deviceId));
}

export function recipeKey(recipe: DeviceCodeRecipe, deviceId: string): string {
  return signInKey(recipe.engine.name, deviceId);
}

function ptyStarter(spawnPty: SpawnPty, bin: string, args: readonly string[], env: Record<string, string>): LoginStarter {
  return (sink) => {
    const pty = spawnPty(bin, [...args], { name: "xterm-256color", cols: PTY_COLUMNS, rows: PTY_ROWS, env });
    pty.onData((text) => {
      sink.output(text);
    });
    pty.onExit((event) => {
      sink.exit(event.exitCode, false);
    });
    return {
      write: (data) => {
        pty.write(data);
      },
      kill: () => {
        pty.kill();
      },
    };
  };
}

async function loadSpawnPty(host: DeviceCodeHost, label: string): Promise<SpawnPty> {
  try {
    return await host.loadPty();
  } catch {
    throw new MethodError("unavailable", `a terminal cannot start on this device, so the ${label} sign-in cannot run`);
  }
}
