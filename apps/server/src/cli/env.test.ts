import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FeatureMissingError } from "@chaeyn/classify-protocol";
import { describe, expect, it } from "vitest";
import { UsageError } from "../daemon/errors.js";
import { parseEnvArgs, runEnv } from "./env.js";

describe("classify env ls", () => {
  it("parses the bot flag", () => {
    expect(parseEnvArgs(["ls"])).toEqual({ action: "ls" });
    expect(parseEnvArgs(["ls", "--bot", "bot-1"])).toEqual({ action: "ls", bot: "bot-1" });
    expect(() => parseEnvArgs([])).toThrow(UsageError);
    expect(() => parseEnvArgs(["ls", "--bot"])).toThrow(UsageError);
    expect(() => parseEnvArgs(["ls", "--other"])).toThrow(UsageError);
  });

  it("lists one name per line and never prints a value", async () => {
    const dir = mkdtempSync(join(tmpdir(), "classify-env-"));
    const socketPath = join(dir, "daemon.sock");
    let params: unknown = null;
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk: Buffer) => {
        body += chunk.toString("utf8");
      });
      req.on("end", () => {
        const request = JSON.parse(body) as { id: number; method: string; params: unknown };
        params = request.params;
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            id: request.id,
            ok: true,
            result: { envs: [{ name: "TEST_TOKEN", updatedAt: "2026-12-16T00:00:00.000Z" }] },
          }),
        );
      });
    });
    await new Promise<void>((resolve) => {
      server.listen(socketPath, resolve);
    });
    try {
      const result = await runEnv({ action: "ls", bot: "bot-1" }, socketPath, {});
      expect(result).toEqual({ exitCode: 0, stdout: "TEST_TOKEN\n", stderr: "" });
      expect(params).toEqual({ bot: "bot-1" });
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("says a newer Classify Server is needed when the server has no env.list", async () => {
    const dir = mkdtempSync(join(tmpdir(), "classify-env-old-"));
    const socketPath = join(dir, "daemon.sock");
    const methods: string[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk: Buffer) => {
        body += chunk.toString("utf8");
      });
      req.on("end", () => {
        const { id, method } = JSON.parse(body) as { id: number; method: string };
        methods.push(method);
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ id, ok: false, error: { code: "unknown_method", message: `unknown method ${method}` } }));
      });
    });
    await new Promise<void>((resolve) => {
      server.listen(socketPath, resolve);
    });
    try {
      const refused = runEnv({ action: "ls" }, socketPath, {});
      await expect(refused).rejects.toThrow(FeatureMissingError);
      await expect(refused).rejects.toThrow("This needs a newer Classify Server. Update Classify Server.");
      expect(methods).toEqual(["env.list"]);
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
