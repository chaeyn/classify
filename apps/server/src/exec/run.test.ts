import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Tmux } from "@chaeyn/classify-runner";
import { runEnvOf } from "../daemon/run-env.js";
import { MethodError } from "../protocol/errors.js";
import { systemPath } from "../test/system-path.test-util.js";
import {
  fakeTmux,
  readsOneLine,
  type FakeTmux,
} from "./fake-tmux.test-util.js";
import { localHost, type ExecHost } from "./host.js";
import { execInteractive, execOnce, type ExecRequest } from "./run.js";

const scratch: string[] = [];

afterEach(() => {
  for (const dir of scratch.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

async function testHost(
  fake?: FakeTmux,
): Promise<{ readonly host: ExecHost; readonly work: string }> {
  const home = mkdtempSync(join(tmpdir(), "classify-exec-"));
  scratch.push(home);
  const bin = join(home, "bin");
  const work = join(home, "work");
  mkdirSync(bin);
  mkdirSync(work);
  writeFileSync(
    join(bin, "fake-gh"),
    "#!/bin/sh\necho \"args: $*\"\necho 'warned' >&2\nexit 3\n",
    { mode: 0o755 },
  );
  writeFileSync(join(bin, "fake-pwd"), "#!/bin/sh\npwd\n", { mode: 0o755 });
  const tmuxDir = join(home, "tmux");
  mkdirSync(tmuxDir);
  const env = {
    HOME: home,
    SHELL: "/bin/sh",
    PATH: [bin, systemPath()].join(delimiter),
    TMUX_TMPDIR: tmuxDir,
  };
  const host = await localHost(env);
  return {
    host: fake === undefined ? host : { ...host, tmux: fake.tmux },
    work,
  };
}

function request(
  command: readonly string[],
  options: Partial<ExecRequest> = {},
): ExecRequest {
  return {
    exec: "exec-1",
    command,
    cwd: null,
    timeoutMs: 10_000,
    ...options,
    stdinFrom: options.stdinFrom ?? null,
  };
}

async function refusal(
  promise: Promise<unknown>,
): Promise<{ readonly code: string; readonly message: string }> {
  const error: unknown = await promise.then(
    () => new Error("it succeeded"),
    (reason: unknown) => reason,
  );
  if (!(error instanceof MethodError)) throw error;
  return { code: error.code, message: error.message };
}

describe("running a command with no terminal", () => {
  it("answers the exit code, stdout, and stderr of the program, with arguments passed as given", async () => {
    const { host } = await testHost();
    expect(await execOnce(host, request(["echo", "ok"]))).toEqual({
      exitCode: 0,
      stdout: "ok\n",
      stderr: "",
    });
    expect(
      await execOnce(
        host,
        request(["fake-gh", "secret", "set", "a b; rm -rf x"]),
      ),
    ).toEqual({
      exitCode: 3,
      stdout: "args: secret set a b; rm -rf x\n",
      stderr: "warned\n",
    });
  });

  it("runs in the folder it is given, and refuses a folder that does not exist", async () => {
    const { host, work } = await testHost();
    expect(
      (await execOnce(host, request(["fake-pwd"], { cwd: work }))).stdout,
    ).toBe(`${work}\n`);
    expect(
      await refusal(
        execOnce(host, request(["fake-pwd"], { cwd: join(work, "missing") })),
      ),
    ).toEqual({
      code: "invalid_params",
      message: `no such folder on the device: ${join(work, "missing")}`,
    });
  });

  it("says when the program is not on the device", async () => {
    const { host } = await testHost();
    expect(
      await refusal(execOnce(host, request(["no-such-program-for-maru"]))),
    ).toEqual({
      code: "not_found",
      message: "command not found on the device: no-such-program-for-maru",
    });
  });

  it("stops a command that runs past its timeout and says so", async () => {
    const { host } = await testHost();
    expect(
      await refusal(
        execOnce(host, request(["sleep", "5"], { timeoutMs: 1000 })),
      ),
    ).toEqual({
      code: "unavailable",
      message: "the command timed out after 1 s and was stopped",
    });
  });
});

describe("running a command in a terminal the person types into", () => {
  it("opens a window, reports its target before the command starts, and answers the exit code and the pane's tail", async () => {
    const fake = fakeTmux(readsOneLine);
    const { host } = await testHost(fake);
    const targets: string[] = [];
    const running = execInteractive(
      host,
      request(["fake-gh", "secret", "set", "TEST_KEY"]),
      {
        onTarget: (tmux) => targets.push(tmux),
        pollMs: 5,
      },
    );
    await until(() => fake.calls.some((call) => call[0] === "respawn-pane"));
    expect(targets).toEqual(["maru-exec:@1"]);
    fake.panes.get("maru-exec:@1")?.input("abc\r");
    const result = await running;
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("read 3 characters");
    expect(result.stderr).toBe("");
    expect(fake.panes.get("maru-exec:@1")?.killed).toBe(true);
    const respawn = fake.calls.find((call) => call[0] === "respawn-pane") ?? [];
    expect(respawn.join(" ")).toContain("exec fake-gh secret set TEST_KEY");
    const order = fake.calls.map((call) => call[0]);
    expect(order.indexOf("set-option")).toBeLessThan(
      order.indexOf("respawn-pane"),
    );
  });

  it("uses the command's completion marker even when tmux reports the pane dead", async () => {
    const fake = fakeTmux((pane) => {
      pane.screen = "done\n";
      pane.dead = true;
      pane.status = 1;
      return () => undefined;
    });
    const { host } = await testHost(fake);
    const tmux: Tmux = async (args) => {
      if (args[0] === "display-message") return { ok: true, stdout: "1 1 maru-exec-exec-1:0\n" };
      return fake.tmux(args);
    };
    const result = await execInteractive({ ...host, tmux }, request(["fake-gh"]), { onTarget: () => undefined, pollMs: 5 });
    expect(result).toEqual({ exitCode: 0, stdout: "done\n", stderr: "" });
  });

  it("keeps the pane alive until the command's marker is read", async () => {
    const fake = fakeTmux(readsOneLine);
    const { host } = await testHost(fake);
    const running = execInteractive(host, request(["fake-gh", "secret", "set", "TEST_KEY"]), {
      onTarget: () => undefined,
      pollMs: 5,
    });
    await until(() => fake.calls.some((call) => call[0] === "respawn-pane"));
    const respawn = fake.calls.find((call) => call[0] === "respawn-pane") ?? [];
    expect(respawn.join(" ")).toContain("sleep 86400");
    expect(respawn.join(" ")).toContain("maru-exec-exec-1");
    expect(fake.calls).toContainEqual(["set-option", "-w", "-t", "maru-exec:@1", "allow-rename", "on"]);
    expect(fake.calls).toContainEqual(["set-option", "-w", "-t", "maru-exec:@1", "alternate-screen", "off"]);
    fake.panes.get("maru-exec:@1")?.input("abc\r");
    await running;
  });

  it("opens no window for a program that is not on the device", async () => {
    const fake = fakeTmux(readsOneLine);
    const { host } = await testHost(fake);
    expect(
      await refusal(
        execInteractive(host, request(["no-such-program-for-maru"]), {
          onTarget: () => undefined,
        }),
      ),
    ).toEqual({
      code: "not_found",
      message: "command not found on the device: no-such-program-for-maru",
    });
    expect(fake.calls).toEqual([]);
  });

  it("closes the window when the person does not answer in time", async () => {
    const fake = fakeTmux(readsOneLine);
    const { host } = await testHost(fake);
    let now = 0;
    const outcome = await refusal(
      execInteractive(host, request(["echo"], { timeoutMs: 2000 }), {
        onTarget: () => undefined,
        clock: () => now,
        wait: () => {
          now += 1000;
          return Promise.resolve();
        },
      }),
    );
    expect(outcome).toEqual({
      code: "unavailable",
      message:
        "the command timed out after 2 s and was stopped. The person did not answer in the terminal. Ask them in chat instead of opening the terminal again.",
    });
    expect(fake.panes.get("maru-exec:@1")?.killed).toBe(true);
  });
});

function tmuxAvailable(): boolean {
  try {
    execFileSync("tmux", ["-V"], { stdio: "ignore", timeout: 5_000 });
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(!tmuxAvailable())(
  "a finished command in a real tmux terminal",
  () => {
    it("leaves no dead-pane footer for the person watching the terminal", async () => {
      const { host } = await testHost();
      const sockets = mkdtempSync("/tmp/classify-exec-");
      scratch.push(sockets);
      const env = runEnvOf({ ...process.env, TMUX_TMPDIR: sockets });
      const real = await localHost({ ...env, SHELL: "/bin/sh" });
      const footers: string[] = [];
      try {
        const result = await execInteractive(
          { ...host, tmux: real.tmux },
          request(["sh", "-c", "echo done; exit 3"]),
          {
            onTarget: (target) => {
              footers.push(
                execFileSync(
                  "tmux",
                  [
                    "show-options",
                    "-wAqv",
                    "-t",
                    target,
                    "remain-on-exit-format",
                  ],
                  { env, encoding: "utf8" },
                ),
              );
            },
            pollMs: 20,
          },
        );
        expect(result.exitCode).toBe(3);
        expect(result.stdout).toContain("done");
        expect(footers).toEqual(["\n"]);
      } finally {
        try {
          execFileSync("tmux", ["kill-server"], { env, stdio: "ignore" });
        } catch {} // oxlint-disable-line no-empty
      }
    });
  },
);

async function until(check: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
