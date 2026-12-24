import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { pushChunk } from "./transfer.js";

const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function home(): string {
  const made = mkdtempSync(join(tmpdir(), "classify-transfer-"));
  homes.push(made);
  return made;
}

const piece = Buffer.from("test-box bytes").toString("base64");

describe("pushChunk", () => {
  it("drops a partial file when the sender goes quiet", async () => {
    const folder = home();
    const world = { env: {}, home: folder, pushIdleMs: 20 };
    await pushChunk({ transfer: "t-idle", path: "~/quiet.bin", offset: 0, data: piece, end: "more" }, world);
    expect(readdirSync(folder)).toHaveLength(1);
    await new Promise((settle) => setTimeout(settle, 80));
    expect(readdirSync(folder)).toEqual([]);
    await expect(
      pushChunk({ transfer: "t-idle", path: "~/quiet.bin", offset: 14, data: piece, end: "last" }, world),
    ).rejects.toMatchObject({ code: "conflict", message: "the copy to ~/quiet.bin is no longer open on this device; start it again" });
  });

  it("drops a partial file when a piece is missing or the path changes", async () => {
    const folder = home();
    const world = { env: {}, home: folder };
    await pushChunk({ transfer: "t-gap", path: "gap.bin", offset: 0, data: piece, end: "more" }, world);
    await expect(pushChunk({ transfer: "t-gap", path: "gap.bin", offset: 99, data: piece, end: "last" }, world)).rejects.toMatchObject({
      code: "conflict",
    });
    expect(readdirSync(folder)).toEqual([]);
    await pushChunk({ transfer: "t-move", path: "a.bin", offset: 0, data: piece, end: "more" }, world);
    await expect(pushChunk({ transfer: "t-move", path: "b.bin", offset: 14, data: piece, end: "last" }, world)).rejects.toMatchObject({
      code: "conflict",
    });
    expect(readdirSync(folder)).toEqual([]);
    expect(existsSync(join(folder, "b.bin"))).toBe(false);
  });

  it("refuses a folder that does not exist", async () => {
    const world = { env: {}, home: home() };
    await expect(pushChunk({ transfer: "t-none", path: "~/no/where.bin", offset: 0, data: piece, end: "last" }, world)).rejects.toMatchObject({
      code: "not_found",
      message: "no folder for ~/no/where.bin on this device",
    });
  });
});
