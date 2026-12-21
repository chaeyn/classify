#!/usr/bin/env node
import { run } from "./run.js";

const controller = new AbortController();
const stop = () => {
  controller.abort();
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

run(process.argv.slice(2), {
  signal: controller.signal,
  exitProcess: true,
  backgroundDeps: {},
  program: { execPath: process.execPath, scriptPath: process.argv[1] ?? "" },
  ...(process.execve === undefined
    ? {}
    : {
        execve: (file: string, args: readonly string[], env: NodeJS.ProcessEnv): void => {
          process.execve?.(file, args, env);
        },
      }),
}).then(
  (result) => {
    if (result.stdout.length > 0) process.stdout.write(result.stdout);
    if (result.stderr.length > 0) process.stderr.write(result.stderr);
    process.exitCode = result.exitCode;
  },
  (error: unknown) => {
    const message = error instanceof Error ? error.message : "unknown error";
    process.stderr.write(`classify: ${message}\n`);
    process.exitCode = 1;
  },
);
