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
