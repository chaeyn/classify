import { randomUUID } from "node:crypto";
import {
  ANTIGRAVITY_ACCOUNTS_FEATURE,
  BOT_TURN_EVAL_FEATURE,
  DSH_WORKER_FEATURE,
  EVENT_NAMES,
  FeatureMissingError,
  MEMORY_AGENT_MCP_FEATURE,
  MEMORY_CONSOLIDATION_FEATURE,
  MEMORY_DOCUMENTS_FEATURE,
  MEMORY_EXTERNAL_SYNC_FEATURE,
  MEMORY_HISTORY_FEATURE,
  MEMORY_SOURCE_KINDS_FEATURE,
  MESSAGE_COMMENTS_FEATURE,
  METHOD_NAMES,
  MODEL_APPLY_FEATURE,
  MODEL_METADATA_FEATURE,
  MODEL_ONLY_CHAIN_FEATURE,
  SEND_LATENCY_FEATURE,
  TEAM_BOT_RECORD_FEATURE,
  TERMINAL_APP_ONLY_FEATURE,
  VOICE_CALL_DUPLEX_FEATURE,
  VOICE_CALL_FEATURE,
  VOICE_CALL_TEAM_FEATURE,
  WORKER_PSTACK_FEATURE,
  featureMissingText,
  supports,
} from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "../cli/client.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { newKey, pairOver, TestClient } from "./test-client.test-util.js";

const running: RunningDaemon[] = [];
const clients: TestClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

async function serve(): Promise<RunningDaemon> {
  const { home, dataDir } = tempHome();
  const daemon = await startDaemon({ dataDir, home, port: 0, platform: "linux", env: {}, stderr: () => undefined });
  running.push(daemon);
  return daemon;
}

async function connectApp(daemon: RunningDaemon): Promise<TestClient> {
  const issued = await callMethod(daemon.socketPath, "device.add", { name: "test-box", kind: "client", key: randomUUID() });
  if (issued.kind === "ssh") throw new Error("expected a pairing code");
  const key = newKey();
  const paired = await pairOver(daemon.port, issued.code, key);
  const { device } = (await paired.json()) as { device: string };
  const client = await TestClient.connect(daemon.port);
  clients.push(client);
  expect((await client.hello(device, key, null)).ok).toBe(true);
  return client;
}

