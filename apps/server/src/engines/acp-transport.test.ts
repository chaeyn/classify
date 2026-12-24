import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { acpRelayWindow, nextReconnectDelay, remoteAgentPathPrelude, sshAcpCommand, sshAcpStopCommand, sshReconnectTiming } from "./acp-transport.js";

const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

describe("remoteAgentPathPrelude", () => {
  it("puts nvm's node and the Grok installer directory ahead of the system PATH", () => {
    const home = mkdtempSync(join(tmpdir(), "acp-path-"));
    homes.push(home);
    const nodeBin = join(home, ".nvm/versions/node/v24.0.0/bin");
    mkdirSync(nodeBin, { recursive: true });
    mkdirSync(join(home, ".grok/bin"), { recursive: true });
    const path = execFileSync("sh", ["-c", `${remoteAgentPathPrelude()}\nprintf '%s' "$PATH"`], {
      env: { HOME: home, PATH: "/usr/bin:/bin" },
      encoding: "utf8",
    });
    const dirs = path.split(":");
    expect(dirs[0]).toBe(join(home, ".grok/bin"));
    expect(dirs.indexOf(nodeBin)).toBeGreaterThan(0);
    expect(dirs.indexOf(nodeBin)).toBeLessThan(dirs.indexOf("/usr/bin"));
  });
});

describe("ssh reconnect timing", () => {
  it("defaults to a 1s–30s back-off for 10 minutes and doubles until the cap", () => {
    expect(sshReconnectTiming({})).toEqual({ minMs: 1_000, maxMs: 30_000, limitMs: 600_000 });
    expect(sshReconnectTiming({ CLASSIFY_ACP_RECONNECT_MIN_MS: "0" }).minMs).toBe(1_000);
    expect(sshReconnectTiming({ CLASSIFY_ACP_RECONNECT_MIN_MS: "200" }).minMs).toBe(200);
    expect(nextReconnectDelay(1_000, 30_000)).toBe(2_000);
    expect(nextReconnectDelay(16_000, 30_000)).toBe(30_000);
    expect(acpRelayWindow("wrk-ssh")).toBe("acp-wrk-ssh");
  });
});

describe("sshAcpCommand", () => {
  it("starts the agent in a detached tmux window and bridges it with a fifo", () => {
    const command = sshAcpCommand({
      folder: "~/work",
      window: "acp-work",
      command: ["grok", "agent", "stdio"],
      remoteEnv: { XAI_API_KEY: "a b", "NOT-A-NAME": "no", OK: "yes" },
    });
    expect(command).toContain('cd "$HOME"/work 2>/dev/null');
    expect(command).toContain("classify-acp: no-folder");
    expect(command).toContain("classify-acp: no-tmux");
    expect(command).toContain("-lc");
    expect(command).toContain('printf "CLASSIFY_PATH:%s\\n" "$PATH"');
    expect(command).toContain("</dev/null");
    expect(command).toContain("$HOME/.grok/bin");
    expect(command).toContain("$HOME/.local/bin");
    expect(command).toContain('"$HOME"/.nvm/versions/node/*/bin');
    expect(command).toContain("export XAI_API_KEY='a b'");
    expect(command).toContain("export OK=yes");
    expect(command).not.toContain("NOT-A-NAME");
    expect(command).toContain("command -v grok >/dev/null");
    expect(command).toContain("classify-acp: not-installed");
    expect(command).toContain("mkfifo");
    expect(command).toContain("SHELL=/bin/sh");
    expect(command).toContain('printf \'%s\\n\' "$_classify_user_shell"');
    expect(command).toContain("maru-runs");
    expect(command).toContain("acp-work");
    expect(command).toContain("from-agent");
    expect(command).toContain("to-agent");
    expect(command).not.toContain("socat");
    expect(command).toContain("exec 4<&0");
    expect(command).toContain('cat > "$dir/to-agent" <&4 &');
    expect(command).toContain('exec 3<> "$HOME"/.maru/runs/acp-work/to-agent');
    expect(command).toContain('setsid grok agent stdio <&3 >> "$HOME"/.maru/runs/acp-work/from-agent 2>/dev/null &');
    expect(command).toContain('echo "classify-acp-pgid $pid"');
    expect(sshAcpCommand({ folder: "~", window: "acp-home", command: ["grok"], remoteEnv: {} })).toContain('cd "$HOME" 2>/dev/null');
  });

  it("waits until the agent is gone before it closes the tmux window", () => {
    const command = sshAcpStopCommand("acp-work", "4242");
    const killAt = command.indexOf("kill -TERM -4242");
    const waitAt = command.indexOf("while kill -0 4242");
    const windowAt = command.indexOf("kill-window -t =maru-runs:=acp-work");
    expect(killAt).toBeGreaterThanOrEqual(0);
    expect(waitAt).toBeGreaterThan(killAt);
    expect(windowAt).toBeGreaterThan(waitAt);
    expect(sshAcpStopCommand("acp-work", null)).toContain("kill -TERM 999999999");
    expect(sshAcpStopCommand("acp-work", "nope")).toContain("kill -TERM 999999999");
  });
});
