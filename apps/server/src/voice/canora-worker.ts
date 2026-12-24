import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

interface OrtTensor {
  readonly data: ArrayLike<number>;
}
interface OrtSession {
  readonly outputNames: readonly string[];
  run(feeds: Record<string, OrtTensor>): Promise<Record<string, OrtTensor>>;
}
interface Ort {
  Tensor: new (type: string, data: unknown, dims: readonly number[]) => OrtTensor;
  InferenceSession: { create(path: string, options: object): Promise<OrtSession> };
}
interface Request {
  readonly id: number;
  readonly ids: readonly number[];
  readonly voice: string;
}

const STYLE = 256;
const OPTIONS = { intraOpNumThreads: 4, interOpNumThreads: 1, executionProviders: ["cpu"], enableCpuMemArena: false, enableMemPattern: false };

const [modelDir, runtimeDir] = process.argv.slice(2);
if (modelDir === undefined || runtimeDir === undefined || process.send === undefined) process.exit(2);
const ort = createRequire(join(runtimeDir, "node_modules", "classify.js"))("onnxruntime-node") as Ort;
const session = ort.InferenceSession.create(join(modelDir, "model_quantized.onnx"), OPTIONS);
session.catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(3);
});
const voices = new Map<string, Float32Array>();

function voice(name: string): Float32Array {
  let styles = voices.get(name);
  if (styles === undefined) {
    const file = readFileSync(join(modelDir ?? "", "voices", `${name}.bin`));
    styles = new Float32Array(file.buffer, file.byteOffset, Math.floor(file.byteLength / 4));
    voices.set(name, styles);
  }
  return styles;
}

async function speak(request: Request): Promise<Uint8Array> {
  const styles = voice(request.voice);
  const row = Math.min(Math.max(request.ids.length - 1, 0), styles.length / STYLE - 1);
  const model = await session;
  const out = await model.run({
    input_ids: new ort.Tensor("int64", BigInt64Array.from([0, ...request.ids, 0].map(BigInt)), [1, request.ids.length + 2]),
    style: new ort.Tensor("float32", styles.slice(row * STYLE, (row + 1) * STYLE), [1, STYLE]),
    speed: new ort.Tensor("float32", Float32Array.of(1), [1]),
  });
  const wave = out[model.outputNames[0] ?? ""]?.data;
  if (wave === undefined) throw new Error("the model gave no audio");
  const pcm = new Int16Array(wave.length);
  for (let i = 0; i < wave.length; i++) pcm[i] = Math.max(-32768, Math.min(32767, Math.round((wave[i] ?? 0) * 32767)));
  return new Uint8Array(pcm.buffer);
}

let queue = Promise.resolve();
process.on("message", (message: Request) => {
  queue = queue.then(async () => {
    try {
      process.send?.({ id: message.id, audio: await speak(message) });
    } catch (error) {
      process.send?.({ id: message.id, error: error instanceof Error ? error.message : String(error) });
    }
  });
});
process.on("disconnect", () => process.exit(0));
