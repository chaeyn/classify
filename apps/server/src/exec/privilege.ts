import { readFileSync } from "node:fs";
import { basename } from "node:path";

export const NO_NEW_PRIVILEGES =
  "sudo, su, doas, and pkexec cannot work from a run card on this device: Classify runs here as a service that may not gain privileges. Ask the person to run it in their own terminal";

const RAISERS = new Set(["sudo", "doas", "pkexec", "su"]);

export function gainsPrivileges(argv: readonly string[]): boolean {
  const program = argv[0];
  return program !== undefined && RAISERS.has(basename(program));
}

export function noNewPrivileges(status: string): boolean {
  return /^NoNewPrivs:\s*1\s*$/m.test(status);
}

export function serverHasNoNewPrivileges(): boolean {
  try {
    return noNewPrivileges(readFileSync("/proc/self/status", "utf8"));
  } catch {
    return false;
  }
}
