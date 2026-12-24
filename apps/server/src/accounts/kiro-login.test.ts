import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import {
  KIRO_DEVICE_URL,
  KIRO_USER_CODE,
  bootCopilotWorld,
  closeCopilotWorlds,
  until,
  type CopilotWorld,
} from "../workers/copilot-world.test-util.js";
import { deviceCodeIn } from "./device-code-login.js";

const TOKEN = "test-kiro-api-key-0123456789";
const PASSPHRASE = "a synthetic test passphrase";

afterEach(async () => {
  await closeCopilotWorlds();
});

function phases(world: CopilotWorld): readonly unknown[] {
  return world.frames.flatMap((frame) => {
    if (frame.event !== "account.signIn") return [];
    expect(frame.data).toMatchObject({ account: world.primary, engine: "kiro", signIn: expect.stringMatching(/^sgn-/) as unknown });
    const { signIn: _id, account: _account, engine: _engine, ...rest } = frame.data;
    return [rest];
  });
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) return filesUnder(path);
    return stat.isFile() ? [path] : [];
  });
}

describe("Kiro sign-in driven by Classify Server", () => {
  it("reads the first https URL and a code-shaped token, or the code carried in the URL", () => {
    expect(deviceCodeIn("Open this URL: https://auth.example.com/device\r\nCode: WXYZ-5678\r\n")).toEqual({
      url: "https://auth.example.com/device",
      userCode: KIRO_USER_CODE,
    });
    expect(deviceCodeIn("Code WXYZ-5678 at https://auth.example.com/device and https://other.example.com/x\r\n")).toEqual({
      url: "https://auth.example.com/device",
      userCode: KIRO_USER_CODE,
    });
    expect(deviceCodeIn(`Open ${KIRO_DEVICE_URL}\r\n`)).toEqual({ url: KIRO_DEVICE_URL, userCode: KIRO_USER_CODE });
    expect(deviceCodeIn("Open https://auth.example.com/device?user_code=WXYZ\r\n")).toBeNull();
  });

  it("runs kiro-cli login --license free --use-device-flow and sends the phases in order", async () => {
    const world = await bootCopilotWorld(true, "approve", "kiro");
    const started = await callMethod(world.daemon.socketPath, "account.signIn", { id: world.primary, engine: "kiro" }, 30_000);
    expect(started).toEqual({ url: KIRO_DEVICE_URL, userCode: KIRO_USER_CODE, signIn: expect.stringMatching(/^sgn-/) as unknown });
    expect(world.record.spawned[0]).toMatchObject({ file: join(world.box, "bin", "kiro-cli"), args: ["login", "--license", "free", "--use-device-flow"] });
    const finished = await callMethod(world.daemon.socketPath, "account.signIn.wait", { id: world.primary, engine: "kiro" }, 60_000);
    expect(finished).toEqual({ outcome: "ok" });
    expect(phases(world)).toEqual([
      { phase: "preparing" },
      { phase: "waiting-for-browser", url: KIRO_DEVICE_URL, userCode: KIRO_USER_CODE },
      { phase: "verifying" },
      { phase: "done" },
    ]);
  });

  it("reports a failed CLI in its own words and cancels an open sign-in", async () => {
    const world = await bootCopilotWorld(true, "deny", "kiro");
    await callMethod(world.daemon.socketPath, "account.signIn", { id: world.primary, engine: "kiro" }, 30_000);
    const finished = await callMethod(world.daemon.socketPath, "account.signIn.wait", { id: world.primary, engine: "kiro" }, 60_000);
    expect(finished).toEqual({ outcome: "failed", error: "Error: the device code expired" });

    const open = await bootCopilotWorld(true, "hang", "kiro");
    await callMethod(open.daemon.socketPath, "account.signIn", { id: open.primary, engine: "kiro" }, 30_000);
    expect(await callMethod(open.daemon.socketPath, "account.signIn.cancel", { id: open.primary, engine: "kiro" })).toEqual({});
    expect(await open.record.exits[0]).toBe(143);
    expect(phases(open).at(-1)).toEqual({ phase: "failed", reason: "the sign-in was cancelled" });
  });

  it("refuses a code, and names every path it checked when kiro-cli is missing", async () => {
    const world = await bootCopilotWorld(true, "hang", "kiro");
    await expect(
      callMethod(world.daemon.socketPath, "account.signIn.code", { id: world.primary, engine: "kiro", code: "WXYZ-5678" }),
    ).rejects.toThrow(/Kiro device sign-in takes no code/);
    const missing = await bootCopilotWorld(false, "hang", "kiro");
    const bin = join(missing.box, "bin");
    const error = await callMethod(missing.daemon.socketPath, "account.signIn", { id: missing.primary, engine: "kiro" }).catch((caught: unknown) => caught);
    const message = error instanceof Error ? error.message : "";
    expect(message).toMatch(/^Kiro isn't installed on this device\.\nChecked: /);
    for (const path of [
      join(bin, "kiro-cli"),
      "/usr/bin/kiro-cli",
      "/bin/kiro-cli",
      "~/.local/bin/kiro-cli",
      "/opt/homebrew/bin/kiro-cli",
      "/usr/local/bin/kiro-cli",
      "~/.npm-global/bin/kiro-cli",
    ]) {
      expect(message).toContain(path);
    }
    expect(message).not.toContain(missing.home);
    expect(message.endsWith(", /Applications/Kiro CLI.app/Contents/MacOS/kiro-cli")).toBe(true);
    expect(phases(missing)).toEqual([{ phase: "preparing" }, { phase: "failed", reason: message }]);
  });

  it("signs in from maru account signin --engine kiro", async () => {
    const world = await bootCopilotWorld(true, "approve", "kiro");
    const prompts: string[] = [];
    const result = await run(["account", "signin", "primary", "--engine", "kiro"], {
      ...world.cli,
      open: () => false,
      stderr: (line) => prompts.push(line),
    });
    expect(result).toMatchObject({ exitCode: 0, stdout: "signed in Kiro on primary\n" });
    expect(prompts.join("")).toContain(KIRO_USER_CODE);
  });

  it("seals the API key as engine:kiro, hands it to the Kiro Worker as KIRO_API_KEY, and nowhere else", async () => {
    const world = await bootCopilotWorld(true, "hang", "kiro");
    expect(await run(["unlock"], { ...world.cli, stdinText: PASSPHRASE })).toMatchObject({ exitCode: 0 });
    const sealed = await callMethod(world.daemon.socketPath, "account.signIn.key", { id: world.primary, engine: "kiro", apiKey: TOKEN });
    expect(sealed).toEqual({ outcome: "ok" });
    expect(phases(world)).toEqual([{ phase: "preparing" }, { phase: "done" }]);
    expect(await world.daemon.secrets.get("engine:kiro")).toBe(TOKEN);
    expect(await world.daemon.secrets.get("engine:copilot")).toBeNull();

    const cli = await run(["account", "signin", "primary", "--engine", "kiro", "--api-key"], { ...world.cli, stdinText: `${TOKEN}\n` });
    expect(cli).toMatchObject({ exitCode: 0, stdout: "sealed the Kiro token on primary\n" });

    await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-kiro-key",
      title: "Key worker",
      kind: "local-agent",
      prompt: "TOOL please",
      bot: "bot-1",
      engine: "kiro",
      folder: world.work,
    });
    const seen = await until(
      () => {
        try {
          return readFileSync(join(world.marks, "env"), "utf8");
        } catch {
          return "";
        }
      },
      (value) => value.length > 0,
      "the agent to read its environment",
    );
    expect(seen).toBe(TOKEN);
    await until(
      async () => (await callMethod(world.daemon.socketPath, "worker.list", { bot: "bot-1" })).workers[0]?.status,
      (status) => status === "done",
      "the turn to end",
    );

    const database = new DatabaseSync(join(world.dataDir, DATABASE_FILENAME), { readOnly: true });
    const rows = ["events", "workers", "messages"].map((table) => JSON.stringify(database.prepare(`SELECT * FROM ${table}`).all()));
    database.close();
    const places = [
      readFileSync(join(world.fakeDir, "argv"), "utf8"),
      ...rows,
      JSON.stringify(world.frames),
      JSON.stringify(cli),
      world.logs.join(""),
      ...filesUnder(world.dataDir).map((path) => readFileSync(path).toString("latin1")),
    ];
    for (const text of places) expect(text).not.toContain(TOKEN);
  });
});
