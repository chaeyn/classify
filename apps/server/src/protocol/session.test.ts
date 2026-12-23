import { sign } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { helloSignedText, PROTOCOL_VERSION, type EventFrame } from "@chaeyn/classify-protocol";
import { appendEvent, migrate, newestSeq, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { pairDevice } from "../devices/devices.js";
import type { Services } from "./dispatch.js";
import { REPLAY_LIMIT } from "./events.js";
import { Hub } from "./hub.js";
import { SLOW_SOCKET_BYTES, Session } from "./session.js";
import { newKey } from "./test-client.test-util.js";

const NOW = "2026-01-02T03:04:05.000Z";

afterEach(() => {
  vi.useRealTimers();
  removeTempDirs();
});

interface Wire {
  readonly frames: unknown[];
  buffered: number;
}

function fixture() {
  const db = openDatabase(tempDatabaseFile());
  migrate(db);
  const key = newKey();
  const device = pairDevice(db, { name: "test-box", kind: "client", key: "test", code: "test", expiresAt: 0 }, key.publicKey, NOW);
  const hub = new Hub(db);
  const services = { db, hub, now: () => new Date(NOW) } as unknown as Services;
  const wire: Wire = { frames: [], buffered: 0 };
  const session = new Session(services, {
    send: (text) => {
      wire.frames.push(JSON.parse(text));
    },
    close: () => undefined,
    buffered: () => wire.buffered,
  });
  const hello = (lastSeq: number | null): void => {
    const challenge = wire.frames[0] as { data: { nonce: string } };
    const signature = sign(null, Buffer.from(helloSignedText(challenge.data.nonce), "utf8"), key.privateKey).toString("base64url");
    session.receive({ id: 1, method: "hello", params: { protocol: PROTOCOL_VERSION, device, signature, lastSeq } });
  };
  const events = (): EventFrame[] =>
    wire.frames.filter((frame): frame is EventFrame => typeof frame === "object" && frame !== null && "event" in frame && frame.event !== "challenge");
  const store = (count: number): void => {
    for (let index = 0; index < count; index += 1) appendEvent(db, { type: "settings", ref: "permission", createdAt: NOW });
  };
  return { db, hub, wire, hello, events, store, session };
}

describe("resume", () => {
  it("replays a gap up to the replay limit", async () => {
    const { db, hello, events, store } = fixture();
    try {
      const lastSeq = newestSeq(db);
      store(REPLAY_LIMIT);
      hello(lastSeq);
      await vi.waitFor(() => {
        expect(events()).toHaveLength(REPLAY_LIMIT);
      });
      expect(events().some((frame) => frame.event === "reset")).toBe(false);
    } finally {
      db.close();
    }
  });

  it("sends one reset instead of a replay past the limit", async () => {
    const { db, hello, events, store } = fixture();
    try {
      const lastSeq = newestSeq(db);
      store(REPLAY_LIMIT + 1);
      hello(lastSeq);
      await vi.waitFor(() => {
        expect(events()).toEqual([{ event: "reset", seq: newestSeq(db), data: {} }]);
      });
    } finally {
      db.close();
    }
  });
});

describe("a slow socket", () => {
  it("gets no frames while its buffer is over the limit, then a reset once it drains", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { db, hub, wire, hello, events, store, session } = fixture();
    try {
      hello(newestSeq(db));
      await vi.waitFor(() => {
        expect(wire.frames.some((frame) => typeof frame === "object" && frame !== null && "ok" in frame)).toBe(true);
      });
      store(1);
      hub.flush();
      expect(events()).toHaveLength(1);

      wire.buffered = SLOW_SOCKET_BYTES + 1;
      store(3);
      hub.flush();
      vi.advanceTimersByTime(10_000);
      expect(events()).toHaveLength(1);

      wire.buffered = 0;
      vi.advanceTimersByTime(10_000);
      expect(events().slice(1)).toEqual([{ event: "reset", seq: newestSeq(db), data: {} }]);

      store(1);
      hub.flush();
      expect(events().slice(2).map((frame) => frame.seq)).toEqual([newestSeq(db)]);
      session.closed();
    } finally {
      db.close();
    }
  });
});
