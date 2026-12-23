import { randomUUID } from "node:crypto";
import type { EventData } from "@chaeyn/classify-protocol";
import { notInstalledDetail, resolveEngine, withBinDir, type EngineBinary } from "../engines/resolve.js";
import { MethodError } from "../protocol/errors.js";

export const SIGN_IN_SESSION_MS = 15 * 60 * 1000;

const OUTPUT_LIMIT = 32_768;
const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
const ANSI = new RegExp(`${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)|${ESC}\\[[0-9;?]*[ -/]*[@-~]`, "g");

export type SignInOutcome = { readonly outcome: "ok" } | { readonly outcome: "failed"; readonly error: string };

export type StopReason = "timeout" | "cancel" | "replaced";

export const STOPPED_TEXT: Readonly<Record<StopReason, string>> = {
  timeout: "the sign-in timed out; start again",
  cancel: "the sign-in was cancelled",
  replaced: "a newer sign-in replaced this one",
};

export type SignInEvent = EventData<"account.signIn">;
type SignInPhase = SignInEvent["phase"];
type SignInDetail = Pick<SignInEvent, "url" | "userCode" | "reason">;

export interface SignInProgress {
  readonly id: string;
  emit(phase: SignInPhase, detail?: SignInDetail): void;
}

export const SILENT_PROGRESS: SignInProgress = { id: "sgn-silent", emit: () => undefined };

const TERMINAL_PHASES: ReadonlySet<SignInPhase> = new Set(["done", "failed"]);

export function signInProgress(
  account: string,
  engine: SignInEvent["engine"],
  send: (event: SignInEvent) => void,
): SignInProgress {
  const id = `sgn-${randomUUID()}`;
  let ended = false;
  return {
    id,
    emit(phase, detail = {}) {
      if (ended) return;
      ended = TERMINAL_PHASES.has(phase);
      send({ signIn: id, account, engine, phase, ...cleanDetail(detail) });
    },
  };
}

function cleanDetail(detail: SignInDetail): SignInDetail {
  return {
    ...(detail.url === undefined ? {} : { url: detail.url }),
    ...(detail.userCode === undefined ? {} : { userCode: detail.userCode }),
    ...(detail.reason === undefined ? {} : { reason: detail.reason.slice(0, 2000) }),
  };
}

interface LoginHandle {
  write(data: string): void;
  kill(): void;
}

interface LoginSink {
  output(text: string): void;
  exit(code: number | null, missing: boolean): void;
}

export type LoginStarter = (sink: LoginSink) => LoginHandle;

export interface SignInSession {
  readonly key: string;
  readonly handle: LoginHandle;
  readonly progress: SignInProgress;
  output: string;
  exited: boolean;
  exitCode: number | null;
  missing: boolean;
  stopped: StopReason | null;
  readonly waiters: Set<() => void>;
  readonly timer: ReturnType<typeof setTimeout>;
}

const sessions = new Map<string, SignInSession>();

let sessionMs: number | null = null;

export function setSignInSessionMs(next: number | null): void {
  sessionMs = next;
}

export function signInKey(engine: string, id: string): string {
  return `${engine}:${id}`;
}

export function cleanOutput(output: string): string {
  return output.replace(ANSI, "");
}

export function lastOutputLine(output: string, tidy: (line: string) => string = (line) => line): string {
  const lines = cleanOutput(output)
    .split(/\r?\n|\r/)
    .map((line) => tidy(line).trim())
    .filter((line) => line.length > 0);
  return (lines.at(-1) ?? "").slice(0, 500);
}

function wake(waiters: ReadonlySet<() => void>): void {
  for (const waiter of waiters) waiter();
}

export function openSignIn(key: string, start: LoginStarter, progress: SignInProgress = SILENT_PROGRESS): SignInSession {
  closeSignIn(key, "replaced");
  const state: Omit<SignInSession, "key" | "handle" | "timer" | "progress"> = {
    output: "",
    exited: false,
    exitCode: null,
    missing: false,
    stopped: null,
    waiters: new Set(),
  };
  const handle = start({
    output: (text) => {
      state.output = (state.output + text).slice(-OUTPUT_LIMIT);
      wake(state.waiters);
    },
    exit: (code, missing) => {
      state.exited = true;
      state.exitCode = code;
      state.missing = state.missing || missing;
      wake(state.waiters);
    },
  });
  const timer = setTimeout(() => {
    closeSignIn(key, "timeout");
  }, sessionMs ?? SIGN_IN_SESSION_MS);
  timer.unref();
  const session: SignInSession = Object.assign(state, { key, handle, timer, progress });
  sessions.set(key, session);
  return session;
}

export function pendingSignIn(key: string): SignInSession | undefined {
  return sessions.get(key);
}

export function waitForSignIn(session: SignInSession, done: () => boolean, ms: number): Promise<boolean> {
  if (done()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const check = (): void => {
      if (!done()) return;
      finish(true);
    };
    const finish = (value: boolean): void => {
      clearTimeout(timer);
      session.waiters.delete(check);
      resolve(value);
    };
    const timer = setTimeout(() => {
      finish(done());
    }, ms);
    session.waiters.add(check);
  });
}

export function releaseSignIn(session: SignInSession, reason: StopReason = "cancel"): void {
  if (sessions.get(session.key) === session) sessions.delete(session.key);
  clearTimeout(session.timer);
  if (session.stopped === null && !session.exited) {
    session.stopped = reason;
    session.progress.emit("failed", { reason: STOPPED_TEXT[reason] });
  }
  if (!session.exited) session.handle.kill();
  wake(session.waiters);
}

export function closeSignIn(key: string, reason: StopReason = "cancel"): void {
  const session = sessions.get(key);
  if (session === undefined) return;
  releaseSignIn(session, reason);
}

export function closeSignIns(prefix = ""): void {
  for (const key of [...sessions.keys()]) {
    if (key.startsWith(prefix)) closeSignIn(key);
  }
}

export interface EngineCommand {
  readonly path: string;
  readonly env: NodeJS.ProcessEnv;
}

export async function requireEngineCommand(engine: EngineBinary, env: NodeJS.ProcessEnv): Promise<EngineCommand> {
  const located = await resolveEngine(engine, env);
  if (!located.found) throw new MethodError("unavailable", notInstalledDetail(engine, located.checked, env["HOME"]));
  return { path: located.path, env: withBinDir(env, located.path) };
}
