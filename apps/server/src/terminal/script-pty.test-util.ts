import { spawn } from "node:child_process";
import type { SpawnPty } from "@chaeyn/classify-runner";

function quote(value: string): string {
  return `'${value.split("'").join(`'\\''`)}'`;
}

export const scriptPty: SpawnPty = (file, args, options) => {
  const command = [file, ...args].map(quote).join(" ");
  const child = spawn("script", ["-qfec", command, "/dev/null"], {
    env: options.env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const dataListeners: ((data: string) => void)[] = [];
  const exitListeners: ((event: { exitCode: number }) => void)[] = [];
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    for (const listener of dataListeners) listener(chunk);
  });
  child.on("exit", (code) => {
    for (const listener of exitListeners) listener({ exitCode: code ?? 0 });
  });
  return {
    pid: child.pid ?? 0,
    onData(listener) {
      dataListeners.push(listener);
      return {
        dispose: () => {
          const at = dataListeners.indexOf(listener);
          if (at >= 0) dataListeners.splice(at, 1);
        },
      };
    },
    onExit(listener) {
      exitListeners.push(listener);
      return {
        dispose: () => {
          const at = exitListeners.indexOf(listener);
          if (at >= 0) exitListeners.splice(at, 1);
        },
      };
    },
    write: (data) => {
      child.stdin.write(data);
    },
    resize: () => undefined,
    kill: () => {
      child.kill();
    },
  };
};
