import { describe, expect, it } from "vitest";
import type { ExternalWorld } from "./external-scan.js";
import { probeSourceProviders, type ProbeCommandResult, type SourceProbeDeps } from "./source-probe.js";

function world(overrides: Partial<ExternalWorld> = {}): ExternalWorld {
  return { env: { HOME: "/home/test-box", PATH: "" }, home: "/home/test-box", platform: "linux", ...overrides };
}

function deps(input: Partial<SourceProbeDeps> & { readonly paths?: readonly string[]; readonly commands?: Readonly<Record<string, ProbeCommandResult>>; readonly bin?: Readonly<Record<string, string>> } = {}): SourceProbeDeps {
  const paths = new Set(input.paths ?? []);
  return {
    pathExists: (path) => Promise.resolve(paths.has(path)),
    readText: (path) => Promise.resolve(paths.has(path) ? `<plist><dict><key>CFBundleShortVersionString</key><string>1.2.3</string></dict></plist>` : null),
    runCommand: (command) => Promise.resolve(input.commands?.[command] ?? { exitCode: 1, stdout: "" }),
    findOnPath: (binary) => Promise.resolve(input.bin?.[binary] ?? null),
    ...(input.readText === undefined ? {} : { readText: input.readText }),
    ...(input.runCommand === undefined ? {} : { runCommand: input.runCommand }),
    ...(input.findOnPath === undefined ? {} : { findOnPath: input.findOnPath }),
    ...(input.pathExists === undefined ? {} : { pathExists: input.pathExists }),
  };
}

describe("source provider probe", () => {
  it("detects Aside from the macOS Info.plist or the aside --version CLI", async () => {
    const plistWorld = world({
      platform: "darwin",
      asideInfoPaths: ["/Applications/Aside.app/Contents/Info.plist"],
    });
    const installed = await probeSourceProviders(plistWorld, deps({ paths: ["/Applications/Aside.app/Contents/Info.plist"] }));
    expect(installed.kinds.find((kind) => kind.kind === "aside")).toEqual({
      kind: "aside",
      available: true,
      version: "1.2.3",
      reason: null,
    });

    const cli = await probeSourceProviders(
      world(),
      deps({ commands: { aside: { exitCode: 0, stdout: "aside 0.9.1\n" } } }),
    );
    expect(cli.kinds.find((kind) => kind.kind === "aside")).toEqual({
      kind: "aside",
      available: true,
      version: "aside 0.9.1",
      reason: null,
    });

    const missing = await probeSourceProviders(world(), deps());
    expect(missing.kinds.find((kind) => kind.kind === "aside")).toEqual({
      kind: "aside",
      available: false,
      version: null,
      reason: "not_installed",
    });
  });

  it("detects Obsidian on macOS from the app bundle or PATH and on Linux from PATH or the config folder", async () => {
    const macBundle = await probeSourceProviders(
      world({ platform: "darwin" }),
      deps({ paths: ["/Applications/Obsidian.app", "/Applications/Obsidian.app/Contents/Info.plist"] }),
    );
    expect(macBundle.kinds.find((kind) => kind.kind === "obsidian")).toEqual({
      kind: "obsidian",
      available: true,
      version: "1.2.3",
      reason: null,
    });

    const macHomeBundle = await probeSourceProviders(
      world({ platform: "darwin" }),
      deps({ paths: ["/home/test-box/Applications/Obsidian.app", "/home/test-box/Applications/Obsidian.app/Contents/Info.plist"] }),
    );
    expect(macHomeBundle.kinds.find((kind) => kind.kind === "obsidian")?.available).toBe(true);

    const macBinary = await probeSourceProviders(
      world({ platform: "darwin" }),
      deps({
        bin: { obsidian: "/usr/local/bin/obsidian" },
        commands: { obsidian: { exitCode: 0, stdout: "Obsidian 1.6.7\n" } },
      }),
    );
    expect(macBinary.kinds.find((kind) => kind.kind === "obsidian")).toEqual({
      kind: "obsidian",
      available: true,
      version: "Obsidian 1.6.7",
      reason: null,
    });

    const macMissing = await probeSourceProviders(world({ platform: "darwin" }), deps());
    expect(macMissing.kinds.find((kind) => kind.kind === "obsidian")).toEqual({
      kind: "obsidian",
      available: false,
      version: null,
      reason: "not_installed",
    });

    const linuxBinary = await probeSourceProviders(
      world(),
      deps({ bin: { obsidian: "/usr/bin/obsidian" } }),
    );
    expect(linuxBinary.kinds.find((kind) => kind.kind === "obsidian")).toEqual({
      kind: "obsidian",
      available: true,
      version: null,
      reason: null,
    });

    const linuxConfig = await probeSourceProviders(
      world(),
      deps({ paths: ["/home/test-box/.config/obsidian/obsidian.json"] }),
    );
    expect(linuxConfig.kinds.find((kind) => kind.kind === "obsidian")).toEqual({
      kind: "obsidian",
      available: true,
      version: null,
      reason: null,
    });

    const linuxMissing = await probeSourceProviders(world(), deps());
    expect(linuxMissing.kinds.find((kind) => kind.kind === "obsidian")).toEqual({
      kind: "obsidian",
      available: false,
      version: null,
      reason: "not_installed",
    });

    const otherPlatform = await probeSourceProviders(world({ platform: "win32" }), deps());
    expect(otherPlatform.kinds.find((kind) => kind.kind === "obsidian")).toEqual({
      kind: "obsidian",
      available: false,
      version: null,
      reason: "device_unsupported",
    });
  });

  it("always reports folder and file sources as available in a stable four-kind order", async () => {
    const result = await probeSourceProviders(world(), deps());
    expect(result.kinds.map((kind) => kind.kind)).toEqual(["aside", "obsidian", "folder", "file"]);
    expect(result.kinds.filter((kind) => kind.kind === "folder" || kind.kind === "file")).toEqual([
      { kind: "folder", available: true, version: null, reason: null },
      { kind: "file", available: true, version: null, reason: null },
    ]);
  });
});
