import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { EventFrame, Message, Turn } from "@chaeyn/classify-protocol";
import { callMethod } from "../cli/client.js";
import { runEnvOf } from "../daemon/run-env.js";
import { tempHome } from "../daemon/temp-home.test-util.js";
import { FAKE_ACP_AGENT } from "../engines/acp-fake.test-util.js";
import { deviceAsks } from "../join/ask.js";
import { startJoinedDaemon, type JoinedDaemon } from "../join/daemon.js";
import { roomyReading } from "../test/capacity.test-util.js";
import { systemPath } from "../test/system-path.test-util.js";
import { bootCopilotWorld, closeCopilotWorlds, until } from "./copilot-world.test-util.js";
import { bootTmuxWorld, closeTmuxWorlds, type TmuxWorld } from "./tmux-world.test-util.js";

const daemons: JoinedDaemon[] = [];

afterEach(async () => {
  for (const daemon of daemons.splice(0)) await daemon.close();
  await closeCopilotWorlds();
  await closeTmuxWorlds();
});

function quote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function storedDeltas(db: DatabaseSync): number {
  const row = db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'message.delta'").get();
  if (row === undefined || typeof row !== "object") return 0;
  return Number(row["n"] ?? 0);
}

async function page(socket: string, id: string): Promise<{ messages: readonly Message[]; turns: readonly Turn[] }> {
  const { workers } = await callMethod(socket, "worker.list", { bot: "bot-1" });
  const worker = workers.find((item) => item.id === id);
  if (worker?.transcript == null) return { messages: [], turns: [] };
  const read = await callMethod(socket, "conversation.read", { conversation: worker.transcript });
  return { messages: read.messages, turns: read.turns };
}

async function expectStreamedReply(socket: string, frames: EventFrame[], db: DatabaseSync, id: string): Promise<void> {
  const live = await until(
    async () => {
      const read = await page(socket, id);
      const assistants = read.messages.filter((message) => message.kind === "assistant");
      const partial = read.turns.find((turn) => turn.state === "running")?.partial?.text ?? "";
      const deltaCount = frames.filter((frame) => frame.event === "message.delta").length;
      return { assistants: assistants.length, partial, deltaCount };
    },
    (state) => state.deltaCount > 0 && state.assistants === 0 && state.partial.length > 0,
    "a live delta and the text so far",
  );
  const done = await until(
    async () => page(socket, id),
    (read) =>
      read.messages.some(
        (message) => message.kind === "assistant" && message.text.includes("c19") && message.text.includes("done"),
      ),
    "the stored assistant row",
  );
  const assistants = done.messages.filter((message) => message.kind === "assistant");
  expect(assistants).toHaveLength(1);
  expect(assistants[0]?.text.startsWith(live.partial)).toBe(true);
  expect(assistants[0]?.text).toContain("c0 ");
  const delta = frames.find((frame) => frame.event === "message.delta");
  expect(delta?.event).toBe("message.delta");
  if (delta?.event === "message.delta") expect(assistants[0]?.id).toBe(delta.data.message);
  expect(storedDeltas(db)).toBe(0);
}

async function pairJoined(world: TmuxWorld): Promise<{ device: string; work: string }> {
  const { home, dataDir } = tempHome();
  const work = join(home, "work");
  const bin = join(home, "bin");
  const marks = join(home, "marks");
  for (const dir of [work, bin, marks]) mkdirSync(dir, { recursive: true });
  const agent = join(home, "fake-acp-agent.mjs");
  writeFileSync(agent, FAKE_ACP_AGENT);
  writeFileSync(
    join(bin, "grok"),
    `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "1.0.0-test"
  exit 0
fi
if [ "$*" = "agent stdio" ]; then
  exec ${quote(process.execPath)} ${quote(agent)}
fi
echo "unexpected arguments: $*" >&2
exit 2
`,
  );
  chmodSync(join(bin, "grok"), 0o755);
  const runEnv = runEnvOf({
    ...process.env,
    HOME: home,
    PATH: `${bin}${delimiter}${systemPath()}`,
    ACP_FAKE_MARK: marks,
    ACP_FAKE_STREAM: "20",
  });
  const issued = await callMethod(world.daemon.socketPath, "device.add", { name: "test-box", kind: "joined", key: randomUUID() });
  if (issued.kind === "ssh") throw new Error("expected a pairing code");
  const daemon = await startJoinedDaemon({
    dataDir,
    readCapacity: roomyReading,
    home,
    port: 0,
    join: `http://127.0.0.1:${String(world.daemon.port)}`,
    code: issued.code,
    retryMs: 1_500,
    stderr: () => undefined,
    runEnv,
  });
  const device = daemon.status().join?.device;
  if (device === undefined) throw new Error("no device id");
  daemons.push(daemon);
  await until(() => deviceAsks(world.services.db).online(device), (online) => online, "the joined device to connect");
  await until(
    async () => (await callMethod(world.daemon.socketPath, "agent.list", {})).agents,
    (agents) => agents.some((agentRow) => agentRow.device === device && agentRow.name === "grok"),
    "the joined device to report grok",
  );
  await callMethod(world.daemon.socketPath, "agent.connect", { device, name: "grok", key: randomUUID() });
  return { device, work };
}

describe("a streaming ACP Worker", () => {
  it("sends deltas before the reply ends and stores one assistant row", async () => {
    const world = await bootCopilotWorld(true, "hang", "copilot", { ACP_FAKE_STREAM: "20" });
    await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-stream",
      title: "Stream",
      kind: "local-agent",
      prompt: "say hello",
      bot: "bot-1",
      engine: "copilot",
      folder: world.work,
    });
    await expectStreamedReply(world.daemon.socketPath, world.frames, world.services.db, "wrk-stream");
  }, 30_000);

  it("sends the same deltas when the agent runs on a joined device", async () => {
    const world = await bootTmuxWorld();
    const joined = await pairJoined(world);
    const frames: EventFrame[] = [];
    world.services.hub.add({
      device: "test-box",
      sentSeq: Number.MAX_SAFE_INTEGER,
      send: (frame) => frames.push(frame),
      close: () => undefined,
    });
    await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-stream",
      title: "Far stream",
      kind: "local-agent",
      prompt: "say hello",
      bot: "bot-1",
      engine: "grok",
      folder: joined.work,
      device: joined.device,
    });
    await expectStreamedReply(world.daemon.socketPath, frames, world.services.db, "wrk-stream");
  }, 60_000);
});
