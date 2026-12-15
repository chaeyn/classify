import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { beginTurnToken, endTurnToken, TURN_TOKEN_ENV } from "../approvals/token.js";
import { callMethod } from "../cli/client.js";
import { openDatabase } from "../db/database.js";
import { dataPaths } from "../daemon/paths.js";
import { readWorkerEvents } from "../join/worker-events.js";
import { readWorker } from "../workers/workers.js";
import { tmuxWindows, until } from "../workers/tmux-world.test-util.js";
import type { Phase5World } from "./phase5-world.test-util.js";
import { bootPhase5World, closePhase5Worlds, WORK_FOLDER } from "./phase5-world.test-util.js";

const turns: string[] = [];

afterEach(async () => {
  for (const turnId of turns.splice(0)) endTurnToken(turnId);
  await closePhase5Worlds();
});

const startParams = (id: string, device?: string) => ({
  id,
  title: "Far",
  kind: "local-agent" as const,
  prompt: "Say hello",
  bot: "bot-1",
  engine: "claude",
  folder: WORK_FOLDER,
  ...(device === undefined ? {} : { device }),
});

function quitWindow(env: NodeJS.ProcessEnv, tmux: string): void {
  const [session = "", window = ""] = tmux.split(":");
  const socket = session.startsWith("maru-w-") ? ["-L", session] : [];
  execFileSync("tmux", ["-u", ...socket, "send-keys", "-t", `=${session}:=${window}`, "quit", "Enter"], { env, timeout: 5_000, stdio: "ignore" });
}

function outboxSize(dataDir: string): number {
  const db = openDatabase(dataPaths(dataDir).databasePath);
  try {
    return readWorkerEvents(db, null, 50).length;
  } finally {
    db.close();
  }
}

function botEnv(world: Phase5World, botId: string, conversationId: string): NodeJS.ProcessEnv {
  const turnId = randomUUID();
  turns.push(turnId);
  const token = beginTurnToken({ turnId, botId, conversationId });
  return { MARU_HOME: world.tmux.dataDir, [TURN_TOKEN_ENV]: token };
}

async function conversationOf(world: Phase5World, botId: string): Promise<string> {
  const listed = await callMethod(world.socketPath, "bot.list", {});
  const conversation = listed.conversations.find((item) => item.bot === botId)?.id;
  if (conversation === undefined) throw new Error(`missing conversation for ${botId}`);
  return conversation;
}

function approvalRows(world: Phase5World, tool: string): readonly Record<string, unknown>[] {
  return world.tmux.services.db.prepare("SELECT id, status FROM approvals WHERE tool = ? ORDER BY rowid").all(tool);
}

async function deviceIds(world: Phase5World): Promise<readonly string[]> {
  const { devices } = await callMethod(world.socketPath, "device.list", {});
  return devices.map((device) => device.id).sort();
}

async function agentOn(world: Phase5World, device: string) {
  const { agents } = await callMethod(world.socketPath, "agent.list", {});
  return agents.find((agent) => agent.device === device && agent.name === "claude");
}

