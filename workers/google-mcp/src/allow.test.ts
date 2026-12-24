import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { entryHash, INDEX_MAX, isAllowed, normalizeEntry, recordGrant } from "./allow.js";
import { MemoryKv } from "./kv.js";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "allow-list.ts");

const FAKE_WRANGLER = `
const { readFileSync, writeFileSync, existsSync } = require("node:fs");
const file = process.env.FAKE_KV;
const store = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
const args = process.argv.slice(2);
const [kv, key, verb, ...rest] = args;
if (kv !== "kv" || key !== "key") process.exit(2);
if (!args.includes("--binding") || !args.includes("OAUTH_KV")) process.exit(3);
if (!args.includes("--remote") && !args.includes("--local")) process.exit(4);
const plain = rest.filter((item, index) => !item.startsWith("--") && rest[index - 1] !== "--binding" && rest[index - 1] !== "--prefix");
if (verb === "get") process.stdout.write(plain[0] in store ? store[plain[0]] + "\\n" : "Value not found\\n");
if (verb === "put") { store[plain[0]] = plain[1]; process.stdout.write("Writing the value\\n"); }
if (verb === "delete") { delete store[plain[0]]; process.stdout.write("Deleting the key\\n"); }
if (verb === "list") {
  const prefix = rest[rest.indexOf("--prefix") + 1];
  process.stdout.write(JSON.stringify(Object.keys(store).filter((name) => name.startsWith(prefix)).map((name) => ({ name }))));
}
writeFileSync(file, JSON.stringify(store));
`;

describe("allow list entries", () => {
  it("normalises an email or a domain and refuses anything else", () => {
    expect(normalizeEntry("  Ada@Example.COM ")).toBe("ada@example.com");
    expect(normalizeEntry("@Example.com")).toBe("@example.com");
    for (const bad of ["", "ada", "ada@", "ada@example", "a@b@example.com", "ada smith@example.com", "<ada@example.com>", 7]) {
      expect(normalizeEntry(bad)).toBeNull();
    }
  });

  it("admits an email or its domain and keeps a bounded grant index", async () => {
    const kv = new MemoryKv(() => 0);
    expect(await isAllowed(kv, "ada@example.com")).toBe(false);
    await kv.put(`allow:${await entryHash("@example.com")}`, "{}");
    expect(await isAllowed(kv, "ADA@example.com")).toBe(true);
    expect(await isAllowed(kv, "ada@example.org")).toBe(false);
    expect(await isAllowed(kv, "@example.com")).toBe(false);
    for (let index = 0; index < INDEX_MAX + 5; index += 1) await recordGrant(kv, "ada@example.com", `grant-${String(index)}`);
    const ids = JSON.parse((await kv.get(`account:${await entryHash("ada@example.com")}`)) ?? "[]") as string[];
    expect(ids.length).toBe(INDEX_MAX);
    expect(ids.at(-1)).toBe(`grant-${String(INDEX_MAX + 4)}`);
    expect(kv.dump().join("\n")).not.toContain("ada@example.com");
  });
});

describe("allow-list script", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function setup(): { readonly run: (...args: string[]) => string; readonly store: () => Record<string, string> } {
    const dir = mkdtempSync(join(tmpdir(), "allow-list-"));
    dirs.push(dir);
    const fake = join(dir, "wrangler.cjs");
    const file = join(dir, "kv.json");
    writeFileSync(fake, FAKE_WRANGLER);
    const run = (...args: string[]) =>
      execFileSync(process.execPath, [SCRIPT, ...args], {
        encoding: "utf8",
        env: { ...process.env, CLASSIFY_WRANGLER: `${process.execPath} ${fake}`, FAKE_KV: file },
      });
    const store = () => JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
    return { run, store };
  }

  it("adds, lists, and removes entries, revoking the removed account's grants", async () => {
    const { run, store } = setup();
    expect(run("list")).toContain("The allow list is empty");
    expect(run("add", "Ada@example.com", "--note", "ada")).toContain("(ada)");
    run("add", "@example.org");
    const hash = await entryHash("ada@example.com");
    expect(store()[`allow:${hash}`]).toContain('"note":"ada"');
    expect(JSON.stringify(store())).not.toContain("ada@example.com");
    const listed = run("list");
    expect(listed).toContain(hash.slice(0, 12));
    expect(listed).toContain("ada");

    const seeded = store();
    seeded[`account:${hash}`] = JSON.stringify(["g1"]);
    seeded["grant:g1"] = JSON.stringify({ id: "g1", refreshHash: "r1", accessHash: "a1" });
    seeded["refresh:r1"] = "g1";
    seeded["access:a1"] = "{}";
    seeded["grant:g2"] = JSON.stringify({ id: "g2", refreshHash: "r2", accessHash: "" });
    writeFileSync(join(dirs[0] ?? "", "kv.json"), JSON.stringify(seeded));

    expect(run("remove", "ada@example.com")).toContain("revoked 1 grant.");
    expect(Object.keys(store()).sort()).toEqual([`allow:${await entryHash("@example.org")}`, "grant:g2"]);
  });

  it("refuses a bad entry and a note with an address", () => {
    const { run } = setup();
    expect(() => run("add", "not-an-email")).toThrow();
    expect(() => run("add", "ada@example.com", "--note", "ada@example.com")).toThrow();
    expect(() => run("drop", "ada@example.com")).toThrow();
  });
});
