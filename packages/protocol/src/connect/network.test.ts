import { describe, expect, it, vi } from "vitest";
import { networkSignature, watchNetwork } from "./network.js";

describe("network interface watch", () => {
  it("sorts routable interface addresses into one stable signature and skips internal and link-local ones", () => {
    const first = networkSignature({
      lo0: [{ family: "IPv4", address: "127.0.0.1", internal: true }],
      en0: [
        { family: "IPv6", address: "2001:db8::10", internal: false },
        { family: "IPv4", address: "192.0.2.10", internal: false },
        { family: "IPv6", address: "fe80::1%en0", internal: false },
        { family: "IPv4", address: "169.254.1.2", internal: false },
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
    expect(first).toBe(["en0|IPv4|192.0.2.10|0", "en0|IPv6|2001:db8::10|0"].join("\n"));
  });

  it("ignores adding or removing only link-local addresses", () => {
    const base = {
      en0: [{ family: "IPv4", address: "192.0.2.10", internal: false }],
    };
    const withLinkLocal = {
      en0: [
        { family: "IPv4", address: "192.0.2.10", internal: false },
        { family: "IPv6", address: "fe80::abc:def0", internal: false },
        { family: "IPv6", address: "febf::1", internal: false },
        { family: "IPv4", address: "169.254.10.20", internal: false },
      ],
      utun3: [{ family: "IPv6", address: "fe80::2", internal: false }],
    };
    expect(networkSignature(withLinkLocal)).toBe(networkSignature(base));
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
          debounceMs: 0,
          read: () => snapshots[Math.min(reads++, snapshots.length - 1)] ?? "three",
        },
      );
    });
    expect(changes).toEqual([["one", "two"]]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(changes).toEqual([["one", "two"]]);
  });

  it("coalesces a burst of 6 changes in 1 s into one onChange call", async () => {
    vi.useFakeTimers();
    try {
      let current = "sig-0";
      const changes: [string, string][] = [];
      const stop = watchNetwork(
        (next, previous) => {
          changes.push([previous, next]);
        },
        { intervalMs: 50, read: () => current },
      );
      try {
        for (let step = 1; step <= 6; step += 1) {
          current = `sig-${String(step)}`;
          await vi.advanceTimersByTimeAsync(160);
        }
        expect(changes).toEqual([]);
        await vi.advanceTimersByTimeAsync(300);
        expect(changes).toEqual([["sig-0", "sig-6"]]);
      } finally {
        stop();
      }
    } finally {
      vi.useRealTimers();
    }
  });
});
