import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cohereNano, type NanoEngine } from "./nano.js";
import { replay } from "./registry.js";

const FAKE_ORT = `
const fs = require("node:fs");
const path = require("node:path");
const log = (line) => fs.appendFileSync(path.join(__dirname, "calls.log"), line + "\\n");
class Tensor {
  constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; }
}
const outputs = { preprocessor: ["features"], "encoder.int8": ["cross_k", "cross_v"], "decoder.int8": ["logits", "k", "v"] };
async function create(file, options) {
  const graph = path.basename(file, ".onnx");
  if (options.optimizedModelFilePath !== undefined) {
    log("save " + file);
    if (fs.existsSync(path.join(__dirname, "fail-save"))) throw new Error("cannot save " + graph);
    fs.writeFileSync(options.optimizedModelFilePath, "graph");
    fs.writeFileSync(path.join(path.dirname(options.optimizedModelFilePath), options.extra.session.optimized_model_external_initializers_file_name), "weights");
  } else log("open " + file);
  const tensor = (data, dims) => new Tensor("float32", data, dims);
  return {
    outputNames: outputs[graph],
    async run() {
      if (graph === "preprocessor") return { features: tensor([0], [1, 1, 128]) };
      if (graph === "encoder.int8") return { cross_k: tensor([0], [4, 1, 8, 1, 128]), cross_v: tensor([0], [4, 1, 8, 1, 128]) };
      return { logits: tensor([0, 0, 0, 1], [1, 1, 4]), k: tensor([0], [4, 1, 4, 1, 128]), v: tensor([0], [4, 1, 4, 1, 128]) };
    },
    async release() {},
  };
}
module.exports = { Tensor, InferenceSession: { create } };
`;

const VOCAB = ["<unk> 0", "<pad> 0", "▁ 0", "<|endoftext|> 0", "<|startofcontext|> 0", "<|startoftranscript|> 0", "<|pnc|> 0", "<|verbatim|> 0", "<|ko|> 0"].join("\n");
const GRAPHS = ["preprocessor", "encoder.int8", "decoder.int8"];

const folders: string[] = [];
const engines: NanoEngine[] = [];

afterEach(() => {
  for (const engine of engines.splice(0)) engine.stop();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function install(): { dataDir: string; model: string; ort: string } {
  const dataDir = mkdtempSync(join(tmpdir(), "classify-nano-worker-test-"));
  folders.push(dataDir);
  const model = join(dataDir, "voice", "cohere-nano");
  const ort = join(dataDir, "voice", "runtime", "node_modules", "onnxruntime-node");
  mkdirSync(model, { recursive: true });
  mkdirSync(ort, { recursive: true });
  for (const graph of GRAPHS) writeFileSync(join(model, `${graph}.onnx`), "original");
  writeFileSync(join(model, "vocab.txt"), VOCAB);
  writeFileSync(join(ort, "package.json"), JSON.stringify({ name: "onnxruntime-node", version: "0.0.0-test", main: "index.js" }));
  writeFileSync(join(ort, "index.js"), FAKE_ORT);
  return { dataDir, model, ort };
}

async function speak(engine: NanoEngine, bytes: number): Promise<void> {
  let text = "";
  for await (const chunk of engine.stream(replay([new Uint8Array(bytes)]), { language: "ko", signal: new AbortController().signal })) text += chunk.text;
  expect(text).toBe("");
}

async function utter(dataDir: string, bytes = 3200): Promise<void> {
  const engine = cohereNano({ dataDir, installed: () => Promise.resolve(true) });
  engines.push(engine);
  await speak(engine, bytes);
  engine.stop();
}

function calls(ort: string): string[] {
  const path = join(ort, "calls.log");
  const lines = existsSync(path) ? readFileSync(path, "utf8").trim().split("\n") : [];
  rmSync(path, { force: true });
  return lines;
}

describe("built-in speech-to-text worker", () => {
  it("prepares a memory-mapped copy once and loads it on every start", async () => {
    const { dataDir, model, ort } = install();
    await utter(dataDir);
    expect(calls(ort)).toEqual([
      ...GRAPHS.map((graph) => `save ${join(model, `${graph}.onnx`)}`),
      ...GRAPHS.map((graph) => `open ${join(model, "mapped", `${graph}.onnx`)}`),
    ]);
    expect(existsSync(join(model, "mapped", "encoder.int8.data"))).toBe(true);

    await utter(dataDir);
    expect(calls(ort)).toEqual(GRAPHS.map((graph) => `open ${join(model, "mapped", `${graph}.onnx`)}`));
  });

  it("opens the decoder again for each long chunk of one recording", async () => {
    const { dataDir, model, ort } = install();
    await utter(dataDir, 70 * 16_000 * 2);
    const lines = calls(ort);
    const opened = (graph: string) => lines.filter((line) => line === `open ${join(model, "mapped", `${graph}.onnx`)}`);
    expect(opened("decoder.int8")).toHaveLength(4);
    expect(opened("encoder.int8")).toHaveLength(1);
  });

  it("keeps one decoder across short recordings", async () => {
    const { dataDir, model, ort } = install();
    const engine = cohereNano({ dataDir, installed: () => Promise.resolve(true) });
    engines.push(engine);
    await speak(engine, 16_000);
    await speak(engine, 16_000);
    engine.stop();
    const lines = calls(ort);
    expect(lines.filter((line) => line === `open ${join(model, "mapped", "decoder.int8.onnx")}`)).toHaveLength(1);
  });

  it("prepares again when a source graph changes", async () => {
    const { dataDir, model, ort } = install();
    await utter(dataDir);
    calls(ort);
    utimesSync(join(model, "encoder.int8.onnx"), new Date(), new Date(Date.now() + 60_000));
    await utter(dataDir);
    expect(calls(ort).filter((line) => line.startsWith("save"))).toHaveLength(3);
  });

  it("loads the original graphs when the copy cannot be made", async () => {
    const { dataDir, model, ort } = install();
    writeFileSync(join(ort, "fail-save"), "");
    await utter(dataDir);
    expect(calls(ort).filter((line) => line.startsWith("open"))).toEqual(GRAPHS.map((graph) => `open ${join(model, `${graph}.onnx`)}`));
    expect(existsSync(join(model, "mapped"))).toBe(false);
  });
});
