import { describe, expect, it } from "vitest";
import { networkSignature, watchNetwork } from "./network.js";

describe("network interface watch", () => {
  it("sorts interface addresses into one stable signature", () => {
    const first = networkSignature({
      lo0: [{ family: "IPv4", address: "127.0.0.1", internal: true }],
      en0: [
        { family: "IPv6", address: "2001:db8::10", internal: false },
        { family: "IPv4", address: "192.0.2.10", internal: false },
      ],
    });
    const second = networkSignature({
      en0: [
        { family: "IPv4", address: "192.0.2.10", internal: false },
        { family: "IPv6", address: "2001:db8::10", internal: false },
      ],
      lo0: [{ family: "IPv4", address: "127.0.0.1", internal: true }],
    });
    expect(first).toBe(second);
    expect(first).toBe(
      ["en0|IPv4|192.0.2.10|0", "en0|IPv6|2001:db8::10|0", "lo0|IPv4|127.0.0.1|1"].join("\n"),
    );
  });

  it("calls onChange with the previous and next signatures only after a change", async () => {
    const snapshots = ["one", "one", "two", "two", "three"];
    let reads = 0;
    const changes: [string, string][] = [];
    await new Promise<void>((resolve) => {
      let stop = (): void => undefined;
      stop = watchNetwork(
        (next, previous) => {
          changes.push([previous, next]);
          stop();
          resolve();
        },
        {
          intervalMs: 5,
          read: () => snapshots[Math.min(reads++, snapshots.length - 1)] ?? "three",
        },
      );
    });
    expect(changes).toEqual([["one", "two"]]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(changes).toEqual([["one", "two"]]);
  });
});
