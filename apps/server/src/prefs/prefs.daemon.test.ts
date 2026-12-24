import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { newKey, pairOver, TestClient } from "../protocol/test-client.test-util.js";

const running: RunningDaemon[] = [];
const clients: TestClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

const group = {
  id: "research",
  name: "Research",
  coordinatorId: "main",
  memberIds: ["main", "scout"],
  sessionKey: "agent:main:group-research",
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_100_000,
};

describe("client prefs across clients", () => {
  it("shows one client's change on a second at once and keeps it across a restart", async () => {
    const { home, dataDir } = tempHome();
    const daemon = await serve(home, dataDir);
    const first = await connect(daemon);
    const second = await connect(daemon);

    const pins = second.waitFor((event) => event.event === "prefs" && event.data.change === "pins");
    expect((await first.call("prefs.pins.set", { pins: ["scout", "main"], key: "k1" })).ok).toBe(true);
    expect((await pins).data).toEqual({ change: "pins", pins: ["scout", "main"] });

    const hidden = second.waitFor((event) => event.event === "prefs" && event.data.change === "hidden");
    expect((await first.call("prefs.hidden.set", { hidden: ["ops", "beta"], key: "k1h" })).ok).toBe(true);
    expect((await hidden).data).toEqual({ change: "hidden", hidden: ["ops", "beta"] });

    const teams = second.waitFor((event) => event.event === "prefs" && event.data.change === "groups");
    expect((await first.call("prefs.teams.set", { teams: [group], key: "k2" })).ok).toBe(true);
    expect((await teams).data).toEqual({ change: "groups", groups: [group], teams: [group] });

    const look = second.waitFor((event) => event.event === "prefs" && event.data.change === "appearance");
    const set = await first.call("prefs.appearance.set", { bot: "main", key: "k3", avatarId: "star", colorSlot: 3 });
    expect(set).toMatchObject({ ok: true, result: { bot: "main", avatarId: "star", colorSlot: 3 } });
    expect((await look).data).toEqual({ change: "appearance", bot: "main", avatarId: "star", colorSlot: 3 });

    const seen = await second.call("prefs.get", {});
    expect(seen).toMatchObject({
      ok: true,
      result: {
        pins: ["scout", "main"],
        hidden: ["ops", "beta"],
        teams: [group],
        groups: [group],
        appearance: [{ bot: "main", avatarId: "star", colorSlot: 3 }],
      },
    });

    first.close();
    second.close();
    await daemon.close();
    running.splice(0);
    const again = await serve(home, dataDir);
    expect(await callMethod(again.socketPath, "prefs.get", {})).toMatchObject({
      pins: ["scout", "main"],
      hidden: ["ops", "beta"],
      teams: [group],
      groups: [group],
      appearance: [{ bot: "main", avatarId: "star", colorSlot: 3 }],
    });
  });

  it("refuses oversized and malformed input", async () => {
    const { home, dataDir } = tempHome();
    const client = await connect(await serve(home, dataDir));
    const refusals = [
      await client.call("prefs.pins.set", { pins: Array.from({ length: 201 }, (_, index) => `bot-${String(index)}`), key: "k1" }),
      await client.call("prefs.pins.set", { pins: ["main", "main"], key: "k2" }),
      await client.call("prefs.pins.set", { pins: ["has space"], key: "k3" }),
      await client.call("prefs.hidden.set", { hidden: Array.from({ length: 201 }, (_, index) => `bot-${String(index)}`), key: "k1h" }),
      await client.call("prefs.hidden.set", { hidden: ["main", "main"], key: "k2h" }),
      await client.call("prefs.hidden.set", { hidden: ["has space"], key: "k3h" }),
      await client.call("prefs.groups.set", {
        groups: [{ ...group, memberIds: ["main", "a", "b", "c", "d", "e", "f", "g", "h"] }],
        key: "k4",
      }),
      await client.call("prefs.groups.set", { groups: [{ ...group, memberIds: ["a", "b"] }], key: "k5" }),
      await client.call("prefs.appearance.set", { bot: "main", key: "k6", displayName: "x".repeat(49) }),
      await client.call("prefs.appearance.set", { bot: "main", key: "k7", colorSlot: 0 }),
      await client.call("prefs.appearance.set", { bot: "main", key: "k8", avatarId: "Not An Id" }),
    ];
    for (const refusal of refusals) expect(refusal).toMatchObject({ ok: false, error: { code: "invalid_params" } });
    expect(await client.call("prefs.get", {})).toMatchObject({ ok: true, result: { pins: [], hidden: [], teams: [], groups: [], appearance: [] } });
  });

  it("keeps pinned and hidden exclusive across connected clients", async () => {
    const { home, dataDir } = tempHome();
    const first = await connect(await serve(home, dataDir));
    expect((await first.call("prefs.pins.set", { pins: ["scout", "main"], key: "k1" })).ok).toBe(true);
    const hiddenEvent = first.waitFor((event) => event.event === "prefs" && event.data.change === "hidden");
    const pinsEvent = first.waitFor(
      (event) => event.event === "prefs" && event.data.change === "pins" && event.data.pins.join() === "scout",
    );
    expect(await first.call("prefs.hidden.set", { hidden: ["main", "ops"], key: "k2" })).toMatchObject({
      ok: true,
      result: { hidden: ["main", "ops"] },
    });
    expect((await hiddenEvent).data).toEqual({ change: "hidden", hidden: ["main", "ops"] });
    expect((await pinsEvent).data).toEqual({ change: "pins", pins: ["scout"] });

    const hiddenDrop = first.waitFor(
      (event) => event.event === "prefs" && event.data.change === "hidden" && event.data.hidden.join() === "ops",
    );
    expect(await first.call("prefs.pins.set", { pins: ["main", "scout"], key: "k3" })).toMatchObject({
      ok: true,
      result: { pins: ["main", "scout"] },
    });
    expect((await hiddenDrop).data).toEqual({ change: "hidden", hidden: ["ops"] });
    expect((await first.call("prefs.hidden.set", { hidden: ["main"], key: "k4" })).ok).toBe(true);
    expect(await first.call("prefs.get", {})).toMatchObject({
      ok: true,
      result: { pins: ["scout"], hidden: ["main"] },
    });
  });

  it("drops a deleted bot from hidden bots", async () => {
    const { home, dataDir } = tempHome();
    const client = await connect(await serve(home, dataDir));
    expect(await client.call("bot.create", { id: "bot-gone", name: "Gone" })).toMatchObject({ ok: true });
    expect((await client.call("prefs.hidden.set", { hidden: ["bot-gone", "bot-other"], key: "k1" })).ok).toBe(true);
    const dropped = client.waitFor(
      (event) =>
        event.event === "prefs" &&
        event.data.change === "hidden" &&
        event.data.hidden.join() === "bot-other",
    );
    expect(await client.call("bot.delete", { id: "bot-gone", key: "del-1" })).toMatchObject({ ok: true });
    expect((await dropped).data).toEqual({ change: "hidden", hidden: ["bot-other"] });
    expect(await client.call("prefs.get", {})).toMatchObject({ ok: true, result: { hidden: ["bot-other"] } });
  });

  it("covers every prefs method from the maru CLI", async () => {
    const { home, dataDir } = tempHome();
    const daemon = await serve(home, dataDir);
    const env = { MARU_HOME: daemon.dataDir };
    const cli = (argv: string[]) => run(["prefs", ...argv], { env, home });

    expect((await cli(["pins", "main", "scout"])).stdout).toBe("pins: main, scout\n");
    expect((await cli(["pin", "ops"])).stdout).toBe("pins: main, scout, ops\n");
    expect((await cli(["unpin", "main"])).stdout).toBe("pins: scout, ops\n");
    expect((await cli(["hidden", "set", "research", "writing"])).stdout).toBe("hidden: research, writing\n");
    expect((await cli(["hidden", "ls"])).stdout).toBe("hidden: research, writing\n");
    expect((await cli(["hidden"])).stdout).toBe("hidden: research, writing\n");
    expect((await cli(["teams", "--json", JSON.stringify([group])])).stdout).toBe("teams:\n  research  Research  main, scout\n");
    const file = join(dataDir, "teams.json");
    writeFileSync(file, "[]");
    expect((await cli(["teams", "--file", file])).stdout).toBe("teams: -\n");
    expect((await cli(["appearance", "main", "--avatar", "gem", "--color", "2", "--name", "Ada"])).stdout).toBe(
      "main  avatar gem  color 2  name Ada\n",
    );
    expect((await cli(["get"])).stdout).toBe("pins: scout, ops\nhidden: research, writing\nteams: -\nappearance:\n  main  avatar gem  color 2  name Ada\n");
    expect((await cli(["appearance", "main", "--clear"])).stdout).toBe("main  default\n");
    expect((await cli(["pins"])).stdout).toBe("pins: -\n");
    expect((await cli(["hidden", "set"])).stdout).toBe("hidden: -\n");
    expect((await cli(["get"])).stdout).toBe("pins: -\nhidden: -\nteams: -\nappearance: -\n");

    expect((await cli(["teams", "--json", "{"])).exitCode).toBe(2);
    expect((await cli(["appearance", "main"])).exitCode).toBe(2);
    expect((await cli(["appearance", "main", "--clear", "--color", "2"])).exitCode).toBe(2);
    expect((await cli(["hidden", "remove", "main"])).exitCode).toBe(2);
    expect((await cli(["pins", "main", "main"])).exitCode).toBe(1);
    expect((await cli(["hidden", "set", "main", "main"])).exitCode).toBe(1);
  });
});

async function serve(home: string, dataDir: string): Promise<RunningDaemon> {
  const daemon = await startDaemon({ dataDir, port: 0, home, platform: "linux", stderr: () => undefined });
  running.push(daemon);
  return daemon;
}

async function connect(daemon: RunningDaemon): Promise<TestClient> {
  const key = newKey();
  const paired = await callMethod(daemon.socketPath, "device.add", {
    name: `Box ${randomUUID().slice(0, 8)}`,
    kind: "client",
    key: randomUUID(),
  });
  if (paired.kind === "ssh") throw new Error("expected a pairing code");
  const response = await pairOver(daemon.port, paired.code, key);
  expect(response.status).toBe(200);
  const body = (await response.json()) as { device: string };
  const client = await TestClient.connect(daemon.port);
  clients.push(client);
  const hello = await client.hello(body.device, key, null);
  expect(hello.ok).toBe(true);
  return client;
}
