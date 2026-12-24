import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { botFolder } from "../permissions/paths.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { shellPrecheck } from "./precheck.js";

afterEach(() => {
  removeTempDirs();
});

describe("shell pre-check", () => {
  it("skips only on the skip exit code and runs on every other result", async () => {
    const check = shellPrecheck(undefined);
    expect(await check("exit 3", "bot-1")).toBe("skip");
    expect(await check("exit 0", "bot-1")).toBe("run");
    expect(await check("exit 1", "bot-1")).toBe("run");
    expect(await check("no-such-command-here", "bot-1")).toBe("run");
  });

  it("runs in the bot's folder with a minimal environment", async () => {
    const dataDir = dirname(tempDatabaseFile());
    mkdirSync(botFolder(dataDir, "bot-1"), { recursive: true });
    const check = shellPrecheck(dataDir);
    expect(await check(`test "$(pwd)" = "${botFolder(dataDir, "bot-1")}" && exit 3`, "bot-1")).toBe("skip");
    process.env["CLASSIFY_PRECHECK_LEAK"] = "1";
    try {
      expect(await check('test -z "$CLASSIFY_PRECHECK_LEAK" && exit 3', "bot-1")).toBe("skip");
    } finally {
      delete process.env["CLASSIFY_PRECHECK_LEAK"];
    }
  });
});
