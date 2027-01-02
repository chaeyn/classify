import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { PSTACK_TREE_SHA256, shippedPstackRoot, verifyPstackTree } from "./pstack.js";
import { PSTACK_DSH_PACKAGE_VERSION, PSTACK_DSH_TREE_SHA256, shippedPstackDshRoot, verifyPstackDshTree } from "./dsh.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const temp: string[] = [];

afterEach(() => {
  for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("server pack pstack tree", () => {
  it("ships the pinned tree and license in the archive and verifies only packed files", async () => {
    const tracked = execFileSync("git", ["ls-files", "vendor/pstack/0.15.51/plugin.json"], { cwd: ROOT, encoding: "utf8" }).trim();
    expect(tracked).toBe("vendor/pstack/0.15.51/plugin.json");
    const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
    const out = mkdtempSync(join(tmpdir(), "pstack-pack-"));
    temp.push(out);
    const archive = execFileSync(
      "sh",
      [join(ROOT, "scripts", "pack-server-source.sh"), "0.0.0-test", commit, out],
      { cwd: ROOT, encoding: "utf8" },
    )
      .trim()
      .split("\n")
      .at(-1);
    if (archive === undefined) throw new Error("the pack script printed no archive path");
    const unpacked = join(out, "unpacked");
    mkdirSync(unpacked);
    execFileSync("tar", ["-xzf", archive, "-C", unpacked]);
    const release = readdirSync(unpacked).find((name) => name.startsWith("maru-0.0.0-test-"));
    if (release === undefined) throw new Error("no release folder in the archive");
    const vendorRoot = join(unpacked, release, "vendor", "pstack", "0.15.51");
    expect(existsSync(join(vendorRoot, "LICENSE"))).toBe(true);
    expect(shippedPstackRoot(pathToFileURL(join(unpacked, release, "apps", "server", "src", "pstack", "pstack.ts")).href)).toBe(vendorRoot);
    const verified = await verifyPstackTree(vendorRoot);
    expect(verified.ok).toBe(true);
    if (verified.ok) expect(verified.digest).toBe(PSTACK_TREE_SHA256);
    const trackedDsh = execFileSync("git", ["ls-files", `vendor/pstack-dsh/${PSTACK_DSH_PACKAGE_VERSION}/package.json`], { cwd: ROOT, encoding: "utf8" }).trim();
    expect(trackedDsh).toBe(`vendor/pstack-dsh/${PSTACK_DSH_PACKAGE_VERSION}/package.json`);
    const vendorDshRoot = join(unpacked, release, "vendor", "pstack-dsh", PSTACK_DSH_PACKAGE_VERSION);
    expect(existsSync(join(vendorDshRoot, "LICENSE"))).toBe(true);
    expect(shippedPstackDshRoot(pathToFileURL(join(unpacked, release, "apps", "server", "src", "pstack", "dsh.ts")).href)).toBe(vendorDshRoot);
    const verifiedDsh = await verifyPstackDshTree(vendorDshRoot);
    expect(verifiedDsh.ok).toBe(true);
    if (verifiedDsh.ok) expect(verifiedDsh.digest).toBe(PSTACK_DSH_TREE_SHA256);
  }, 60_000);
});