describe("phase 5 exit: three daemons and a dummy CLI", () => {
  it("places a job on the joined device with the most free memory and says so", async () => {
    const world = await bootPhase5World();
    expect(world.alpha.device).not.toBe(world.beta.device);
    expect(world.alpha.device).not.toBe(world.primary);

    const started = await callMethod(world.socketPath, "worker.start", startParams("wrk-auto"));
    expect(started).toMatchObject({ status: "running", device: world.alpha.device, placement: "most free memory" });
    const tmux = started.tmux ?? "";
    expect(tmux).not.toBe("");

    await until(() => tmuxWindows(world.alpha.runEnv), (list) => list.includes(tmux), "the window on alpha");
    expect(tmuxWindows(world.tmux.runEnv)).not.toContain(tmux);
    expect(tmuxWindows(world.beta.runEnv)).not.toContain(tmux);

    expect(readWorker(world.tmux.services.db, "wrk-auto")).toMatchObject({
      status: "running",
      device: world.alpha.device,
      tmux,
    });
  }, 60_000);

  it("refuses a job pinned to an offline device with the reason and the choices", async () => {
    const world = await bootPhase5World();
    await world.stopJoined("beta");

    const listed = await until(
      async () => (await callMethod(world.socketPath, "device.list", {})).devices,
      (devices) => devices.find((device) => device.id === world.beta.device)?.state === "offline",
      "the primary to list beta as offline",
    );
    expect(listed.find((device) => device.id === world.alpha.device)?.state).toBe("online");

    const reason = `pinned for this job, but the device ${world.beta.label} is offline`;
    await expect(callMethod(world.socketPath, "worker.start", startParams("wrk-pinned", world.beta.device))).rejects.toMatchObject({
      code: "conflict",
      message: `${reason}. the device ${world.beta.label} is offline; choose another device`,
    });

    expect(tmuxWindows(world.alpha.runEnv)).toEqual([]);
    expect(tmuxWindows(world.beta.runEnv)).toEqual([]);
    expect(tmuxWindows(world.tmux.runEnv)).toEqual([]);
    expect(readWorker(world.tmux.services.db, "wrk-pinned")).toBeNull();
  }, 60_000);

  it("catches up after a network cut and reconnect", async () => {
    const world = await bootPhase5World();
    const started = await callMethod(world.socketPath, "worker.start", startParams("wrk-cut"));
    expect(started).toMatchObject({ status: "running", device: world.alpha.device });
    const tmux = started.tmux ?? "";
    await until(() => tmuxWindows(world.alpha.runEnv), (list) => list.includes(tmux), "the window on alpha");

    await world.stopJoined("alpha");
    expect(readWorker(world.tmux.services.db, "wrk-cut")?.status).toBe("running");

    quitWindow(world.alpha.runEnv, tmux);
    await until(() => tmuxWindows(world.alpha.runEnv), (list) => !list.includes(tmux), "the run window to close");
    expect(readWorker(world.tmux.services.db, "wrk-cut")?.status).toBe("running");

    await world.startJoined("alpha");
    const settled = await until(
      () => readWorker(world.tmux.services.db, "wrk-cut"),
      (worker) => worker?.status === "done",
      "the primary to catch up after the reconnect",
    );
    expect(settled).toMatchObject({ status: "done", tmux, capabilities: ["rerun"] });
    await until(() => outboxSize(world.alpha.dataDir), (count) => count === 0, "the device outbox to empty");

    const { devices } = await callMethod(world.socketPath, "device.list", {});
    expect(devices.find((device) => device.id === world.beta.device)?.state).toBe("online");
  }, 90_000);

  it("lets the orchestrator change a device and an agent with no approval, and refuses every other bot", async () => {
    const world = await bootPhase5World();
    await callMethod(world.socketPath, "bot.create", { id: "bot-orch", name: "Orch" });
    await callMethod(world.socketPath, "bot.create", { id: "bot-other", name: "Other" });
    world.tmux.services.db.prepare("UPDATE bots SET orchestrator = 1 WHERE id = ?").run("bot-orch");
    const orchestrator = botEnv(world, "bot-orch", await conversationOf(world, "bot-orch"));
    const other = botEnv(world, "bot-other", await conversationOf(world, "bot-other"));
    const devicesBefore = await deviceIds(world);

    const added = await callMethod(
      world.socketPath,
      "device.add",
      { kind: "joined", name: "Gamma", key: randomUUID() },
      undefined,
      orchestrator,
    );
    if (added.kind === "ssh") throw new Error("expected a pairing code");
    expect(added.code).not.toBe("");
    expect(await deviceIds(world)).toEqual(devicesBefore);
    expect(approvalRows(world, "device.add")).toEqual([]);

    await callMethod(world.socketPath, "agent.disconnect", { device: world.alpha.device, name: "claude", key: randomUUID() });
    expect((await agentOn(world, world.alpha.device))?.connected).toBe(false);

    const refused = await callMethod(
      world.socketPath,
      "agent.connect",
      { device: world.alpha.device, name: "claude", key: randomUUID() },
      undefined,
      other,
    ).then(
      () => null,
      (error: unknown) => error,
    );
    expect(refused).toMatchObject({ code: "forbidden" });
    expect(approvalRows(world, "agent.connect")).toEqual([]);
    expect((await agentOn(world, world.alpha.device))?.connected).toBe(false);

    const connected = await callMethod(
      world.socketPath,
      "agent.connect",
      { device: world.alpha.device, name: "claude", key: randomUUID() },
      undefined,
      orchestrator,
    );
    expect(connected.connected).toBe(true);
    expect((await agentOn(world, world.alpha.device))?.connected).toBe(true);
    expect(approvalRows(world, "agent.connect")).toEqual([]);
  }, 60_000);
});
