import { mkdtemp, mkdir, readFile, readdir, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "./cli.js";
import { syntheticExport } from "./fixture.test-util.js";

let root: string;
let input: string;
let home: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "memory-import-"));
  input = join(root, "export");
  home = join(root, "home");
  await mkdir(input);
  for (const [name, body] of Object.entries(syntheticExport())) {
    await writeFile(join(input, name), JSON.stringify(body));
  }
});

afterEach(() => {
  delete process.env.MARU_HOME;
});

async function snapshot(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const e of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (e.isFile()) out[join(e.parentPath, e.name).slice(dir.length)] = await readFile(join(e.parentPath, e.name), "utf8");
  }
  return out;
}

describe("classify-memory-import CLI", () => {
  it("writes owner-only output in the Classify layout and converges on rerun", async () => {
    const out = join(root, "import");
    const counts = await run([input, "--out", out], { env: {}, home });
    expect(counts.routines).toBe(11);
    expect((await stat(out)).mode & 0o777).toBe(0o700);
    expect((await stat(join(out, "profile.md"))).mode & 0o777).toBe(0o600);
    const first = await snapshot(out);
    expect(Object.keys(first).sort()).toEqual(
      [
        "/.classify-memory-import",
        "/bots/agent-4/memory/facts.md",
        "/bots/alpha/memory/episodic/2030-01-03.md",
        "/bots/alpha/memory/episodic/2030-01-05.md",
        "/bots/alpha/memory/episodic/2030-01-10.md",
        "/bots/alpha/memory/facts.md",
        "/bots/beta/memory/facts.md",
        "/profile.md",
        "/redactions.md",
        "/routines.md",
        "/skills.md",
        "/summary.json",
      ].sort(),
    );
    await writeFile(join(out, "stale.md"), "old");
    await run([input, `--out=${out}`], { env: {}, home });
    expect(await snapshot(out)).toEqual(first);
  });

  it("refuses to write inside the legacy .maru data directory, also through a symlink", async () => {
    await expect(run([input, "--out", join(home, ".maru", "bots")], { env: {}, home })).rejects.toThrow(/refusing to write inside/);
    await mkdir(join(home, ".maru"), { recursive: true });
    await symlink(join(home, ".maru"), join(root, "innocent"));
    await expect(run([input, "--out", join(root, "innocent", "bots")], { env: {}, home })).rejects.toThrow(/refusing to write inside/);
  });

  it("follows MARU_HOME when it is set", async () => {
    const dataDir = join(root, "elsewhere");
    await mkdir(dataDir);
    await expect(run([input, "--out", join(dataDir, "import")], { env: { MARU_HOME: dataDir }, home })).rejects.toThrow(
      /refusing to write inside/,
    );
    await expect(run([input, "--out", join(home, ".maru", "import")], { env: { MARU_HOME: dataDir }, home })).resolves.toBeTruthy();
  });

  it("refuses a non-empty folder it did not create", async () => {
    const out = join(root, "someone-else");
    await mkdir(out);
    await writeFile(join(out, "keep.md"), "mine");
    await expect(run([input, "--out", out], { env: {}, home })).rejects.toThrow(/not created by classify-memory-import/);
    expect(await readFile(join(out, "keep.md"), "utf8")).toBe("mine");
  });

  it("refuses output inside the export folder", async () => {
    await expect(run([input, "--out", join(input, "out")], { env: {}, home })).rejects.toThrow(/must not contain each other/);
  });

  it("requires both an input and --out", async () => {
    await expect(run([input], { env: {}, home })).rejects.toThrow(/usage:/);
  });
});
