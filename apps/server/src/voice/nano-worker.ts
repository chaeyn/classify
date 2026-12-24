import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { cpus } from "node:os";
import { join } from "node:path";

interface OrtTensor {
  readonly data: ArrayLike<number>;
  readonly dims: readonly number[];
}
type OrtFeeds = Record<string, OrtTensor>;
interface OrtSession {
  readonly outputNames: readonly string[];
  run(feeds: OrtFeeds): Promise<Record<string, OrtTensor>>;
  release(): Promise<void>;
}
interface Ort {
  Tensor: new (type: string, data: unknown, dims: readonly number[]) => OrtTensor;
  InferenceSession: { create(path: string, options: object): Promise<OrtSession> };
}
interface Request {
  readonly id: number;
  readonly audio: Uint8Array;
  readonly language: string | null;
}

const RATE = 16_000;
const MAX_CHUNK = 35 * RATE;
const KEEP_DECODER = 20 * RATE;
const EOT = 3;
const PEAK = 10 ** (-3 / 20);
const OPTIONS = { intraOpNumThreads: 4, interOpNumThreads: 1, executionProviders: ["cpu"], enableCpuMemArena: false, enableMemPattern: false };
const GRAPHS = ["preprocessor", "encoder.int8", "decoder.int8"] as const;
const MAPPED = "mapped";
const SCRATCH = ".mapped-";
const STAMP = "stamp.json";

const [modelDir = "", runtimeDir = "", mode] = process.argv.slice(2);
if (modelDir === "" || runtimeDir === "" || (mode !== "prepare" && process.send === undefined)) process.exit(2);
const runtime = createRequire(join(runtimeDir, "node_modules", "classify.js"));
const ort = runtime("onnxruntime-node") as Ort;
const mapped = join(modelDir, MAPPED);

function stamp(): string {
  const { version } = runtime("onnxruntime-node/package.json") as { version: string };
  const graphs = GRAPHS.map((graph) => {
    const { size, mtimeMs } = statSync(join(modelDir, `${graph}.onnx`));
    return [graph, size, mtimeMs];
  });
  return JSON.stringify({ cpu: `${process.platform}-${process.arch} ${cpus()[0]?.model ?? ""}`, onnxruntime: version, graphs });
}

async function prepare(): Promise<void> {
  for (const name of await readdir(modelDir)) if (name.startsWith(SCRATCH)) await rm(join(modelDir, name), { recursive: true, force: true });
  const scratch = await mkdtemp(join(modelDir, SCRATCH));
  for (const graph of GRAPHS) {
    const session = await ort.InferenceSession.create(join(modelDir, `${graph}.onnx`), {
      ...OPTIONS,
      optimizedModelFilePath: join(scratch, `${graph}.onnx`),
      extra: {
        session: {
          optimized_model_external_initializers_file_name: `${graph}.data`,
          optimized_model_external_initializers_min_size_in_bytes: "1024",
          save_external_prepacked_constant_initializers: "1",
        },
      },
    });
    await session.release();
  }
  await writeFile(join(scratch, STAMP), stamp());
  await rm(mapped, { recursive: true, force: true });
  await rename(scratch, mapped);
}

function mappedFolder(): string {
  const written = join(mapped, STAMP);
  if (!existsSync(written) || readFileSync(written, "utf8") !== stamp()) {
    const child = spawnSync(process.execPath, [process.argv[1] ?? "", modelDir, runtimeDir, "prepare"], { stdio: ["ignore", "ignore", "pipe"], encoding: "utf8" });
    if (child.status !== 0) throw new Error(child.stderr.trim().split("\n").at(-1) ?? "the prepare step failed");
  }
  return mapped;
}

let folder = "";

async function open(dir: string): Promise<OrtSession[]> {
  folder = dir;
  return Promise.all(GRAPHS.map((graph) => ort.InferenceSession.create(join(dir, `${graph}.onnx`), OPTIONS)));
}

async function openGraph(graph: string): Promise<OrtSession> {
  return ort.InferenceSession.create(join(folder, `${graph}.onnx`), OPTIONS);
}

async function sessions(): Promise<OrtSession[]> {
  try {
    return await open(mappedFolder());
  } catch (error) {
    process.stderr.write(`loading the original model, the memory-mapped copy failed: ${error instanceof Error ? error.message : String(error)}\n`);
    return open(modelDir);
  }
}

function samples(pcm: Uint8Array): Float32Array {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength - (pcm.byteLength % 2));
  const wav = new Float32Array(view.byteLength / 2);
  let peak = 0;
  for (let i = 0; i < wav.length; i++) {
    wav[i] = view.getInt16(2 * i, true) / 32768;
    peak = Math.max(peak, Math.abs(wav[i] ?? 0));
  }
  const gain = PEAK / (peak || 1);
  for (let i = 0; i < wav.length; i++) wav[i] = Math.round((wav[i] ?? 0) * gain * 32767) / 32768;
  return wav;
}

