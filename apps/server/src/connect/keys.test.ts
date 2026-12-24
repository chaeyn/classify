import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serverIdFromDigest } from "@chaeyn/classify-protocol";
import { fromBase64url } from "@chaeyn/classify-protocol/connect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FILE_MODE, permissionBits } from "../daemon/paths.js";
import {
  connectInfoOf,
  loadOrCreateServerIdentity,
  SERVER_KEY_FILENAME,
  SERVER_NOISE_KEY_FILENAME,
} from "./keys.js";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "classify-connect-keys-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("server identity", () => {
  it("creates server.key and the Noise key once with mode 0600", async () => {
    const first = await loadOrCreateServerIdentity(root);
    expect(first.serverId).toMatch(/^[a-z2-7]{26}$/);
    expect(first.publicKey).toMatch(/^[A-Za-z0-9_-]+$/);
    const keyPath = join(root, SERVER_KEY_FILENAME);
    const noisePath = join(root, SERVER_NOISE_KEY_FILENAME);
    expect(permissionBits((await stat(keyPath)).mode)).toBe(FILE_MODE);
    expect(permissionBits((await stat(noisePath)).mode)).toBe(FILE_MODE);
    const keyBefore = await readFile(keyPath, "utf8");
    const noiseBefore = await readFile(noisePath, "utf8");
    expect(keyBefore).toContain("PRIVATE KEY");
    expect(noiseBefore).toContain("PRIVATE KEY");

    const second = await loadOrCreateServerIdentity(root);
    expect(second.serverId).toBe(first.serverId);
    expect(second.publicKey).toBe(first.publicKey);
    expect(await readFile(keyPath, "utf8")).toBe(keyBefore);
    expect(await readFile(noisePath, "utf8")).toBe(noiseBefore);
  });

  it("derives the server id from the Ed25519 public key", async () => {
    const identity = await loadOrCreateServerIdentity(root);
    const digest = createHash("sha256").update(fromBase64url(identity.publicKey)).digest();
    expect(identity.serverId).toBe(serverIdFromDigest(digest));
  });

  it("refuses a key file that is not a private key", async () => {
    await writeFile(join(root, SERVER_KEY_FILENAME), "not a key");
    await expect(loadOrCreateServerIdentity(root)).rejects.toThrow("not a readable private key");
  });

  it("reports connect info with the configured relays", async () => {
    const identity = await loadOrCreateServerIdentity(root);
    expect(connectInfoOf(identity)).toEqual({
      server: identity.serverId,
      publicKey: identity.publicKey,
      relays: [],
    });
    expect(connectInfoOf(identity, ["https://relay.example.com"])).toEqual({
      server: identity.serverId,
      publicKey: identity.publicKey,
      relays: ["https://relay.example.com"],
    });
  });
});