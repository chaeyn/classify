import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { EventFrame } from "@chaeyn/classify-protocol";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { deviceCodeIn } from "./codex-login.js";
import { pipePty, type PipePtyRecord } from "./pipe-pty.test-util.js";
import { closeSignIns, setSignInSessionMs } from "./sign-in.js";

const DEVICE_URL = "https://auth.example.com/codex/device";
const USER_CODE = "ABCD-EFGH1";
const GOOD_KEY = "sk-test-good-0123456789";
const BAD_KEY = "sk-test-bad-9876543210";

const FAKE_CODEX = `#!/bin/sh
dir="$CLASSIFY_FAKE_DIR"
echo "$@" >> "$dir/argv"
if [ "$1" = "--version" ]; then echo "codex-cli 0.0.0-test"; exit 0; fi
if [ "$1 $2" = "login status" ]; then
  if [ -f "$dir/auth" ]; then echo "Logged in using ChatGPT"; exit 0; fi
  echo "Not logged in"; exit 1
fi
if [ "$1 $2" = "login --with-api-key" ]; then
  read key
  if [ "$key" = "${GOOD_KEY}" ]; then echo "authenticated" > "$dir/auth"; echo "Successfully logged in"; exit 0; fi
  echo "Error: the API key $key was rejected" >&2; exit 1
fi
if [ "$1 $2" = "login --device-auth" ]; then
  mode=$(cat "$dir/mode")
  printf '\\033[1mWelcome to Codex\\033[0m [v0.0.0-test]\\r\\nOpenAI'"'"'s command-line coding agent\\r\\n\\r\\n'
  printf 'Follow these steps to sign in with ChatGPT using device code authorization:\\r\\n\\r\\n'
  printf '1. Open this link in your browser and sign in to your account\\r\\n   \\033[94mhttps://auth.exam'
  sleep 0.1
  printf 'ple.com/codex/device\\033[0m\\r\\n\\r\\n2. Enter this one-time code \\033[90m(expires in 15 minutes)\\033[0m\\r\\n   \\033[94mABCD-'
  sleep 0.1
  printf 'EFGH1\\033[0m\\r\\n\\r\\n\\033[90mDevice codes are a common phishing target. Never share this code.\\033[0m\\r\\n'
  case "$mode" in
    approve) sleep 0.3; echo "authenticated" > "$dir/auth"; printf 'Successfully logged in\\r\\n'; exit 0 ;;
    approve-unconfirmed) sleep 0.3; printf 'Successfully logged in\\r\\n'; exit 0 ;;
    deny) sleep 0.3; printf 'Error logging in with device code: device code expired\\r\\n'; exit 1 ;;
    *) exec sleep 600 ;;
  esac
fi
echo "unexpected arguments" >&2
exit 2
`;

const running: RunningDaemon[] = [];
const dirs: string[] = [];

afterEach(async () => {
  closeSignIns();
  setSignInSessionMs(null);
  for (const daemon of running.splice(0)) await daemon.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  removeTempHomes();
});

interface Booted {
  readonly fakeDir: string;
  readonly dataDir: string;
  readonly daemon: RunningDaemon;
  readonly primary: string;
  readonly record: PipePtyRecord;
  readonly logs: string[];
  readonly frames: EventFrame[];
  readonly options: { readonly env: NodeJS.ProcessEnv; readonly home: string; readonly platform: "linux" };
}

