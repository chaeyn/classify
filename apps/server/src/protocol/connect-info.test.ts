import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { featureMissingText, supports } from "@chaeyn/classify-protocol";
import { callMethod } from "../cli/client.js";
import { loadOrCreateServerIdentity } from "../connect/keys.js";
import { writeRelays } from "../connect/relays.js";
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

describe("connect.info", () => {
  it("returns the server id, the Ed25519 public key, and the relay list", async () => {
    const daemon = await serve();
    const identity = await loadOrCreateServerIdentity(daemon.dataDir);
    const info = await callMethod(daemon.socketPath, "connect.info", {});
    expect(info).toEqual({ server: identity.serverId, publicKey: identity.publicKey, relays: [] });
  });

  it("is in the feature list and an old client does not assume it", async () => {
    const daemon = await serve();
    const version = await callMethod(daemon.socketPath, "app.version", { version: "0.1.0", minServer: "0.1.0" });
    expect(version.features).toContain("connect.info");
    expect(supports(["hello", "app.version"], "connect.info")).toBe(false);
    expect(supports(["hello", "app.version", "connect.info"], "connect.info")).toBe(true);
    expect(featureMissingText({ side: "server", feature: "connect.info" })).toBe(
      "This needs a newer Classify Server. Update Classify Server.",
    );
  });

  it("reads the relay list from the data directory on every call", async () => {
    const { home, dataDir } = tempHome();
    const daemon = await startDaemon({ dataDir, home, port: 0, platform: "linux", env: {}, stderr: () => undefined });
    running.push(daemon);
    expect(await callMethod(daemon.socketPath, "connect.info", {})).toMatchObject({ relays: [] });
    await writeRelays(dataDir, ["https://relay.example.com"]);
    expect(await callMethod(daemon.socketPath, "connect.info", {})).toMatchObject({
      relays: ["https://relay.example.com"],
    });
  });

  it("is readable by a paired device over its session", async () => {
    const daemon = await serve();
    const issued = await callMethod(daemon.socketPath, "device.add", {
      name: "test-box",
      kind: "client",
      key: randomUUID(),
    });
    if (issued.kind === "ssh") throw new Error("expected a pairing code");
    const key = newKey();
    const paired = await pairOver(daemon.port, issued.code, key);
    const { device } = (await paired.json()) as { device: string };
    const client = await TestClient.connect(daemon.port);
    clients.push(client);
    expect((await client.hello(device, key, null)).ok).toBe(true);
    const info = (await client.call("connect.info", {})) as {
      readonly ok: boolean;
      readonly result?: { readonly server?: string };
    };
    expect(info.ok).toBe(true);
    expect(info.result?.server).toMatch(/^[a-z2-7]{26}$/);
    expect(info.result?.server).toBe((await loadOrCreateServerIdentity(daemon.dataDir)).serverId);
  });
});