import { spawn } from "node:child_process";
import { ENGINES } from "../engines/worker.js";
import { MethodError } from "../protocol/errors.js";
import {
  confirmSignedIn,
  failedWith,
  recipeKey,
  signInFailed,
  type DeviceCodeRecipe,
} from "./device-code-login.js";
import {
  lastOutputLine,
  openSignIn,
  releaseSignIn,
  requireEngineCommand,
  waitForSignIn,
  type EngineCommand,
  type LoginStarter,
  type SignInOutcome,
  type SignInProgress,
  SILENT_PROGRESS,
  STOPPED_TEXT,
} from "./sign-in.js";

export { deviceCodeIn } from "./device-code-login.js";

const CODEX_KEY_TIMEOUT_MS = 30_000;

export const CODEX_DEVICE_CODE: DeviceCodeRecipe = { engine: ENGINES.codex, args: ["login", "--device-auth"] };

const KEY_ARGS = ["login", "--with-api-key"] as const;
const REDACTED = "[redacted]";

function scrubbed(text: string, secret: string): string {
  return text.split(secret).join(REDACTED);
}

function keyStarter(codex: EngineCommand, apiKey: string): LoginStarter {
  return (sink) => {
    const child = spawn(codex.path, [...KEY_ARGS], { env: codex.env, stdio: ["pipe", "pipe", "pipe"] });
    const read = (chunk: Buffer): void => {
      sink.output(chunk.toString("utf8"));
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.stdin.on("error", () => undefined);
    child.on("error", (error: NodeJS.ErrnoException) => {
      sink.exit(null, error.code === "ENOENT");
    });
    child.on("close", (code) => {
      sink.exit(code, false);
    });
    child.stdin.end(`${apiKey}\n`);
    return {
      write: () => undefined,
      kill: () => {
        child.kill("SIGTERM");
      },
    };
  };
}

export async function signInCodexWithKey(
  runEnv: NodeJS.ProcessEnv,
  deviceId: string,
  apiKey: string,
  progress: SignInProgress = SILENT_PROGRESS,
  signedIn?: () => Promise<void>,
  dataDir?: string,
): Promise<SignInOutcome> {
  progress.emit("preparing");
  let codex: EngineCommand;
  try {
    codex = await requireEngineCommand(ENGINES.codex, runEnv);
  } catch (error) {
    progress.emit("failed", { reason: error instanceof Error ? error.message : "Codex is not installed on this device" });
    throw error;
  }
  const session = openSignIn(recipeKey(CODEX_DEVICE_CODE, deviceId), keyStarter(codex, apiKey), progress);
  await waitForSignIn(session, () => session.exited || session.stopped !== null, CODEX_KEY_TIMEOUT_MS);
  const stopped = session.stopped;
  const exited = session.exited;
  if (stopped === null && !exited) progress.emit("failed", { reason: "Codex did not answer in time" });
  releaseSignIn(session, "timeout");
  if (stopped !== null) return signInFailed(STOPPED_TEXT[stopped]);
  if (!exited) return signInFailed("Codex did not answer in time");
  if (session.missing) {
    progress.emit("failed", { reason: "Codex is not installed on this device" });
    throw new MethodError("unavailable", "Codex is not installed on this device");
  }
  if (session.exitCode !== 0) {
    const detail = scrubbed(lastOutputLine(scrubbed(session.output, apiKey)), apiKey);
    return failedWith(progress, detail.length > 0 ? detail : "Codex did not accept the key");
  }
  return confirmSignedIn(ENGINES.codex, runEnv, progress, signedIn, dataDir);
}
