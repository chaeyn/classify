import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { EventFrame, Message } from "@chaeyn/classify-protocol";
import { callMethod } from "../cli/client.js";
import { launchWorker } from "./launch.js";
import { bootTmuxWorld, closeTmuxWorlds, until } from "./tmux-world.test-util.js";

afterEach(async () => {
  await closeTmuxWorlds();
});

const FAKE_CLAUDE = `import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
if (process.argv.includes("--version")) {
  console.log("2.1.332 (Claude Code)");
  process.exit(0);
}
const prompt = process.argv.at(-1) ?? "";
if (!prompt.includes("Classify run folder")) process.exit(0);
const project = join(process.env.HOME ?? "", ".claude", "projects", "synthetic");
mkdirSync(project, { recursive: true });
const session = join(project, "session.jsonl");
const write = (entry) => appendFileSync(session, JSON.stringify(entry) + "\\n");
write({ type: "user", message: { role: "user", content: prompt } });
const lines = [
  "Rivers always run toward lower ground. Snow melt and",
  "springs gather into small streams that meet and grow.",
  "People settled beside them first, and the floods set",
  "the rhythm of planting and harvest.",
];
const box = "\\n────────────────────────────\\n❯ \\n────────────────────────────\\n  ⏵⏵ auto mode on · esc to interrupt";
const draw = (shown, working) => {
  const body = shown.map((line, index) => (index === 0 ? "● " : "  ") + line).join("\\n");
  const status = working ? "✻ Wrangling… (3s · ↓ 120 tokens)" : "✻ Brewed for 3s";
  process.stdout.write("\\u001b[2J\\u001b[H❯ " + prompt.split("\\n")[0] + "\\n\\n" + body + "\\n\\n" + status + box);
};
let shown = 0;
draw([], true);
const timer = setInterval(() => {
  shown += 1;
  draw(lines.slice(0, shown), true);
  if (shown < lines.length) return;
  clearInterval(timer);
  setTimeout(() => {
    write({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: lines.join(" ") }], stop_reason: "end_turn" } });
    setTimeout(() => draw(lines, false), 400);
  }, 300);
}, 400);
process.stdin.resume();
`;

describe("a streaming Claude Code Worker", () => {
  it("sends deltas from the pane while the reply is written and the stored row claims them", async () => {
    const world = await bootTmuxWorld(["claude"], 100);
    const bin = (world.runEnv["PATH"] ?? "").split(":")[0] ?? "";
    writeFileSync(join(bin, "claude"), `#!${process.execPath}\n${FAKE_CLAUDE}`, { mode: 0o755 });
    const frames: EventFrame[] = [];
    world.services.hub.add({
      device: "test-box",
      sentSeq: Number.MAX_SAFE_INTEGER,
      send: (frame) => frames.push(frame),
      close: () => undefined,
    });
    await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-1",
      title: "Rivers",
      kind: "local-agent",
      prompt: "Write about rivers",
      bot: "bot-1",
      engine: "claude",
      status: "queued",
    });
    await launchWorker(world.services, "wrk-1", { device: world.primary, folder: world.work });
    const deltas = (): Extract<EventFrame, { event: "message.delta" }>[] =>
      frames.filter((frame): frame is Extract<EventFrame, { event: "message.delta" }> => frame.event === "message.delta");
    const assistants = async (): Promise<readonly Message[]> => {
      const { workers } = await callMethod(world.daemon.socketPath, "worker.list", { bot: "bot-1" });
      const transcript = workers.find((item) => item.id === "wrk-1")?.transcript ?? null;
      if (transcript === null) return [];
      const read = await callMethod(world.daemon.socketPath, "conversation.read", { conversation: transcript });
      return read.messages.filter((message) => message.kind === "assistant");
    };

    await until(() => deltas().length, (count) => count >= 2, "deltas while the reply grows");
    expect(await assistants()).toHaveLength(0);
    const stored = await until(assistants, (rows) => rows.length === 1, "the stored reply");
    const sent = deltas()
      .map((frame) => frame.data.text)
      .join("");
    expect(sent.startsWith("Rivers always run toward lower ground.")).toBe(true);
    const reply = stored[0];
    if (reply?.kind !== "assistant") throw new Error("no assistant row");
    expect(reply.text.startsWith(sent)).toBe(true);
    expect(new Set(deltas().map((frame) => frame.data.message))).toEqual(new Set([reply.id]));
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(await assistants()).toHaveLength(1);
    expect(new Set(deltas().map((frame) => frame.data.message)).size).toBe(1);
  }, 60_000);
});
