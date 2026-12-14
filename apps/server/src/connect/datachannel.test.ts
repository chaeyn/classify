import { afterAll, describe, expect, it } from "vitest";
import { loadNodeDataChannel, type NativeDataChannel, type NativePeerConnection } from "./datachannel.js";

const native = loadNodeDataChannel();

afterAll(() => {
  native.cleanup();
});

function peer(name: string): NativePeerConnection {
  return new native.PeerConnection(name, { iceServers: [], disableAutoNegotiation: true });
}

function connect(a: NativePeerConnection, b: NativePeerConnection): void {
  a.onLocalDescription((sdp, type) => {
    b.setRemoteDescription(sdp, type);
    if (type === "offer") b.setLocalDescription("answer");
  });
  a.onLocalCandidate((candidate, mid) => {
    b.addRemoteCandidate(candidate, mid);
  });
  b.onLocalDescription((sdp, type) => {
    a.setRemoteDescription(sdp, type);
  });
  b.onLocalCandidate((candidate, mid) => {
    a.addRemoteCandidate(candidate, mid);
  });
  a.setLocalDescription("offer");
}

function openChannel(pc: NativePeerConnection, id: number): Promise<NativeDataChannel> {
  const channel = pc.createDataChannel(`channel-${String(id)}`, {
    negotiated: true,
    id,
    unordered: id === 2,
    ...(id === 2 ? { maxRetransmits: 0 } : {}),
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`channel ${String(id)} did not open`));
    }, 10_000);
    channel.onOpen(() => {
      clearTimeout(timer);
      resolve(channel);
    });
    channel.onError((error) => {
      clearTimeout(timer);
      reject(new Error(error));
    });
  });
}

describe("node-datachannel in the server and joined daemon", () => {
  it("loads the native library and opens negotiated data channels", async () => {
    expect(native.getLibraryVersion()).toMatch(/^\d+\.\d+\.\d+/);
    const a = peer("server");
    const b = peer("joined");
    const openedA = [0, 1, 2, 3, 4].map((id) => openChannel(a, id));
    const openedB = [0, 1, 2, 3, 4].map((id) => openChannel(b, id));
    connect(a, b);
    const [channelsA, channelsB] = await Promise.all([
      Promise.all(openedA),
      Promise.all(openedB),
    ]);
    const received = new Promise<string>((resolve) => {
      channelsB[0]?.onMessage((data) => {
        resolve(Buffer.isBuffer(data) ? data.toString("utf8") : data);
      });
    });
    channelsA[0]?.sendMessageBinary(Buffer.from("server to joined"));
    await expect(received).resolves.toBe("server to joined");
    expect(channelsA.map((channel) => channel.getLabel())).toEqual([
      "channel-0",
      "channel-1",
      "channel-2",
      "channel-3",
      "channel-4",
    ]);
    for (const channel of [...channelsA, ...channelsB]) channel.close();
    a.close();
    b.close();
  });
});