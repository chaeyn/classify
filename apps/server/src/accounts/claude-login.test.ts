import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import type { EventFrame } from "@chaeyn/classify-protocol";
import { closeAgentProcesses, setAgentRuntime } from "../providers/agent/index.js";
import { setAgentStatusTimeoutMs } from "../providers/agent/pool.js";
import type { Subscriber } from "../protocol/hub.js";
import { KEY_BYTES } from "../secrets/format.js";
import { CREDENTIAL_NAME } from "../secrets/names.js";
import {
  cancelAllClaudeLogins,
  loginUrlIn,
  setClaudeLoginCommand,
  setClaudeLogoutCommand,
  setClaudeStatusCommand,
} from "./claude-login.js";

const FAKE_AGENT = fileURLToPath(new URL("../providers/agent/fake-agent.ts", import.meta.url));
const FAKE_LOGIN = fileURLToPath(new URL("./fake-claude-login.ts", import.meta.url));
const URL_SHOWN = "https://claude.ai/oauth/authorize?code=true&client_id=synthetic&state=s1";

const running: RunningDaemon[] = [];
const dirs: string[] = [];

afterEach(async () => {
  cancelAllClaudeLogins();
  setClaudeLoginCommand(null);
  setClaudeLogoutCommand(null);
  setClaudeStatusCommand(null);
  setAgentRuntime(null);
  setAgentStatusTimeoutMs(null);
  await closeAgentProcesses();
  for (const daemon of running.splice(0)) await daemon.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  removeTempHomes();
});

async function boot(env: Record<string, string> = {}) {
  const fakeDir = mkdtempSync(join(tmpdir(), "classify-login-"));
  dirs.push(fakeDir);
  writeFileSync(join(fakeDir, "auth"), "unauthenticated\n");
  setAgentRuntime({ command: [process.execPath, FAKE_AGENT], env: { CLASSIFY_FAKE_DIR: fakeDir }, idleMs: 60_000 });
  setClaudeLoginCommand([process.execPath, FAKE_LOGIN], { CLASSIFY_FAKE_DIR: fakeDir });
  setClaudeLogoutCommand([process.execPath, FAKE_LOGIN, "logout"]);
  setClaudeStatusCommand([process.execPath, FAKE_LOGIN, "status"]);
  const { home, dataDir } = tempHome();
  const frames: EventFrame[] = [];
  const logs: string[] = [];
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    env,
    platform: "linux",
    runEnv: { ...process.env, HOME: home },
    stderr: (line) => logs.push(line),
    ready: (services) => {
      services.hub.add(recorder(frames));
    },
  });
  running.push(daemon);
  const added = await callMethod(daemon.socketPath, "account.add", {
    kind: "subscription",
    id: "claude",
    label: "Claude",
    engine: "claude",
  });
  expect(added).toMatchObject({ status: "signed-out" });
  return { fakeDir, daemon, frames, logs, options: { env: { MARU_HOME: dataDir }, home, platform: "linux" as const } };
}

function recorder(frames: EventFrame[]): Subscriber {
  return {
    device: "test-box",
    sentSeq: Number.MAX_SAFE_INTEGER,
    send: (frame) => {
      frames.push(frame);
    },
    close: () => undefined,
  };
}

function phases(frames: readonly EventFrame[], signIn: string): readonly unknown[] {
  return frames.flatMap((frame) => {
    if (frame.event !== "account.signIn" || frame.data.signIn !== signIn) return [];
    const { signIn: _id, ...rest } = frame.data;
    return [rest];
  });
}

function gone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
}

async function status(daemon: RunningDaemon): Promise<string | undefined> {
  const { accounts } = await callMethod(daemon.socketPath, "account.list", {});
  return accounts.find((account) => account.id === "claude")?.status;
}

async function waitFor(label: string, check: () => Promise<boolean>, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`timed out waiting for ${label}`);
}

