import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { DIRECTORY_MODE } from "../daemon/paths.js";

const ANTIGRAVITY_HOMES_DIRNAME = "antigravity-accounts";

export const ANTIGRAVITY_GEMINI_DIR_ENV = "CLASSIFY_ANTIGRAVITY_GEMINI_DIR";

let root: string | null = null;

export function setAntigravityHomesRoot(dataDir: string | null): void {
  root = dataDir === null ? null : join(dataDir, ANTIGRAVITY_HOMES_DIRNAME);
}

export function antigravityHomePath(accountId: string): string | null {
  if (root === null) return null;
  return join(root, folderName(accountId));
}

export function hasAntigravityHome(accountId: string): boolean {
  const path = antigravityHomePath(accountId);
  return path !== null && existsSync(path);
}

export function antigravityAccountArgs(accountId: string): readonly string[] {
  const path = antigravityHomePath(accountId);
  if (path === null || !existsSync(path)) return [];
  return ["--gemini-dir", path];
}

export function antigravityTokenIn(geminiDir: string): string {
  return join(geminiDir, "antigravity-cli", "antigravity-oauth-token");
}

export function antigravityTokenPath(accountId: string, home: string): string {
  const managed = antigravityHomePath(accountId);
  const geminiDir = managed !== null && existsSync(managed) ? managed : join(home, ".gemini");
  return antigravityTokenIn(geminiDir);
}

export async function createAntigravityHome(accountId: string): Promise<void> {
  const path = antigravityHomePath(accountId);
  if (path === null) throw new Error("Antigravity account folders are not set up");
  await mkdir(path, { recursive: true, mode: DIRECTORY_MODE });
}

export async function removeAntigravityHome(accountId: string): Promise<void> {
  const path = antigravityHomePath(accountId);
  if (path === null) return;
  await rm(path, { recursive: true, force: true });
}

function folderName(accountId: string): string {
  if (/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(accountId)) return accountId;
  return `id-${createHash("sha256").update(accountId).digest("hex").slice(0, 32)}`;
}
