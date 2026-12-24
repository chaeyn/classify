import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { errorCode } from "../daemon/errors.js";
import { keychainResolutionFile } from "./keychain-resolution-file.js";

export function setup(): void {
  for (const path of resolutionFiles()) writeFileSync(path, "ready\n");
}

export function teardown(): void {
  const leaks: string[] = [];
  for (const path of resolutionFiles()) {
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch (error) {
      if (errorCode(error) === "ENOENT") continue;
      throw error;
    }
    rmSync(path, { force: true });
    for (const line of text.split("\n")) {
      if (line === "ready" || line.length === 0) continue;
      if (line.startsWith("leak ")) leaks.push(line);
      else if (!line.startsWith("expected ")) {
        leaks.push(line);
      }
    }
  }
  if (leaks.length > 0) {
    throw new Error(
      `a test resolved securityKeychain. Pass a fake keychain or platform linux.\n${leaks.join("\n")}`,
    );
  }
}

function resolutionFiles(): readonly string[] {
  const files = new Set<string>();
  const fromEnv = process.env.CLASSIFY_KEYCHAIN_RESOLUTION_FILE;
  if (fromEnv !== undefined && fromEnv.length > 0) files.add(fromEnv);
  files.add(keychainResolutionFile());
  return [...files];
}
