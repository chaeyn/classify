import { resolveLoginPath } from "@chaeyn/classify-runner";
import type { ExecResult } from "@chaeyn/classify-protocol";
import { execOnDevice } from "../devices/work.js";
import { presentResult } from "./output.js";
import type { ExecRequest } from "./run.js";

export async function pipedHere(env: NodeJS.ProcessEnv, request: ExecRequest): Promise<ExecResult> {
  const path = await resolveLoginPath(env);
  const ran = await execOnDevice(
    {
      command: request.command,
      cwd: request.cwd,
      timeoutSeconds: Math.max(1, Math.round(request.timeoutMs / 1000)),
      ...(request.stdinFrom === null ? {} : { stdinFrom: request.stdinFrom }),
    },
    { env: { ...env, PATH: path } },
    request.signal,
  );
  const exitCode = ran.exitCode !== null && ran.exitCode >= 0 && ran.exitCode <= 255 ? ran.exitCode : 1;
  return presentResult({ exitCode, stdout: ran.stdout, stderr: ran.stderr });
}
