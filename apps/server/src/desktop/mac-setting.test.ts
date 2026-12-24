import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { backendChoice, macSettingsPath, readBackend, writeBackend } from "./mac-setting.js";

const directories: string[] = [];

afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("Mac computer-use backend", () => {
  it("defaults to cua-driver, migrates the old flag, and stores the choice", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "classify-mac-setting-"));
    directories.push(dataDir);
    expect(await readBackend(dataDir)).toBe("cua-driver");
    await writeBackend(dataDir, "aside");
    expect(await readBackend(dataDir)).toBe("aside");
    expect(statSync(macSettingsPath(dataDir)).mode & 0o777).toBe(0o600);
    writeFileSync(macSettingsPath(dataDir), JSON.stringify({ aside: true }));
    expect(await readBackend(dataDir)).toBe("aside");
    writeFileSync(macSettingsPath(dataDir), JSON.stringify({ aside: false }));
    expect(await readBackend(dataDir)).toBe("cua-driver");
    expect(backendChoice({ backend: "aside" })).toBe("aside");
    expect(backendChoice({ aside: "true" })).toBe("aside");
    expect(backendChoice({ aside: false })).toBe("cua-driver");
    expect(backendChoice({})).toBeNull();
  });
});
