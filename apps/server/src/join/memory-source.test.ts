import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { MethodError } from "../protocol/errors.js";
import {
  EXTERNAL_DEFAULT_INCLUDES,
  EXTERNAL_EXPORT_MARKER,
  sha256Hex,
} from "../memory/external.js";
import { readExternalSourceChunk, scanExternalSource } from "../memory/external-scan.js";
import type { ExternalWorld } from "../memory/external-scan.js";

const extraDirs: string[] = [];

afterEach(() => {
  for (const dir of extraDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  removeTempHomes();
});

function scanInput(root: string, overrides: Partial<{ include: string[]; exclude: string[]; known: readonly { path: string; sha256: string; size: number; mtime: string }[] }> = {}) {
  return {
    sourceId: "src_0123456789abcdef",
    root,
    include: [...EXTERNAL_DEFAULT_INCLUDES],
    exclude: [],
    known: [],
    ...overrides,
  };
}

async function fails(promise: Promise<unknown>): Promise<MethodError> {
  const error = await promise.then(
    () => new Error("expected a refusal"),
    (reason: unknown) => reason,
  );
  if (!(error instanceof MethodError)) throw error;
  return error;
}

describe("device memory source scan", () => {
  it("walks only allowlisted paths, applies hard exclusions and caps, and omits secrets", async () => {
    const { home } = tempHome();
    const root = join(home, "Aside");
    mkdirSync(join(root, "user"), { recursive: true });
    mkdirSync(join(root, "work", "deep", "EPISODIC"), { recursive: true });
    mkdirSync(join(root, ".hidden"), { recursive: true });
    writeFileSync(join(root, "USER.md"), "User profile note.\n");
    const memoryBody = "# Memory\n\nStaging host is heron-box.\n";
    writeFileSync(join(root, "MEMORY.md"), memoryBody);
    writeFileSync(join(root, "user", "notes.md"), "# Notes\n\nRelease train is on Thursday.\n");
    writeFileSync(join(root, "user", "readme.txt"), "not markdown\n");
    writeFileSync(join(root, "user", ".dot.md"), "hidden\n");
    writeFileSync(join(root, ".hidden", "a.md"), "hidden\n");
    writeFileSync(join(root, "work", "deep", "EPISODIC", "log.md"), "never\n");
    writeFileSync(join(root, "user", "secret.md"), "api_key = abc123\n");
    writeFileSync(join(root, "user", "big.md"), "a".repeat(1_048_577));
    symlinkSync(join(root, "USER.md"), join(root, "user", "link.md"));
    const world: ExternalWorld = { env: {}, home };

    const manifest = await scanExternalSource(world, scanInput("~/Aside"));
    expect(manifest.files.map((file) => file.path)).toEqual(["MEMORY.md", "USER.md", "user/notes.md"]);
    expect(manifest.removed).toEqual([]);
    expect(manifest.skipped).toEqual({ hidden: 1, episodic: 1, symlink: 1, oversize: 1, limit: 0, secret: 1 });
    expect(manifest.truncated).toBe(true);
    const memory = manifest.files.find((file) => file.path === "MEMORY.md");
    expect(memory?.sha256).toBe(sha256Hex(memoryBody));
    expect(memory?.size).toBe(Buffer.byteLength(memoryBody));
    expect(memory?.mtime).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(JSON.stringify(manifest)).not.toContain("api_key");
    expect(manifest.files.some((file) => file.path.includes("EPISODIC"))).toBe(false);

    const second = await scanExternalSource(world, scanInput(root, { known: manifest.files }));
    expect(second.files).toEqual(manifest.files);

    const changedBody = "# Memory\n\nStaging host changed.\n";
    writeFileSync(join(root, "MEMORY.md"), changedBody);
    rmSync(join(root, "user", "notes.md"));
    const third = await scanExternalSource(world, scanInput(root, { known: manifest.files }));
    expect(third.removed).toEqual(["user/notes.md"]);
    const updated = third.files.find((file) => file.path === "MEMORY.md");
    expect(updated?.sha256).not.toBe(memory?.sha256);
    expect(updated?.size).toBe(Buffer.byteLength(changedBody));
  });

  it("applies custom excludes and the source export marker", async () => {
    const { home } = tempHome();
    const root = join(home, "Aside");
    mkdirSync(join(root, "drafts", "private"), { recursive: true });
    mkdirSync(join(root, "export"), { recursive: true });
    writeFileSync(join(root, "drafts", "a.md"), "Draft one.\n");
    writeFileSync(join(root, "drafts", "private", "b.md"), "Draft two.\n");
    writeFileSync(join(root, "export", EXTERNAL_EXPORT_MARKER), "{}\n");
    writeFileSync(join(root, "export", "a.md"), "Export copy.\n");
    const world: ExternalWorld = { env: {}, home };

    const drafts = await scanExternalSource(
      world,
      scanInput(root, { include: ["drafts/"], exclude: ["drafts/private/"] }),
    );
    expect(drafts.files.map((file) => file.path)).toEqual(["drafts/a.md"]);

    const exported = await scanExternalSource(world, scanInput(root, { include: ["export/"] }));
    expect(exported.files).toEqual([]);

    writeFileSync(join(root, EXTERNAL_EXPORT_MARKER), "{}\n");
    const refusal = await fails(scanExternalSource(world, scanInput(root)));
    expect(refusal.code).toBe("conflict");
    expect(refusal.message).not.toContain(home);
  });

  it("refuses roots outside the device home and symlinked roots", async () => {
    const first = tempHome();
    const second = tempHome();
    mkdirSync(join(second.home, "Aside"), { recursive: true });
    mkdirSync(join(first.home, "RealAside"), { recursive: true });
    symlinkSync(join(first.home, "RealAside"), join(first.home, "LinkAside"));
    const world: ExternalWorld = { env: {}, home: first.home };

    const outside = await fails(scanExternalSource(world, scanInput(join(second.home, "Aside"))));
    expect(outside.code).toBe("forbidden");
    const escaped = await fails(scanExternalSource(world, scanInput("~/../Aside")));
    expect(escaped.code).toBe("forbidden");
    const homeRoot = await fails(scanExternalSource(world, scanInput("~")));
    expect(homeRoot.code).toBe("forbidden");
    const linked = await fails(scanExternalSource(world, scanInput("~/LinkAside")));
    expect(linked.code).toBe("forbidden");
    const missing = await fails(scanExternalSource(world, scanInput("~/Missing")));
    expect(missing.code).toBe("not_found");
  });

  it("caps the source byte total and reports the limit skip", async () => {
    const { home } = tempHome();
    const root = join(home, "Aside");
    mkdirSync(join(root, "user"), { recursive: true });
    const body = "b".repeat(300_000);
    for (let index = 0; index < 36; index += 1) {
      writeFileSync(join(root, "user", `note-${String(index).padStart(2, "0")}.md`), body);
    }
    const world: ExternalWorld = { env: {}, home };
    const manifest = await scanExternalSource(world, scanInput(root, { include: ["user/"] }));
    expect(manifest.files).toHaveLength(34);
    expect(manifest.skipped.limit).toBe(2);
    expect(manifest.truncated).toBe(true);
  });
});

describe("device memory source read", () => {
  it("reads a relative file in chunks and refuses symlinks, escapes, markers, and oversize files", async () => {
    const { home } = tempHome();
    const root = join(home, "Aside");
    mkdirSync(join(root, "user"), { recursive: true });
    mkdirSync(join(root, "export"), { recursive: true });
    const large = "c".repeat(300_000);
    writeFileSync(join(root, "user", "notes.md"), "Staged notes.\n");
    writeFileSync(join(root, "user", "large.md"), large);
    writeFileSync(join(root, "user", "big.md"), "a".repeat(1_048_577));
    writeFileSync(join(root, "export", EXTERNAL_EXPORT_MARKER), "{}\n");
    writeFileSync(join(root, "export", "a.md"), "Export copy.\n");
    symlinkSync(join(root, "user", "notes.md"), join(root, "user", "link.md"));
    symlinkSync(join(root, "user"), join(root, "user-link"));
    const world: ExternalWorld = { env: {}, home };
    const base = { sourceId: "src_0123456789abcdef", root };

    const first = await readExternalSourceChunk(world, { ...base, path: "user/notes.md", offset: 0 });
    expect(Buffer.from(first.data, "base64").toString("utf8")).toBe("Staged notes.\n");
    expect(first.size).toBe(14);
    expect(first.nextOffset).toBe(14);

    const chunk = await readExternalSourceChunk(world, { ...base, path: "user/large.md", offset: 0 });
    expect(Buffer.from(chunk.data, "base64").length).toBe(262_144);
    expect(chunk.nextOffset).toBe(262_144);
    const rest = await readExternalSourceChunk(world, { ...base, path: "user/large.md", offset: chunk.nextOffset });
    expect(chunk.nextOffset + Buffer.from(rest.data, "base64").length).toBe(300_000);
    expect(rest.nextOffset).toBe(300_000);

    expect((await fails(readExternalSourceChunk(world, { ...base, path: "user/link.md", offset: 0 }))).code).toBe("forbidden");
    expect((await fails(readExternalSourceChunk(world, { ...base, path: "user-link/notes.md", offset: 0 }))).code).toBe("forbidden");
    expect((await fails(readExternalSourceChunk(world, { ...base, path: "../outside.md", offset: 0 }))).code).toBe("invalid_params");
    expect((await fails(readExternalSourceChunk(world, { ...base, path: "episodic/a.md", offset: 0 }))).code).toBe("forbidden");
    expect((await fails(readExternalSourceChunk(world, { ...base, path: ".git/a.md", offset: 0 }))).code).toBe("forbidden");
    expect((await fails(readExternalSourceChunk(world, { ...base, path: "export/a.md", offset: 0 }))).code).toBe("forbidden");
    expect((await fails(readExternalSourceChunk(world, { ...base, path: "user/big.md", offset: 0 }))).code).toBe("invalid_params");
    expect((await fails(readExternalSourceChunk(world, { ...base, path: "user/missing.md", offset: 0 }))).code).toBe("not_found");
    expect((await fails(readExternalSourceChunk(world, { ...base, root: "/etc", path: "passwd", offset: 0 }))).code).toBe("forbidden");
  });
});

describe("memory source request confinement", () => {
  it("rejects malformed include and exclude patterns", async () => {
    const { home } = tempHome();
    mkdirSync(join(home, "Aside"), { recursive: true });
    const outside = mkdtempSync(join(tmpdir(), "classify-source-outside-"));
    extraDirs.push(outside);
    const world: ExternalWorld = { env: {}, home };
    expect((await fails(scanExternalSource(world, scanInput(join(home, "Aside"), { include: ["../x"] })))).code).toBe("invalid_params");
    expect((await fails(scanExternalSource(world, scanInput(join(home, "Aside"), { exclude: ["/abs"] })))).code).toBe("invalid_params");
    expect((await fails(scanExternalSource(world, scanInput(outside)))).code).toBe("forbidden");
  });
});
