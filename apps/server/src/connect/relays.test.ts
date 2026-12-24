import { mkdtempSync, rmSync } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FILE_MODE, permissionBits } from "../daemon/paths.js";
import { addRelay, readRelays, RELAYS_FILENAME, relaysFile, removeRelay, writeRelays } from "./relays.js";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "classify-relays-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("relay config", () => {
  it("starts empty and adds, lists, and removes relay URLs", async () => {
    expect(await readRelays(root)).toEqual([]);
    expect(await addRelay(root, "https://relay.example.com")).toEqual(["https://relay.example.com"]);
    expect(await addRelay(root, "https://relay.example.com")).toEqual(["https://relay.example.com"]);
    expect(await addRelay(root, "https://second.example.com")).toEqual([
      "https://relay.example.com",
      "https://second.example.com",
    ]);
    expect(await readRelays(root)).toEqual(["https://relay.example.com", "https://second.example.com"]);
    expect(permissionBits((await stat(relaysFile(root))).mode)).toBe(FILE_MODE);
    expect(await removeRelay(root, "https://relay.example.com")).toEqual(["https://second.example.com"]);
    expect(await readRelays(root)).toEqual(["https://second.example.com"]);
  });

  it("refuses a relay URL that is not https", async () => {
    await expect(addRelay(root, "http://relay.example.com")).rejects.toThrow("not an https relay URL");
    expect(await readRelays(root)).toEqual([]);
  });

  it("refuses a damaged relay file", async () => {
    await writeFile(join(root, RELAYS_FILENAME), "{ not json");
    await expect(readRelays(root)).rejects.toThrow("relays.json is not valid JSON");
  });

  it("writes a private file", async () => {
    await writeRelays(root, ["https://relay.example.com"]);
    expect(await readFile(relaysFile(root), "utf8")).toContain("https://relay.example.com");
    expect(permissionBits((await stat(relaysFile(root))).mode)).toBe(FILE_MODE);
  });
});