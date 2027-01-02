import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { workerGrantForToken } from "../approvals/worker-tokens.js";
import { callMethod } from "../cli/client.js";
import { readWorker } from "./workers.js";
import { WORKER_PROMPT_HINT } from "./worker-hint.js";
import { bootTmuxWorld, closeTmuxWorlds, until } from "./tmux-world.test-util.js";

const CAPTURE_SCRIPT = `#!/bin/sh
prompt=""
for arg in "$@"; do prompt=$arg; done
case "$prompt" in
  *"Classify run folder: "*) ;;
  *) printf '2.1.0 (Claude Code)\\n'; exit 0 ;;
esac
printf '%s' "\${MARU_TURN_TOKEN-}" > "$HOME/seen-token"
printf '%s' "$prompt" > "$HOME/seen-prompt"
printf 'ready\\n'
while IFS= read -r line; do
  case "$line" in
    quit) exit 0 ;;
  esac
done
`;

afterEach(async () => {
  await closeTmuxWorlds();
});

describe("a Worker token on the main device", () => {
  it("puts the token and prompt hint in a Claude Code Worker, leaves the stored prompt unchanged, and revokes the token when it ends", async () => {
    const world = await bootTmuxWorld();
    const bin = (world.runEnv["PATH"] ?? "").split(delimiter)[0] ?? "";
    writeFileSync(join(bin, "claude"), CAPTURE_SCRIPT);
    chmodSync(join(bin, "claude"), 0o755);
    const started = await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-token",
      title: "Token worker",
      kind: "local-agent",
      prompt: "Say hello",
      bot: "bot-1",
      engine: "claude",
      folder: world.work,
    });
    expect(started.status).toBe("running");
    const tokenPath = join(world.home, "seen-token");
    const promptPath = join(world.home, "seen-prompt");
    await until(() => existsSync(tokenPath) && existsSync(promptPath), Boolean, "the Worker to start");
    const token = readFileSync(tokenPath, "utf8");
    expect(token).toMatch(/^classify_wrk_[A-Za-z0-9_-]{43}$/);
    expect(workerGrantForToken(world.services.db, token)).toEqual({
      workerId: "wrk-token",
      botId: "bot-1",
      conversationId: started.conversation,
    });
    const seenPrompt = readFileSync(promptPath, "utf8");
    expect(seenPrompt.startsWith("/pstack:poteto-mode\nSay hello")).toBe(true);
    expect(seenPrompt).toContain(WORKER_PROMPT_HINT);
    const worker = readWorker(world.services.db, "wrk-token");
    expect(worker?.prompt).toBe("Say hello");
    expect(JSON.stringify(worker)).not.toContain(token);
    await callMethod(world.daemon.socketPath, "worker.finish", { id: "wrk-token", key: "k-finish", status: "done" });
    expect(workerGrantForToken(world.services.db, token)).toBeNull();
    expect(world.services.db.prepare("SELECT revoked_at FROM worker_tokens WHERE worker_id = 'wrk-token'").get()?.revoked_at).toBeTypeOf("string");
  }, 60_000);
});
