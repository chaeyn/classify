import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "../cli/client.js";
import { PROMPT_NOT_STARTED } from "./launch.js";
import { bootTmuxWorld, closeTmuxWorlds, until, type TmuxWorld } from "./tmux-world.test-util.js";
import { readWorker } from "./workers.js";

afterEach(async () => {
  await closeTmuxWorlds();
});

const FIRST_RUN_SCRIPT = `#!/bin/sh
case " $* " in *" --version "*) echo 1.0.0; exit 0 ;; esac
printf '\\033[2J\\033[H Choose the text style that looks best with your terminal\\n ❯ ✔ Auto (match terminal)\\n     Dark mode\\n'
IFS= read -r answer
printf 'theme %s\\n' "$answer" >> answers.log
printf '\\033[2J\\033[H Quick safety check: Is this a project you created or one you trust?\\n ❯ No, exit\\n   Yes, I trust this folder\\n'
IFS= read -r answer
printf 'trust %s\\n' "$answer" >> answers.log
printf '\\033[2J\\033[H WARNING: Claude Code running in Bypass Permissions mode\\n ❯ 1. No, exit\\n   2. Yes, I accept\\n'
IFS= read -r answer
printf 'bypass %s\\n' "$answer" >> answers.log
printf '\\033[2J\\033[Hready\\n'
while IFS= read -r line; do :; done
`;

const PLUGIN_SCRIPT = `#!/bin/sh
case " $* " in *" --version "*) echo 1.0.0; exit 0 ;; esac
printf ' Turn on the plugin kit@test-plugins?\\n ❯ 1. Yes\\n   2. No\\n'
while IFS= read -r line; do :; done
`;

interface Clock {
  readonly now: () => Date;
  skip(ms: number): void;
}

function clock(): Clock {
  let offset = 0;
  return {
    now: () => new Date(Date.now() + offset),
    skip: (ms) => {
      offset += ms;
    },
  };
}

async function start(world: TmuxWorld, id: string, script: string) {
  writeFileSync(join(world.runEnv["PATH"]?.split(":")[0] ?? "", "claude"), script, { mode: 0o755 });
  return callMethod(world.daemon.socketPath, "worker.start", {
    id,
    title: "First run",
    kind: "local-agent",
    prompt: "Say hello",
    bot: "bot-1",
    engine: "claude",
    folder: world.work,
    device: world.primary,
  });
}

describe("a Claude Worker on its first-run screens", () => {
  it("answers the theme picker, the trust screen, and the Bypass Permissions warning one after another", async () => {
    const world = await bootTmuxWorld();
    const started = await start(world, "wrk-first", FIRST_RUN_SCRIPT);
    expect(started.status).toBe("running");
    const log = join(world.work, "answers.log");
    const answers = await until(
      () => existsSync(log) ? readFileSync(log, "utf8") : "",
      (text) => text.endsWith("\n") && text.includes("bypass"),
      "every first-run screen to be answered",
      40_000,
    );
    expect(answers.split("\n").map((row) => row.split(" ")[0])).toEqual(["theme", "trust", "bypass", ""]);
    expect(readWorker(world.services.db, "wrk-first")).toMatchObject({ status: "running", progress: null });
  }, 60_000);

  it("shows needs-input when the prompt has not started after a minute, and running once the transcript appears", async () => {
    const time = clock();
    const world = await bootTmuxWorld(["claude"], 100, time.now);
    const started = await start(world, "wrk-plugin", PLUGIN_SCRIPT);
    expect(started.status).toBe("running");
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(readWorker(world.services.db, "wrk-plugin")?.status).toBe("running");
    time.skip(61_000);
    const waiting = await until(
      () => readWorker(world.services.db, "wrk-plugin"),
      (worker) => worker?.status === "needs-input",
      "the Worker to need input",
    );
    expect(waiting?.progress).toBe(PROMPT_NOT_STARTED);

    const runDir = join(world.dataDir, "runs", (started.tmux ?? "").slice((started.tmux ?? "").lastIndexOf(":") + 1));
    const prompt = readFileSync(join(runDir, "prompt.txt"), "utf8");
    const project = join(world.home, ".claude", "projects", "synthetic");
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, "session.jsonl"), `${JSON.stringify({ type: "user", message: { role: "user", content: prompt } })}\n`);
    const back = await until(
      () => {
        time.skip(7_000);
        return readWorker(world.services.db, "wrk-plugin");
      },
      (worker) => worker?.status === "running",
      "the Worker to run again",
    );
    expect(back?.progress).toBeNull();
  }, 60_000);
});
