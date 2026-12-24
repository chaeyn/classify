import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import {
  GROK_DEVICE_URL,
  GROK_USER_CODE,
  bootCopilotWorld,
  closeCopilotWorlds,
  until,
  type CopilotWorld,
} from "../workers/copilot-world.test-util.js";
import { deviceCodeIn } from "./device-code-login.js";

const TOKEN = "test-xai-api-key-0123456789";
const PASSPHRASE = "a synthetic test passphrase";

afterEach(async () => {
  await closeCopilotWorlds();
});

function phases(world: CopilotWorld): readonly unknown[] {
  return world.frames.flatMap((frame) => {
    if (frame.event !== "account.signIn") return [];
    expect(frame.data).toMatchObject({ account: world.primary, engine: "grok", signIn: expect.stringMatching(/^sgn-/) as unknown });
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

describe("Grok Build sign-in driven by Classify Server", () => {
  it("reads the link and the code from the grok login --device-auth output", () => {
    const output = [
      "To sign in, open this URL in your browser:",
      `  ${GROK_DEVICE_URL}`,
      "  (Could not open browser automatically \u2014 open the URL above manually.)",
      "Confirm this code in your browser:",
      `  ${GROK_USER_CODE}`,
      "Only continue with a code you requested. Don't share it with anyone.",
      "Waiting for authorization...",
      "",
    ].join("\r\n");
    expect(deviceCodeIn(output)).toEqual({ url: GROK_DEVICE_URL, userCode: GROK_USER_CODE });
    expect(deviceCodeIn(output.slice(0, output.indexOf("Confirm")))).toEqual({ url: GROK_DEVICE_URL, userCode: GROK_USER_CODE });
    expect(deviceCodeIn(output.slice(0, output.indexOf("?user_code")))).toBeNull();
  });

  it("runs grok login --device-auth and sends the phases in order", async () => {
    const world = await bootCopilotWorld(true, "approve", "grok");
    const started = await callMethod(world.daemon.socketPath, "account.signIn", { id: world.primary, engine: "grok" }, 30_000);
    expect(started).toEqual({ url: GROK_DEVICE_URL, userCode: GROK_USER_CODE, signIn: expect.stringMatching(/^sgn-/) as unknown });
    expect(world.record.spawned[0]).toMatchObject({ file: join(world.box, "bin", "grok"), args: ["login", "--device-auth"] });
    const finished = await callMethod(world.daemon.socketPath, "account.signIn.wait", { id: world.primary, engine: "grok" }, 60_000);
    expect(finished).toEqual({ outcome: "ok" });
    expect(phases(world)).toEqual([
      { phase: "preparing" },
      { phase: "waiting-for-browser", url: GROK_DEVICE_URL, userCode: GROK_USER_CODE },
      { phase: "verifying" },
      { phase: "done" },
    ]);
  });

  it("takes the engine name cursor from an older app as Grok Build", async () => {
    const world = await bootCopilotWorld(true, "approve", "grok");
    const started = await callMethod(world.daemon.socketPath, "account.signIn", { id: world.primary, engine: "cursor" }, 30_000);
    expect(started).toEqual({ url: GROK_DEVICE_URL, userCode: GROK_USER_CODE, signIn: expect.stringMatching(/^sgn-/) as unknown });
    expect(world.record.spawned[0]).toMatchObject({ file: join(world.box, "bin", "grok"), args: ["login", "--device-auth"] });
    expect(await callMethod(world.daemon.socketPath, "account.signIn.wait", { id: world.primary, engine: "cursor" }, 60_000)).toEqual({ outcome: "ok" });
  });

  it("reports a failed CLI in its own words and cancels an open sign-in", async () => {
    const world = await bootCopilotWorld(true, "deny", "grok");
    await callMethod(world.daemon.socketPath, "account.signIn", { id: world.primary, engine: "grok" }, 30_000);
    const finished = await callMethod(world.daemon.socketPath, "account.signIn.wait", { id: world.primary, engine: "grok" }, 60_000);
    expect(finished).toEqual({ outcome: "failed", error: "Error: the device code expired" });

    const open = await bootCopilotWorld(true, "hang", "grok");
    await callMethod(open.daemon.socketPath, "account.signIn", { id: open.primary, engine: "grok" }, 30_000);
    expect(await callMethod(open.daemon.socketPath, "account.signIn.cancel", { id: open.primary, engine: "grok" })).toEqual({});
    expect(await open.record.exits[0]).toBe(143);
    expect(phases(open).at(-1)).toEqual({ phase: "failed", reason: "the sign-in was cancelled" });
  });

  it("refuses a code, and names every path it checked when grok is missing", async () => {
    const world = await bootCopilotWorld(true, "hang", "grok");
    await expect(
      callMethod(world.daemon.socketPath, "account.signIn.code", { id: world.primary, engine: "grok", code: GROK_USER_CODE }),
    ).rejects.toThrow(/Grok Build device sign-in takes no code/);
    const missing = await bootCopilotWorld(false, "hang", "grok");
    const bin = join(missing.box, "bin");
    const error = await callMethod(missing.daemon.socketPath, "account.signIn", { id: missing.primary, engine: "grok" }).catch((caught: unknown) => caught);
    const message = error instanceof Error ? error.message : "";
    expect(message).toMatch(/^Grok Build isn't installed on this device\.\nChecked: /);
    for (const path of [
      join(bin, "grok"),
      "/usr/bin/grok",
      "/bin/grok",
      "~/.local/bin/grok",
      "/opt/homebrew/bin/grok",
      "/usr/local/bin/grok",
      "~/.npm-global/bin/grok",
    ]) {
      expect(message).toContain(path);
    }
    expect(message).not.toContain(missing.home);
    expect(message.endsWith(", ~/.grok/bin/grok")).toBe(true);
    expect(phases(missing)).toEqual([{ phase: "preparing" }, { phase: "failed", reason: message }]);
  });

  it("signs in from maru account signin --engine grok", async () => {
    const world = await bootCopilotWorld(true, "approve", "grok");
    const prompts: string[] = [];
    const result = await run(["account", "signin", "primary", "--engine", "grok"], {
      ...world.cli,
      open: () => false,
      stderr: (line) => prompts.push(line),
    });
    expect(result).toMatchObject({ exitCode: 0, stdout: "signed in Grok Build on primary\n" });
    expect(prompts.join("")).toContain(GROK_USER_CODE);
    expect(prompts.join("")).toContain(GROK_DEVICE_URL);
  });

  it("seals the API key as engine:grok, hands it to the Grok Build Worker as XAI_API_KEY, and nowhere else", async () => {
    const world = await bootCopilotWorld(true, "hang", "grok");
    expect(await run(["unlock"], { ...world.cli, stdinText: PASSPHRASE })).toMatchObject({ exitCode: 0 });
    const sealed = await callMethod(world.daemon.socketPath, "account.signIn.key", { id: world.primary, engine: "grok", apiKey: TOKEN });
    expect(sealed).toEqual({ outcome: "ok" });
    expect(phases(world)).toEqual([{ phase: "preparing" }, { phase: "done" }]);
    expect(await world.daemon.secrets.get("engine:grok")).toBe(TOKEN);
    expect(await world.daemon.secrets.get("engine:copilot")).toBeNull();

    const cli = await run(["account", "signin", "primary", "--engine", "grok", "--api-key"], { ...world.cli, stdinText: `${TOKEN}\n` });
    expect(cli).toMatchObject({ exitCode: 0, stdout: "sealed the Grok Build token on primary\n" });

    await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-grok-key",
      title: "Key worker",
      kind: "local-agent",
      prompt: "TOOL please",
      bot: "bot-1",
      engine: "grok",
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
