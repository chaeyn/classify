import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { DeviceParams } from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { MethodError } from "../protocol/errors.js";
import { EXTERNAL_EXPORT_MARKER, sha256Hex } from "./external.js";
import type { ExternalWorld } from "./external-scan.js";
import { finishMemoryExport, MEMORY_EXPORT_PUT_CHUNK_BYTES, putMemoryExportFile } from "./export-device.js";
import { MEMORY_EXPORT_MARKER_KIND, MEMORY_EXPORT_MARKER_VERSION, memoryExportManifestHash } from "./export-render.js";

const homes: string[] = [];
const at = "2026-12-29T10:00:00.000Z";

afterEach(() => {
  for (const home of homes.splice(0)) makeWritable(home);
  removeTempHomes();
});

function makeWritable(path: string): void {
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(path);
  } catch {
    return;
  }
  if (stat.isSymbolicLink()) return;
  if (stat.isDirectory()) {
    try {
      chmodSync(path, 0o755);
    } catch {
      return;
    }
    for (const name of readdirSync(path)) makeWritable(join(path, name));
  } else {
    try {
      chmodSync(path, 0o644);
    } catch {
      return;
    }
  }
}

function makeWorld(): { readonly home: string; readonly world: ExternalWorld } {
  const { home } = tempHome();
  homes.push(home);
  return { home, world: { env: {}, home } };
}

function makeFile(path: string, content: string): { readonly path: string; readonly content: string; readonly sha256: string; readonly size: number } {
  return { path, content, sha256: sha256Hex(content), size: Buffer.byteLength(content, "utf8") };
}

function putParams(
  root: string,
  filePath: string,
  offset: number,
  data: Buffer,
  end: "more" | "last" | "abort",
): DeviceParams<"memory.export.put"> {
  return { targetId: "ext_0123456789abcdef", root, path: filePath, offset, data: data.toString("base64"), end };
}

async function upload(
  world: ExternalWorld,
  root: string,
  file: ReturnType<typeof makeFile>,
  chunkBytes = MEMORY_EXPORT_PUT_CHUNK_BYTES,
): Promise<void> {
  const bytes = Buffer.from(file.content, "utf8");
  if (bytes.length === 0) {
    await putMemoryExportFile(world, putParams(root, file.path, 0, bytes, "last"));
    return;
  }
  for (let offset = 0; offset < bytes.length; offset += chunkBytes) {
    const slice = bytes.subarray(offset, Math.min(offset + chunkBytes, bytes.length));
    const end = offset + slice.length >= bytes.length ? "last" : "more";
    await putMemoryExportFile(world, putParams(root, file.path, offset, slice, end));
  }
}

async function finish(
  world: ExternalWorld,
  root: string,
  files: readonly ReturnType<typeof makeFile>[],
  options: { readonly exportedAt?: string; readonly recordCount?: number } = {},
): Promise<{ readonly written: number; readonly unchanged: number; readonly removed: number }> {
  const params: DeviceParams<"memory.export.finish"> = {
    targetId: "ext_0123456789abcdef",
    root,
    exportedAt: options.exportedAt ?? at,
    recordCount: options.recordCount ?? files.length,
    manifestHash: memoryExportManifestHash(files),
    files: files.map((file) => ({ path: file.path, sha256: file.sha256, size: file.size })),
  };
  return finishMemoryExport(world, params);
}

async function fails(action: Promise<unknown>): Promise<MethodError> {
  const error = await action.then(
    () => new Error("expected a refusal"),
    (reason: unknown) => reason,
  );
  if (!(error instanceof MethodError)) throw error;
  return error;
}

function modeOf(path: string): number {
  return statSync(path).mode & 0o777;
}

function stagingEntries(root: string): string[] {
  return readdirSync(root).filter((name) => name.startsWith(".classify-export-tmp."));
}

interface MarkerFile {
  readonly kind: string;
  readonly version: number;
  readonly exportedAt: string;
  readonly recordCount: number;
  readonly manifestHash: string;
}

