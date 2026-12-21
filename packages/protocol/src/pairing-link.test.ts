import { describe, expect, it } from "vitest";
import { parse } from "./schema.js";
import {
  formatAddressPairingLink,
  formatPairingLink,
  parsePairingLink,
  type AddressPairingLink,
  type KeyPairingLink,
} from "./pairing-link.js";
import { reach } from "./model.js";

const LINK: KeyPairingLink = {
  kind: "key",
  server: "abcdefghijklmnopqrstuvwxyz",
  publicKey: "MCowBQYDK2VwAyEA",
  relay: "https://relay.example.com",
  code: "ABCDE-FGHJK",
};

const ADDRESS: AddressPairingLink = {
  kind: "address",
  address: "wss://server.example.com/ws",
  code: "ABCDE-FGHJK",
};

function query(scheme: string, params: string): string {
  return `${scheme}://pair?${params}`;
}

function addressQuery(address: string, extra = ""): string {
  return query("classify", `u=${encodeURIComponent(address)}&c=ABCDE-FGHJK${extra}`);
}

describe("pairing links", () => {
  it("round-trips a key pairing link", () => {
    const text = formatPairingLink(LINK);
    expect(text.startsWith("maru://pair?")).toBe(true);
    expect(parsePairingLink(text)).toEqual(LINK);
  });

  it("formats a key pairing link with the classify scheme and accepts both schemes", () => {
    const text = formatPairingLink(LINK, { scheme: "classify" });
    expect(text.startsWith("classify://pair?")).toBe(true);
    expect(parsePairingLink(text)).toEqual(LINK);
    expect(parsePairingLink(` ${formatPairingLink(LINK).replace("maru://", "classify://")} `)).toEqual(
      LINK,
    );
  });

  it("formats a key link from the old key fields and keeps an optional name", () => {
    const legacy = formatPairingLink({
      server: LINK.server,
      publicKey: LINK.publicKey,
      relay: LINK.relay,
      code: LINK.code,
    });
    expect(parsePairingLink(legacy)).toEqual(LINK);
    const named = { ...LINK, name: "Test Phone" };
    expect(parsePairingLink(formatPairingLink(named, { scheme: "classify" }))).toEqual(named);
  });

  it("round-trips address pairing links with the classify and maru schemes", () => {
    const text = formatAddressPairingLink(ADDRESS);
    expect(text.startsWith("classify://pair?")).toBe(true);
    expect(parsePairingLink(text)).toEqual(ADDRESS);
    const maru = formatAddressPairingLink(ADDRESS, { scheme: "maru" });
    expect(maru.startsWith("maru://pair?")).toBe(true);
    expect(parsePairingLink(maru)).toEqual(ADDRESS);
  });

  it("formats an address link from the bare address fields and keeps an optional name", () => {
    const bare = formatAddressPairingLink({ address: ADDRESS.address, code: ADDRESS.code });
    expect(parsePairingLink(bare)).toEqual(ADDRESS);
    const named = { ...ADDRESS, name: "Test Phone" };
    expect(parsePairingLink(formatAddressPairingLink(named))).toEqual(named);
  });

  it("trims the code and name and accepts a ws address", () => {
    expect(
      parsePairingLink(
        query(
          "classify",
          `u=${encodeURIComponent("ws://127.0.0.1:8787")}&c=${encodeURIComponent(" ABCDE-FGHJK ")}&n=${encodeURIComponent(" Test Phone ")}`,
        ),
      ),
    ).toEqual({
      kind: "address",
      address: "ws://127.0.0.1:8787",
      code: "ABCDE-FGHJK",
      name: "Test Phone",
    });
  });

  it("accepts the bounds for the code and name fields", () => {
    const longestCode = "A".repeat(64);
    const longestName = "a".repeat(64);
    expect(
      parsePairingLink(
        query(
          "classify",
          `u=${encodeURIComponent(ADDRESS.address)}&c=${longestCode}&n=${longestName}`,
        ),
      ),
    ).toEqual({
      kind: "address",
      address: ADDRESS.address,
      code: longestCode,
      name: longestName,
    });
    expect(
      parsePairingLink(query("classify", `u=${encodeURIComponent(ADDRESS.address)}&c=ABCDEF&n=x`)),
    ).toEqual({ kind: "address", address: ADDRESS.address, code: "ABCDEF", name: "x" });
  });

  it("refuses addresses that are not absolute ws or wss URLs without credentials or a hash", () => {
    for (const address of [
      "http://server.example.com",
      "https://server.example.com",
      "file:///etc/passwd",
      "ftp://server.example.com",
      "/relative",
      "server.example.com",
      "wss://",
      "wss:///",
      "ws:server.example.com",
      "wss://user:pass@server.example.com",
      "wss://user@server.example.com",
      "wss://user@server.example.com/ws",
      "wss://@server.example.com",
      "wss://server.example.com/#frag",
      "wss://server.example.com#",
      "wss://server.example.com/a b",
    ]) {
      expect(parsePairingLink(addressQuery(address)), address).toBeNull();
    }
    expect(parsePairingLink(addressQuery(""))).toBeNull();
  });

  it("refuses mixed and partial link shapes", () => {
    const keyParts = `s=${LINK.server}&k=${LINK.publicKey}&r=${encodeURIComponent(LINK.relay)}&c=${LINK.code}`;
    expect(
      parsePairingLink(query("classify", `u=${encodeURIComponent(ADDRESS.address)}&${keyParts}`)),
    ).toBeNull();
    for (const param of ["s", "k", "r"]) {
      expect(
        parsePairingLink(
          query(
            "classify",
            `u=${encodeURIComponent(ADDRESS.address)}&c=ABCDE-FGHJK&${param}=${encodeURIComponent("value")}`,
          ),
        ),
        param,
      ).toBeNull();
    }
    expect(
      parsePairingLink(
        query(
          "classify",
          `s=${LINK.server}&k=${LINK.publicKey}&r=${encodeURIComponent(LINK.relay)}&c=${LINK.code}&u=${encodeURIComponent(ADDRESS.address)}`,
        ),
      ),
    ).toBeNull();
    expect(parsePairingLink(query("classify", `u=${encodeURIComponent(ADDRESS.address)}`))).toBeNull();
    expect(parsePairingLink(query("classify", `c=ABCDE-FGHJK&n=Test%20Phone`))).toBeNull();
    expect(
      parsePairingLink(query("classify", `u=${encodeURIComponent(ADDRESS.address)}&s=${LINK.server}&c=ABCDE-FGHJK`)),
    ).toBeNull();
  });

  it("refuses a link with a missing or invalid key part", () => {
    expect(parsePairingLink("https://pair?s=abcdefghijklmnopqrstuvwxyz")).toBeNull();
    expect(parsePairingLink("maru://pair?s=short&k=MCowBQYDK2VwAyEA&r=https://relay.example.com&c=ABCDE-FGHJK")).toBeNull();
    expect(parsePairingLink("classify://pair?s=short&k=MCowBQYDK2VwAyEA&r=https://relay.example.com&c=ABCDE-FGHJK")).toBeNull();
    expect(parsePairingLink("maru://pair?s=abcdefghijklmnopqrstuvwxyz&k=MCowBQYDK2VwAyEA&r=http://relay.example.com&c=ABCDE-FGHJK")).toBeNull();
    expect(parsePairingLink("maru://pair?s=abcdefghijklmnopqrstuvwxyz&k=MCowBQYDK2VwAyEA&r=https://relay.example.com")).toBeNull();
    expect(parsePairingLink("maru://pair?s=abcdefghijklmnopqrstuvwxyz&k=MCowBQYDK2VwAyEA&c=ABCDE-FGHJK")).toBeNull();
    expect(parsePairingLink("classify://other?s=abcdefghijklmnopqrstuvwxyz&k=MCowBQYDK2VwAyEA&r=https://relay.example.com&c=ABCDE-FGHJK")).toBeNull();
    expect(parsePairingLink("not a link")).toBeNull();
  });

  it("refuses codes and names outside their limits", () => {
    expect(parsePairingLink(query("classify", `u=${encodeURIComponent(ADDRESS.address)}&c=ABCDE`))).toBeNull();
    expect(
      parsePairingLink(query("classify", `u=${encodeURIComponent(ADDRESS.address)}&c=${"A".repeat(65)}`)),
    ).toBeNull();
    expect(parsePairingLink(addressQuery(ADDRESS.address, "&n="))).toBeNull();
    expect(parsePairingLink(addressQuery(ADDRESS.address, "&n=%20%20"))).toBeNull();
    expect(
      parsePairingLink(addressQuery(ADDRESS.address, `&n=${"a".repeat(65)}`)),
    ).toBeNull();
  });

  it("refuses links over 2048 characters", () => {
    const link = addressQuery(ADDRESS.address, `&pad=${"a".repeat(2048)}`);
    expect(link.length).toBeGreaterThan(2048);
    expect(parsePairingLink(link)).toBeNull();
    expect(parsePairingLink(` ${link} `)).toBeNull();
  });
});

describe("key reach", () => {
  it("parses a key reach with relays", () => {
    const parsed = parse(reach, {
      kind: "key",
      server: "abcdefghijklmnopqrstuvwxyz",
      publicKey: "MCowBQYDK2VwAyEA",
      relays: ["https://relay.example.com"],
    });
    expect(parsed.ok).toBe(true);
  });

  it("refuses a key reach with a bad server id or relay", () => {
    expect(
      parse(reach, {
        kind: "key",
        server: "short",
        publicKey: "MCowBQYDK2VwAyEA",
        relays: [],
      }).ok,
    ).toBe(false);
    expect(
      parse(reach, {
        kind: "key",
        server: "abcdefghijklmnopqrstuvwxyz",
        publicKey: "MCowBQYDK2VwAyEA",
        relays: ["http://relay.example.com"],
      }).ok,
    ).toBe(false);
  });
});
