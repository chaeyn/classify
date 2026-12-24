import { mkdtempSync, rmSync } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FILE_MODE, permissionBits } from "../daemon/paths.js";
import {
  DEVICE_NOISE_KEY_FILENAME,
  joinFile,
  joinReaches,
  newDeviceKey,
  readDeviceNoiseKey,
  readJoin,
  withKeyReach,
  writeJoined,
} from "./files.js";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "classify-join-files-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("join reaches", () => {
  it("reads a version 2 record's single reach as the reach list", async () => {
    const key = newDeviceKey();
    await writeFile(
      joinFile(root),
      `${JSON.stringify({
        primary: "https://classify.example.com",
        device: "dev-test-0001",
        publicKey: key.publicKey,
        lastSeq: null,
        reach: { kind: "address", url: "wss://classify.example.com" },
      })}\n`,
    );
    const record = await readJoin(root);
    if (record === null) throw new Error("no join record");
    expect(joinReaches(record)).toEqual([{ kind: "address", url: "wss://classify.example.com" }]);
  });

  it("uses the primary URL as the legacy reach when no reach is stored", () => {
    const key = newDeviceKey();
    expect(
      joinReaches({
        primary: "https://classify.example.com",
        device: "dev-test-0001",
        publicKey: key.publicKey,
        lastSeq: null,
      }),
    ).toEqual([{ kind: "address", url: "wss://classify.example.com/" }]);
  });

  it("writes and reads a version 3 record with a key reach", async () => {
    const key = newDeviceKey();
    await writeJoined(
      root,
      {
        primary: "maru://abcdefghijklmnopqrstuvwxyz",
        device: "dev-test-0001",
        publicKey: key.publicKey,
        lastSeq: null,
        reaches: [
          {
            kind: "key",
            server: "abcdefghijklmnopqrstuvwxyz",
            publicKey: "MCowBQYDK2VwAyEA",
            relays: ["https://relay.example.com"],
          },
        ],
      },
      key.privateKey,
    );
    const record = await readJoin(root);
    if (record === null) throw new Error("no join record");
    expect(joinReaches(record)).toEqual([
      {
        kind: "key",
        server: "abcdefghijklmnopqrstuvwxyz",
        publicKey: "MCowBQYDK2VwAyEA",
        relays: ["https://relay.example.com"],
      },
    ]);
    expect(await readFile(joinFile(root), "utf8")).toContain('"reaches"');
  });

  it("adds a key reach learned from connect.info once", () => {
    const record = {
      primary: "https://classify.example.com",
      device: "dev-test-0001",
      publicKey: "MCowBQYDK2VwAyEA",
      lastSeq: null,
      reach: { kind: "address" as const, url: "wss://classify.example.com" },
    };
    const info = {
      server: "abcdefghijklmnopqrstuvwxyz",
      publicKey: "MCowBQYDK2VwAyEA",
      relays: ["https://relay.example.com"],
    };
    const learned = withKeyReach(record, info);
    expect(joinReaches(learned)).toEqual([
      { kind: "address", url: "wss://classify.example.com" },
      {
        kind: "key",
        server: "abcdefghijklmnopqrstuvwxyz",
        publicKey: "MCowBQYDK2VwAyEA",
        relays: ["https://relay.example.com"],
      },
    ]);
    expect(withKeyReach(learned, info)).toBe(learned);
  });

  it("creates a stable X25519 device noise key with mode 0600", async () => {
    const first = await readDeviceNoiseKey(root);
    const second = await readDeviceNoiseKey(root);
    expect(Buffer.from(first.publicKey).toString("base64url")).toBe(
      Buffer.from(second.publicKey).toString("base64url"),
    );
    const path = join(root, DEVICE_NOISE_KEY_FILENAME);
    expect(permissionBits((await stat(path)).mode)).toBe(FILE_MODE);
    expect(await readFile(path, "utf8")).toContain("PRIVATE KEY");
  });
});