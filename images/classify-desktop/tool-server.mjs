import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import http from "node:http";

const PORT = 47100;
const MAX_BODY = 1_000_000;

function run(command, args, stdin = "") {
  return new Promise((resolve) => {
    const child = spawn(command, args, { shell: false, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      resolve({ code: 1, stdout, stderr: `${stderr}${error.message}` });
    });
    child.on("close", (code) => {
      resolve({ code: code ?? 1, stdout, stderr });
    });
    child.stdin.end(stdin);
  });
}

function send(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function snapshot(body) {
  const args = ["snapshot"];
  if (body.skeleton === true) args.push("--skeleton");
  if (typeof body.root === "string" && body.root.length > 0) args.push("--root", body.root);
  const ran = await run("agent-desktop", args);
  return { ok: ran.code === 0, text: ran.stdout || ran.stderr, fallback: false };
}

async function act(body) {
  const action = typeof body.action === "string" ? body.action : "click";
  if (!/^[a-z0-9-]+$/.test(action)) return { ok: false, text: "unknown action", fallback: false };
  const args = [action];
  if (typeof body.ref === "string" && body.ref.length > 0) args.push("--ref", body.ref);
  const text = typeof body.text === "string" ? body.text : typeof body.value === "string" ? body.value : "";
  let stdin = "";
  if (text.length > 0) {
    args.push("--stdin");
    stdin = text;
  }
  const ran = await run("agent-desktop", args, stdin);
  return { ok: ran.code === 0, text: ran.stdout || ran.stderr, fallback: false };
}

async function click(body) {
  const x = numberArg(body.x);
  const y = numberArg(body.y);
  if (x === null || y === null) return { ok: false, text: "click needs x and y", fallback: true };
  const ran = await run("xdotool", ["mousemove", "--sync", String(x), String(y), "click", "1"]);
  return { ok: ran.code === 0, text: ran.code === 0 ? "clicked" : ran.stderr, fallback: true };
}

async function drag(body) {
  const x = numberArg(body.x);
  const y = numberArg(body.y);
  const x2 = numberArg(body.x2);
  const y2 = numberArg(body.y2);
  if (x === null || y === null || x2 === null || y2 === null) return { ok: false, text: "drag needs coordinates", fallback: true };
  const ran = await run("xdotool", [
    "mousemove",
    String(x),
    String(y),
    "mousedown",
    "1",
    "mousemove",
    String(x2),
    String(y2),
    "mouseup",
    "1",
  ]);
  return { ok: ran.code === 0, text: ran.code === 0 ? "dragged" : ran.stderr, fallback: true };
}

async function typeText(body) {
  const text = typeof body.text === "string" ? body.text : "";
  await writeFile("/tmp/maru-type.txt", text, { mode: 0o600 });
  const ran = await run("xdotool", ["type", "--file", "/tmp/maru-type.txt", "--delay", "12"]);
  return { ok: ran.code === 0, text: ran.code === 0 ? "typed" : ran.stderr, fallback: true };
}

async function pressKey(body) {
  const key = typeof body.key === "string" ? body.key : "";
  if (!/^[A-Za-z0-9_:+-]{1,64}$/.test(key)) return { ok: false, text: "key is not allowed", fallback: true };
  const ran = await run("xdotool", ["key", "--", key]);
  return { ok: ran.code === 0, text: ran.code === 0 ? "keyed" : ran.stderr, fallback: true };
}

async function scroll(body) {
  const x = numberArg(body.x);
  const y = numberArg(body.y);
  const dy = numberArg(body.dy) ?? -1;
  if (x === null || y === null) return { ok: false, text: "scroll needs x and y", fallback: true };
  const button = dy < 0 ? "5" : "4";
  const ran = await run("xdotool", ["mousemove", String(x), String(y), "click", button]);
  return { ok: ran.code === 0, text: ran.code === 0 ? "scrolled" : ran.stderr, fallback: true };
}

async function screenshot() {
  const ran = await run("import", ["-window", "root", "png:/tmp/maru-screen.png"]);
  if (ran.code !== 0) return { ok: false, text: ran.stderr || "screenshot failed", fallback: true };
  const bytes = await readFile("/tmp/maru-screen.png");
  return { ok: true, text: "png", imageBase64: bytes.toString("base64"), scale: 1, fallback: true };
}

async function shell(body) {
  const command = typeof body.command === "string" ? body.command : "";
  if (command.length === 0) return { ok: false, text: "command is required", fallback: false };
  const ran = await run("sh", ["-c", command]);
  return { ok: ran.code === 0, text: ran.stdout || ran.stderr, fallback: false };
}

function numberArg(value) {
  if (typeof value === "number" && Number.isInteger(value)) return value;
  if (typeof value === "string" && /^-?\d+$/.test(value)) return Number(value);
  return null;
}

const HANDLERS = {
  snapshot,
  act,
  click,
  drag,
  type: typeText,
  key: pressKey,
  scroll,
  screenshot,
  shell,
};

const server = http.createServer((req, res) => {
  void handle(req, res);
});

async function handle(req, res) {
  if (req.method !== "POST" || req.url !== "/call") {
    send(res, 404, { ok: false, text: "not found" });
    return;
  }
  const raw = await readBody(req);
  if (raw === null) {
    send(res, 413, { ok: false, text: "body is too large" });
    return;
  }
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    send(res, 400, { ok: false, text: "body is not json" });
    return;
  }
  const name = typeof body.name === "string" ? body.name : "";
  const args = body.arguments && typeof body.arguments === "object" ? body.arguments : body;
  const handler = HANDLERS[name];
  if (handler === undefined) {
    send(res, 400, { ok: false, text: "unknown tool" });
    return;
  }
  try {
    send(res, 200, await handler(args));
  } catch (error) {
    const message = error instanceof Error ? error.message : "tool failed";
    send(res, 500, { ok: false, text: message });
  }
}

server.listen(PORT, "127.0.0.1");
