import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { ConnectIdentity } from "./identity.js";
import { generateNoiseKeypair } from "./noise.js";
import { acceptSessionPath, ConnectSession, PATH_RANK } from "./session.js";
import { memoryStreamPair } from "./stream.js";

const SERVER_ID = "aaaaaaaaaaaaaaaaaaaaaaaaaa";

function makeIdentity(): ConnectIdentity {
  const { privateKey } = generateKeyPairSync("ed25519");
  const jwk = createPublicKey(privateKey).export({ format: "jwk" });
  if (typeof jwk.x !== "string") throw new Error("the Ed25519 key has no public part");
  return {
    ed25519PublicKey: new Uint8Array(Buffer.from(jwk.x, "base64url")),
    ed25519PrivateKey: privateKey,
    noise: generateNoiseKeypair(),
  };
}

async function sessionPair(): Promise<{
  client: ConnectSession;
  server: ConnectSession;
  relay: ReturnType<typeof memoryStreamPair>;
}> {
  const serverIdentity = makeIdentity();
  const clientIdentity = makeIdentity();
  const relay = memoryStreamPair();
  const [server, client] = await Promise.all([
    ConnectSession.accept(relay.b, {
      identity: serverIdentity,
      serverId: SERVER_ID,
      pathRank: PATH_RANK.relay,
      pathKind: "relay",
    }),
    ConnectSession.connect(relay.a, {
      identity: clientIdentity,
      serverId: SERVER_ID,
      expectedPeerKey: serverIdentity.ed25519PublicKey,
      pathRank: PATH_RANK.relay,
      pathKind: "relay",
    }),
  ]);
  return { client, server, relay };
}