describe("feature lists", () => {
  it("answers app.version with the methods it handles and the events it may send", async () => {
    const daemon = await serve();
    const answer = await callMethod(daemon.socketPath, "app.version", { version: "0.1.0", minServer: "0.1.0" });
    expect(answer.features).toContain("hello");
    expect(answer.features).toContain("vault.call");
    expect(answer.features).toContain("features.report");
    expect(answer.features).toContain("approval.edit");
    expect(answer.features).toContain("team.plan.cancel");
    expect(answer.features).toContain(ANTIGRAVITY_ACCOUNTS_FEATURE);
    expect(answer.features).toContain(TEAM_BOT_RECORD_FEATURE);
    expect(answer.features).toContain(MEMORY_EXTERNAL_SYNC_FEATURE);
    expect(answer.features).toContain(MEMORY_CONSOLIDATION_FEATURE);
    expect(answer.features).toContain(MESSAGE_COMMENTS_FEATURE);
    expect(answer.features).toContain(MEMORY_SOURCE_KINDS_FEATURE);
    expect(answer.features).toContain(MEMORY_DOCUMENTS_FEATURE);
    expect(answer.features).toContain(MEMORY_HISTORY_FEATURE);
    expect(answer.features).toContain(MEMORY_AGENT_MCP_FEATURE);
    expect(answer.features).toContain(MODEL_METADATA_FEATURE);
    expect(answer.features).toContain(MODEL_APPLY_FEATURE);
    expect(answer.features).toContain(SEND_LATENCY_FEATURE);
    expect(answer.features).toContain(TERMINAL_APP_ONLY_FEATURE);
    expect(answer.features).toContain(VOICE_CALL_FEATURE);
    expect(answer.features).toContain(VOICE_CALL_TEAM_FEATURE);
    expect(answer.features).toContain(VOICE_CALL_DUPLEX_FEATURE);
    expect(answer.features).toContain(WORKER_PSTACK_FEATURE);
    expect(answer.features).toContain(BOT_TURN_EVAL_FEATURE);
    expect(answer.features).toEqual(expect.arrayContaining([
      "eval.botTurn.request",
      "eval.botTurn.decide",
      "eval.botTurn.run",
      "eval.botTurn.get",
    ]));
    expect(answer.features).toContain(DSH_WORKER_FEATURE);
    expect(answer.pstack).toEqual({
      engines: ["claude", "claude-code", "claude-sdk", "dsh"],
      primaryOnly: true,
      version: "0.15.51",
    });
    expect(
      answer.features?.every(
        (name) =>
          name === MODEL_ONLY_CHAIN_FEATURE ||
          name === MODEL_METADATA_FEATURE ||
          name === MODEL_APPLY_FEATURE ||
          name === SEND_LATENCY_FEATURE ||
          name === TERMINAL_APP_ONLY_FEATURE ||
          name === VOICE_CALL_FEATURE ||
          name === VOICE_CALL_TEAM_FEATURE ||
          name === VOICE_CALL_DUPLEX_FEATURE ||
          name === ANTIGRAVITY_ACCOUNTS_FEATURE ||
          name === TEAM_BOT_RECORD_FEATURE ||
          name === MEMORY_EXTERNAL_SYNC_FEATURE ||
          name === MEMORY_CONSOLIDATION_FEATURE ||
          name === MESSAGE_COMMENTS_FEATURE ||
          name === MEMORY_SOURCE_KINDS_FEATURE ||
          name === MEMORY_DOCUMENTS_FEATURE ||
          name === MEMORY_HISTORY_FEATURE ||
          name === MEMORY_AGENT_MCP_FEATURE ||
          name === WORKER_PSTACK_FEATURE ||
          name === BOT_TURN_EVAL_FEATURE ||
          name === DSH_WORKER_FEATURE ||
          (METHOD_NAMES as string[]).includes(name),
      ),
    ).toBe(true);
    expect(answer.events).toEqual(EVENT_NAMES);
  });

  it("lists model.apply and the model-apply feature for a new server and hides both on an old one", async () => {
    const daemon = await serve();
    const answer = await callMethod(daemon.socketPath, "app.version", { version: "0.1.0", minServer: "0.1.0" });
    expect(answer.features).toContain("model.apply");
    expect(answer.features).toContain(MODEL_APPLY_FEATURE);
    const oldFeatures = ["hello", "model.list", "model.refresh"];
    expect(supports(oldFeatures, "model.apply")).toBe(false);
    expect(supports(oldFeatures, MODEL_APPLY_FEATURE)).toBe(false);
    expect(featureMissingText({ side: "server", feature: "model.apply" })).toBe(
      "This needs a newer Classify Server. Update Classify Server.",
    );
    expect(new FeatureMissingError({ side: "server", feature: "model.apply" }).message).toContain(
      "This needs a newer Classify Server",
    );
  });

  it("takes a request list from a joined device or a client app's own requests", async () => {
    const daemon = await serve();
    await expect(callMethod(daemon.socketPath, "features.report", { deviceRequests: ["device.ping"] })).rejects.toThrow(
      "features.report runs for a connected device",
    );
    const app = await connectApp(daemon);
    const refused = await app.call("features.report", { deviceRequests: ["device.ping"] });
    expect(refused).toMatchObject({
      ok: false,
      error: { code: "forbidden", message: "a client device does not answer device.ping" },
    });
    expect(await app.call("features.report", { deviceRequests: ["terminal.new"] })).toMatchObject({ ok: true });
  });

  it("sends an app only the event kinds it reported", async () => {
    const daemon = await serve();
    const reporting = await connectApp(daemon);
    const silent = await connectApp(daemon);
    expect(await reporting.call("features.report", { events: ["settings"] })).toMatchObject({ ok: true });
    const seen = { reporting: reporting.events.length, silent: silent.events.length };

    await callMethod(daemon.socketPath, "bot.create", { id: "bot-new", name: "New Bot" });
    await callMethod(daemon.socketPath, "settings.update", { key: randomUUID(), effort: "high" });
    await reporting.waitFor((event) => event.event === "settings");
    await silent.waitFor((event) => event.event === "settings");

    expect(reporting.events.slice(seen.reporting).map((event) => event.event)).toEqual(["settings"]);
    expect(silent.events.slice(seen.silent).map((event) => event.event)).toContain("bot");
  });
});