function readMarker(path: string): MarkerFile {
  return JSON.parse(readFileSync(path, "utf8")) as MarkerFile;
}

describe("device memory export put and finish", () => {
  it("uploads, finishes read-only files, reuses the marker when unchanged, and removes stale files", async () => {
    const { home, world } = makeWorld();
    const root = "~/Aside/Export";
    const rootAbs = join(home, "Aside", "Export");
    const global = makeFile("global/default.md", "# Classify memory: global/default\n\n- record one\n");
    const bot = makeFile("bot/scout.md", "# Classify memory: bot/scout\n\n- record two\n");

    await upload(world, root, global);
    const first = await finish(world, root, [global], { exportedAt: "2026-12-29T10:00:00.000Z", recordCount: 1 });
    expect(first).toEqual({ written: 1, unchanged: 0, removed: 0 });
    expect(readFileSync(join(rootAbs, "global", "default.md"), "utf8")).toBe(global.content);
    expect(modeOf(join(rootAbs, "global", "default.md"))).toBe(0o444);
    expect(modeOf(join(rootAbs, "global"))).toBe(0o555);
    expect(modeOf(rootAbs)).toBe(0o555);
    expect(stagingEntries(rootAbs)).toEqual([]);
    const marker = readMarker(join(rootAbs, EXTERNAL_EXPORT_MARKER));
    expect(marker).toEqual({
      kind: MEMORY_EXPORT_MARKER_KIND,
      version: MEMORY_EXPORT_MARKER_VERSION,
      exportedAt: "2026-12-29T10:00:00.000Z",
      recordCount: 1,
      manifestHash: memoryExportManifestHash([global]),
    });
    expect(modeOf(join(rootAbs, EXTERNAL_EXPORT_MARKER))).toBe(0o444);

    const markerBefore = readFileSync(join(rootAbs, EXTERNAL_EXPORT_MARKER), "utf8");
    const second = await finish(world, root, [global], { exportedAt: "2026-12-29T10:05:00.000Z", recordCount: 1 });
    expect(second).toEqual({ written: 0, unchanged: 1, removed: 0 });
    expect(readFileSync(join(rootAbs, EXTERNAL_EXPORT_MARKER), "utf8")).toBe(markerBefore);
    expect(modeOf(rootAbs)).toBe(0o555);

    await upload(world, root, bot);
    const third = await finish(world, root, [global, bot], { exportedAt: "2026-12-29T10:10:00.000Z", recordCount: 2 });
    expect(third).toEqual({ written: 1, unchanged: 1, removed: 0 });
    expect(readFileSync(join(rootAbs, "bot", "scout.md"), "utf8")).toBe(bot.content);
    expect(modeOf(join(rootAbs, "bot"))).toBe(0o555);
    const updatedMarker = readMarker(join(rootAbs, EXTERNAL_EXPORT_MARKER));
    expect(updatedMarker.exportedAt).toBe("2026-12-29T10:10:00.000Z");
    expect(updatedMarker.recordCount).toBe(2);
    expect(updatedMarker.manifestHash).toBe(memoryExportManifestHash([global, bot]));

    const fourth = await finish(world, root, [global], { exportedAt: "2026-12-29T10:15:00.000Z", recordCount: 1 });
    expect(fourth).toEqual({ written: 0, unchanged: 1, removed: 1 });
    expect(existsSync(join(rootAbs, "bot"))).toBe(false);
    expect(readMarker(join(rootAbs, EXTERNAL_EXPORT_MARKER)).exportedAt).toBe("2026-12-29T10:15:00.000Z");
    expect(modeOf(rootAbs)).toBe(0o555);
  });

  it("stages large files in 256 KiB pieces, rejects bad offsets, and aborts cleanly", async () => {
    const { home, world } = makeWorld();
    const root = "~/Aside/Export";
    const rootAbs = join(home, "Aside", "Export");
    const large = makeFile("global/default.md", `# Classify memory\n\n${"a".repeat(300_000)}\n`);
    const bytes = Buffer.from(large.content, "utf8");
    const first = await putMemoryExportFile(world, putParams(root, large.path, 0, bytes.subarray(0, MEMORY_EXPORT_PUT_CHUNK_BYTES), "more"));
    expect(first.bytes).toBe(MEMORY_EXPORT_PUT_CHUNK_BYTES);
    expect(modeOf(rootAbs)).toBe(0o555);
    const rest = bytes.subarray(MEMORY_EXPORT_PUT_CHUNK_BYTES);
    const second = await putMemoryExportFile(world, putParams(root, large.path, MEMORY_EXPORT_PUT_CHUNK_BYTES, rest, "last"));
    expect(second.bytes).toBe(bytes.length);
    const badOffset = await fails(putMemoryExportFile(world, putParams(root, large.path, 5, Buffer.from("x"), "more")));
    expect(badOffset.code).toBe("conflict");
    expect(stagingEntries(rootAbs)).toEqual([]);
    expect(modeOf(rootAbs)).toBe(0o555);

    await putMemoryExportFile(world, putParams(root, large.path, 0, bytes.subarray(0, MEMORY_EXPORT_PUT_CHUNK_BYTES), "more"));
    const aborted = await putMemoryExportFile(world, putParams(root, large.path, MEMORY_EXPORT_PUT_CHUNK_BYTES, Buffer.alloc(0), "abort"));
    expect(aborted).toEqual({ bytes: 0 });
    expect(stagingEntries(rootAbs)).toEqual([]);

    await upload(world, root, large, 100_000);
    const done = await finish(world, root, [large]);
    expect(done).toEqual({ written: 1, unchanged: 0, removed: 0 });
    expect(readFileSync(join(rootAbs, "global", "default.md"), "utf8")).toBe(large.content);
    expect(modeOf(join(rootAbs, "global", "default.md"))).toBe(0o444);
  });

  it("refuses oversize pieces, oversized files, bad paths, and plans over the manifest caps", async () => {
    const { home, world } = makeWorld();
    const root = "~/Aside/Export";
    const rootAbs = join(home, "Aside", "Export");
    const tooBig = Buffer.alloc(MEMORY_EXPORT_PUT_CHUNK_BYTES + 1, 97);
    expect((await fails(putMemoryExportFile(world, putParams(root, "global/default.md", 0, tooBig, "last")))).code).toBe(
      "invalid_params",
    );
    for (const path of ["globals/default.md", "global/other.md", "../escape.md", "bot/nested/a.md", "bot/a.txt"]) {
      expect((await fails(putMemoryExportFile(world, putParams(root, path, 0, Buffer.from("x"), "last")))).code).toBe(
        "invalid_params",
      );
    }
    const big = { path: "global/default.md", sha256: sha256Hex("x"), size: 10 * 1024 * 1024 + 1 };
    const overFile = await fails(
      finishMemoryExport(world, {
        targetId: "ext_0123456789abcdef",
        root,
        exportedAt: at,
        recordCount: 1,
        manifestHash: memoryExportManifestHash([big]),
        files: [big],
      }),
    );
    expect(overFile.code).toBe("invalid_params");
    expect(existsSync(rootAbs)).toBe(false);
    const files = Array.from({ length: 5_001 }, (_unused, index) => ({
      path: `bot/b${String(index)}.md`,
      sha256: "a".repeat(64),
      size: 0,
    }));
    const overCount = await fails(
      finishMemoryExport(world, {
        targetId: "ext_0123456789abcdef",
        root,
        exportedAt: at,
        recordCount: 5_001,
        manifestHash: memoryExportManifestHash(files),
        files,
      }),
    );
    expect(overCount.code).toBe("invalid_params");
    const badHash = await fails(
      finishMemoryExport(world, {
        targetId: "ext_0123456789abcdef",
        root,
        exportedAt: at,
        recordCount: 0,
        manifestHash: "f".repeat(64),
        files: [],
      }),
    );
    expect(badHash.code).toBe("invalid_params");
    expect(existsSync(rootAbs)).toBe(false);
  });

  it("confines roots to the home folder and refuses symlinks", async () => {
    const { home, world } = makeWorld();
    const other = tempHome();
    homes.push(other.home);
    mkdirSync(join(home, "Real"), { recursive: true });
    symlinkSync(join(home, "Real"), join(home, "LinkDir"));
    mkdirSync(join(other.home, "Export"), { recursive: true });

    for (const root of [join(other.home, "Export"), "~", "~/../Outside", "~/LinkDir/Export"]) {
      const error = await fails(finish(world, root, []));
      expect(error.code, root).toBe("forbidden");
      expect(error.message).not.toContain(home);
    }
    mkdirSync(join(home, "Target"), { recursive: true });
    symlinkSync(join(home, "Target"), join(home, "LinkRoot"));
    expect((await fails(putMemoryExportFile(world, putParams("~/LinkRoot", "global/default.md", 0, Buffer.from("x"), "last")))).code).toBe(
      "forbidden",
    );
  });

  it("refuses a non-empty root without the export marker and accepts an empty root or valid marker", async () => {
    const { home, world } = makeWorld();
    const root = "~/Aside/Export";
    const rootAbs = join(home, "Aside", "Export");
    mkdirSync(rootAbs, { recursive: true });
    writeFileSync(join(rootAbs, "notes.md"), "User notes.\n");
    const originalMode = modeOf(rootAbs);
    const refusedPut = await fails(putMemoryExportFile(world, putParams(root, "global/default.md", 0, Buffer.from("x"), "last")));
    expect(refusedPut.code).toBe("conflict");
    expect(refusedPut.message).not.toContain(home);
    const refusedFinish = await fails(finish(world, root, []));
    expect(refusedFinish.code).toBe("conflict");
    expect(readFileSync(join(rootAbs, "notes.md"), "utf8")).toBe("User notes.\n");
    expect(modeOf(rootAbs)).toBe(originalMode);

    const { home: emptyHome, world: emptyWorld } = makeWorld();
    mkdirSync(join(emptyHome, "Aside", "Export"), { recursive: true });
    const created = await finish(emptyWorld, "~/Aside/Export", [], { recordCount: 0 });
    expect(created).toEqual({ written: 0, unchanged: 0, removed: 0 });
    expect(readMarker(join(emptyHome, "Aside", "Export", EXTERNAL_EXPORT_MARKER))).toMatchObject({
      kind: MEMORY_EXPORT_MARKER_KIND,
      recordCount: 0,
      manifestHash: memoryExportManifestHash([]),
    });
    expect(modeOf(join(emptyHome, "Aside", "Export"))).toBe(0o555);
  });

  it("refuses symlinks in export subpaths and restores modes after a failure", async () => {
    const { home, world } = makeWorld();
    const root = "~/Aside/Export";
    const rootAbs = join(home, "Aside", "Export");
    const global = makeFile("global/default.md", "# Classify memory\n\n- record\n");
    await upload(world, root, global);
    await finish(world, root, [global]);
    mkdirSync(join(home, "Outside"), { recursive: true });
    writeFileSync(join(home, "Outside", "a.md"), "outside\n");
    const outsideMode = modeOf(join(home, "Outside", "a.md"));
    chmodSync(rootAbs, 0o755);
    symlinkSync(join(home, "Outside"), join(rootAbs, "bot"));
    const refusedDir = await fails(finish(world, root, [global]));
    expect(refusedDir.code).toBe("forbidden");
    expect(readFileSync(join(rootAbs, "global", "default.md"), "utf8")).toBe(global.content);
    expect(modeOf(join(rootAbs, "global", "default.md"))).toBe(0o444);
    expect(modeOf(join(rootAbs, "global"))).toBe(0o555);
    expect(modeOf(rootAbs)).toBe(0o555);

    chmodSync(rootAbs, 0o755);
    unlinkSync(join(rootAbs, "bot"));
    chmodSync(join(rootAbs, "global"), 0o755);
    symlinkSync(join(home, "Outside", "a.md"), join(rootAbs, "global", "evil.md"));
    const refusedFile = await fails(finish(world, root, [global]));
    expect(refusedFile.code).toBe("forbidden");
    expect(modeOf(rootAbs)).toBe(0o555);
    expect(modeOf(join(rootAbs, "global"))).toBe(0o555);
    expect(modeOf(join(home, "Outside", "a.md"))).toBe(outsideMode);
  });

  it("does not change permissions of directories or symlink targets on failure", async () => {
    const { home, world } = makeWorld();
    const root = "~/Aside/Export";
    const rootAbs = join(home, "Aside", "Export");
    const global = makeFile("global/default.md", "# Classify memory\n\n- record\n");
    await upload(world, root, global);
    await finish(world, root, [global]);
    chmodSync(rootAbs, 0o755);
    mkdirSync(join(rootAbs, "bot", "scout.md"), { recursive: true });
    chmodSync(join(rootAbs, "bot", "scout.md"), 0o700);
    const target = makeFile("bot/scout.md", "# Not a file\n");
    const refused = await fails(finish(world, root, [global, target]));
    expect(refused.code).toBe("conflict");
    expect(modeOf(join(rootAbs, "bot", "scout.md"))).toBe(0o700);
    expect(modeOf(join(rootAbs, "bot"))).toBe(0o555);
    expect(modeOf(rootAbs)).toBe(0o555);
    expect(stagingEntries(rootAbs)).toEqual([]);
  });

  it("rejects a staged file that does not match the manifest, cleans staging, and keeps the previous export", async () => {
    const { home, world } = makeWorld();
    const root = "~/Aside/Export";
    const rootAbs = join(home, "Aside", "Export");
    const first = makeFile("global/default.md", "# Classify memory\n\n- first\n");
    await upload(world, root, first);
    await finish(world, root, [first], { exportedAt: "2026-12-29T10:00:00.000Z" });

    const staged = makeFile("global/default.md", "# Classify memory\n\n- staged\n");
    const expected = makeFile("global/default.md", "# Classify memory\n\n- other\n");
    await upload(world, root, staged);
    expect(stagingEntries(rootAbs)).toHaveLength(1);
    const mismatch = await fails(finish(world, root, [expected]));
    expect(mismatch.code).toBe("conflict");
    expect(readFileSync(join(rootAbs, "global", "default.md"), "utf8")).toBe(first.content);
    expect(stagingEntries(rootAbs)).toEqual([]);
    expect(modeOf(join(rootAbs, "global", "default.md"))).toBe(0o444);
    expect(modeOf(rootAbs)).toBe(0o555);
    const marker = readMarker(join(rootAbs, EXTERNAL_EXPORT_MARKER));
    expect(marker.manifestHash).toBe(memoryExportManifestHash([first]));
  });

  it("replaces a changed file only after a staged upload with the manifest hash", async () => {
    const { home, world } = makeWorld();
    const root = "~/Aside/Export";
    const rootAbs = join(home, "Aside", "Export");
    const first = makeFile("global/default.md", "# Classify memory\n\n- first\n");
    const second = makeFile("global/default.md", "# Classify memory\n\n- second\n");
    await upload(world, root, first);
    await finish(world, root, [first]);
    await upload(world, root, second);
    const changed = await finish(world, root, [second], { exportedAt: "2026-12-29T10:20:00.000Z" });
    expect(changed).toEqual({ written: 1, unchanged: 0, removed: 0 });
    expect(readFileSync(join(rootAbs, "global", "default.md"), "utf8")).toBe(second.content);
    expect(modeOf(join(rootAbs, "global", "default.md"))).toBe(0o444);
    expect(stagingEntries(rootAbs)).toEqual([]);
    expect(readMarker(join(rootAbs, EXTERNAL_EXPORT_MARKER)).exportedAt).toBe("2026-12-29T10:20:00.000Z");
  });
});
