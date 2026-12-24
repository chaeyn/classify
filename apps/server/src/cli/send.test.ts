import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MESSAGE_ATTACHMENTS_MAX } from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { TURN_TOKEN_ENV } from "../approvals/constants.js";
import { parseSendArgs, runSend } from "./send.js";

describe("classify send arguments", () => {
  it("tells a plain post from a progress line", () => {
    expect(parseSendArgs(["Two", "meetings"])).toEqual({ text: "Two meetings", post: "message" });
    expect(parseSendArgs(["--progress", "Reading", "mail"])).toEqual({ text: "Reading mail", post: "progress" });
    expect(parseSendArgs(["--quiet"])).toEqual({ text: "", post: "quiet" });
  });

  it("sends a file with no text as the file alone", () => {
    expect(parseSendArgs(["--file", "out/sheet.pdf"])).toEqual({ text: "", post: "file", files: ["out/sheet.pdf"] });
    expect(parseSendArgs(["--file", "sheet.pdf", "Week", "two"])).toEqual({ text: "Week two", post: "file", files: ["sheet.pdf"] });
  });

  it("takes --file more than once, in order, for one message", () => {
    expect(parseSendArgs(["--file", "a.png", "--file=b.png", "Two", "--file", "c.png", "shots"])).toEqual({
      text: "Two shots",
      post: "file",
      files: ["a.png", "b.png", "c.png"],
    });
  });

  it("refuses more files than one message holds", () => {
    const argv = Array.from({ length: MESSAGE_ATTACHMENTS_MAX + 1 }, (_, index) => ["--file", `${String(index)}.png`]).flat();
    expect(() => parseSendArgs(argv)).toThrow(`at most ${String(MESSAGE_ATTACHMENTS_MAX)} files in one message`);
    expect(parseSendArgs(argv.slice(2))).toMatchObject({ post: "file" });
  });
});

describe("classify send to an older server", () => {
  const dirs: string[] = [];
  const servers: Server[] = [];

  afterEach(async () => {
    for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  async function olderServer(): Promise<{ socketPath: string; bodies: unknown[] }> {
    const dir = mkdtempSync(join(tmpdir(), "classify-send-old-"));
    dirs.push(dir);
    const socketPath = join(dir, "daemon.sock");
    const bodies: unknown[] = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { params: Record<string, unknown> };
        bodies.push(body);
        res.setHeader("content-type", "application/json");
        const answer =
          "files" in body.params
            ? { id: 1, ok: false, error: { code: "invalid_params", message: "unknown field" } }
            : { id: 1, ok: true, result: { message: "msg-1" } };
        res.end(JSON.stringify(answer));
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    return { socketPath, bodies };
  }

  const env = { [TURN_TOKEN_ENV]: "turn-token" };

  it("sends one file as before, so an older server takes it", async () => {
    const old = await olderServer();
    const result = await runSend({ text: "", post: "file", files: ["a.png"] }, old.socketPath, env, "/bot");
    expect(result.exitCode).toBe(0);
    expect(old.bodies).toMatchObject([{ params: { post: "file", file: "/bot/a.png" } }]);
    expect(old.bodies[0]).not.toHaveProperty("params.files");
  });

  it("says a newer Maru server is needed when it refuses several files", async () => {
    const old = await olderServer();
    await expect(
      runSend({ text: "", post: "file", files: ["a.png", "b.png"] }, old.socketPath, env, "/bot"),
    ).rejects.toThrow("This needs a newer Classify Server to send several files in one message");
    expect(old.bodies).toMatchObject([{ params: { post: "file", files: ["/bot/a.png", "/bot/b.png"] } }]);
    expect(old.bodies[0]).not.toHaveProperty("params.file");
  });
});
