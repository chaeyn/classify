import { afterEach, describe, expect, it, vi } from "vitest";
import { callMethod } from "../cli/client.js";
import { readConversationPage } from "../conversations/messages.js";
import type { RowChange } from "../engines/index.js";
import {
  cancelWorkerStream,
  closeFinishedWorkerStreamTurns,
  streamWorkerAssistant,
  streamWorkerDraft,
} from "./stream.js";
import { storeTranscriptRows } from "./transcript.js";
import {
  bootTmuxWorld,
  closeTmuxWorlds,
  restartDaemon,
  type TmuxWorld,
} from "./tmux-world.test-util.js";

let world: TmuxWorld;

afterEach(async () => {
  await closeTmuxWorlds();
});

async function startWorker(): Promise<void> {
  await callMethod(world.daemon.socketPath, "worker.start", {
    id: "wrk-1",
    title: "Fix the flaky test",
    kind: "local-agent",
    prompt: "Fix the flaky login test.",
    bot: "bot-1",
    engine: "claude",
    status: "running",
  });
}

async function transcriptId(): Promise<string> {
  const { workers } = await callMethod(world.daemon.socketPath, "worker.list", {
    bot: "bot-1",
  });
  const worker = workers.find((item) => item.id === "wrk-1");
  if (worker?.transcript == null) throw new Error("no transcript");
  return worker.transcript;
}

