import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import {
  AUGGIE_CODE,
  AUGGIE_LOGIN_URL,
  AUGGIE_REPLY,
  bootCopilotWorld,
  closeCopilotWorlds,
  until,
  type CopilotWorld,
} from "../workers/copilot-world.test-util.js";
import { signInLinkIn } from "./device-code-login.js";

const ACCESS = "test-auggie-access-0123456789";
const SESSION = { accessToken: ACCESS, tenantURL: "https://tenant.example.com/", scopes: ["read", "write"] };
const SESSION_JSON = JSON.stringify(SESSION);
const PRETTY_JSON = `${JSON.stringify(SESSION, null, 2)}\n`;
const PASSPHRASE = "a synthetic test passphrase";
const TOKEN_HINT = "the Auggie token is the session JSON from a signed-in machine";
const REPLY_JSON = JSON.stringify(AUGGIE_REPLY);
const PRETTY_REPLY = `${JSON.stringify(AUGGIE_REPLY, null, 2).replaceAll("\n", "\r\n")}\r\n`;
const WRONG_CODE = "test-auggie-wrong-code-9876543210";
const NOT_JSON = "that is not the sign-in JSON; copy the entire JSON response";

afterEach(async () => {
  await closeCopilotWorlds();
});

function bootAuggieWorld(installed = true): Promise<CopilotWorld> {
  return bootCopilotWorld(installed, "hang", "auggie");
}