async function boot(mode: string, installed = true, place: "path" | "home" = "path"): Promise<Booted> {
  const fakeDir = mkdtempSync(join(tmpdir(), "classify-codex-"));
  dirs.push(fakeDir);
  const fakeHome = join(fakeDir, "home");
  const binDir = place === "path" ? join(fakeDir, "bin") : join(fakeHome, ".local", "bin");
  writeFileSync(join(fakeDir, "mode"), mode);
  mkdirSync(binDir, { recursive: true });
  if (installed) {
    writeFileSync(join(binDir, "codex"), FAKE_CODEX);
    chmodSync(join(binDir, "codex"), 0o755);
  }
  const { spawnPty, record } = pipePty();
  const { home, dataDir } = tempHome();
  const logs: string[] = [];
  const frames: EventFrame[] = [];
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    env: {},
    platform: "linux",
    stderr: (line) => logs.push(line),
    runEnv: {
      PATH: place === "path" ? `${binDir}:/usr/bin:/bin` : "/usr/bin:/bin",
      HOME: fakeHome,
      npm_config_prefix: join(fakeDir, "npm"),
      CLASSIFY_FAKE_DIR: fakeDir,
    },
    loadPty: () => Promise.resolve(spawnPty),
    ready: (services) => {
      services.hub.add({ device: "test-box", sentSeq: Number.MAX_SAFE_INTEGER, send: (frame) => frames.push(frame), close: () => undefined });
    },
  });
  running.push(daemon);
  const { devices } = await callMethod(daemon.socketPath, "device.list", {});
  const primary = devices.find((device) => device.kind === "primary")?.id;
  if (primary === undefined) throw new Error("no primary device");
  return { fakeDir, dataDir, daemon, primary, record, logs, frames, options: { env: { MARU_HOME: dataDir }, home, platform: "linux" } };
}

function phases(booted: Booted, signIn?: string): readonly unknown[] {
  return booted.frames.flatMap((frame) => {
    if (frame.event !== "account.signIn" || (signIn !== undefined && frame.data.signIn !== signIn)) return [];
    expect(frame.data).toMatchObject({ account: booted.primary, engine: "codex", signIn: expect.stringMatching(/^sgn-/) as unknown });
    const { signIn: _id, account: _account, engine: _engine, ...rest } = frame.data;
    return [rest];
  });
}

async function codexSignedIn(booted: Booted): Promise<boolean | null | undefined> {
  const { agents } = await callMethod(booted.daemon.socketPath, "agent.list", { device: booted.primary });
  return agents.find((agent) => agent.name === "codex")?.signedIn;
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) return filesUnder(path);
    return stat.isFile() ? [path] : [];
  });
}

