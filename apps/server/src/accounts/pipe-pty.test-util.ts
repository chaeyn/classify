import { spawn } from "node:child_process";
import type { SpawnPty } from "@chaeyn/classify-runner";

export interface PipePtyRecord {
  readonly spawned: { readonly file: string; readonly args: readonly string[]; readonly env: Readonly<Record<string, string>> }[];
  readonly exits: Promise<number>[];
}

export function pipePty(): { readonly spawnPty: SpawnPty; readonly record: PipePtyRecord } {
  const record: PipePtyRecord = { spawned: [], exits: [] };
  const spawnPty: SpawnPty = (file, args, options) => {
    record.spawned.push({ file, args: [...args], env: { ...options.env } });
    const child = spawn(file, args, { env: options.env, stdio: ["pipe", "pipe", "pipe"] });
    child.stdin.on("error", () => undefined);
    const exited = new Promise<number>((resolve) => {
      child.on("close", (code) => {
        resolve(code ?? 143);
      });
      child.on("error", () => {
        resolve(127);
      });
    });
    record.exits.push(exited);
    return {
      pid: child.pid ?? 0,
      onData(listener) {
        const read = (chunk: Buffer): void => {
          listener(chunk.toString("utf8"));
        };
        child.stdout.on("data", read);
        child.stderr.on("data", read);
        return { dispose: () => undefined };
      },
      onExit(listener) {
        void exited.then((exitCode) => {
          listener({ exitCode });
        });
        return { dispose: () => undefined };
      },
      write(data) {
        child.stdin.write(data);
      },
      resize: () => undefined,
      kill() {
        child.kill("SIGTERM");
      },
    };
  };
  return { spawnPty, record };
}
