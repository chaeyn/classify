import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { REMOTE_PATH, sshCarryTarget, type SshResult, type SshRun } from "./ssh-carry.js";

afterEach(() => {
  removeTempHomes();
});

interface Call {
  readonly args: readonly string[];
  readonly stdin: string;
}

function recorder(answers: SshResult[]): { run: SshRun; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    run: (args, stdin) => {
      calls.push({ args, stdin });
      return Promise.resolve(
        answers.shift() ?? { status: 0, stdout: "{}", stderr: "" },
      );
    },
  };
}

describe("carrying over ssh", () => {
  it("passes the token on standard input and pulls through a loopback reverse forward", async () => {
    const { run, calls } = recorder([]);
    const target = sshCarryTarget({
      host: "test-box",
      serverDir: "/unused",
      run,
    });
    await target.receive({
      move: "move-1",
      port: 8787,
      path: "/move/move-1/bundle",
      token: "test-token",
    });
    const [call] = calls;
    expect(call?.stdin).toBe("test-token\n");
    expect(call?.args.join(" ")).not.toContain("test-token");
    expect(call?.args).toContain("BatchMode=yes");
    expect(call?.args).toContain("ExitOnForwardFailure=yes");
    const forward = call?.args[call.args.indexOf("-R") + 1] ?? "";
    const far = /^127\.0\.0\.1:(\d+):127\.0\.0\.1:8787$/.exec(forward)?.[1];
    expect(far).toBeDefined();
    expect(call?.args.at(-2)).toBe("test-box");
    expect(call?.args.at(-1)).toBe(
      `${REMOTE_PATH} maru primary receive --move move-1 --from http://127.0.0.1:${far ?? ""}/move/move-1/bundle`,
    );
  });

  it("tries each ssh device from the target without a prompt and returns ssh's last line", async () => {
    const { home } = tempHome();
    const bin = join(home, "bin");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "ssh"),
      `#!/bin/sh\nprintf '%s\\n' "$@" > "${home}/args"\n[ "$8" = gpu ] && exit 0\necho "debug1: trying" >&2\necho "$8: Permission denied (publickey)." >&2\nexit 255\n`,
      { mode: 0o755 },
    );
    const run: SshRun = (args) => {
      const result = spawnSync("sh", ["-c", args.at(-1) ?? ""], {
        encoding: "utf8",
        env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` },
      });
      return Promise.resolve({
        status: result.status,
        stdout: result.stdout,
        stderr: result.stderr,
      });
    };
    const target = sshCarryTarget({ host: "test-box", serverDir: "/unused", run });

    expect(await target.trySsh("gpu")).toBeNull();
    expect(readFileSync(join(home, "args"), "utf8").split("\n")).toEqual([
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=8",
      "-o",
      "StrictHostKeyChecking=yes",
      "--",
      "gpu",
      "true",
      "",
    ]);
    expect(await target.trySsh("it's far")).toBe(
      "it's far: Permission denied (publickey).",
    );
  });

  it("sends the installer copy, pinned to this release, when the target has no maru", async () => {
    const { home } = tempHome();
    const serverDir = join(home, "maru-server");
    mkdirSync(serverDir);
    writeFileSync(join(serverDir, "install.sh"), "# Maru one-line installer\n");
    writeFileSync(join(serverDir, "version"), "release v1.2.3\n");
    const { run, calls } = recorder([
      { status: 127, stdout: "", stderr: "sh: maru: not found\n" },
      { status: 0, stdout: "", stderr: "" },
      { status: 0, stdout: '{"holds":"nothing"}', stderr: "" },
    ]);
    const target = sshCarryTarget({ host: "test-box", serverDir, run });
    expect(await target.probe()).toEqual({ holds: "nothing" });
    expect(calls[1]?.args.at(-1)).toBe(`${REMOTE_PATH}; MARU_VERSION=v1.2.3 sh -s -- --server`);
    expect(calls[1]?.stdin).toBe("# Maru one-line installer\n");
    expect(calls[2]?.args.at(-1)).toBe(
      `${REMOTE_PATH} maru primary prepare --check`,
    );
  });

  it("sends the installer inside the tree when the Mac app installed this server", async () => {
    const { home } = tempHome();
    const serverDir = join(home, "maru-server");
    mkdirSync(join(serverDir, "app", "scripts"), { recursive: true });
    writeFileSync(
      join(serverDir, "app", "scripts", "install.sh"),
      "# Maru one-line installer (tree)\n",
    );
    writeFileSync(join(serverDir, "installed-by"), "app\n");
    writeFileSync(join(serverDir, "version"), "release v1.2.3\n");
    const { run, calls } = recorder([
      { status: 127, stdout: "", stderr: "sh: maru: not found\n" },
      { status: 0, stdout: "", stderr: "" },
      { status: 0, stdout: '{"holds":"nothing"}', stderr: "" },
    ]);
    const target = sshCarryTarget({ host: "test-box", serverDir, run });
    expect(await target.probe()).toEqual({ holds: "nothing" });
    expect(calls[1]?.stdin).toBe("# Maru one-line installer (tree)\n");
  });

  it("names the last line ssh printed when a step fails", async () => {
    const { run } = recorder([
      {
        status: 1,
        stdout: "",
        stderr: "maru: this computer already holds a main device\n",
      },
    ]);
    const target = sshCarryTarget({
      host: "test-box",
      serverDir: "/unused",
      run,
    });
    await expect(target.prepare("move-1")).rejects.toThrow(
      "ssh to test-box: this computer already holds a main device",
    );
  });

  it("strips the classify prefix from a failed remote command", async () => {
    const { run } = recorder([
      {
        status: 1,
        stdout: "",
        stderr: "classify: this computer already holds a main device\n",
      },
    ]);
    const target = sshCarryTarget({
      host: "test-box",
      serverDir: "/unused",
      run,
    });
    await expect(target.prepare("move-1")).rejects.toThrow(
      "ssh to test-box: this computer already holds a main device",
    );
  });

  it("refuses to install when this computer kept no installer copy", async () => {
    const { home } = tempHome();
    const { run } = recorder([{ status: 127, stdout: "", stderr: "" }]);
    const target = sshCarryTarget({ host: "test-box", serverDir: home, run });
    await expect(target.probe()).rejects.toThrow("no installer copy");
  });

  it("looks for Node in the newest nvm version, which a non-interactive shell does not put on PATH", () => {
    expect(REMOTE_PATH).toContain('"$HOME"/.nvm/versions/node/*/bin');
    expect(REMOTE_PATH).toContain("sort -V | tail -n 1");
    expect(REMOTE_PATH).toContain('"$HOME/.local/bin:${n:+$n:}$PATH"');
  });

  it("says node -v must work over non-interactive ssh when the installer cannot find Node", async () => {
    const { home } = tempHome();
    const serverDir = join(home, "maru-server");
    mkdirSync(serverDir);
    writeFileSync(join(serverDir, "install.sh"), "# Maru one-line installer\n");
    const { run } = recorder([
      { status: 127, stdout: "", stderr: "env: node: No such file or directory\n" },
      { status: 1, stdout: "", stderr: "maru install: node is required\n" },
    ]);
    const target = sshCarryTarget({ host: "test-box", serverDir, run });
    await expect(target.probe()).rejects.toThrow(
      /node is required\. Classify needs Node 24 or newer, and `node -v` must work over non-interactive ssh/,
    );
  });
});
