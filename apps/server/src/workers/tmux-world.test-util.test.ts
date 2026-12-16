import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runEnvOf } from "../daemon/run-env.js";
import { killTestTmux, registerTestTmuxDir, tmuxServerAlive, tmuxWorkerSockets } from "./tmux-world.test-util.js";

const boxes: string[] = [];

function boxEnv(base: string): NodeJS.ProcessEnv {
  return runEnvOf({ ...process.env, TMUX_TMPDIR: base });
}

function tmux(env: NodeJS.ProcessEnv, args: readonly string[]): void {
  try {
    execFileSync("tmux", ["-u", ...args], { env, timeout: 5_000, stdio: "ignore" });
  } catch {
    return;
  }
}

function foreignServer(base: string): NodeJS.ProcessEnv {
  const env = boxEnv(base);
  tmux(env, ["-L", "maru-w-foreign", "new-session", "-d", "-s", "maru-w-foreign", "-n", "foreign", "sleep", "600"]);
  return env;
}

afterEach(() => {
  for (const base of boxes.splice(0)) {
    const env = boxEnv(base);
    tmux(env, ["kill-server"]);
    for (const socket of tmuxWorkerSockets(env)) tmux(env, ["-L", socket, "kill-server"]);
    rmSync(base, { recursive: true, force: true });
  }
});

describe("killTestTmux", () => {
  it("leaves a socket in an unregistered tmux directory alone", () => {
    const base = mkdtempSync(join(tmpdir(), "test-box-"));
    boxes.push(base);
    const env = foreignServer(base);
    expect(tmuxServerAlive(env, "maru-w-foreign")).toBe(true);

    killTestTmux(env);

    expect(tmuxServerAlive(env, "maru-w-foreign")).toBe(true);
  });

  it("kills a socket in a test world tmux directory", () => {
    const base = mkdtempSync(join(tmpdir(), "test-box-"));
    boxes.push(base);
    registerTestTmuxDir(base);
    const env = foreignServer(base);
    expect(tmuxServerAlive(env, "maru-w-foreign")).toBe(true);

    killTestTmux(env);

    expect(tmuxServerAlive(env, "maru-w-foreign")).toBe(false);
  });
});
