import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import {
  COPILOT_DEVICE_URL,
  COPILOT_USER_CODE,
  bootCopilotWorld,
  closeCopilotWorlds,
  until,
  type CopilotWorld,
} from "../workers/copilot-world.test-util.js";
import { deviceCodeIn } from "./device-code-login.js";
import { setSignInSessionMs } from "./sign-in.js";

const TOKEN = "test-copilot-token-0123456789";
const PASSPHRASE = "a synthetic test passphrase";

afterEach(async () => {
  await closeCopilotWorlds();
});

async function copilotAgent(world: CopilotWorld): Promise<{ readonly signedIn: boolean | null } | undefined> {
  const { agents } = await callMethod(world.daemon.socketPath, "agent.list", { device: world.primary });
  return agents.find((agent) => agent.name === "copilot");
}

function phases(world: CopilotWorld, signIn?: string): readonly unknown[] {
  return world.frames.flatMap((frame) => {
    if (frame.event !== "account.signIn" || (signIn !== undefined && frame.data.signIn !== signIn)) return [];
    expect(frame.data).toMatchObject({ account: world.primary, engine: "copilot", signIn: expect.stringMatching(/^sgn-/) as unknown });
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

describe("GitHub Copilot sign-in driven by Classify Server", () => {
  it("reads a URL and a code that end a sentence", () => {
    const text = "To sign in, open https://auth.example.com/login/device and enter the code ABCD-1234.\r\n";
    expect(deviceCodeIn(text)).toEqual({ url: COPILOT_DEVICE_URL, userCode: COPILOT_USER_CODE });
    expect(deviceCodeIn("open https://auth.example.com/login/device and enter the code ABCD-12")).toBeNull();
  });

  it("returns the page and the code, waits for the CLI, and leaves the sign-in state unknown", async () => {
    const world = await bootCopilotWorld(true, "approve");
    const started = await callMethod(world.daemon.socketPath, "account.signIn", { id: world.primary, engine: "copilot" }, 30_000);
    expect(started).toEqual({ url: COPILOT_DEVICE_URL, userCode: COPILOT_USER_CODE, signIn: expect.stringMatching(/^sgn-/) as unknown });
    expect(world.record.spawned[0]).toMatchObject({ file: join(world.box, "bin", "copilot"), args: ["login", "--device-code"] });
    const finished = await callMethod(world.daemon.socketPath, "account.signIn.wait", { id: world.primary, engine: "copilot" }, 60_000);
    expect(finished).toEqual({ outcome: "ok" });
    expect(phases(world, started.signIn)).toEqual([
      { phase: "preparing" },
      { phase: "waiting-for-browser", url: COPILOT_DEVICE_URL, userCode: COPILOT_USER_CODE },
      { phase: "verifying" },
      { phase: "done" },
    ]);
    expect(await copilotAgent(world)).toMatchObject({ signedIn: null });
    const again = await callMethod(world.daemon.socketPath, "account.signIn.wait", { id: world.primary, engine: "copilot" });
    expect(again).toEqual({ outcome: "failed", error: "no GitHub Copilot sign-in is open for this device; start again" });
  });

  it("reports a CLI that exits non-zero in its own words", async () => {
    const world = await bootCopilotWorld(true, "deny");
    await callMethod(world.daemon.socketPath, "account.signIn", { id: world.primary, engine: "copilot" }, 30_000);
    const finished = await callMethod(world.daemon.socketPath, "account.signIn.wait", { id: world.primary, engine: "copilot" }, 60_000);
    expect(finished).toEqual({ outcome: "failed", error: "Error: the device code expired" });
    expect(phases(world)).toEqual([
      { phase: "preparing" },
      { phase: "waiting-for-browser", url: COPILOT_DEVICE_URL, userCode: COPILOT_USER_CODE },
      { phase: "failed", reason: "Error: the device code expired" },
    ]);
  });

  it("times out and cancels, killing the CLI each time", async () => {
    const world = await bootCopilotWorld();
    setSignInSessionMs(1_500);
    await callMethod(world.daemon.socketPath, "account.signIn", { id: world.primary, engine: "copilot" }, 30_000);
    const timedOut = await callMethod(world.daemon.socketPath, "account.signIn.wait", { id: world.primary, engine: "copilot" }, 60_000);
    expect(timedOut).toEqual({ outcome: "failed", error: "the sign-in timed out; start again" });
    expect(await world.record.exits[0]).toBe(143);

    setSignInSessionMs(null);
    await callMethod(world.daemon.socketPath, "account.signIn", { id: world.primary, engine: "copilot" }, 30_000);
    expect(await callMethod(world.daemon.socketPath, "account.signIn.cancel", { id: world.primary, engine: "copilot" })).toEqual({});
    expect(await world.record.exits[1]).toBe(143);
    const after = await callMethod(world.daemon.socketPath, "account.signIn.wait", { id: world.primary, engine: "copilot" });
    expect(after).toMatchObject({ outcome: "failed" });
    expect(phases(world).filter((entry) => (entry as { phase: string }).phase === "failed")).toEqual([
      { phase: "failed", reason: "the sign-in timed out; start again" },
      { phase: "failed", reason: "the sign-in was cancelled" },
    ]);
  });

  it("refuses a code, another device, and a host without the CLI", async () => {
    const world = await bootCopilotWorld();
    await expect(
      callMethod(world.daemon.socketPath, "account.signIn.code", { id: world.primary, engine: "copilot", code: "ABCD-1234" }),
    ).rejects.toThrow(/GitHub Copilot device sign-in takes no code/);
    await expect(callMethod(world.daemon.socketPath, "account.signIn", { id: "nobody", engine: "copilot" })).rejects.toThrow(/no device nobody/);
    const missing = await bootCopilotWorld(false);
    await expect(callMethod(missing.daemon.socketPath, "account.signIn", { id: missing.primary, engine: "copilot" })).rejects.toThrow(
      /^GitHub Copilot isn't installed on this device\.\nChecked: .*\/bin\/copilot/,
    );
    expect(phases(missing)).toEqual([
      { phase: "preparing" },
      { phase: "failed", reason: expect.stringMatching(/^GitHub Copilot isn't installed on this device\.\nChecked: /) as unknown },
    ]);
  });

  it("signs in from maru account signin --engine copilot, and Ctrl-C cancels", async () => {
    const world = await bootCopilotWorld(true, "approve");
    const prompts: string[] = [];
    const opened: string[] = [];
    const result = await run(["account", "signin", "primary", "--engine", "copilot"], {
      ...world.cli,
      open: (url) => {
        opened.push(url);
        return true;
      },
      stderr: (line) => prompts.push(line),
    });
    expect(result).toMatchObject({ exitCode: 0, stdout: "signed in GitHub Copilot on primary\n" });
    expect(opened).toEqual([COPILOT_DEVICE_URL]);
    expect(prompts.join("")).toContain(COPILOT_USER_CODE);

    writeFileSync(join(world.fakeDir, "mode"), "hang");
    const controller = new AbortController();
    const cancelled = run(["account", "signin", world.primary, "--engine", "copilot"], {
      ...world.cli,
      open: () => false,
      signal: controller.signal,
      stderr: (line) => {
        if (line.includes(COPILOT_USER_CODE)) controller.abort();
      },
    });
    expect(await cancelled).toMatchObject({ exitCode: 130, stderr: "classify: the sign-in was cancelled\n" });
    expect(await world.record.exits[1]).toBe(143);
  });

  it("seals a token that reaches the Worker's environment and nothing else", async () => {
    const world = await bootCopilotWorld();
    await expect(
      callMethod(world.daemon.socketPath, "account.signIn.key", { id: world.primary, engine: "copilot", apiKey: TOKEN }),
    ).rejects.toMatchObject({ code: "no_key_source", message: expect.stringMatching(/^no sealing key/) as unknown });
    expect(await run(["unlock"], { ...world.cli, stdinText: PASSPHRASE })).toMatchObject({ exitCode: 0 });
    const sealed = await callMethod(world.daemon.socketPath, "account.signIn.key", { id: world.primary, engine: "copilot", apiKey: TOKEN });
    expect(sealed).toEqual({ outcome: "ok" });
    expect(phases(world)).toEqual([
      { phase: "preparing" },
      { phase: "failed", reason: expect.stringMatching(/^no sealing key/) as unknown },
      { phase: "preparing" },
      { phase: "done" },
    ]);
    expect(await world.daemon.secrets.get("engine:copilot")).toBe(TOKEN);

    const cli = await run(["account", "signin", "primary", "--engine", "copilot", "--api-key"], { ...world.cli, stdinText: `${TOKEN}\n` });
    expect(cli).toMatchObject({ exitCode: 0, stdout: "sealed the GitHub Copilot token on primary\n" });
    const refused = await run(["account", "signin", "primary", "--engine", "copilot", `--api-key=${TOKEN}`], world.cli);
    expect(refused.stderr).toContain("the API key is read from the terminal, not from an argument");

    await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-token",
      title: "Token worker",
      kind: "local-agent",
      prompt: "TOOL please",
      bot: "bot-1",
      engine: "copilot",
      folder: world.work,
    });
    await until(() => (existsSync(join(world.marks, "env")) ? readFileSync(join(world.marks, "env"), "utf8") : ""), (value) => value.length > 0, "the agent to read its environment");
    expect(readFileSync(join(world.marks, "env"), "utf8")).toBe(TOKEN);
    await until(
      async () => (await callMethod(world.daemon.socketPath, "worker.list", { bot: "bot-1" })).workers[0]?.status,
      (status) => status === "done",
      "the turn to end",
    );

    const database = new DatabaseSync(join(world.dataDir, DATABASE_FILENAME), { readOnly: true });
    const events = database.prepare("SELECT * FROM events").all();
    const workers = database.prepare("SELECT * FROM workers").all();
    const messages = database.prepare("SELECT * FROM messages").all();
    database.close();
    const places = [
      readFileSync(join(world.fakeDir, "argv"), "utf8"),
      JSON.stringify(events),
      JSON.stringify(world.frames),
      JSON.stringify(workers),
      JSON.stringify(messages),
      JSON.stringify(cli),
      JSON.stringify(refused),
      world.logs.join(""),
      ...filesUnder(world.dataDir).map((path) => readFileSync(path).toString("latin1")),
    ];
    for (const text of places) expect(text).not.toContain(TOKEN);
  });

  it("refuses a key for an engine without a key sign-in", async () => {
    const world = await bootCopilotWorld();
    await expect(
      callMethod(world.daemon.socketPath, "account.signIn.key", { id: world.primary, engine: "claude", apiKey: TOKEN }),
    ).rejects.toThrow("only Codex, GitHub Copilot, Auggie, Kiro and Grok Build sign in with a key");
  });
});
