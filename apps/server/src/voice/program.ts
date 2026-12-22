import { execFile } from "node:child_process";
import { tmpdir } from "node:os";

const OUTPUT_LIMIT = 1_048_576;

interface RunOptions {
  readonly input?: readonly Uint8Array[];
  readonly env: NodeJS.ProcessEnv;
  readonly cwd?: string;
  readonly timeoutMs: number;
  readonly signal: AbortSignal;
}

export function run(label: string, cli: string, args: readonly string[], options: RunOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      cli,
      [...args],
      {
        encoding: "utf8",
        env: options.env,
        cwd: options.cwd ?? tmpdir(),
        timeout: options.timeoutMs,
        killSignal: "SIGKILL",
        maxBuffer: OUTPUT_LIMIT,
        signal: options.signal,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error === null) resolve(stdout);
        else reject(new Error(failure(label, error, stderr, options)));
      },
    );
    child.stdin?.on("error", () => undefined);
    for (const chunk of options.input ?? []) child.stdin?.write(chunk);
    child.stdin?.end();
  });
}

function failure(label: string, error: Error & { code?: unknown; killed?: boolean }, stderr: string, options: RunOptions): string {
  if (options.signal.aborted) return "cancelled";
  if (error.killed === true) return `${label} took longer than ${String(Math.ceil(options.timeoutMs / 1000))} seconds`;
  if (typeof error.code !== "number") return `${label} could not start`;
  const last = stderr.split("\n").map((line) => line.trim()).filter((line) => line.length > 0).at(-1);
  const exited = `${label} exited with code ${String(error.code)}`;
  return last === undefined ? exited : `${exited}: ${last.slice(0, 200)}`;
}