describe("Claude subscription sign-in driven by Classify Server", () => {
  it("finds the code-paste URL in the CLI output, hyperlinks and colour included", () => {
    expect(loginUrlIn(`visit:\n\u001b]8;;${URL_SHOWN}\u0007\u001b[94m${URL_SHOWN}\u001b[39m\u001b]8;;\u0007\nPaste code`)).toBe(URL_SHOWN);
    expect(loginUrlIn("Opening browser to sign in…")).toBeNull();
  });

  it("returns the code-paste URL, takes the pasted code, and marks the account signed in", async () => {
    const { fakeDir, daemon } = await boot();
    const started = await callMethod(daemon.socketPath, "account.signIn", { id: "claude" });
    expect(started.url).toBe(URL_SHOWN);
    expect(started.signIn).toMatch(/^sgn-/);
    expect(readFileSync(join(fakeDir, "browser"), "utf8")).toBe("true");

    const finished = await callMethod(daemon.socketPath, "account.signIn.code", { id: "claude", code: "good-code#s1" }, 30_000);
    expect(finished).toEqual({ outcome: "ok" });
    expect(await status(daemon)).toBe("signed-in");
    expect(await callMethod(daemon.socketPath, "account.test", { id: "claude" }, 30_000)).toEqual({ outcome: "ok" });
  });

  it("refreshes a failed signed-out model list and records email identity on sign-in without manual Retry", async () => {
    const { fakeDir, daemon } = await boot();
    writeFileSync(join(fakeDir, "email"), "alice@example.com\n");
    await waitFor("initial signed-out model list failure", async () => {
      const { accounts } = await callMethod(daemon.socketPath, "model.list", { account: "claude" });
      return accounts[0]?.state === "failed" && accounts[0].error === "signed out";
    });

    await callMethod(daemon.socketPath, "account.signIn", { id: "claude" });
    const finished = await callMethod(daemon.socketPath, "account.signIn.code", { id: "claude", code: "good-code#s1" }, 30_000);
    expect(finished).toEqual({ outcome: "ok" });

    await waitFor("fresh Claude model list after sign-in", async () => {
      const { accounts } = await callMethod(daemon.socketPath, "model.list", { account: "claude" });
      return accounts[0]?.state === "fresh" && accounts[0].models.length > 0;
    });
    const { accounts: modelLists } = await callMethod(daemon.socketPath, "model.list", { account: "claude" });
    expect(modelLists[0]?.state).toBe("fresh");
    expect(modelLists[0]?.models.length).toBeGreaterThan(0);

    const { accounts } = await callMethod(daemon.socketPath, "account.list", {});
    expect(accounts.find((account) => account.id === "claude")).toMatchObject({
      status: "signed-in",
      identity: "alice@example.com",
    });

    writeFileSync(join(fakeDir, "email"), "bob@example.com\n");
    await callMethod(daemon.socketPath, "account.signIn", { id: "claude" });
    const again = await callMethod(daemon.socketPath, "account.signIn.code", { id: "claude", code: "good-code#s1" }, 30_000);
    expect(again).toEqual({ outcome: "ok" });
    const afterAgain = await callMethod(daemon.socketPath, "account.list", {});
    expect(afterAgain.accounts.find((account) => account.id === "claude")).toMatchObject({
      status: "signed-in",
      identity: "bob@example.com",
    });
  }, 30_000);

  it("ends account.test on an adapter that never answers, leaves no adapter, and still signs in with its phases", async () => {
    const { fakeDir, daemon, frames, logs } = await boot();
    setAgentStatusTimeoutMs(300);
    writeFileSync(join(fakeDir, "auth"), "hang\n");
    const before = Date.now();
    const tested = await callMethod(daemon.socketPath, "account.test", { id: "claude" }, 30_000);
    expect(tested).toEqual({ outcome: "failed", error: "the engine did not answer the status check in 300ms" });
    expect(Date.now() - before).toBeLessThan(5_000);
    expect(gone(Number(readFileSync(join(fakeDir, "pid"), "utf8")))).toBe(true);
    expect(logs.join("")).toContain('"event":"account.test.status","account":"claude","reason":"the engine did not answer the status check in 300ms"');

    writeFileSync(join(fakeDir, "auth"), "silent\n");
    expect(await callMethod(daemon.socketPath, "account.test", { id: "claude" }, 30_000)).toMatchObject({ outcome: "failed" });
    expect(gone(Number(readFileSync(join(fakeDir, "pid"), "utf8")))).toBe(true);

    setAgentStatusTimeoutMs(3_000);
    const settled = { done: false };
    const pending = callMethod(daemon.socketPath, "account.test", { id: "claude" }, 30_000).finally(() => {
      settled.done = true;
    });
    const started = await callMethod(daemon.socketPath, "account.signIn", { id: "claude" });
    expect(settled.done).toBe(false);
    expect(started.url).toBe(URL_SHOWN);
    const signIn = started.signIn ?? "";
    expect(phases(frames, signIn)).toEqual([
      { account: "claude", engine: "claude", phase: "preparing" },
      { account: "claude", engine: "claude", phase: "waiting-for-code", url: URL_SHOWN },
    ]);
    expect(await pending).toEqual({ outcome: "failed", error: "the engine did not answer the status check in 3s" });

    writeFileSync(join(fakeDir, "auth"), "unauthenticated\n");
    const finished = await callMethod(daemon.socketPath, "account.signIn.code", { id: "claude", code: "good-code#s1" }, 30_000);
    expect(finished).toEqual({ outcome: "ok" });
    expect(phases(frames, signIn).slice(2)).toEqual([
      { account: "claude", engine: "claude", phase: "verifying" },
      { account: "claude", engine: "claude", phase: "done" },
    ]);
    expect(JSON.stringify(frames)).not.toContain("good-code");
  }, 30_000);

  it("emits failed with the CLI's reason and never the pasted code", async () => {
    const { daemon, frames } = await boot();
    const started = await callMethod(daemon.socketPath, "account.signIn", { id: "claude" });
    await callMethod(daemon.socketPath, "account.signIn.code", { id: "claude", code: "wrong-code#s1" }, 30_000);
    expect(phases(frames, started.signIn ?? "").slice(2)).toEqual([
      { account: "claude", engine: "claude", phase: "verifying" },
      { account: "claude", engine: "claude", phase: "failed", reason: "Couldn't log in: That code wasn't accepted. Sign in again to get a new code." },
    ]);
    const cancelled = await callMethod(daemon.socketPath, "account.signIn", { id: "claude" });
    await callMethod(daemon.socketPath, "account.signIn.cancel", { id: "claude" });
    expect(phases(frames, cancelled.signIn ?? "").at(-1)).toEqual({ account: "claude", engine: "claude", phase: "failed", reason: "the sign-in was cancelled" });
    expect(JSON.stringify(frames)).not.toContain("wrong-code");
  });

  it("reports a rejected code in the CLI's words and keeps the account signed out", async () => {
    const { daemon } = await boot();
    await callMethod(daemon.socketPath, "account.signIn", { id: "claude" });
    const finished = await callMethod(daemon.socketPath, "account.signIn.code", { id: "claude", code: "wrong-code#s1" }, 30_000);
    expect(finished).toEqual({
      outcome: "failed",
      error: "Couldn't log in: That code wasn't accepted. Sign in again to get a new code.",
    });
    expect(await status(daemon)).toBe("signed-out");
    const again = await callMethod(daemon.socketPath, "account.signIn.code", { id: "claude", code: "good-code#s1" });
    expect(again).toEqual({ outcome: "failed", error: "no sign-in is open for this account; start again" });
  });

  it("says why the status check failed when the adapter exits before it starts", async () => {
    const { daemon, frames, logs } = await boot();
    const broken = [
      'process.stderr.write("npm error code ENOENT\\n");',
      'process.stderr.write("npm error enoent Could not read package.json: ENOENT, open package.json\\n");',
      'process.stderr.write("npm error enoent This is related to npm not being able to find a file.\\n");',
      'process.stderr.write("npm error A complete log of this run can be found in: npm-debug.log\\n");',
      "process.exit(254);",
    ].join("");
    setAgentRuntime({ command: [process.execPath, "-e", broken], idleMs: 60_000 });
    const started = await callMethod(daemon.socketPath, "account.signIn", { id: "claude" });
    const finished = await callMethod(daemon.socketPath, "account.signIn.code", { id: "claude", code: "good-code#s1" }, 30_000);
    const reason = "Claude Code could not check the sign-in: the agent exited with code 254: npm error enoent Could not read package.json: ENOENT, open package.json";
    expect(finished).toEqual({ outcome: "failed", error: reason });
    expect(phases(frames, started.signIn ?? "").at(-1)).toEqual({ account: "claude", engine: "claude", phase: "failed", reason });
    expect(await status(daemon)).toBe("signed-out");
    expect(logs.join("")).toContain('"event":"claude process start failed","account":"claude","reason":"the agent exited with code 254: npm error enoent Could not read package.json');
    expect(await callMethod(daemon.socketPath, "account.test", { id: "claude" }, 30_000)).toEqual({ outcome: "failed", error: reason });
  });

  it("cancels an open sign-in", async () => {
    const { daemon } = await boot();
    await callMethod(daemon.socketPath, "account.signIn", { id: "claude" });
    expect(await callMethod(daemon.socketPath, "account.signIn.cancel", { id: "claude" })).toEqual({});
    const after = await callMethod(daemon.socketPath, "account.signIn.code", { id: "claude", code: "good-code#s1" });
    expect(after).toMatchObject({ outcome: "failed" });
  });

  it("refuses an account that is not a Claude subscription and says when Claude Code is missing", async () => {
    const { daemon } = await boot();
    await expect(callMethod(daemon.socketPath, "account.signIn", { id: "nobody" })).rejects.toThrow(/no account nobody/);
    setClaudeLoginCommand(["classify-test-no-such-claude-binary"]);
    await expect(callMethod(daemon.socketPath, "account.signIn", { id: "claude" })).rejects.toThrow(
      /^Claude Code isn't installed on this device\.\nChecked: .*\/classify-test-no-such-claude-binary, /,
    );
  });

  it("finds Claude Code in ~/.local/bin while PATH is /usr/bin:/bin", async () => {
    const box = mkdtempSync(join(tmpdir(), "classify-login-"));
    dirs.push(box);
    const bin = join(box, "home", ".local", "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "claude"), `#!/bin/sh\n[ "$1 $2" = "auth login" ] || exit 9\necho "visit ${URL_SHOWN}"\nread code\necho "Login successful"\n`, {
      mode: 0o755,
    });
    const { home, dataDir } = tempHome();
    writeFileSync(join(box, "auth"), "unauthenticated\n");
    setAgentRuntime({ command: [process.execPath, FAKE_AGENT], env: { CLASSIFY_FAKE_DIR: box }, idleMs: 60_000 });
    const runEnv = { HOME: join(box, "home"), PATH: "/usr/bin:/bin", npm_config_prefix: join(box, "npm") };
    const daemon = await startDaemon({ dataDir, home, port: 0, env: {}, platform: "linux", stderr: () => undefined, runEnv });
    running.push(daemon);
    await callMethod(daemon.socketPath, "account.add", { kind: "subscription", id: "claude", label: "Claude", engine: "claude" });
    expect(await callMethod(daemon.socketPath, "account.signIn", { id: "claude" })).toMatchObject({ url: URL_SHOWN });
  });

  it("re-reads the sign-in on a test after Claude Code signed in elsewhere", async () => {
    const { fakeDir, daemon } = await boot();
    expect(await callMethod(daemon.socketPath, "account.test", { id: "claude" }, 30_000)).toMatchObject({ outcome: "failed" });
    writeFileSync(join(fakeDir, "auth"), "authenticated\n");
    expect(await callMethod(daemon.socketPath, "account.test", { id: "claude" }, 30_000)).toEqual({ outcome: "ok" });
    expect(await status(daemon)).toBe("signed-in");
  });

  it("signs in from maru account signin with the pasted code", async () => {
    const { daemon, options } = await boot();
    const opened: string[] = [];
    const prompts: string[] = [];
    const result = await run(["account", "signin", "claude"], {
      ...options,
      open: (url) => {
        opened.push(url);
        return true;
      },
      stderr: (line) => prompts.push(line),
      readPaste: () => "good-code#s1",
    });
    expect(result).toMatchObject({ exitCode: 0, stdout: "signed in claude\n" });
    expect(opened).toEqual([URL_SHOWN]);
    expect(prompts.join("")).toContain(URL_SHOWN);
    expect(await status(daemon)).toBe("signed-in");

    expect((await run(["account", "signin", "claude", "--cancel"], options)).stdout).toBe("cancelled claude\n");
  });
});

