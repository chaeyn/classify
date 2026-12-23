import { afterEach, describe, expect, it } from "vitest";
import type { ResponseFrame } from "@chaeyn/classify-protocol";
import * as Y from "yjs";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { newKey, pairOver, TestClient, type TestKey } from "../protocol/test-client.test-util.js";
import { decodeBase64Url, encodeBase64Url } from "./bytes.js";

const running: RunningDaemon[] = [];
const clients: TestClient[] = [];
const quiet = (): void => undefined;

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

function openHome(): { daemon: Promise<RunningDaemon>; home: string; dataDir: string; cli: (argv: string[]) => ReturnType<typeof run> } {
  const { home, dataDir } = tempHome();
  const daemon = startDaemon({ dataDir, port: 0, home, platform: "linux", stderr: quiet });
  return { daemon, home, dataDir, cli: (argv) => run(argv, { env: { MARU_HOME: dataDir }, home }) };
}

describe("maru artifact against a daemon", () => {
  it("lists, places siblings, and writes a body that starts with a dash", async () => {
    const world = openHome();
    const daemon = await world.daemon;
    running.push(daemon);
    expect((await world.cli(["artifact", "ls"])).stdout).toBe("no artifacts\n");
    const first = await world.cli(["artifact", "new", "--title", "Plan", "--body", "start"]);
    const id = createdId(first.stdout);
    const second = await world.cli(["artifact", "new", "--title", "Next"]);
    const other = createdId(second.stdout);
    const listed = await callMethod(daemon.socketPath, "document.list", {});
    expect(listed.documents.find((document) => document.id === id)?.position).toBe("a0");
    expect(listed.documents.find((document) => document.id === other)?.position).toBe("a00");
    const lines = (await world.cli(["artifact", "ls"])).stdout;
    const plan = listed.documents.find((document) => document.id === id);
    const next = listed.documents.find((document) => document.id === other);
    expect(lines).toBe(
      `document  Next  ${other}  -  ${next?.updated ?? ""}\ndocument  Plan  ${id}  -  ${plan?.updated ?? ""}\n`,
    );
    const same = await world.cli(["artifact", "write", id, "--body", "start"]);
    expect(same.stdout).toBe(`wrote ${id}\n`);
    const after = await callMethod(daemon.socketPath, "document.list", {});
    expect(after.documents.find((document) => document.id === id)?.updateSeq).toBe(0);
    const dashed = await world.cli(["artifact", "write", id, "--body=-hidden"]);
    expect(dashed.exitCode).toBe(0);
    expect((await world.cli(["artifact", "cat", id])).stdout).toBe("-hidden");
  }, 30_000);

  it("delivers a CLI write to a client that has the document open", async () => {
    const world = openHome();
    const daemon = await world.daemon;
    running.push(daemon);
    const created = await world.cli(["artifact", "new", "--body", "start"]);
    const id = createdId(created.stdout);
    const device = await pairedDevice(daemon, world.cli);
    const client = await TestClient.connect(daemon.port);
    clients.push(client);
    const hello = await client.hello(device.id, device.key, 0);
    if (!hello.ok) throw new Error(hello.error.message);
    const opened = await client.call("document.open", { id });
    if (!opened.ok) throw new Error(opened.error.message);
    const local = new Y.Doc({ gc: true });
    const synced = await client.call("document.sync", {
      documents: [{ id, stateVector: encodeBase64Url(Y.encodeStateVector(local)) }],
    });
    Y.applyUpdate(local, decodeBase64Url(syncUpdate(synced)));
    const wrote = await world.cli(["artifact", "write", id, "--body", "alpha beta gamma"]);
    expect(wrote.exitCode).toBe(0);
    expect(wrote.stdout).toBe(`wrote ${id}\n`);
    const deadline = rejectAfter(5_000, "document.update did not arrive within 5 seconds");
    const update = await Promise.race([
      client.waitFor((event) => event.event === "document.update" && event.data.id === id),
      deadline.promise,
    ]).finally(() => {
      deadline.cancel();
    });
    if (update.event !== "document.update") throw new Error("not a document update");
    Y.applyUpdate(local, decodeBase64Url(update.data.update));
    const cat = await world.cli(["artifact", "cat", id]);
    expect(cat.exitCode).toBe(0);
    expect(local.getText("body").toJSON()).toBe(cat.stdout);
  }, 30_000);

  it("reverts a write and keeps typing from a second client", async () => {
    const world = openHome();
    const daemon = await world.daemon;
    running.push(daemon);
    const created = await world.cli(["artifact", "new", "--body", "hello world"]);
    const id = createdId(created.stdout);
    const wrote = await world.cli(["artifact", "write", id, "--body", "hi world"]);
    expect(wrote.exitCode).toBe(0);
    expect((await world.cli(["artifact", "cat", id])).stdout).toBe("hi world");
    const listed = await world.cli(["artifact", "revisions", id]);
    expect(listed.exitCode).toBe(0);
    const revision = listed.stdout.split(" ")[0];
    if (revision === undefined || !revision.startsWith("rev-")) throw new Error("write stored no revision");
    const device = await pairedDevice(daemon, world.cli);
    const client = await TestClient.connect(daemon.port);
    clients.push(client);
    const hello = await client.hello(device.id, device.key, 0);
    if (!hello.ok) throw new Error(hello.error.message);
    const local = new Y.Doc({ gc: true });
    const synced = await client.call("document.sync", {
      documents: [{ id, stateVector: encodeBase64Url(Y.encodeStateVector(local)) }],
    });
    Y.applyUpdate(local, decodeBase64Url(syncUpdate(synced)));
    const before = Y.encodeStateVector(local);
    local.getText("body").insert(local.getText("body").length, "!");
    const update = Y.encodeStateAsUpdate(local, before);
    const pushed = await client.call("document.push", { id, update: encodeBase64Url(update), key: "type-1" });
    if (!pushed.ok) throw new Error(pushed.error.message);
    expect((await world.cli(["artifact", "cat", id])).stdout).toBe("hi world!");
    const reverted = await world.cli(["artifact", "revert", id, revision]);
    expect(reverted.exitCode).toBe(0);
    expect(reverted.stdout).toBe(`reverted ${id}\n`);
    expect((await world.cli(["artifact", "cat", id])).stdout).toBe("hello world!");
  }, 30_000);
});