describe("Codex sign-in driven by Classify Server", () => {
  it("reads the URL and the one-time code from device-auth output that arrives in pieces", () => {
    const pieces = `1. Open this link\r\n   \u001b[94mhttps://auth.exam`;
    expect(deviceCodeIn(pieces)).toBeNull();
    expect(deviceCodeIn(`${pieces}ple.com/codex/device\u001b[0m\r\n2. Enter this one-time code (expires in 15 minutes)\r\n   ABCD-`)).toBeNull();
    expect(deviceCodeIn(`${pieces}ple.com/codex/device\u001b[0m\r\n2. Enter this one-time code\r\n   \u001b[94mABCD-EFGH1\u001b[0m\r\n`)).toEqual({
      url: DEVICE_URL,
      userCode: USER_CODE,
    });
  });

  it("returns the page and the code, waits for the CLI, confirms with login status, and marks the agent signed in", async () => {
    const booted = await boot("approve");
    const started = await callMethod(booted.daemon.socketPath, "account.signIn", { id: booted.primary, engine: "codex" }, 30_000);
    expect(started).toMatchObject({ url: DEVICE_URL, userCode: USER_CODE });
    expect(started.signIn).toMatch(/^sgn-/);
    expect(booted.record.spawned[0]?.args).toEqual(["login", "--device-auth"]);
    const finished = await callMethod(booted.daemon.socketPath, "account.signIn.wait", { id: booted.primary, engine: "codex" }, 60_000);
    expect(finished).toEqual({ outcome: "ok" });
    expect(readFileSync(join(booted.fakeDir, "argv"), "utf8")).toContain("login status");
    expect(await codexSignedIn(booted)).toBe(true);
    const again = await callMethod(booted.daemon.socketPath, "account.signIn.wait", { id: booted.primary, engine: "codex" });
    expect(again).toEqual({ outcome: "failed", error: "no Codex sign-in is open for this device; start again" });
    expect(phases(booted, started.signIn)).toEqual([
      { phase: "preparing" },
      { phase: "waiting-for-browser", url: DEVICE_URL, userCode: USER_CODE },
      { phase: "verifying" },
      { phase: "done" },
    ]);
  });

  it("does not report success when login status still reports signed out", async () => {
    const booted = await boot("approve-unconfirmed");
    await callMethod(booted.daemon.socketPath, "account.signIn", { id: booted.primary, engine: "codex" }, 30_000);
    const finished = await callMethod(booted.daemon.socketPath, "account.signIn.wait", { id: booted.primary, engine: "codex" }, 60_000);
    expect(finished).toEqual({
      outcome: "failed",
      error: "Codex finished the sign-in but codex login status does not report a sign-in",
    });
  });

  it("reports a CLI that exits non-zero in its own words", async () => {
    const booted = await boot("deny");
    await callMethod(booted.daemon.socketPath, "account.signIn", { id: booted.primary, engine: "codex" }, 30_000);
    const finished = await callMethod(booted.daemon.socketPath, "account.signIn.wait", { id: booted.primary, engine: "codex" }, 60_000);
    expect(finished).toEqual({ outcome: "failed", error: "Error logging in with device code: device code expired" });
    expect(await codexSignedIn(booted)).not.toBe(true);
    expect(phases(booted).at(-1)).toEqual({ phase: "failed", reason: "Error logging in with device code: device code expired" });
  });

  it("times out, kills the CLI, and leaves no pending sign-in", async () => {
    const booted = await boot("hang");
    setSignInSessionMs(1_500);
    await callMethod(booted.daemon.socketPath, "account.signIn", { id: booted.primary, engine: "codex" }, 30_000);
    const finished = await callMethod(booted.daemon.socketPath, "account.signIn.wait", { id: booted.primary, engine: "codex" }, 60_000);
    expect(finished).toEqual({ outcome: "failed", error: "the sign-in timed out; start again" });
    expect(await booted.record.exits[0]).toBe(143);
    const after = await callMethod(booted.daemon.socketPath, "account.signIn.wait", { id: booted.primary, engine: "codex" });
    expect(after).toMatchObject({ outcome: "failed", error: "no Codex sign-in is open for this device; start again" });
  });

  it("cancels an open sign-in and kills the CLI", async () => {
    const booted = await boot("hang");
    await callMethod(booted.daemon.socketPath, "account.signIn", { id: booted.primary, engine: "codex" }, 30_000);
    expect(await callMethod(booted.daemon.socketPath, "account.signIn.cancel", { id: booted.primary, engine: "codex" })).toEqual({});
    expect(await booted.record.exits[0]).toBe(143);
    const after = await callMethod(booted.daemon.socketPath, "account.signIn.wait", { id: booted.primary, engine: "codex" });
    expect(after).toMatchObject({ outcome: "failed" });
  });

  it("refuses a code, a device that is not the primary, and a host without Codex", async () => {
    const booted = await boot("hang");
    await expect(
      callMethod(booted.daemon.socketPath, "account.signIn.code", { id: booted.primary, engine: "codex", code: "ABCD-EFGH1" }),
    ).rejects.toThrow(/takes no code/);
    await expect(callMethod(booted.daemon.socketPath, "account.signIn", { id: "nobody", engine: "codex" })).rejects.toThrow(/no device nobody/);
    await expect(
      callMethod(booted.daemon.socketPath, "account.signIn.key", { id: booted.primary, engine: "claude", apiKey: GOOD_KEY }),
    ).rejects.toThrow(/only Codex/);
    const missing = await boot("hang", false);
    await expect(callMethod(missing.daemon.socketPath, "account.signIn", { id: missing.primary, engine: "codex" })).rejects.toThrow(
      /^Codex isn't installed on this device\.\nChecked: \/.*\/bin\/codex, \/usr\/bin\/codex, \/bin\/codex, ~\/\.local\/bin\/codex, .*\/npm\/bin\/codex$/,
    );
  });

  it("finds a Codex in ~/.local/bin while PATH is /usr/bin:/bin", async () => {
    const booted = await boot("hang", true, "home");
    const good = await callMethod(booted.daemon.socketPath, "account.signIn.key", { id: booted.primary, engine: "codex", apiKey: GOOD_KEY }, 30_000);
    expect(good).toEqual({ outcome: "ok" });
    expect(await codexSignedIn(booted)).toBe(true);
  });

  it("signs in with an API key on stdin and the key reaches no argument, row, event, log, or error", async () => {
    const booted = await boot("hang");
    const good = await callMethod(booted.daemon.socketPath, "account.signIn.key", { id: booted.primary, engine: "codex", apiKey: GOOD_KEY }, 30_000);
    expect(good).toEqual({ outcome: "ok" });
    expect(await codexSignedIn(booted)).toBe(true);
    rmSync(join(booted.fakeDir, "auth"));
    const bad = await callMethod(booted.daemon.socketPath, "account.signIn.key", { id: booted.primary, engine: "codex", apiKey: BAD_KEY }, 30_000);
    expect(bad).toEqual({ outcome: "failed", error: "Error: the API key [redacted] was rejected" });
    expect(phases(booted)).toEqual([
      { phase: "preparing" },
      { phase: "verifying" },
      { phase: "done" },
      { phase: "preparing" },
      { phase: "failed", reason: "Error: the API key [redacted] was rejected" },
    ]);

    const cli = await run(["account", "signin", "primary", "--engine", "codex", "--api-key"], { ...booted.options, stdinText: `${GOOD_KEY}\n` });
    expect(cli).toMatchObject({ exitCode: 0, stdout: "signed in Codex on primary\n" });
    expect(JSON.stringify(cli)).not.toContain(GOOD_KEY);
    const refused = await run(["account", "signin", "primary", "--engine", "codex", `--api-key=${GOOD_KEY}`], booted.options);
    expect(refused.stderr).toContain("the API key is read from the terminal, not from an argument");
    expect(JSON.stringify(refused)).not.toContain(GOOD_KEY);

    expect(existsSync(join(booted.fakeDir, "argv"))).toBe(true);
    const argv = readFileSync(join(booted.fakeDir, "argv"), "utf8");
    expect(argv).toContain("login --with-api-key");
    const database = new DatabaseSync(join(booted.dataDir, DATABASE_FILENAME), { readOnly: true });
    const events = database.prepare("SELECT * FROM events").all();
    database.close();
    expect(events.length).toBeGreaterThan(0);
    const places = [
      JSON.stringify(booted.frames),
      argv,
      JSON.stringify(events),
      booted.logs.join(""),
      ...filesUnder(booted.dataDir).map((path) => readFileSync(path).toString("latin1")),
    ];
    for (const text of places) {
      expect(text).not.toContain(GOOD_KEY);
      expect(text).not.toContain(BAD_KEY);
    }
  });

  it("signs in from maru account signin --engine codex, and Ctrl-C cancels", async () => {
    const booted = await boot("approve");
    const prompts: string[] = [];
    const opened: string[] = [];
    const result = await run(["account", "signin", "primary", "--engine", "codex"], {
      ...booted.options,
      open: (url) => {
        opened.push(url);
        return true;
      },
      stderr: (line) => prompts.push(line),
    });
    expect(result).toMatchObject({ exitCode: 0, stdout: "signed in Codex on primary\n" });
    expect(opened).toEqual([DEVICE_URL]);
    expect(prompts.join("")).toContain(USER_CODE);

    writeFileSync(join(booted.fakeDir, "mode"), "hang");
    const controller = new AbortController();
    const cancelled = run(["account", "signin", booted.primary, "--engine", "codex"], {
      ...booted.options,
      open: () => false,
      signal: controller.signal,
      stderr: (line) => {
        if (line.includes(USER_CODE)) controller.abort();
      },
    });
    expect(await cancelled).toMatchObject({ exitCode: 130, stderr: "classify: the sign-in was cancelled\n" });
    expect(await booted.record.exits[1]).toBe(143);
  });
});
