import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const CANORA_STUB = `
import { appendFileSync } from "node:fs";
const [model, runtime] = process.argv.slice(2);
appendFileSync(new URL("./canora-started", import.meta.url), JSON.stringify({ pid: process.pid, model, runtime }) + "\\n");
process.on("message", (request) => {
  appendFileSync(new URL("./canora-asked", import.meta.url), JSON.stringify({ ids: request.ids, voice: request.voice }) + "\\n");
  if (request.ids.length === 1) return process.send({ id: request.id, error: "bad phonemes" });
  process.send({ id: request.id, audio: new Uint8Array(request.ids.length * 2).fill(1) });
});
process.on("disconnect", () => process.exit(0));
`;

export function writeCanoraStub(folder: string): string {
  mkdirSync(folder, { recursive: true });
  const script = join(folder, "canora-stub.mjs");
  writeFileSync(script, CANORA_STUB);
  return script;
}

const NANO_STUB = `
import { appendFileSync } from "node:fs";
const [model, runtime] = process.argv.slice(2);
appendFileSync(new URL("./started", import.meta.url), JSON.stringify({ pid: process.pid, model, runtime, mmap: process.env.MALLOC_MMAP_THRESHOLD_ ?? null }) + "\\n");
process.send?.({ ready: true });
process.on("message", (request) => {
  const bytes = request.audio.byteLength;
  if (bytes === 6) return process.send({ id: request.id, error: "bad audio" });
  if (bytes === 8) return process.exit(9);
  if (bytes === 10) return setInterval(() => undefined, 1000);
  process.send({ id: request.id, text: " Heard " + bytes + " bytes" + (request.language ? " in " + request.language : "") + ". " });
});
process.on("disconnect", () => process.exit(0));
`;

export function writeNanoStub(folder: string): string {
  mkdirSync(folder, { recursive: true });
  const script = join(folder, "nano-stub.mjs");
  writeFileSync(script, NANO_STUB);
  return script;
}

const GPU_STUB = `
import { appendFileSync } from "node:fs";
const folder = process.argv[2];
const log = (name, value) => appendFileSync(folder + "/" + name, JSON.stringify(value) + "\\n");
log("gpu-started", { pid: process.pid });
let buffered = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (text) => {
  buffered += text;
  let newline = buffered.indexOf("\\n");
  while (newline >= 0) {
    const line = buffered.slice(0, newline).trim();
    buffered = buffered.slice(newline + 1);
    if (line.length > 0) handle(JSON.parse(line));
    newline = buffered.indexOf("\\n");
  }
});
function handle(request) {
  log("gpu-asked", { id: request.id, text: request.text, language: request.language });
  if (request.text.includes("fail")) return process.stdout.write(JSON.stringify({ id: request.id, error: "bad sentence" }) + "\\n");
  if (request.text.includes("crash")) return process.exit(9);
  if (request.text.includes("hang")) return;
  if (request.text.includes("partial")) {
    process.stdout.write(JSON.stringify({ id: request.id, audio: Buffer.alloc(3, 2).toString("base64"), rate: 24000, done: false }) + "\\n");
    return;
  }
  const audio = Buffer.alloc(request.text.length + 1, 1).toString("base64");
  process.stdout.write(JSON.stringify({ id: request.id, audio, rate: 24000, done: false }) + "\\n");
  process.stdout.write(JSON.stringify({ id: request.id, audio: Buffer.alloc(2, 3).toString("base64"), rate: 24000, done: true }) + "\\n");
}
process.stdin.on("end", () => process.exit(0));
`;

export function writeGpuStub(folder: string): { readonly command: string; readonly args: readonly string[] } {
  mkdirSync(folder, { recursive: true });
  const script = join(folder, "gpu-stub.mjs");
  writeFileSync(script, GPU_STUB);
  return { command: process.execPath, args: [script, folder] };
}