function phases(world: CopilotWorld): readonly unknown[] {
  return world.frames.flatMap((frame) => {
    if (frame.event !== "account.signIn") return [];
    expect(frame.data).toMatchObject({ account: world.primary, engine: "auggie", signIn: expect.stringMatching(/^sgn-/) as unknown });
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

function storedText(world: CopilotWorld): readonly string[] {
  const database = new DatabaseSync(join(world.dataDir, DATABASE_FILENAME), { readOnly: true });
  const rows = ["events", "workers", "messages"].map((table) => JSON.stringify(database.prepare(`SELECT * FROM ${table}`).all()));
  database.close();
  return [
    readFileSync(join(world.fakeDir, "argv"), "utf8"),
    ...rows,
    JSON.stringify(world.frames),
    world.logs.join(""),
    ...filesUnder(world.dataDir).map((path) => readFileSync(path).toString("latin1")),
  ];
}

function typed(world: CopilotWorld): string {
  return readFileSync(join(world.fakeDir, "pasted"), "utf8");
}

describe("Auggie sign-in driven by Classify Server", () => {
  it("reads the link from the auggie auth login --headless --json output", () => {
    const output = ["Using manual authentication flow.", `  ${AUGGIE_LOGIN_URL}`, "Copy the entire JSON response and paste it below.", ""].join("\r\n");
    expect(signInLinkIn(output)).toEqual({ url: AUGGIE_LOGIN_URL });
  });

  it("runs auggie auth login --headless --json, types the pasted JSON as one line, and sends the phases in order", async () => {
    const world = await bootAuggieWorld();
    const started = await callMethod(world.daemon.socketPath, "account.signIn", { id: world.primary, engine: "auggie" }, 30_000);
    expect(started).toEqual({ url: AUGGIE_LOGIN_URL, signIn: expect.stringMatching(/^sgn-/) as unknown });
    expect(world.record.spawned[0]).toMatchObject({ file: join(world.box, "bin", "auggie"), args: ["auth", "login", "--headless", "--json"] });
    const finished = await callMethod(world.daemon.socketPath, "account.signIn.code", { id: world.primary, engine: "auggie", code: PRETTY_REPLY }, 60_000);
    expect(finished).toEqual({ outcome: "ok" });
    expect(await world.record.exits[0]).toBe(0);
    expect(typed(world)).toBe(REPLY_JSON);
    expect(phases(world)).toEqual([
      { phase: "preparing" },
      { phase: "waiting-for-code", url: AUGGIE_LOGIN_URL },
      { phase: "verifying" },
      { phase: "done" },
    ]);
    const { agents } = await callMethod(world.daemon.socketPath, "agent.list", { device: world.primary });
    expect(agents.find((agent) => agent.name === "auggie")).toMatchObject({ signedIn: null });
    for (const text of storedText(world)) expect(text).not.toContain(AUGGIE_CODE);
  });

  it("takes a reply of about 2000 characters and types only printable ASCII", async () => {
    const reply = { ...AUGGIE_REPLY, state: "s".repeat(1800), note: "caf\u00e9 \u007f" };
    const pretty = JSON.stringify(reply, null, 2);
    expect(JSON.stringify(reply).length).toBeGreaterThan(1900);
    expect(pretty.length).toBeLessThanOrEqual(4096);
    const world = await bootAuggieWorld();
    await callMethod(world.daemon.socketPath, "account.signIn", { id: world.primary, engine: "auggie" }, 30_000);
    const finished = await callMethod(world.daemon.socketPath, "account.signIn.code", { id: world.primary, engine: "auggie", code: pretty }, 60_000);
    expect(finished).toEqual({ outcome: "ok" });
    expect(typed(world)).toMatch(/^[ -~]+$/);
    expect(typed(world)).toContain(String.raw`"note":"caf\u00e9 \u007f"`);
    expect(JSON.parse(typed(world))).toEqual(reply);
  });

  it("keeps text that is not a JSON object from the CLI, and fails a wrong reply in the CLI's words with its values redacted", async () => {
    const world = await bootAuggieWorld();
    await callMethod(world.daemon.socketPath, "account.signIn", { id: world.primary, engine: "auggie" }, 30_000);
    for (const code of [AUGGIE_CODE, `["${AUGGIE_CODE}"]`, `{"code":"${AUGGIE_CODE}"`, `{"note":"${"\u00e9".repeat(1000)}"}`]) {
      const malformed = await callMethod(world.daemon.socketPath, "account.signIn.code", { id: world.primary, engine: "auggie", code });
      expect(malformed).toEqual({ outcome: "failed", error: NOT_JSON });
    }
    expect(existsSync(join(world.fakeDir, "pasted"))).toBe(false);
    const wrong = JSON.stringify({ ...AUGGIE_REPLY, code: WRONG_CODE });
    const finished = await callMethod(world.daemon.socketPath, "account.signIn.code", { id: world.primary, engine: "auggie", code: wrong }, 60_000);
    const reason = "Authentication failed: the code [redacted] was not accepted";
    expect(finished).toEqual({ outcome: "failed", error: reason });
    expect(await world.record.exits[0]).toBe(1);
    expect(phases(world)).toEqual([
      { phase: "preparing" },
      { phase: "waiting-for-code", url: AUGGIE_LOGIN_URL },
      { phase: "verifying" },
      { phase: "failed", reason },
    ]);
    for (const text of storedText(world)) expect(text).not.toContain(WRONG_CODE);
    const again = await callMethod(world.daemon.socketPath, "account.signIn.code", { id: world.primary, engine: "auggie", code: REPLY_JSON });
    expect(again).toEqual({ outcome: "failed", error: "no Auggie sign-in is open for this device; start again" });
  });

  it("cancels an open sign-in, refuses wait, and names the login command for any device but the primary", async () => {
    const world = await bootAuggieWorld();
    await callMethod(world.daemon.socketPath, "account.signIn", { id: world.primary, engine: "auggie" }, 30_000);
    await expect(callMethod(world.daemon.socketPath, "account.signIn.wait", { id: world.primary, engine: "auggie" })).rejects.toThrow(
      "the Auggie sign-in finishes with account.signIn.code",
    );
    expect(await callMethod(world.daemon.socketPath, "account.signIn.cancel", { id: world.primary, engine: "auggie" })).toEqual({});
    expect(await world.record.exits[0]).toBe(143);
    expect(phases(world).at(-1)).toEqual({ phase: "failed", reason: "the sign-in was cancelled" });

    world.services.db.prepare("INSERT INTO devices (id, name, kind, paired_at) VALUES ('dev-laptop', 'test-box', 'joined', ?)").run("2026-01-02T03:04:05.000Z");
    const elsewhere = "Auggie signs in through Classify Server on the main device only; run auggie auth login --headless --json on test-box";
    await expect(callMethod(world.daemon.socketPath, "account.signIn", { id: "dev-laptop", engine: "auggie" })).rejects.toMatchObject({
      code: "unavailable",
      message: elsewhere,
    });
    await expect(
      callMethod(world.daemon.socketPath, "account.signIn.key", { id: "dev-laptop", engine: "auggie", apiKey: SESSION_JSON }),
    ).rejects.toMatchObject({ code: "unavailable", message: elsewhere });
    await expect(
      callMethod(world.daemon.socketPath, "account.signIn.key", { id: "nobody", engine: "auggie", apiKey: SESSION_JSON }),
    ).rejects.toThrow(/no device nobody/);
  });

  it("signs in from maru account signin --engine auggie with the JSON on stdin, and cancels with --cancel", async () => {
    const world = await bootAuggieWorld();
    const prompts: string[] = [];
    const result = await run(["account", "signin", "primary", "--engine", "auggie"], {
      ...world.cli,
      open: () => false,
      stdinText: PRETTY_REPLY,
      stderr: (line) => prompts.push(line),
    });
    expect(result).toMatchObject({ exitCode: 0, stdout: "signed in Auggie on primary\n" });
    expect(prompts.join("")).toContain(AUGGIE_LOGIN_URL);
    expect(prompts.join("")).toContain("paste the entire JSON response it shows");
    expect(prompts.join("")).not.toContain(AUGGIE_CODE);
    expect(JSON.stringify(result)).not.toContain(AUGGIE_CODE);

    const open = await bootAuggieWorld();
    await callMethod(open.daemon.socketPath, "account.signIn", { id: open.primary, engine: "auggie" }, 30_000);
    expect(await run(["account", "signin", "primary", "--engine", "auggie", "--cancel"], open.cli)).toMatchObject({ exitCode: 0, stdout: "cancelled primary\n" });
    expect(await open.record.exits[0]).toBe(143);
  });

  it("refuses a value that is not a session JSON object without echoing it", async () => {
    const world = await bootAuggieWorld();
    expect(await run(["unlock"], { ...world.cli, stdinText: PASSPHRASE })).toMatchObject({ exitCode: 0 });
    for (const apiKey of [ACCESS, `["${ACCESS}"]`]) {
      const failure = callMethod(world.daemon.socketPath, "account.signIn.key", { id: world.primary, engine: "auggie", apiKey });
      await expect(failure).rejects.toMatchObject({
        code: "invalid_params",
        message: TOKEN_HINT,
      });
    }
    expect(phases(world)).toEqual([
      { phase: "preparing" },
      { phase: "failed", reason: TOKEN_HINT },
      { phase: "preparing" },
      { phase: "failed", reason: TOKEN_HINT },
    ]);
    expect(await world.daemon.secrets.get("engine:auggie")).toBeNull();
    expect(JSON.stringify(world.frames)).not.toContain(ACCESS);
    expect(world.logs.join("")).not.toContain(ACCESS);
  });

  it("seals the session JSON as AUGMENT_SESSION_AUTH for Auggie Workers only, and never leaks it", async () => {
    const world = await bootAuggieWorld();
    await expect(
      callMethod(world.daemon.socketPath, "account.signIn.key", { id: world.primary, engine: "auggie", apiKey: SESSION_JSON }),
    ).rejects.toMatchObject({ code: "no_key_source" });
    expect(await run(["unlock"], { ...world.cli, stdinText: PASSPHRASE })).toMatchObject({ exitCode: 0 });

    const cli = await run(["account", "signin", "primary", "--engine", "auggie", "--api-key"], { ...world.cli, stdinText: PRETTY_JSON, stderr: () => undefined });
    expect(cli).toMatchObject({ exitCode: 0, stdout: "sealed the Auggie token on primary\n" });
    expect(await world.daemon.secrets.get("engine:auggie")).toBe(SESSION_JSON);
    expect(await world.daemon.secrets.get("engine:copilot")).toBeNull();
    expect(phases(world)).toEqual([{ phase: "preparing" }, { phase: "failed", reason: expect.stringMatching(/^no sealing key/) as unknown }, { phase: "preparing" }, { phase: "done" }]);
    const refused = await run(["account", "signin", "primary", "--engine", "auggie", `--api-key=${SESSION_JSON}`], world.cli);
    expect(refused.exitCode).not.toBe(0);

    await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-token",
      title: "Token worker",
      kind: "local-agent",
      prompt: "TOOL please",
      bot: "bot-1",
      engine: "auggie",
      folder: world.work,
    });
    const envMark = join(world.marks, "env");
    await until(() => (existsSync(envMark) ? readFileSync(envMark, "utf8") : ""), (value) => value.length > 0, "the agent to read its environment");
    expect(readFileSync(envMark, "utf8")).toBe(SESSION_JSON);
    await until(
      async () => (await callMethod(world.daemon.socketPath, "worker.list", { bot: "bot-1" })).workers[0]?.status,
      (status) => status === "done",
      "the turn to end",
    );

    const database = new DatabaseSync(join(world.dataDir, DATABASE_FILENAME), { readOnly: true });
    const rows = ["events", "workers", "messages", "agents"].map((table) => JSON.stringify(database.prepare(`SELECT * FROM ${table}`).all()));
    database.close();
    const places = [
      readFileSync(join(world.fakeDir, "argv"), "utf8"),
      ...rows,
      JSON.stringify(world.frames),
      JSON.stringify(cli),
      JSON.stringify(refused),
      world.logs.join(""),
      ...filesUnder(world.dataDir).map((path) => readFileSync(path).toString("latin1")),
    ];
    for (const text of places) expect(text).not.toContain(ACCESS);
  });

  it("names Auggie among the engines that sign in with a key", async () => {
    const world = await bootAuggieWorld();
    await expect(
      callMethod(world.daemon.socketPath, "account.signIn.key", { id: world.primary, engine: "claude", apiKey: SESSION_JSON }),
    ).rejects.toThrow("only Codex, GitHub Copilot, Auggie, Kiro and Grok Build sign in with a key");
  });
});
