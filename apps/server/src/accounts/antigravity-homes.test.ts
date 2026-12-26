import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ANTIGRAVITY_GEMINI_DIR_ENV,
  antigravityAccountArgs,
  antigravityHomePath,
  antigravityTokenPath,
  createAntigravityHome,
  hasAntigravityHome,
  removeAntigravityHome,
  setAntigravityHomesRoot,
} from "./antigravity-homes.js";

let dir = "";
let home = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "classify-agy-homes-"));
  home = join(dir, "home");
  setAntigravityHomesRoot(join(dir, "data"));
});

afterEach(() => {
  setAntigravityHomesRoot(null);
  rmSync(dir, { recursive: true, force: true });
});

describe("Antigravity account folders", () => {
  it("creates a private folder and runs that account with --gemini-dir", async () => {
    await createAntigravityHome("acct-1");
    const folder = antigravityHomePath("acct-1") ?? "";
    expect(folder).toBe(join(dir, "data", "antigravity-accounts", "acct-1"));
    expect(hasAntigravityHome("acct-1")).toBe(true);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(antigravityAccountArgs("acct-1")).toEqual(["--gemini-dir", folder]);
    expect(antigravityTokenPath("acct-1", home)).toBe(join(folder, "antigravity-cli", "antigravity-oauth-token"));
    expect(antigravityTokenPath("shared", home)).toBe(join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token"));
  });

  it("leaves the shared login account without a folder or extra arguments", () => {
    expect(hasAntigravityHome("engine:antigravity")).toBe(false);
    expect(antigravityAccountArgs("engine:antigravity")).toEqual([]);
    expect(antigravityTokenPath("engine:antigravity", home)).toBe(join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token"));
    expect(ANTIGRAVITY_GEMINI_DIR_ENV).toBe("CLASSIFY_ANTIGRAVITY_GEMINI_DIR");
  });

  it("hashes an unsafe account id to a private folder name", async () => {
    await createAntigravityHome("../escape");
    const folder = antigravityHomePath("../escape") ?? "";
    expect(folder).toMatch(/\/id-[a-f0-9]{32}$/);
    expect(folder).not.toContain("..");
    expect(hasAntigravityHome("../escape")).toBe(true);
  });

  it("removes only the account folder", async () => {
    await createAntigravityHome("acct-1");
    await createAntigravityHome("acct-2");
    await removeAntigravityHome("acct-1");
    expect(existsSync(antigravityHomePath("acct-1") ?? "")).toBe(false);
    expect(hasAntigravityHome("acct-2")).toBe(true);
  });
});