describe("Worker transcript turns", () => {
  it("keeps one turn while a streamed reply head grows", async () => {
    world = await bootTmuxWorld();
    await startWorker();
    const host = world.services;
    streamWorkerDraft(host, "wrk-1", "Let me", "Let me");
    streamWorkerDraft(host, "wrk-1", "Let me examine", "Let me examine");
    streamWorkerDraft(
      host,
      "wrk-1",
      "Let me examine the protocol",
      "Let me examine the protocol",
    );
    storeTranscriptRows(
      host,
      "wrk-1",
      "run-1",
      [],
      [
        {
          type: "insert",
          index: 0,
          row: { kind: "user", text: "Fix the flaky login test." },
        },
        {
          type: "insert",
          index: 1,
          row: { kind: "assistant", text: "Let me examine the protocol" },
        },
      ],
      true,
    );
    const states = host.db
      .prepare("SELECT status FROM turns")
      .all()
      .map((row) => row.status);
    expect(states).toEqual(["running"]);
    const conversation = await transcriptId();
    const page = readConversationPage(host.db, { conversation });
    expect(page.turns).toHaveLength(1);
    expect(page.turns[0]?.state).toBe("running");
    expect(
      page.messages.find((message) => message.kind === "assistant")?.turn,
    ).toBe(page.turns[0]?.id);
    cancelWorkerStream(host.db, "wrk-1", host.now().toISOString());
    expect(
      readConversationPage(host.db, { conversation }).turns[0]?.state,
    ).toBe("done");
  });

  it("keeps a running Worker's draft turn open when the watcher sweep runs", async () => {
    world = await bootTmuxWorld();
    await startWorker();
    const host = world.services;
    streamWorkerDraft(host, "wrk-1", "Let me", "Let me examine");
    expect(closeFinishedWorkerStreamTurns(host.db, host.now().toISOString())).toBe(0);
    const states = host.db
      .prepare("SELECT status FROM turns")
      .all()
      .map((row) => row.status);
    expect(states).toEqual(["running"]);
  });

  it("clears pending draft timers when the daemon stops", async () => {
    world = await bootTmuxWorld();
    await startWorker();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      streamWorkerAssistant(world.services, "wrk-1", "Half written");
      await world.daemon.close();
      expect(() => vi.runAllTimers()).not.toThrow();
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses worker-stream for transcript drafts and closes a parked draft when the next segment opens", async () => {
    world = await bootTmuxWorld();
    await startWorker();
    const host = world.services;
    streamWorkerAssistant(host, "wrk-1", "First segment");
    streamWorkerAssistant(host, "wrk-1", "Second segment");
    const rows = host.db
      .prepare("SELECT trigger, status, ended_at FROM turns ORDER BY rowid")
      .all();
    expect(rows.map((row) => row.trigger)).toEqual(["worker-stream", "worker-stream"]);
    expect(rows.map((row) => row.status)).toEqual(["done", "running"]);
    expect(rows[0]?.ended_at).not.toBeNull();
    streamWorkerAssistant(host, "wrk-1", "Second segment grows");
    const running = host.db
      .prepare("SELECT count(*) AS n FROM turns WHERE status = 'running'")
      .get();
    expect(running).toEqual({ n: 1 });
    cancelWorkerStream(host.db, "wrk-1", host.now().toISOString());
    expect(
      host.db.prepare("SELECT status FROM turns ORDER BY rowid").all().map((row) => row.status),
    ).toEqual(["done", "done"]);
  });

  it("closes a draft for an ended Worker on restart without interrupting it", async () => {
    world = await bootTmuxWorld();
    await startWorker();
    const host = world.services;
    streamWorkerAssistant(host, "wrk-1", "Half written");
    const conversation = await transcriptId();
    host.db
      .prepare(
        "UPDATE workers SET status = 'done', tmux_target = NULL, capabilities = '[\"rerun\"]' WHERE id = 'wrk-1'",
      )
      .run();
    await restartDaemon(world);
    const turns = world.services.db
      .prepare("SELECT trigger, status, ended_at FROM turns WHERE conversation_id = ?")
      .all(conversation);
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({ trigger: "worker-stream", status: "done" });
    expect(turns[0]?.ended_at).not.toBeNull();
    expect(
      world.services.db
        .prepare("SELECT count(*) AS n FROM turns WHERE status = 'interrupted'")
        .get(),
    ).toEqual({ n: 0 });
  });

  it("stores each assistant with its steps and keeps user rows on a boundary", async () => {
    world = await bootTmuxWorld();
    await startWorker();
    const host = world.services;
    streamWorkerAssistant(host, "wrk-1", "First answer");
    const changes: RowChange[] = [
      {
        type: "insert",
        index: 0,
        row: { kind: "user", text: "Fix the flaky login test." },
      },
      {
        type: "insert",
        index: 1,
        row: { kind: "assistant", text: "First answer" },
      },
      {
        type: "insert",
        index: 2,
        row: {
          kind: "step",
          callId: "c1",
          tool: "Read",
          summary: "Read login.test.ts",
          status: "done",
        },
      },
      {
        type: "insert",
        index: 3,
        row: { kind: "assistant", text: "Second answer" },
      },
      {
        type: "insert",
        index: 4,
        row: {
          kind: "step",
          callId: "c2",
          tool: "Edit",
          summary: "Edit login.test.ts",
          status: "done",
        },
      },
      {
        type: "insert",
        index: 5,
        row: { kind: "user", text: "Now run the suite." },
      },
      {
        type: "insert",
        index: 6,
        row: { kind: "assistant", text: "Third answer" },
      },
      {
        type: "insert",
        index: 7,
        row: {
          kind: "step",
          callId: "c3",
          tool: "Bash",
          summary: "npm test",
          status: "done",
        },
      },
    ];
    storeTranscriptRows(host, "wrk-1", "run-1", [], changes);
    cancelWorkerStream(host.db, "wrk-1", host.now().toISOString());
    const conversation = await transcriptId();
    const page = await callMethod(
      world.daemon.socketPath,
      "conversation.read",
      { conversation },
    );
    const message = (kind: string, value: string) =>
      page.messages.find(
        (row) => row.kind === kind && "text" in row && row.text === value,
      );
    const first = message("assistant", "First answer");
    const second = message("assistant", "Second answer");
    const third = message("assistant", "Third answer");
    const step = (summary: string) =>
      page.messages.find(
        (row) => row.kind === "step" && row.summary === summary,
      );
    expect(first?.turn).toBeTruthy();
    expect(step("Read login.test.ts")?.turn).toBe(first?.turn);
    expect(second?.turn).toBeTruthy();
    expect(second?.turn).not.toBe(first?.turn);
    expect(step("Edit login.test.ts")?.turn).toBe(second?.turn);
    expect(third?.turn).toBeTruthy();
    expect(step("npm test")?.turn).toBe(third?.turn);
    expect(message("user", "Fix the flaky login test.")?.turn).toBeNull();
    expect(message("user", "Now run the suite.")?.turn).toBeNull();
    expect(
      page.turns.map((turn) => turn.id).sort((a, b) => a.localeCompare(b)),
    ).toEqual(
      [first?.turn, second?.turn, third?.turn]
        .map(String)
        .sort((a, b) => a.localeCompare(b)),
    );
    expect(page.turns.every((turn) => turn.state === "done")).toBe(true);

    const lastPage = readConversationPage(host.db, { conversation, limit: 2 });
    expect(lastPage.messages.map((row) => row.kind)).toEqual([
      "assistant",
      "step",
    ]);
    expect(lastPage.turns.map((turn) => turn.id)).toEqual([third?.turn]);
  });
});
