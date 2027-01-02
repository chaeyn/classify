import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import { processAlive, processStartTime } from "./process-start.js";

describe("process identity", () => {
  it("reads a process start time and sees the process go away", async () => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    const pid = child.pid;
    if (pid === undefined) throw new Error("no pid");
    try {
      expect(processAlive(pid)).toBe(true);
      const first = await processStartTime(pid);
      expect(first).not.toBeNull();
      expect(await processStartTime(pid)).toBe(first);
      const exited = new Promise<void>((resolve) => {
        child.once("exit", () => {
          resolve();
        });
      });
      child.kill("SIGKILL");
      await exited;
      expect(processAlive(pid)).toBe(false);
      expect(await processStartTime(pid)).toBeNull();
    } finally {
      if (child.exitCode === null) child.kill("SIGKILL");
    }
  });

  it("returns null for a pid that does not exist or is invalid", async () => {
    expect(await processStartTime(0)).toBeNull();
    expect(await processStartTime(-5)).toBeNull();
    expect(await processStartTime(2_147_483_600)).toBeNull();
  });
});
