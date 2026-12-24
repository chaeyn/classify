import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createInstaller, type Installer } from "./install.js";
import type { Pinned } from "./pinned.js";

const folders: string[] = [];
const servers: Server[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function folder(): string {
  const made = mkdtempSync(join(tmpdir(), "classify-install-test-"));
  folders.push(made);
  return made;
}

async function serveFiles(files: Map<string, Buffer>): Promise<{ url: string; hits: string[] }> {
  const hits: string[] = [];
  const server = createServer((request, response) => {
    const path = request.url ?? "";
    hits.push(path);
    const body = files.get(path);
    if (body === undefined) response.writeHead(404).end();
    else response.end(body);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`, hits };
}

function pinned(url: string, name: string, body: Buffer, rest: Partial<Pinned> = {}): Pinned {
  return {
    name,
    url: `${url}/${name}`,
    bytes: body.length,
    digest: { algorithm: "sha256", hex: createHash("sha256").update(body).digest("hex") },
    to: `cohere-nano/${name}`,
    ...rest,
  };
}

function tarball(): Buffer {
  const source = folder();
  mkdirSync(join(source, "package", "bin"), { recursive: true });
  mkdirSync(join(source, "package", "docs"), { recursive: true });
  writeFileSync(join(source, "package", "bin", "tool"), "binary");
  writeFileSync(join(source, "package", "docs", "big"), "not needed");
  writeFileSync(join(source, "package", "package.json"), "{}");
  return execFileSync("tar", ["-czf", "-", "-C", source, "package"]);
}

async function installed(installer: Installer): Promise<void> {
  await installer.start();
}

describe("built-in voice install", () => {
  it("downloads every pinned file with progress, checks it, and records it", async () => {
    const encoder = Buffer.alloc(300_000, 7);
    const vocab = Buffer.from("▁ 0\n");
    const files = await serveFiles(new Map([["/encoder.int8.onnx", encoder], ["/vocab.txt", vocab]]));
    const dataDir = folder();
    const installer = createInstaller({ dataDir, files: [pinned(files.url, "encoder.int8.onnx", encoder), pinned(files.url, "vocab.txt", vocab)] });
    await expect(installer.state()).resolves.toEqual({ phase: "missing" });
    const run = installer.start();
    await expect(installer.state()).resolves.toMatchObject({ phase: "installing" });
    await run;
    await expect(installer.state()).resolves.toEqual({ phase: "installed" });
    await expect(installer.installed()).resolves.toBe(true);
    expect(readFileSync(join(dataDir, "voice", "cohere-nano", "encoder.int8.onnx")).equals(encoder)).toBe(true);
    expect(readdirSync(join(dataDir, "voice")).sort()).toEqual(["builtin.json", "cohere-nano"]);
  });

  it("unpacks only the members it needs from an archive", async () => {
    const archive = tarball();
    const files = await serveFiles(new Map([["/runtime.tgz", archive]]));
    const dataDir = folder();
    const installer = createInstaller({
      dataDir,
      files: [pinned(files.url, "runtime.tgz", archive, { to: "runtime/node_modules/tool", unpack: { strip: 1, members: ["package/package.json", "package/bin"] } })],
    });
    await installed(installer);
    const target = join(dataDir, "voice", "runtime", "node_modules", "tool");
    expect(readFileSync(join(target, "bin", "tool"), "utf8")).toBe("binary");
    expect(existsSync(join(target, "package.json"))).toBe(true);
    expect(existsSync(join(target, "docs"))).toBe(false);
    expect(readdirSync(join(dataDir, "tmp", "voice"))).toEqual([]);
  });

  it("fails on a checksum mismatch, keeps nothing of that file, and resumes after the files already done", async () => {
    const good = Buffer.from("good");
    const files = new Map([["/vocab.txt", good], ["/encoder.int8.onnx", Buffer.from("evil")]]);
    const server = await serveFiles(files);
    const dataDir = folder();
    const expected = Buffer.from("real");
    const installer = createInstaller({
      dataDir,
      files: [pinned(server.url, "vocab.txt", good), pinned(server.url, "encoder.int8.onnx", expected)],
    });
    await installed(installer);
    await expect(installer.state()).resolves.toEqual({ phase: "failed", error: "encoder.int8.onnx: checksum mismatch" });
    await expect(installer.installed()).resolves.toBe(false);
    expect(existsSync(join(dataDir, "voice", "cohere-nano", "encoder.int8.onnx"))).toBe(false);
    expect(existsSync(join(dataDir, "voice", ".partial"))).toBe(false);

    files.set("/encoder.int8.onnx", expected);
    server.hits.length = 0;
    await installed(installer);
    await expect(installer.state()).resolves.toEqual({ phase: "installed" });
    expect(server.hits).toEqual(["/encoder.int8.onnx"]);
  });

  it("fails on a download that is not there or ends early", async () => {
    const body = Buffer.from("short");
    const server = await serveFiles(new Map([["/vocab.txt", body]]));
    const missing = createInstaller({ dataDir: folder(), files: [pinned(server.url, "decoder.int8.onnx", body)] });
    await installed(missing);
    await expect(missing.state()).resolves.toEqual({ phase: "failed", error: "decoder.int8.onnx: the download answered 404" });
    const early = createInstaller({ dataDir: folder(), files: [{ ...pinned(server.url, "vocab.txt", body), bytes: 99 }] });
    await installed(early);
    await expect(early.state()).resolves.toEqual({ phase: "failed", error: "vocab.txt: the download ended early" });
  });

  it("downloads a file again when its pinned version changes", async () => {
    const before = Buffer.from("v1");
    const after = Buffer.from("v2");
    const files = new Map([["/vocab.txt", before]]);
    const server = await serveFiles(files);
    const dataDir = folder();
    await installed(createInstaller({ dataDir, files: [pinned(server.url, "vocab.txt", before)] }));
    files.set("/vocab.txt", after);
    const newer = createInstaller({ dataDir, files: [pinned(server.url, "vocab.txt", after)] });
    await expect(newer.state()).resolves.toEqual({ phase: "missing" });
    await installed(newer);
    expect(readFileSync(join(dataDir, "voice", "cohere-nano", "vocab.txt"), "utf8")).toBe("v2");
  });

  it("keeps speech-to-text ready when an upgrade adds a text-to-speech model, fetches only that, and removes the old engine", async () => {
    const vocab = Buffer.from("▁ 0\n");
    const speech = Buffer.from("speech model");
    const server = await serveFiles(new Map([["/vocab.txt", vocab], ["/model_quantized.onnx", speech]]));
    const dataDir = folder();
    const nano = pinned(server.url, "vocab.txt", vocab);
    await installed(createInstaller({ dataDir, files: [nano] }));
    mkdirSync(join(dataDir, "voice", "supertonic"), { recursive: true });
    mkdirSync(join(dataDir, "voice", "sherpa-onnx", "bin"), { recursive: true });

    const upgraded = createInstaller({ dataDir, files: [nano, pinned(server.url, "model_quantized.onnx", speech, { to: "canora-korean/model_quantized.onnx" })] });
    await expect(upgraded.installed(["cohere-nano", "runtime"])).resolves.toBe(true);
    await expect(upgraded.installed(["canora-korean", "runtime"])).resolves.toBe(false);
    await expect(upgraded.state()).resolves.toEqual({ phase: "missing" });

    server.hits.length = 0;
    await installed(upgraded);
    expect(server.hits).toEqual(["/model_quantized.onnx"]);
    await expect(upgraded.installed(["canora-korean", "runtime"])).resolves.toBe(true);
    expect(readdirSync(join(dataDir, "voice")).sort()).toEqual(["builtin.json", "canora-korean", "cohere-nano"]);
  });

  it("says when this system has no built-in engine", async () => {
    const installer = createInstaller({ dataDir: folder(), files: null });
    await expect(installer.state()).resolves.toEqual({ phase: "unsupported" });
    await installer.start();
    await expect(installer.installed()).resolves.toBe(false);
  });

  it("prepares the speech model after a speech install", async () => {
    const nano = Buffer.from("nano");
    const runtime = Buffer.from("runtime");
    const server = await serveFiles(new Map([["/nano", nano], ["/runtime", runtime]]));
    const calls: string[] = [];
    const installer = createInstaller({
      dataDir: folder(),
      files: [
        pinned(server.url, "nano", nano),
        pinned(server.url, "runtime", runtime, { to: "runtime/node_modules/tool" }),
      ],
      prepare: () => {
        calls.push("prepare");
        return Promise.resolve();
      },
    });
    await installed(installer);
    await expect(installer.state()).resolves.toEqual({ phase: "installed" });
    expect(calls).toEqual(["prepare"]);
  });

  it("keeps the install when the prepare step fails", async () => {
    const nano = Buffer.from("nano");
    const runtime = Buffer.from("runtime");
    const server = await serveFiles(new Map([["/nano", nano], ["/runtime", runtime]]));
    const installer = createInstaller({
      dataDir: folder(),
      files: [
        pinned(server.url, "nano", nano),
        pinned(server.url, "runtime", runtime, { to: "runtime/node_modules/tool" }),
      ],
      prepare: () => Promise.reject(new Error("no prepare")),
    });
    await installed(installer);
    await expect(installer.state()).resolves.toEqual({ phase: "installed" });
  });
});

describe("GPU text-to-speech install", () => {
  function gpuFiles(url: string, body: Buffer, name = "model.safetensors"): Pinned {
    return pinned(url, name, body, { to: `gpu-tts/${name}` });
  }

  it("says unsupported without GPU config or on a machine without a GPU", async () => {
    const plain = createInstaller({ dataDir: folder(), files: [] });
    await expect(plain.gpuState()).resolves.toEqual({
      phase: "unsupported",
      error: "GPU text-to-speech is not supported on this platform.",
    });
    await plain.startGpu();
    await expect(plain.installedGpu()).resolves.toBe(false);

    const unsupported = createInstaller({
      dataDir: folder(),
      files: [],
      gpu: { files: [], available: () => Promise.resolve(false) },
    });
    await expect(unsupported.gpuState()).resolves.toEqual({
      phase: "unsupported",
      error: "No supported NVIDIA GPU was found on this machine.",
    });
    await unsupported.startGpu();
    await expect(unsupported.gpuState()).resolves.toEqual({
      phase: "unsupported",
      error: "No supported NVIDIA GPU was found on this machine.",
    });
  });

  it("downloads the GPU pack, runs the runtime prepare step, and reports progress", async () => {
    const model = Buffer.alloc(200_000, 5);
    const config = Buffer.from("{}");
    const server = await serveFiles(new Map([["/model.safetensors", model], ["/config.json", config]]));
    const calls: string[] = [];
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const dataDir = folder();
    const installer = createInstaller({
      dataDir,
      files: [],
      gpu: {
        files: [gpuFiles(server.url, model), gpuFiles(server.url, config, "config.json")],
        available: () => Promise.resolve(true),
        prepare: async () => {
          calls.push("prepare");
          await held;
        },
      },
    });
    await expect(installer.gpuState()).resolves.toEqual({ phase: "missing" });
    const run = installer.startGpu();
    await expect.poll(() => installer.gpuState()).toMatchObject({ phase: "installing" });
    await expect.poll(() => calls).toEqual(["prepare"]);
    expect(await installer.gpuState()).toMatchObject({ phase: "installing" });
    expect(await installer.installedGpu()).toBe(false);
    release();
    await run;
    await expect(installer.gpuState()).resolves.toEqual({ phase: "installed" });
    await expect(installer.installedGpu()).resolves.toBe(true);
    expect(readFileSync(join(dataDir, "voice", "gpu-tts", "model.safetensors")).equals(model)).toBe(true);
    expect(existsSync(join(dataDir, "voice", ".partial-gpu"))).toBe(false);
  });

  it("fails on a GPU pack checksum mismatch, resumes missing files, and reruns a failed prepare", async () => {
    const model = Buffer.from("real model");
    const prepare = Buffer.from("prepare");
    const files = new Map([["/model.safetensors", Buffer.from("evil model")], ["/prepare", prepare]]);
    const server = await serveFiles(files);
    const dataDir = folder();
    let failPrepare = true;
    const installer = createInstaller({
      dataDir,
      files: [],
      gpu: {
        files: [gpuFiles(server.url, model), gpuFiles(server.url, prepare, "prepare")],
        available: () => Promise.resolve(true),
        prepare: () => (failPrepare ? Promise.reject(new Error("no python")) : Promise.resolve()),
      },
    });
    await installer.startGpu();
    await expect(installer.gpuState()).resolves.toEqual({ phase: "failed", error: "model.safetensors: checksum mismatch" });
    expect(existsSync(join(dataDir, "voice", "gpu-tts", "model.safetensors"))).toBe(false);

    files.set("/model.safetensors", model);
    server.hits.length = 0;
    await installer.startGpu();
    await expect(installer.gpuState()).resolves.toEqual({ phase: "failed", error: "no python" });
    expect(server.hits).toEqual(["/model.safetensors", "/prepare"]);

    failPrepare = false;
    server.hits.length = 0;
    await installer.startGpu();
    await expect(installer.gpuState()).resolves.toEqual({ phase: "installed" });
    expect(server.hits).toEqual([]);
  });

  it("fails when there is not enough disk space for the GPU pack", async () => {
    const model = Buffer.from("gpu model");
    const server = await serveFiles(new Map([["/model.safetensors", model]]));
    const installer = createInstaller({
      dataDir: folder(),
      files: [],
      gpu: {
        files: [gpuFiles(server.url, model)],
        available: () => Promise.resolve(true),
        freeBytes: () => Promise.resolve(1024),
      },
    });
    await installer.startGpu();
    await expect(installer.gpuState()).resolves.toEqual({
      phase: "failed",
      error: "the GPU text-to-speech pack needs 8 GB of free disk space",
    });
    expect(server.hits).toEqual([]);
  });

  it("keeps the built-in and GPU installs independent when started together", async () => {
    const nano = Buffer.from("nano");
    const model = Buffer.from("gpu model");
    const server = await serveFiles(new Map([["/nano", nano], ["/model.safetensors", model]]));
    const installer = createInstaller({
      dataDir: folder(),
      files: [pinned(server.url, "nano", nano)],
      gpu: {
        files: [gpuFiles(server.url, model)],
        available: () => Promise.resolve(true),
      },
    });
    await Promise.all([installer.start(), installer.startGpu()]);
    await expect(installer.state()).resolves.toEqual({ phase: "installed" });
    await expect(installer.gpuState()).resolves.toEqual({ phase: "installed" });
  });
});
