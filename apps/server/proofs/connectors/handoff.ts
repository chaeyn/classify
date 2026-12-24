import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Credential } from "./signin.ts";

const CHILD = fileURLToPath(new URL("./refresh-child.ts", import.meta.url));

export type Handoff = {
  readonly pid: number;
  readonly mode: number;
  readonly newAccessToken: boolean;
  readonly newRefreshToken: boolean;
  readonly credential: Credential;
};

export async function handOff(credential: Credential): Promise<Handoff> {
  const dir = mkdtempSync(join(tmpdir(), "classify-connector-proof-"));
  const file = join(dir, "credential.json");
  try {
    writeFileSync(file, JSON.stringify(credential), { mode: 0o600 });
    const stdout = await new Promise<string>((resolve, reject) => {
      execFile(process.execPath, [CHILD, file], { timeout: 60_000 }, (error, out, err) => {
        if (error === null) resolve(out);
        else reject(new Error(`the second process failed: ${err.trim() === "" ? error.message : err.trim()}`));
      });
    });
    const outcome = JSON.parse(stdout.trim()) as { pid: number; newAccessToken: boolean; newRefreshToken: boolean };
    return {
      pid: outcome.pid,
      mode: statSync(file).mode & 0o777,
      newAccessToken: outcome.newAccessToken,
      newRefreshToken: outcome.newRefreshToken,
      credential: JSON.parse(readFileSync(file, "utf8")) as Credential,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
