import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { ConnectIdentity } from "./identity.js";
import { generateNoiseKeypair } from "./noise.js";
import { attachPath } from "./race.js";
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

async function sessionPair(): Promise<{ client: ConnectSession; server: ConnectSession }> {
  const serverIdentity = makeIdentity();
  const clientIdentity = makeIdentity();
  const streams = memoryStreamPair();
  const [server, client] = await Promise.all([
    ConnectSession.accept(streams.b, {
      identity: serverIdentity,
      serverId: SERVER_ID,
      pathRank: PATH_RANK.relay,
      pathKind: "relay",
    }),
    ConnectSession.connect(streams.a, {
      identity: clientIdentity,
      serverId: SERVER_ID,
      expectedPeerKey: serverIdentity.ed25519PublicKey,
      pathRank: PATH_RANK.relay,
      pathKind: "relay",
    }),
  ]);
  return { client, server };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("attachPath", () => {
  it("moves the session to the direct path after one ping and keeps the relay path", async () => {
    const { client, server } = await sessionPair();
    const direct = memoryStreamPair();
    const accepted = acceptSessionPath(
      direct.b,
      new Map([[server.id ?? "", server]]),
      { rank: PATH_RANK.direct, kind: "direct" },
    );
    const id = await attachPath(client, direct.a, {
      rank: PATH_RANK.direct,
      kind: "direct",
      pingTimeoutMs: 500,
    });
    expect(id).not.toBeNull();
    expect(await accepted).toBe(server);
    await waitFor(() => client.path?.kind === "direct" && server.path?.kind === "direct");
    expect(client.paths.map((path) => path.kind).sort()).toEqual(["direct", "relay"]);
    expect(client.path?.rtt).not.toBeNull();

    const received: string[] = [];
    server.subscribe(0, (data) => {
      received.push(new TextDecoder().decode(data));
    });
    client.send(0, new TextEncoder().encode("on direct"));
    await waitFor(() => received.length === 1);
    expect(received).toEqual(["on direct"]);

    client.dropPath(id ?? -1);
    await waitFor(() => client.path?.kind === "relay" && server.path?.kind === "relay");
    client.send(0, new TextEncoder().encode("back on relay"));
    await waitFor(() => received.length === 2);
    expect(received).toEqual(["on direct", "back on relay"]);
    client.close();
    server.close();
  });

  it("drops the direct path when the ping does not answer", async () => {
    const { client, server } = await sessionPair();
    const direct = memoryStreamPair();
    const accepted = acceptSessionPath(
      direct.b,
      new Map([[server.id ?? "", server]]),
      { rank: PATH_RANK.direct, kind: "direct" },
    );
    const ping = client.ping.bind(client);
    client.ping = () => undefined;
    const id = await attachPath(client, direct.a, {
      rank: PATH_RANK.direct,
      kind: "direct",
      pingTimeoutMs: 50,
    });
    client.ping = ping;
    expect(id).toBeNull();
    expect(await accepted).toBe(server);
    await waitFor(() => client.path?.kind === "relay");
    expect(client.paths.map((path) => path.kind)).toEqual(["relay"]);
    client.close();
    server.close();
  });
});