import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readRelays } from "../connect/relays.js";
import type { CommandRunner } from "../secrets/command.js";
import { parseRelayArgs, runRelay } from "./relay.js";
import { run } from "./run.js";

let home: string;
let dataDir: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "classify-relay-cli-"));
  dataDir = join(home, "maru");
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

describe("classify relay", () => {
  it("adds, lists, and removes a relay", async () => {
    const env = { MARU_HOME: dataDir };
    const added = await run(["relay", "add", "https://relay.example.com"], { env, home });
    expect(added).toMatchObject({ exitCode: 0, stderr: "" });
    expect(added.stdout).toContain("relay: https://relay.example.com");
    expect(await readRelays(dataDir)).toEqual(["https://relay.example.com"]);

    const listed = await run(["relay", "list"], { env, home });
    expect(listed).toMatchObject({ exitCode: 0, stdout: "relay: https://relay.example.com\n" });

    const removed = await run(["relay", "remove", "https://relay.example.com"], { env, home });
    expect(removed).toMatchObject({ exitCode: 0, stdout: "no relays\n" });
    expect(await readRelays(dataDir)).toEqual([]);
  });

  it("refuses a relay that is not https", async () => {
    const result = await run(["relay", "add", "http://relay.example.com"], {
      env: { MARU_HOME: dataDir },
      home,
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("not an https relay URL");
  });

  it("runs the pinned wrangler to deploy the relay worker", async () => {
    const calls: { command: string; args: readonly string[] }[] = [];
    const runCommand: CommandRunner = (command, args) => {
      calls.push({ command, args: [...args] });
      return Promise.resolve({ status: 0, stdout: Buffer.from("Deployed\n"), stderr: Buffer.alloc(0) });
    };
    const result = await run(["relay", "deploy"], {
      env: { MARU_HOME: dataDir },
      home,
      runCommand,
    });
    expect(result).toMatchObject({ exitCode: 0, stdout: "Deployed\n", stderr: "" });
    expect(calls).toHaveLength(1);
    const call = calls[0];
    if (call === undefined) throw new Error("wrangler was not run");
    expect(call.command).toBe(process.execPath);
    expect(call.args[0]).toMatch(/wrangler\.js$/);
    expect(call.args).toContain("deploy");
    expect(call.args).toContain("--config");
    expect(call.args.join(" ")).toContain("workers/relay/wrangler.jsonc");
  });

  it("parses the relay subcommands", () => {
    expect(parseRelayArgs([])).toEqual({ action: "list" });
    expect(parseRelayArgs(["add", "https://relay.example.com"])).toEqual({
      action: "add",
      url: "https://relay.example.com",
    });
    expect(parseRelayArgs(["remove", "https://relay.example.com"])).toEqual({
      action: "remove",
      url: "https://relay.example.com",
    });
    expect(parseRelayArgs(["deploy"])).toEqual({ action: "deploy" });
    expect(() => parseRelayArgs(["add"])).toThrow("usage: classify relay");
  });

  it("runs the relay command directly", async () => {
    const result = await runRelay(
      { action: "add", url: "https://relay.example.com" },
      {
        dataDir,
        run: () => Promise.resolve({ status: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }),
      },
    );
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(await readRelays(dataDir)).toEqual(["https://relay.example.com"]);
  });
});