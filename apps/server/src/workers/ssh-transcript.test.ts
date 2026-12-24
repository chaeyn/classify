import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { EventFrame, Message, Worker } from "@chaeyn/classify-protocol";
import { callMethod } from "../cli/client.js";
import { parseRemoteFind } from "./ssh-transcript.js";
import { streamWorkerDraft } from "./stream.js";
import { bootTmuxWorld, closeTmuxWorlds, until, type TmuxWorld } from "./tmux-world.test-util.js";
import { closeTranscriptFollows, followWorkerTranscript, storeTranscriptRows, transcriptMarker, transcriptTurnEnded } from "./transcript.js";
import { readWorker } from "./workers.js";

const RUN = "20260101-0000-say-hello";
const TMUX = `maru-runs:${RUN}`;

afterEach(async () => {
  await closeTmuxWorlds();
});

function line(entry: unknown): string {
  return `${JSON.stringify(entry)}\n`;
}

function user(content: unknown): string {
  return line({ type: "user", message: { role: "user", content } });
}

function assistant(text: string, stop: string): string {
  return line({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }], stop_reason: stop } });
}

function fakeSsh(fake: string, remoteHome: string): string {
  return `import { spawn } from "node:child_process";
import { appendFileSync, existsSync } from "node:fs";
const fake = ${JSON.stringify(fake)};
const drop = fake + "/ssh-drop";
const command = process.argv.at(-1) ?? "";
appendFileSync(fake + "/ssh-log", command.split("\\n")[0] + "\\n");
if (existsSync(drop)) {
  process.stderr.write("Connection reset by peer\\n");
  process.exit(255);
}
const child = spawn("sh", ["-c", command], { env: { ...process.env, HOME: ${JSON.stringify(remoteHome)} }, stdio: "inherit" });
const timer = setInterval(() => {
  if (!existsSync(drop)) return;
  clearInterval(timer);
  child.kill("SIGKILL");
  process.stderr.write("Connection reset by peer\\n");
  process.exit(255);
}, 20);
child.on("exit", (code) => {
  clearInterval(timer);
  process.exit(code ?? 1);
});
`;
}

interface SshWorld {
  readonly world: TmuxWorld;
  readonly fake: string;
  readonly session: string;
  readonly host: TmuxWorld["services"] & { readonly runEnv: NodeJS.ProcessEnv };
}

async function bootSshWorld(): Promise<SshWorld> {
  const world = await bootTmuxWorld(["claude"], 60_000);
  const box = join(world.work, "..");
  const fake = join(box, "fake");
  const remoteHome = join(box, "remote-home");
  const bin = (world.runEnv["PATH"] ?? "").split(":")[0] ?? "";
  mkdirSync(fake, { recursive: true });
  writeFileSync(join(fake, "ssh.mjs"), fakeSsh(fake, remoteHome));
  writeFileSync(join(bin, "ssh"), `#!/bin/sh\nexec '${process.execPath}' '${join(fake, "ssh.mjs")}' "$@"\n`, { mode: 0o755 });
  world.services.db
    .prepare("INSERT INTO devices (id, name, kind, ssh_alias, paired_at) VALUES (?, ?, 'ssh', ?, ?)")
    .run("dev-ssh", "test-box", "test-box", "2026-01-02T03:04:05.000Z");

  const runDir = join(remoteHome, ".maru", "runs", RUN);
  mkdirSync(runDir, { recursive: true });
  writeFileSync(join(runDir, "started_at"), "2026-01-01T00:00:00Z\n");
  utimesSync(join(runDir, "started_at"), 1_000, 1_000);
  const project = join(remoteHome, ".claude", "projects", "synthetic");
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, "other.jsonl"), user("An unrelated session") + assistant("unrelated", "end_turn"));
  const old = join(project, "old.jsonl");
  writeFileSync(old, user(`older copy ${transcriptMarker(RUN)}`));
  utimesSync(old, 10, 10);
  const session = join(project, "session.jsonl");
  writeFileSync(session, user(`Say hello\nwrite to ~/.maru/runs${transcriptMarker(RUN)}`) + assistant("row 1", "tool_use"));

  await callMethod(world.daemon.socketPath, "worker.start", {
    id: "wrk-1",
    title: "Hello",
    kind: "local-agent",
    prompt: "Say hello",
    bot: "bot-1",
    engine: "claude",
    status: "queued",
  });
  world.services.db
    .prepare("UPDATE workers SET device_id = 'dev-ssh', tmux_target = ?, status = 'running', capabilities = ? WHERE id = 'wrk-1'")
    .run(TMUX, JSON.stringify(["steer", "stop", "rerun", "terminal"]));
  const runEnv = { ...world.services.runEnv, CLASSIFY_ACP_RECONNECT_MIN_MS: "50", CLASSIFY_ACP_RECONNECT_MAX_MS: "100" };
  return { world, fake, session, host: { ...world.services, runEnv } };
}

function worker(world: TmuxWorld): Worker {
  const found = readWorker(world.services.db, "wrk-1");
  if (found === null) throw new Error("no worker");
  return found;
}

function follow(ssh: SshWorld): Promise<void> {
  return followWorkerTranscript(ssh.host, worker(ssh.world), () =>
    Promise.resolve({ id: RUN, startedAt: 0, dir: `~/.maru/runs/${RUN}` }),
  );
}

async function texts(world: TmuxWorld): Promise<string[]> {
  const transcript = worker(world).transcript;
  if (transcript === null) return [];
  const read = await callMethod(world.daemon.socketPath, "conversation.read", { conversation: transcript });
  return read.messages.map((message: Message) => (message.kind === "step" ? `step:${message.tool}` : message.text));
}