function createdId(stdout: string): string {
  const id = /^created (\S+)\n$/.exec(stdout)?.[1];
  if (id === undefined) throw new Error("document new did not print an id");
  return id;
}

function syncUpdate(frame: ResponseFrame): string {
  if (!frame.ok) throw new Error(frame.error.message);
  const body: unknown = frame.result;
  if (typeof body !== "object" || body === null || !("documents" in body) || !Array.isArray(body.documents)) {
    throw new Error("document sync returned nothing");
  }
  const entry: unknown = body.documents[0];
  if (typeof entry !== "object" || entry === null || !("update" in entry) || typeof entry.update !== "string") {
    throw new Error("document sync returned nothing");
  }
  return entry.update;
}

function rejectAfter(ms: number, message: string): { readonly promise: Promise<never>; readonly cancel: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const promise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(message));
    }, ms);
  });
  return {
    promise,
    cancel: () => {
      if (timer !== undefined) clearTimeout(timer);
    },
  };
}

async function pairedDevice(
  daemon: RunningDaemon,
  cli: (argv: string[]) => ReturnType<typeof run>,
): Promise<{ id: string; key: TestKey }> {
  const key = newKey();
  const printed = await cli(["device", "pair", "Test laptop"]);
  expect(printed.exitCode).toBe(0);
  const code = /^code: (\S+)$/m.exec(printed.stdout)?.[1];
  if (code === undefined) throw new Error("pairing did not print a code");
  const response = await pairOver(daemon.port, code, key);
  expect(response.status).toBe(200);
  const body = (await response.json()) as { device: string };
  return { id: body.device, key };
}
