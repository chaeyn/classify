import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { id, object, parse, PROTOCOL_VERSION, seq, type EventFrame, type ResponseFrame } from "@chaeyn/classify-protocol";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import { CLOSE_REVOKED } from "./hub.js";
import { CLOSE_REFUSED } from "./session.js";
import { newKey, pairOver, TestClient, type TestKey } from "./test-client.test-util.js";

const running: RunningDaemon[] = [];
const clients: TestClient[] = [];
const quiet = () => undefined;

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

interface Fixture {
  readonly daemon: RunningDaemon;
  readonly cli: (argv: string[]) => ReturnType<typeof run>;
  readonly dataDir: string;
}

async function serve(pingIntervalMs?: number): Promise<Fixture> {
  const { home, dataDir } = tempHome();
  const daemon = await startDaemon({
    dataDir,
    port: 0,
    home,
    platform: "linux",
    stderr: quiet,
    ...(pingIntervalMs === undefined ? {} : { pingIntervalMs }),
  });
  running.push(daemon);
  return { daemon, dataDir, cli: (argv) => run(argv, { env: { MARU_HOME: dataDir }, home }) };
}

async function pairingCode(fixture: Fixture, name = "Test laptop"): Promise<string> {
  const result = await fixture.cli(["device", "pair", name]);
  expect(result.exitCode).toBe(0);
  const code = /^code: (\S+)$/m.exec(result.stdout)?.[1];
  if (code === undefined) throw new Error(`no code in ${result.stdout}`);
  return code;
}

async function pairedDevice(fixture: Fixture): Promise<{ id: string; key: TestKey }> {
  const key = newKey();
  const response = await pairOver(fixture.daemon.port, await pairingCode(fixture), key);
  expect(response.status).toBe(200);
  const body = (await response.json()) as { device: string };
  return { id: body.device, key };
}

async function connect(fixture: Fixture): Promise<TestClient> {
  const client = await TestClient.connect(fixture.daemon.port);
  clients.push(client);
  return client;
}

function okResult(frame: ResponseFrame): Record<string, unknown> {
  if (!frame.ok) throw new Error(`refused: ${frame.error.code} ${frame.error.message}`);
  return frame.result;
}

function stored(events: readonly EventFrame[]): EventFrame[] {
  return events.filter((event) => event.event !== "challenge" && event.event !== "reset");
}

function createBot(fixture: Fixture, id: string): Promise<unknown> {
  return callMethod(fixture.daemon.socketPath, "bot.create", { id, name: `Test bot ${id}` });
}

function storedTail(fixture: Fixture): number {
  const db = openDatabase(join(fixture.dataDir, "maru.db"));
  try {
    const row = db.prepare("SELECT seq FROM events ORDER BY seq DESC LIMIT 1").get();
    if (typeof row?.seq !== "number") throw new Error("expected setup events");
    return row.seq;
  } finally {
    db.close();
  }
}