function split(wav: Float32Array): Float32Array[] {
  const out: Float32Array[] = [];
  const window = RATE / 10;
  let start = 0;
  while (wav.length - start > MAX_CHUNK) {
    const lo = start + 20 * RATE;
    const hi = start + MAX_CHUNK;
    let energy = 0;
    let best = Infinity;
    let quietest = 0;
    for (let i = lo; i < lo + window; i++) energy += (wav[i] ?? 0) ** 2;
    for (let i = lo; i + window <= hi; i++) {
      if (energy < best) {
        best = energy;
        quietest = i - lo;
      }
      if (i + window < hi) energy += (wav[i + window] ?? 0) ** 2 - (wav[i] ?? 0) ** 2;
    }
    const cut = lo + quietest + window / 2;
    out.push(wav.subarray(start, cut));
    start = cut;
  }
  out.push(wav.subarray(start));
  return out;
}

async function load(): Promise<{ readonly decode: (wav: Float32Array, language: string | null) => Promise<string> }> {
  const [pre, enc, initialDec] = await sessions();
  if (pre === undefined || enc === undefined || initialDec === undefined) throw new Error("the model did not load");
  let dec: OrtSession | null = initialDec;
  const pieces = readFileSync(join(modelDir, "vocab.txt"), "utf8")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => line.slice(0, line.lastIndexOf(" ")));
  const ids = new Map(pieces.map((piece, index) => [piece, index]));
  const token = (piece: string): number => {
    const found = ids.get(piece);
    if (found === undefined) throw new Error(`the vocabulary has no ${piece}`);
    return found;
  };
  const prefix = ["▁", "<|startofcontext|>", "<|startoftranscript|>", "<|pnc|>", "<|verbatim|>"].map(token);

  const detokenize = (tokens: readonly number[]): string => {
    const bytes: number[] = [];
    for (const t of tokens) {
      const piece = pieces[t] ?? "";
      if (piece.startsWith("<|") || piece === "<unk>" || piece === "<pad>") continue;
      if (piece.length === 6 && piece.startsWith("<0x") && piece.endsWith(">")) bytes.push(parseInt(piece.slice(3, 5), 16));
      else bytes.push(...Buffer.from(piece.replaceAll("▁", " ")));
    }
    return new TextDecoder().decode(Uint8Array.from(bytes)).trim();
  };

  const one = async (wav: Float32Array, prompt: readonly number[]): Promise<string> => {
    const keep = wav.length <= KEEP_DECODER;
    if (!keep && dec !== null) {
      const stale = dec;
      dec = null;
      await stale.release().catch(() => undefined);
    }
    const features = (await pre.run({ waveform: new ort.Tensor("float32", wav, [1, wav.length]) }))[pre.outputNames[0] ?? ""];
    if (features === undefined) throw new Error("the preprocessor gave no features");
    const encoded = await enc.run({ features });
    const [crossK, crossV] = enc.outputNames.slice(0, 2).map((name) => encoded[name]);
    if (crossK === undefined || crossV === undefined) throw new Error("the encoder gave no output");
    let pastK = new ort.Tensor("float32", new Float32Array(0), [4, 1, 4, 0, 128]);
    let pastV = pastK;
    let input = new ort.Tensor("int64", BigInt64Array.from(prompt.map(BigInt)), [1, prompt.length]);
    const decoder = dec ?? (await openGraph("decoder.int8"));
    dec = decoder;
    let completed = false;
    try {
      const [logitsName = "", keyName = "", valueName = ""] = decoder.outputNames;
      const tokens: number[] = [];
      const budget = Math.floor((wav.length / RATE) * 12) + 32;
      for (let step = 0; step < budget; step++) {
        const out = await decoder.run({ input_ids: input, past_k: pastK, past_v: pastV, cross_k: crossK, cross_v: crossV });
        const logits = out[logitsName];
        const nextK = out[keyName];
        const nextV = out[valueName];
        if (logits === undefined || nextK === undefined || nextV === undefined) throw new Error("the decoder gave no output");
        const vocab = logits.dims.at(-1) ?? 0;
        const base = logits.data.length - vocab;
        let best = 0;
        for (let i = 1; i < vocab; i++) if ((logits.data[base + i] ?? 0) > (logits.data[base + best] ?? 0)) best = i;
        pastK = nextK;
        pastV = nextV;
        if (best === EOT) break;
        tokens.push(best);
        input = new ort.Tensor("int64", BigInt64Array.of(BigInt(best)), [1, 1]);
      }
      const text = detokenize(tokens);
      completed = true;
      return text;
    } finally {
      if (!keep || !completed) {
        dec = null;
        await decoder.release().catch(() => undefined);
      }
    }
  };

  return {
    async decode(wav, language) {
      const prompt = [...prefix, ids.get(`<|${language ?? "ko"}|>`) ?? token("<|ko|>")];
      const parts: string[] = [];
      for (const chunk of split(wav)) {
        const text = await one(chunk, prompt);
        if (text.length > 0) parts.push(text);
      }
      return parts.join(" ");
    },
  };
}

function serve(): void {
  const model = load();
  model.then(
    () => {
      try {
        process.send?.({ ready: true });
      } catch {
        process.exit(0);
      }
    },
    (error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(3);
    },
  );

  let queue = Promise.resolve();
  process.on("message", (message: Request) => {
    queue = queue.then(async () => {
      try {
        const text = await (await model).decode(samples(message.audio), message.language);
        process.send?.({ id: message.id, text });
      } catch (error) {
        process.send?.({ id: message.id, error: error instanceof Error ? error.message : String(error) });
      }
    });
  });
  process.on("disconnect", () => process.exit(0));
}

if (mode === "prepare") {
  prepare().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
} else serve();