async function attachDirect(client: ConnectSession, server: ConnectSession) {
  const direct = memoryStreamPair();
  const accepted = acceptSessionPath(
    direct.b,
    new Map([[server.id ?? "", server]]),
    { rank: PATH_RANK.direct, kind: "direct" },
  );
  const id = await client.attach(direct.a, { rank: PATH_RANK.direct, kind: "direct" });
  await accepted;
  return { id, direct };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("ConnectSession paths", () => {
  it("keeps the relay path as a standby and sends on the active direct path", async () => {
    const { client, server } = await sessionPair();
    const changes: string[] = [];
    client.addPathListener((path) => {
      changes.push(path?.kind ?? "none");
    });
    const { id } = await attachDirect(client, server);
    expect(client.path?.kind).toBe("direct");
    expect(client.paths).toHaveLength(2);
    expect(changes).toContain("direct");

    const received: string[] = [];
    server.subscribe(0, (data) => {
      received.push(new TextDecoder().decode(data));
    });
    client.send(0, new TextEncoder().encode("direct"));
    await waitFor(() => received.length === 1);

    const relayId = client.pathIdFor("relay");
    expect(relayId).not.toBeNull();
    client.sendOnPath(relayId ?? -1, 0, new TextEncoder().encode("relay"));
    await waitFor(() => received.length === 2);
    expect(received).toEqual(["direct", "relay"]);

    let lost = false;
    client.onpathlost = () => {
      lost = true;
    };
    client.dropPath(id);
    await waitFor(() => client.path?.kind === "relay");
    expect(lost).toBe(false);
    expect(client.paths).toHaveLength(1);
    client.send(0, new TextEncoder().encode("after"));
    await waitFor(() => received.length === 3);
    expect(received[2]).toBe("after");
    client.close();
    server.close();
  });

  it("answers on the relay after the direct path is dropped locally", async () => {
    const { client, server } = await sessionPair();
    const { id } = await attachDirect(client, server);
    const received: string[] = [];
    client.subscribe(0, (data) => {
      received.push(new TextDecoder().decode(data));
    });
    client.dropPath(id);
    await waitFor(() => client.path?.kind === "relay" && server.path?.kind === "relay");
    server.send(0, new TextEncoder().encode("reply"));
    await waitFor(() => received.length === 1);
    expect(received).toEqual(["reply"]);
    client.close();
    server.close();
  });

  it("delivers a channel message that arrived before its subscriber", async () => {
    const { client, server } = await sessionPair();
    server.send(4, new TextEncoder().encode("early"));
    await new Promise((resolve) => setTimeout(resolve, 10));
    const received: string[] = [];
    const unsubscribe = client.subscribe(4, (data) => {
      received.push(new TextDecoder().decode(data));
    });
    expect(received).toEqual(["early"]);
    unsubscribe();
    client.close();
    server.close();
  });

  it("falls back and retries when a send on the active path fails", async () => {
    const { client, server } = await sessionPair();
    const direct = memoryStreamPair();
    const accepted = acceptSessionPath(
      direct.b,
      new Map([[server.id ?? "", server]]),
      { rank: PATH_RANK.direct, kind: "direct" },
    );
    const id = await client.attach(direct.a, { rank: PATH_RANK.direct, kind: "direct" });
    await accepted;
    await waitFor(() => client.path?.kind === "direct" && server.path?.kind === "direct");
    direct.a.send = () => {
      throw new Error("connect: the data channel is not open");
    };
    const received: string[] = [];
    server.subscribe(0, (data) => {
      received.push(new TextDecoder().decode(data));
    });
    expect(() => {
      client.send(0, new TextEncoder().encode("first"));
    }).not.toThrow();
    await waitFor(() => received.length === 1);
    expect(received).toEqual(["first"]);
    expect(client.path?.kind).toBe("relay");
    expect(client.paths.some((path) => path.id === id)).toBe(false);
    client.send(0, new TextEncoder().encode("second"));
    await waitFor(() => received.length === 2);
    expect(received).toEqual(["first", "second"]);
    client.close();
    server.close();
  });

  it("resends unacknowledged frames on the fallback path after a failed send", async () => {
    const { client, server } = await sessionPair();
    const direct = memoryStreamPair();
    const accepted = acceptSessionPath(
      direct.b,
      new Map([[server.id ?? "", server]]),
      { rank: PATH_RANK.direct, kind: "direct" },
    );
    await client.attach(direct.a, { rank: PATH_RANK.direct, kind: "direct" });
    await accepted;
    await waitFor(() => client.path?.kind === "direct" && server.path?.kind === "direct");
    const received: string[] = [];
    server.subscribe(0, (data) => {
      received.push(new TextDecoder().decode(data));
    });
    direct.a.send = () => undefined;
    client.send(0, new TextEncoder().encode("first"));
    direct.a.send = () => {
      throw new Error("connect: the data channel is not open");
    };
    client.send(0, new TextEncoder().encode("second"));
    await waitFor(() => received.length === 2);
    expect(received).toEqual(["first", "second"]);
    expect(client.path?.kind).toBe("relay");
    client.close();
    server.close();
  });

  it("resends unacknowledged frames after the active path closes", async () => {
    const { client, server } = await sessionPair();
    const direct = memoryStreamPair();
    const accepted = acceptSessionPath(
      direct.b,
      new Map([[server.id ?? "", server]]),
      { rank: PATH_RANK.direct, kind: "direct" },
    );
    await client.attach(direct.a, { rank: PATH_RANK.direct, kind: "direct" });
    await accepted;
    await waitFor(() => client.path?.kind === "direct" && server.path?.kind === "direct");
    const received: string[] = [];
    client.subscribe(0, (data) => {
      received.push(new TextDecoder().decode(data));
    });
    direct.b.send = () => undefined;
    server.send(0, new TextEncoder().encode("first"));
    direct.b.onclose?.(1006, "lost");
    server.send(0, new TextEncoder().encode("second"));
    await waitFor(() => received.length === 2);
    expect(received).toEqual(["first", "second"]);
    expect(server.path?.kind).toBe("relay");
    client.close();
    server.close();
  });

  it("drops the active path when it stops answering pings without closing", async () => {
    const { client, server } = await sessionPair();
    const { direct } = await attachDirect(client, server);
    await waitFor(() => client.path?.kind === "direct");
    direct.a.send = () => undefined;
    direct.b.send = () => undefined;
    await waitFor(() => client.path?.kind === "relay", 2000);
    expect(client.path?.kind).toBe("relay");
    client.close();
    server.close();
  });

  it("resolves a relay attach while an older reliable frame is missing from the old path", async () => {
    const { client, server } = await sessionPair();
    const { direct, id } = await attachDirect(client, server);
    await waitFor(() => client.path?.kind === "direct" && server.path?.kind === "direct");
    await new Promise((resolve) => setTimeout(resolve, 20));
    const handler = direct.a.onmessage;
    let dropped = false;
    direct.a.onmessage = (data) => {
      if (!dropped) {
        dropped = true;
        return;
      }
      handler?.(data);
    };
    server.send(0, new TextEncoder().encode("missing"));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(dropped).toBe(true);
    const relay = memoryStreamPair();
    void acceptSessionPath(relay.b, new Map([[server.id ?? "", server]]), {
      rank: PATH_RANK.relay,
      kind: "relay",
    });
    const attached = await Promise.race([
      client.attach(relay.a, { rank: PATH_RANK.relay, kind: "relay" }),
      new Promise<never>((_, reject) => {
        setTimeout(() => {
          reject(new Error("attach timed out"));
        }, 300);
      }),
    ]);
    expect(attached).toBeGreaterThan(id);
    client.close();
    server.close();
  });

  it("reports a lost path only when no standby remains", async () => {
    const { client, server } = await sessionPair();
    const { id } = await attachDirect(client, server);
    let lost = 0;
    client.onpathlost = () => {
      lost += 1;
    };
    client.dropPath(id);
    await waitFor(() => client.path?.kind === "relay");
    expect(lost).toBe(0);
    const relayId = client.pathIdFor("relay");
    client.dropPath(relayId ?? -1);
    await waitFor(() => !client.hasPath);
    expect(lost).toBe(1);
    client.close();
    server.close();
  });
});