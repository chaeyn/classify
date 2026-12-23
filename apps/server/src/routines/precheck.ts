import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { PRECHECK_SKIP_EXIT } from "@chaeyn/classify-protocol";
import { botFolder } from "../permissions/paths.js";

const PRECHECK_TIMEOUT_MS = 30_000;

type PrecheckVerdict = "run" | "skip";

export type RunPrecheck = (command: string, botId: string) => Promise<PrecheckVerdict>;

export function shellPrecheck(dataDir: string | undefined): RunPrecheck {
  return (command, botId) =>
    new Promise((resolve) => {
      const cwd = dataDir === undefined ? undefined : botFolder(dataDir, botId);
      let child;
      try {
        child = spawn("sh", ["-c", command], {
          cwd: cwd !== undefined && existsSync(cwd) ? cwd : homedir(),
          env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", HOME: homedir() },
          stdio: "ignore",
          timeout: PRECHECK_TIMEOUT_MS,
          killSignal: "SIGKILL",
        });
      } catch {
        resolve("run");
        return;
      }
      child.once("error", () => {
        resolve("run");
      });
      child.once("close", (code) => {
        resolve(code === PRECHECK_SKIP_EXIT ? "skip" : "run");
      });
    });
}