describe("several Claude subscriptions", () => {
  it("signs in a second Claude account in its own folder, and removing it signs out but keeps the folder", async () => {
    const credentials = mkdtempSync(join(tmpdir(), "classify-credentials-"));
    dirs.push(credentials);
    writeFileSync(join(credentials, CREDENTIAL_NAME), randomBytes(KEY_BYTES), { mode: 0o600 });
    const { daemon, fakeDir, options } = await boot({ CREDENTIALS_DIRECTORY: credentials });
    const dataDir = options.env.MARU_HOME;
    expect(existsSync(join(dataDir, "claude-accounts", "claude"))).toBe(false);

    const second = await callMethod(daemon.socketPath, "account.add", {
      kind: "subscription",
      id: "claude-second",
      label: "Claude second",
      engine: "claude",
    });
    const folder = join(dataDir, "claude-accounts", "claude-second");
    expect(existsSync(folder)).toBe(true);
    expect(second).toMatchObject({ status: "signed-out" });
    writeFileSync(join(folder, "email"), "second@example.com\n");
    await waitFor("second account signed-out failure", async () => {
      const { accounts } = await callMethod(daemon.socketPath, "model.list", { account: "claude-second" });
      return accounts[0]?.state === "failed" && accounts[0].error === "signed out";
    });

    const started = await callMethod(daemon.socketPath, "account.signIn", { id: "claude-second" });
    expect(started).toMatchObject({ url: URL_SHOWN });
    const finished = await callMethod(daemon.socketPath, "account.signIn.code", { id: "claude-second", code: "good-code#s1" }, 30_000);
    expect(finished).toEqual({ outcome: "ok" });
    expect(readFileSync(join(folder, "auth"), "utf8")).toBe("authenticated\n");
    expect(readFileSync(join(fakeDir, "auth"), "utf8")).toBe("unauthenticated\n");

    await waitFor("second account fresh model list after sign-in", async () => {
      const { accounts } = await callMethod(daemon.socketPath, "model.list", { account: "claude-second" });
      return accounts[0]?.state === "fresh" && accounts[0].models.length > 0;
    });

    const listed = await callMethod(daemon.socketPath, "account.list", {});
    const statuses = Object.fromEntries(listed.accounts.map((account) => [account.id, account.status]));
    expect(statuses).toMatchObject({ claude: "signed-out", "claude-second": "signed-in" });
    expect(listed.accounts.find((account) => account.id === "claude-second")).toMatchObject({ identity: "second@example.com" });

    mkdirSync(join(folder, "projects"));
    writeFileSync(join(folder, "projects", "history.jsonl"), "{}\n");
    writeFileSync(join(folder, ".credentials.json"), "{}\n");
    await callMethod(daemon.socketPath, "account.remove", { id: "claude-second", key: "remove-claude-second" });
    expect(existsSync(join(folder, "auth"))).toBe(false);
    expect(existsSync(join(folder, ".credentials.json"))).toBe(false);
    expect(readFileSync(join(folder, "projects", "history.jsonl"), "utf8")).toBe("{}\n");
    expect(readFileSync(join(fakeDir, "auth"), "utf8")).toBe("unauthenticated\n");
    expect((await callMethod(daemon.socketPath, "account.list", {})).accounts.map((account) => account.id)).toEqual(["claude"]);
    expect((await callMethod(daemon.socketPath, "model.list", {})).accounts.map((list) => list.account)).toEqual(["claude"]);

    const again = await callMethod(daemon.socketPath, "account.add", {
      kind: "subscription",
      id: "claude-second",
      label: "Claude second",
      engine: "claude",
    });
    expect(again).toMatchObject({ status: "signed-out" });
    expect(existsSync(join(folder, "projects", "history.jsonl"))).toBe(true);
  });
});
