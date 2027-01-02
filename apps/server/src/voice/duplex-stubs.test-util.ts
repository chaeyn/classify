import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface DuplexSchedule {
  readonly loads?: "ok" | "fail";
  readonly start?: { readonly text?: string; readonly loud?: boolean };
  readonly startFail?: "exit" | "error";
  readonly frames?: readonly {
    readonly text?: string;
    readonly loud?: boolean;
    readonly crash?: boolean;
    readonly hang?: boolean;
    readonly done?: boolean;
  }[];
  readonly repeatLast?: boolean;
}

const DUPLEX_WORKER_STUB = `
import { appendFileSync, existsSync, readFileSync } from "node:fs";
const [schedulePath, logPath] = process.argv.slice(2);
const schedule = JSON.parse(readFileSync(schedulePath, "utf8"));
const log = (entry) => { if (logPath) appendFileSync(logPath, JSON.stringify(entry) + "\\n"); };
if (schedule.loads === "fail") { process.stderr.write("model load failed\\n"); process.exit(3); }
process.stdout.write(JSON.stringify({ ready: true }) + "\\n");
let frameIndex = 0;
let buffered = "";
function audioBase64(frame) {
  const samples = 3200;
  const buffer = Buffer.alloc(samples * 2);
  const amplitude = frame && frame.loud ? 1500 : 0;
  for (let index = 0; index < samples; index += 1) buffer.writeInt16LE(amplitude, index * 2);
  return buffer.toString("base64");
}
function reply(payload) { process.stdout.write(JSON.stringify(payload) + "\\n"); }
function handle(request) {
  if (request.type === "start") {
    log({ type: "start", card: request.card });
    if (schedule.startFail === "exit") process.exit(5);
    if (schedule.startFail === "error") { reply({ id: request.id, error: "prompt failed" }); return; }
    const start = schedule.start || {};
    reply({ id: request.id, text: start.text || "", audio: audioBase64(start) });
    return;
  }
  if (request.type === "frame") {
    const raw = Buffer.from(request.audio || "", "base64");
    log({ type: "frame", bytes: raw.byteLength, first: raw.readFloatLE(0) });
    const frames = schedule.frames || [];
    let frame = frames[Math.min(frameIndex, frames.length - 1)] || {};
    if (frameIndex >= frames.length && !schedule.repeatLast) frame = {};
    frameIndex += 1;
    if (frame.crash) process.exit(9);
    if (frame.hang) return;
    reply({ id: request.id, text: frame.text || "", audio: audioBase64(frame), done: frame.done === true });
    return;
  }
  if (request.type === "stop") { reply({ id: request.id, ok: true }); process.exit(0); }
  reply({ id: request.id, error: "unknown request" });
}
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
process.stdin.on("end", () => process.exit(0));
`;

export interface DuplexStub {
  readonly command: string;
  readonly args: readonly string[];
  readonly schedulePath: string;
  readonly logPath: string;
}

export function writeDuplexStub(
  folder: string,
  schedule: DuplexSchedule,
  name = "duplex-stub",
  schedulePatch?: Partial<DuplexSchedule>,
): DuplexStub {
  mkdirSync(folder, { recursive: true });
  const script = join(folder, `${name}.mjs`);
  writeFileSync(script, DUPLEX_WORKER_STUB);
  const schedulePath = join(folder, `${name}-schedule.json`);
  const logPath = join(folder, `${name}-log.jsonl`);
  writeFileSync(schedulePath, JSON.stringify({ ...schedule, ...schedulePatch }));
  return { command: process.execPath, args: [script, schedulePath, logPath], schedulePath, logPath };
}

export function writeDuplexHookScript(folder: string, name: string): string {
  mkdirSync(folder, { recursive: true });
  const script = join(folder, `hook-${name}.mjs`);
  writeFileSync(
    script,
    `
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
const [mode, logPath, sleepText, stderrText] = process.argv.slice(2);
const dataDir = process.env.CLASSIFY_DUPLEX_DATA_DIR || "";
const leasePath = dataDir + "/voice/duplex-lease.json";
const lease = existsSync(leasePath) ? readFileSync(leasePath, "utf8") : null;
const envKeys = Object.keys(process.env).sort();
appendFileSync(logPath, JSON.stringify({ mode, argv: process.argv.slice(2), leaseId: process.env.CLASSIFY_DUPLEX_LEASE_ID || null, dataDir, lease, envKeys, cwd: process.cwd() }) + "\\n");
if (stderrText) process.stderr.write(stderrText + "\\n");
if (sleepText) await new Promise((resolve) => setTimeout(resolve, Number(sleepText)));
if (mode === "failtwice") {
  const counter = logPath + ".count";
  let count = 0;
  try { count = Number(readFileSync(counter, "utf8")); } catch {}
  writeFileSync(counter, String(count + 1));
  process.exit(count >= 2 ? 0 : 1);
}
if (mode === "fail") process.exit(1);
if (mode === "crash") process.exit(2);
if (mode === "busy") process.exit(10);
process.exit(0);
`.trimStart(),
  );
  return script;
}

export function hookCommand(script: string, mode: string, logPath: string, sleepMs = 0, stderrText = ""): string[] {
  const args = [process.execPath, script, mode, logPath];
  if (sleepMs > 0 || stderrText.length > 0) args.push(String(sleepMs));
  if (stderrText.length > 0) args.push(stderrText);
  return args;
}
