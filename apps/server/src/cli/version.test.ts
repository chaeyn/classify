import { displayVersion } from "@chaeyn/classify-protocol";
import { describe, expect, it } from "vitest";
import { serverVersion } from "../release/version.js";
import { parseArgs, run } from "./run.js";

describe("classify --version", () => {
  it("prints the shared release version in its short form", async () => {
    expect(parseArgs(["--version"])).toEqual({ command: "version" });
    expect(parseArgs(["-v"])).toEqual({ command: "version" });
    const result = await run(["--version"]);
    expect(result).toEqual({ exitCode: 0, stdout: `${displayVersion(serverVersion())}\n`, stderr: "" });
    const short = await run(["-v"]);
    expect(short.stdout).toBe(`${displayVersion(serverVersion())}\n`);
  });

  it("rejects an extra argument", () => {
    expect(() => parseArgs(["--version", "extra"])).toThrow(/unexpected argument/);
    expect(() => parseArgs(["-v", "extra"])).toThrow(/unexpected argument/);
  });
});
