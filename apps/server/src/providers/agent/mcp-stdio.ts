import { createInterface } from "node:readline";
import { createConnection } from "node:net";

const socketPath = process.env.CLASSIFY_MCP_SOCKET;
if (socketPath === undefined || socketPath.length === 0) {
  process.stderr.write("CLASSIFY_MCP_SOCKET is missing\n");
  process.exit(1);
}

const socket = createConnection(socketPath);
let open = false;
const waiting: string[] = [];
let pendingWrites = 0;
let exitCode: number | null = null;

function exitWhenDrained(code: number): void {
  exitCode = code;
  if (pendingWrites === 0) process.exit(code);
}

socket.on("connect", () => {
  open = true;
  for (const line of waiting) writeSocket(line);
  waiting.length = 0;
});
socket.on("error", () => {
  exitWhenDrained(1);
});
socket.on("close", () => {
  exitWhenDrained(0);
});

const inbound = createInterface({ input: process.stdin });
inbound.on("line", (line) => {
  if (line.trim() === "") return;
  if (!open) waiting.push(line);
  else writeSocket(line);
});
process.stdin.on("close", () => {
  socket.end();
});

const outbound = createInterface({ input: socket });
outbound.on("line", (line) => {
  if (line.trim() === "") return;
  pendingWrites += 1;
  process.stdout.write(`${line}\n`, () => {
    pendingWrites -= 1;
    if (pendingWrites === 0 && exitCode !== null) process.exit(exitCode);
  });
});

function writeSocket(line: string): void {
  socket.write(`${line}\n`);
}