function tailStarts(fake: string): string[] {
  const path = join(fake, "ssh-log");
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((entry) => entry.startsWith("exec tail -c +"));
}

describe("parseRemoteFind", () => {
  it("decodes each matched file and keeps whole lines", () => {
    const head = Buffer.from(user("hi")).toString("base64");
    expect(parseRemoteFind(`noise\nF /r/a.jsonl\n${head}\n.\nF /r/b.jsonl\n.\n`)).toEqual([
      { path: "/r/a.jsonl", head: user("hi") },
      { path: "/r/b.jsonl", head: "" },
    ]);
  });
});

describe("a Claude Code Worker on an ssh device", () => {
  it("follows the session file over ssh in order and resumes from the offset after a drop", async () => {
    const ssh = await bootSshWorld();
    const { world, fake, session } = ssh;
    try {
      await until(
        async () => {
          await follow(ssh);
          return texts(world);
        },
        (rows) => rows.length === 2,
        "the first rows over ssh",
      );
      expect(await texts(world)).toEqual([`Say hello\nwrite to ~/.maru/runs${transcriptMarker(RUN)}`, "row 1"]);
      expect(readFileSync(join(fake, "ssh-log"), "utf8")).toContain("sh -s");
      expect(tailStarts(fake)).toEqual([expect.stringContaining("exec tail -c +1 -F ")]);

      appendFileSync(session, assistant("row 2", "tool_use"));
      appendFileSync(session, assistant("row 3", "tool_use").slice(0, 20));
      await until(() => texts(world), (rows) => rows.length === 3, "a row from the live tail");
      appendFileSync(session, assistant("row 3", "tool_use").slice(20));
      await until(() => texts(world), (rows) => rows.length === 4, "a row split across two writes");

      writeFileSync(join(fake, "ssh-drop"), "");
      await new Promise((resolve) => setTimeout(resolve, 150));
      appendFileSync(session, assistant("row 4", "tool_use") + assistant("row 5", "tool_use"));
      await follow(ssh);
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(await texts(world)).toHaveLength(4);
      rmSync(join(fake, "ssh-drop"));
      appendFileSync(session, assistant("row 6", "end_turn"));
      await until(
        async () => {
          await follow(ssh);
          return texts(world);
        },
        (rows) => rows.length >= 7,
        "the rows written while ssh was down",
      );
      expect((await texts(world)).slice(1)).toEqual(["row 1", "row 2", "row 3", "row 4", "row 5", "row 6"]);
      const resumed = tailStarts(fake).at(-1) ?? "";
      const offset = Number(/tail -c \+(\d+)/.exec(resumed)?.[1]);
      const delivered = readFileSync(session, "utf8").split("\n").slice(0, 4);
      expect(offset).toBe(Buffer.byteLength(`${delivered.join("\n")}\n`) + 1);
      expect(transcriptTurnEnded(world.services.db, "wrk-1")).toBe(true);
    } finally {
      closeTranscriptFollows(world.services.db);
    }
  }, 30_000);
});

describe("a pane draft", () => {
  it("coalesces growth into few deltas and is claimed by the stored rows in order", async () => {
    const world = await bootTmuxWorld(["claude"], 60_000);
    const frames: EventFrame[] = [];
    world.services.hub.add({
      device: "test-box",
      sentSeq: Number.MAX_SAFE_INTEGER,
      send: (frame) => frames.push(frame),
      close: () => undefined,
    });
    await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-1",
      title: "Hello",
      kind: "local-agent",
      prompt: "Say hello",
      bot: "bot-1",
      engine: "claude",
      status: "queued",
    });
    const deltas = (): Extract<EventFrame, { event: "message.delta" }>[] =>
      frames.filter((frame): frame is Extract<EventFrame, { event: "message.delta" }> => frame.event === "message.delta");
    let text = "Rivers";
    for (let step = 0; step < 20; step += 1) {
      text += ` w${String(step)}`;
      streamWorkerDraft(world.services, "wrk-1", "Rivers", text);
    }
    await until(() => deltas().length, (count) => count > 0, "the first delta");
    expect(deltas()).toHaveLength(1);
    expect(deltas()[0]?.data.text).toBe(text);
    streamWorkerDraft(world.services, "wrk-1", "Rivers", `${text} more`);
    streamWorkerDraft(world.services, "wrk-1", "Rivers", "Rivers rewritten");
    await until(() => deltas().length, (count) => count > 1, "the coalesced delta");
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(deltas().map((frame) => frame.data.text)).toEqual([text, " more"]);

    streamWorkerDraft(world.services, "wrk-1", "Second", "Second block");
    await until(() => deltas().length, (count) => count > 2, "the second block");
    const first = deltas()[0]?.data.message;
    const second = deltas()[2]?.data.message;
    expect(first).not.toBe(second);

    const ids = storeTranscriptRows(world.services, "wrk-1", TMUX, [], [
      { type: "insert", index: 0, row: { kind: "assistant", text: "**Rivers** w0 … with Markdown the pane did not draw" } },
      { type: "insert", index: 1, row: { kind: "assistant", text: "Second block, finished" } },
    ]);
    expect(ids).toEqual([first, second]);
    const transcript = worker(world).transcript;
    if (transcript === null) throw new Error("no transcript");
    const read = await callMethod(world.daemon.socketPath, "conversation.read", { conversation: transcript });
    expect(read.messages.map((message: Message) => message.id)).toEqual([first, second]);
    expect(read.turns.every((turn) => turn.state !== "running")).toBe(true);
    const stored = world.services.db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'message.delta'").get();
    expect(Number(stored?.["n"])).toBe(0);
  });
});