describe("pairing, hello, and resume", () => {
  it("leaves dataId out of a joined device's hello, so a joined build from before dataId can read it", async () => {
    const fixture = await serve();
    const issued = await callMethod(fixture.daemon.socketPath, "device.add", { name: "test-box", kind: "joined", key: "joined-key" });
    if (issued.kind === "ssh") throw new Error("expected a pairing code");
    const key = newKey();
    const response = await pairOver(fixture.daemon.port, issued.code, key);
    expect(response.status).toBe(200);
    const { device } = (await response.json()) as { device: string };
    const client = await connect(fixture);
    const hello = okResult(await client.hello(device, key, 0));
    expect(parse(object({ device: id, eventSeq: seq }), hello).ok).toBe(true);
  });

  it("pairs, connects, creates bots, and resumes after a cut with every event once", async () => {
    const fixture = await serve();
    const device = await pairedDevice(fixture);

    const first = await connect(fixture);
    const hello = okResult(await first.hello(device.id, device.key, 0));
    expect(hello.device).toBe(device.id);
    const startupEvents = storedTail(fixture);
    expect(hello.eventSeq).toBe(startupEvents);
    if (typeof hello.dataId !== "string") throw new Error("dataId missing");
    expect(hello.dataId).toMatch(/^[0-9a-f]{32}$/);
    expect(Object.keys(hello).sort()).toEqual(["dataId", "device", "eventSeq"]);
    await first.waitFor((event) => event.event === "device");

    okResult(await first.call("bot.create", { id: "bot-a", name: "Bot A" }));
    okResult(await first.call("bot.create", { id: "bot-b", name: "Bot B" }));

    const created = ["bot-a", "bot-b"];
    const burst: Promise<unknown>[] = [];
    for (let index = 0; index < 20; index += 1) {
      const id = `burst-${String(index)}`;
      created.push(id);
      burst.push(createBot(fixture, id));
    }
    await first.waitFor(() => stored(first.events).length >= startupEvents + 4);
    first.cut();
    await Promise.all(burst);
    for (let index = 0; index < 5; index += 1) {
      const id = `offline-${String(index)}`;
      created.push(id);
      await createBot(fixture, id);
    }

    const applied = stored(first.events);
    const lastApplied = first.lastSeq();
    expect(lastApplied).toBeGreaterThan(0);

    const second = await connect(fixture);
    const resumed = okResult(await second.hello(device.id, device.key, lastApplied));
    const eventSeq = resumed.eventSeq as number;
    expect(eventSeq).toBe(startupEvents + created.length * 2);
    await second.waitFor((event) => event.seq === eventSeq && event.event !== "challenge");
    expect(second.events.some((event) => event.event === "reset")).toBe(false);

    const all = [...applied, ...stored(second.events)];
    const seqs = all.map((event) => event.seq);
    expect(seqs).toEqual(Array.from({ length: eventSeq }, (_, index) => index + 1));
    const botIds = all.flatMap((event) =>
      event.event === "bot" && event.data.change === "upsert" ? [event.data.bot.id] : [],
    );
    expect(botIds.sort()).toEqual([...created].sort());

    const list = okResult(await second.call("bot.list", {})) as { bots: { id: string }[]; conversations: unknown[] };
    expect(list.bots).toHaveLength(created.length);
    expect(list.conversations).toHaveLength(created.length);

    await createBot(fixture, "live-bot");
    const live = await second.waitFor((event) => event.event === "bot" && event.seq > eventSeq);
    expect(live).toMatchObject({ event: "bot", seq: eventSeq + 1, data: { change: "upsert", bot: { id: "live-bot" } } });
  });

  it("refuses a second use of a pairing code and a malformed key", async () => {
    const fixture = await serve();
    const code = await pairingCode(fixture);
    expect((await pairOver(fixture.daemon.port, code, { ...newKey(), publicKey: "AAAA" })).status).toBe(400);
    expect((await pairOver(fixture.daemon.port, code, newKey())).status).toBe(200);
    const again = await pairOver(fixture.daemon.port, code, newKey());
    expect(again.status).toBe(401);
    expect(await again.json()).toMatchObject({ ok: false, error: { code: "unauthorized" } });
  });

  it("refuses a key that is already paired", async () => {
    const fixture = await serve();
    const key = newKey();
    expect((await pairOver(fixture.daemon.port, await pairingCode(fixture), key)).status).toBe(200);
    expect((await pairOver(fixture.daemon.port, await pairingCode(fixture, "Other"), key)).status).toBe(409);
  });

  it("refuses an unknown device, a wrong key, an old protocol, and calls before hello", async () => {
    const fixture = await serve();
    const device = await pairedDevice(fixture);

    const early = await connect(fixture);
    await early.challenge();
    expect(await early.call("bot.list", {})).toMatchObject({ ok: false, error: { code: "hello_required" } });

    const unknown = await connect(fixture);
    expect(await unknown.hello("no-such-device", device.key, null)).toMatchObject({
      ok: false,
      error: { code: "unauthorized" },
    });
    expect(await unknown.closed).toBe(CLOSE_REFUSED);

    const wrongKey = await connect(fixture);
    expect(await wrongKey.hello(device.id, newKey(), null)).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    expect(await wrongKey.closed).toBe(CLOSE_REFUSED);

    const old = await connect(fixture);
    const { data } = await old.challenge();
    expect(data.protocol).toBe(PROTOCOL_VERSION);
    expect(
      await old.call("hello", { protocol: PROTOCOL_VERSION + 1, device: device.id, signature: "AA", lastSeq: null }),
    ).toMatchObject({ ok: false, error: { code: "version_mismatch" } });

    expect(unknown.events.filter((event) => event.event !== "challenge")).toEqual([]);
  });

  it("disconnects a revoked device at once and refuses it afterwards", async () => {
    const fixture = await serve();
    const device = await pairedDevice(fixture);
    const watcher = await pairedDevice(fixture);

    const client = await connect(fixture);
    okResult(await client.hello(device.id, device.key, null));
    const other = await connect(fixture);
    okResult(await other.hello(watcher.id, watcher.key, null));

    const revoke = await fixture.cli(["device", "revoke", device.id]);
    expect(revoke.exitCode).toBe(0);
    expect(await client.closed).toBe(CLOSE_REVOKED);
    const event = await other.waitFor((frame) => frame.event === "device");
    expect(event).toMatchObject({ data: { id: device.id, revoked: true } });

    const ls = await fixture.cli(["device", "ls"]);
    expect(ls.stdout).toMatch(new RegExp(`${device.id}  client  Test laptop  revoked`));

    const again = await connect(fixture);
    expect(await again.hello(device.id, device.key, null)).toMatchObject({ ok: false, error: { code: "revoked" } });

    const missing = await fixture.cli(["device", "revoke", "no-such-device"]);
    expect(missing.exitCode).toBe(1);
    expect(missing.stderr).toMatch(/no device/);
  });

  it("sends reset when the client's seq is older than the log or ahead of it", async () => {
    const fixture = await serve();
    const device = await pairedDevice(fixture);
    const tail = storedTail(fixture) + 6;
    for (const id of ["one", "two", "three"]) await createBot(fixture, id);
    const db = openDatabase(join(fixture.dataDir, "maru.db"));
    db.prepare("DELETE FROM events WHERE seq <= 3").run();
    db.close();

    const fresh = await connect(fixture);
    const result = okResult(await fresh.hello(device.id, device.key, 3));
    expect(result.eventSeq).toBe(tail);
    expect(stored(await settled(fresh, tail)).map((event) => event.seq)).toEqual(
      Array.from({ length: tail - 3 }, (_, index) => index + 4),
    );

    for (const lastSeq of [1, tail + 100]) {
      const client = await connect(fixture);
      const hello = okResult(await client.hello(device.id, device.key, lastSeq));
      const reset = await client.waitFor((event) => event.event === "reset");
      expect(reset.seq).toBe(hello.eventSeq);
      await createBot(fixture, `after-${String(lastSeq)}`);
      const next = await client.waitFor((event) => event.event === "bot");
      expect(next.seq).toBeGreaterThan(reset.seq);
      expect(stored(client.events)).toHaveLength(2);
    }
  });

  it("applies a repeated bot.create once", async () => {
    const fixture = await serve();
    const first = await callMethod(fixture.daemon.socketPath, "bot.create", { id: "same", name: "Same" });
    const second = await callMethod(fixture.daemon.socketPath, "bot.create", { id: "same", name: "Other name" });
    expect(second).toEqual(first);
    const db = openDatabase(join(fixture.dataDir, "maru.db"));
    expect(db.prepare("SELECT count(*) AS n FROM events WHERE type = 'bot'").get()).toEqual({ n: 1 });
    db.close();
    const full = await callMethod(fixture.daemon.socketPath, "bot.create", { id: "full", name: "Full", permission: "full" });
    expect(full.permission).toBe("full");
  });

  it("pings an open connection", async () => {
    const fixture = await serve(20);
    const client = await connect(fixture);
    await client.challenge();
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(client.pings).toBeGreaterThan(1);
    expect(client.closeCode).toBeNull();
  });
});

async function settled(client: TestClient, eventSeq: number): Promise<EventFrame[]> {
  await client.waitFor((event) => event.event !== "challenge" && event.seq === eventSeq);
  return client.events;
}
