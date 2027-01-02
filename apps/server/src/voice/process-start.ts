import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";

export async function processStartTime(pid: number): Promise<string | null> {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (process.platform === "linux") {
    try {
      const stat = await readFile(`/proc/${String(pid)}/stat`, "utf8");
      const close = stat.lastIndexOf(")");
      if (close === -1) return null;
      const fields = stat.slice(close + 2).trim().split(" ");
      const startTime = fields[19];
      return startTime === undefined || startTime.length === 0 ? null : startTime;
    } catch {
      return null;
    }
  }
  return new Promise((resolve) => {
    execFile("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", timeout: 5_000 }, (error, stdout) => {
      const value = stdout.trim();
      resolve(error === null && value.length > 0 ? value : null);
    });
  });
}

export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
