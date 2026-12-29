import { mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { EXTERNAL_EXPORT_MARKER, defaultExternalIncludes, sha256Hex } from "./external.js";
import { readExternalSourceChunk, scanExternalSource, type ExternalWorld } from "./external-scan.js";

afterEach(() => {
  removeTempHomes();
});

function input(root: string, overrides: Partial<{ include: string[]; exclude: string[]; known: readonly { path: string; sha256: string; size: number; mtime: string }[] }> = {}) {
  return {
    sourceId: "src_0123456789abcdef",
    root,
    include: [],
    exclude: [],
    known: [],
    ...overrides,
  };
}

describe("external source kinds and scanning", () => {
  it("uses empty defaults for non-Aside kinds", () => {
    expect(defaultExternalIncludes("obsidian")).toEqual([]);
    expect(defaultExternalIncludes("folder")).toEqual([]);
    expect(defaultExternalIncludes("file")).toEqual([]);
    expect(defaultExternalIncludes("aside").length).toBeGreaterThan(0);
  });

  it("treats an empty include list as all Markdown files while keeping hard exclusions", async () => {
    const { home } = tempHome();
    const root = join(home, "Notes");
    mkdirSync(join(root, ".obsidian"), { recursive: true });
    mkdirSync(join(root, ".hidden"), { recursive: true });
    mkdirSync(join(root, "episodic"), { recursive: true });
    mkdirSync(join(root, "sub"), { recursive: true });
    mkdirSync(join(root, "export"), { recursive: true });
    writeFileSync(join(root, "visible.md"), "# Visible\n\nStaging host is heron-box.\n");
    writeFileSync(join(root, "sub", "note.markdown"), "Release train is on Thursday.\n");
    writeFileSync(join(root, "sub", "readme.txt"), "not markdown\n");
    writeFileSync(join(root, ".obsidian", "workspace.md"), "Obsidian hidden.\n");
    writeFileSync(join(root, ".hidden", "secret.md"), "Hidden dir.\n");
    writeFileSync(join(root, "episodic", "day.md"), "Episodic.\n");
    writeFileSync(join(root, "export", EXTERNAL_EXPORT_MARKER), "{}\n");
    writeFileSync(join(root, "export", "copy.md"), "Export copy.\n");
    writeFileSync(join(root, "secret.md"), "password = hunter2\n");
    symlinkSync(join(root, "visible.md"), join(root, "link.md"));
    const world: ExternalWorld = { env: {}, home };

    const scanned = await scanExternalSource(world, input("~/Notes"));
    expect(scanned.files.map((file) => file.path)).toEqual(["sub/note.markdown", "visible.md"]);
    expect(scanned.skipped.hidden).toBeGreaterThanOrEqual(2);
    expect(scanned.skipped.episodic).toBe(1);
    expect(scanned.skipped.symlink).toBe(1);
    expect(scanned.skipped.secret).toBe(1);
    expect(JSON.stringify(scanned)).not.toContain("hunter2");
    expect(JSON.stringify(scanned)).not.toContain("Obsidian hidden");
    expect(scanned.files.find((file) => file.path === "visible.md")?.sha256).toBe(
      sha256Hex("# Visible\n\nStaging host is heron-box.\n"),
    );
  });

  it("scans a single-file root as one manifest entry and removes it when renamed or deleted", async () => {
    const { home } = tempHome();
    const folder = join(home, "Notes");
    mkdirSync(folder, { recursive: true });
    const file = join(folder, "single.md");
    const body = "# Single\n\nRelease runner is blue.\n";
    writeFileSync(file, body);
    const world: ExternalWorld = { env: {}, home };

    const scanned = await scanExternalSource(world, input("~/Notes/single.md"));
    expect(scanned.files.map((entry) => entry.path)).toEqual(["single.md"]);
    expect(scanned.files[0]?.size).toBe(Buffer.byteLength(body));
    expect(scanned.removed).toEqual([]);
    const chunk = await readExternalSourceChunk(world, {
      sourceId: "src_0123456789abcdef",
      root: "~/Notes/single.md",
      path: "single.md",
      offset: 0,
    });
    expect(Buffer.from(chunk.data, "base64").toString("utf8")).toBe(body);
    const wrongPath = await readExternalSourceChunk(world, {
      sourceId: "src_0123456789abcdef",
      root: "~/Notes/single.md",
      path: "other.md",
      offset: 0,
    }).then(
      () => null,
      (error: unknown) => error,
    );
    expect((wrongPath as { code?: string } | null)?.code).toBe("not_found");

    const moved = join(folder, "renamed.md");
    renameSync(file, moved);
    const afterRename = await scanExternalSource(world, input("~/Notes/single.md", { known: scanned.files }));
    expect(afterRename.files).toEqual([]);
    expect(afterRename.removed).toEqual(["single.md"]);

    writeFileSync(file, body);
    const restored = await scanExternalSource(world, input("~/Notes/single.md"));
    rmSync(file);
    const afterDelete = await scanExternalSource(world, input("~/Notes/single.md", { known: restored.files }));
    expect(afterDelete.files).toEqual([]);
    expect(afterDelete.removed).toEqual(["single.md"]);
  });

  it("refuses a symlinked, non-Markdown, or oversize single-file root and roots outside home", async () => {
    const { home } = tempHome();
    const folder = join(home, "Notes");
    const outside = tempHome();
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "real.md"), "Real.\n");
    writeFileSync(join(folder, "notes.txt"), "Text.\n");
    writeFileSync(join(folder, "big.md"), "a".repeat(1_048_577));
    symlinkSync(join(folder, "real.md"), join(folder, "link.md"));
    writeFileSync(join(outside.home, "outside.md"), "Outside.\n");
    const world: ExternalWorld = { env: {}, home };
    const codeOf = async (promise: Promise<unknown>) =>
      (await promise.then(
        () => null,
        (error: unknown) => error,
      )) as { readonly code?: string } | null;

    expect((await codeOf(scanExternalSource(world, input("~/Notes/link.md"))))?.code).toBe("forbidden");
    expect((await codeOf(scanExternalSource(world, input("~/Notes/notes.txt"))))?.code).toBe("invalid_params");
    expect((await codeOf(scanExternalSource(world, input("~/Notes/big.md"))))?.code).toBe("invalid_params");
    expect((await codeOf(scanExternalSource(world, input(join(outside.home, "outside.md")))))?.code).toBe("forbidden");
  });

  it("refuses a single-file root inside an export folder", async () => {
    const { home } = tempHome();
    const exportDir = join(home, "Export");
    mkdirSync(exportDir, { recursive: true });
    writeFileSync(join(exportDir, EXTERNAL_EXPORT_MARKER), "{}\n");
    writeFileSync(join(exportDir, "note.md"), "Exported.\n");
    const world: ExternalWorld = { env: {}, home };
    const error = await scanExternalSource(world, input("~/Export/note.md")).then(
      () => null,
      (reason: unknown) => reason,
    );
    expect((error as { code?: string } | null)?.code).toBe("conflict");
  });
});
