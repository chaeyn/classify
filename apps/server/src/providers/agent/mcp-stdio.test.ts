import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("./mcp-stdio.ts", import.meta.url));
const dirs: string[] = [];
const children: ChildProcessWithoutNullStreams[] = [];

afterEach(() => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("mcp-stdio", () => {
  it("writes the last response before it exits when the socket closes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "classify-mcp-stdio-"));
    dirs.push(dir);
    const socket = join(dir, "mcp.sock");
    const response = JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "x".repeat(1_000_000) }] } });
    const closed = new Promise<void>((resolve) => {
      const server = createServer((connection) => {
        connection.write(`${response}\n`, () => {
          connection.end();
          resolve();
        });
      });
      server.listen(socket);
      server.unref();
    });
    const child = spawn(process.execPath, [SCRIPT], {
      env: { ...process.env, CLASSIFY_MCP_SOCKET: socket },
      stdio: ["pipe", "pipe", "pipe"],
    });
    children.push(child);
    const exited = new Promise<number | null>((resolve) => {
      child.once("exit", (code) => {
        resolve(code);
      });
    });
    let isExited = false;
    void exited.then(() => {
      isExited = true;
    });
    child.stdout.pause();
    await closed;
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(isExited).toBe(false);
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    child.stdout.resume();
    expect(await exited).toBe(0);
    expect(Buffer.concat(chunks).toString("utf8")).toBe(`${response}\n`);
  });
});
