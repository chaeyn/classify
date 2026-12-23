import { createServer, type Server as HttpServer } from "node:http";
import { mkdir, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isPlainObject } from "@chaeyn/classify-protocol";
import { run } from "../cli/run.js";
import { DaemonError } from "../daemon/errors.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { postUnlock } from "./socket.js";
import { openSecretStore, secretsFile } from "./store.js";

const CANARY = "sk-test-canary-7f3a9c2e1b84d0aa91";
const PASSPHRASE = "passphrase-canary-9c2e-bb17";
const WRONG = "wrong-passphrase-canary-44aa";

const running: RunningDaemon[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) {
    await daemon.close();
  }
  removeTempHomes();
});

describe("maru unlock", () => {
  it("accepts a passphrase on the Unix socket and refuses it on the loopback port", async () => {
    const { home, dataDir } = tempHome();
    await mkdir(dataDir, { recursive: true });
    const env = { MARU_HOME: dataDir };
    const sealed = await openSecretStore({ filePath: secretsFile(dataDir), env: {}, platform: "linux" });
    await sealed.unlock(PASSPHRASE);
    await sealed.put("account", CANARY);
    await sealed.close();

    const lines: string[] = [];
    const daemon = await startDaemon({
      dataDir,
      home,
      port: 0,
      env: {},
      platform: "linux",
      stderr: (line) => {
        lines.push(line);
      },
    });
    running.push(daemon);
    expect(daemon.secrets.locked()).toBe(true);

    const health = await fetch(`http://127.0.0.1:${String(daemon.port)}/healthz`);
    expect(health.status).toBe(200);
    const posted = await fetch(`http://127.0.0.1:${String(daemon.port)}/unlock`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ passphrase: PASSPHRASE }),
    });
    const body = await posted.text();
    expect(posted.status).toBe(404);
    expect(body).toMatch(/Unix socket/);
    expect(body).not.toContain(PASSPHRASE);
    expect(daemon.secrets.locked()).toBe(true);
    await expect(daemon.secrets.get("account")).rejects.toThrow(/classify unlock/);

    const wrong = await run(["unlock"], { env, home, stdinText: `${WRONG}\n` });
    expect(wrong.exitCode).toBe(1);
    expect(wrong.stderr).toMatch(/wrong passphrase/);
    expect(wrong.stderr).not.toContain(WRONG);
    expect(wrong.stdout).not.toContain(WRONG);
    expect(daemon.secrets.locked()).toBe(true);

    const opened = await run(["unlock"], { env, home, stdinText: PASSPHRASE });
    expect(opened.exitCode).toBe(0);
    expect(opened.stdout).toBe("unlocked\n");
    expect(opened.stderr).not.toContain(PASSPHRASE);
    expect(daemon.secrets.locked()).toBe(false);
    expect(daemon.secrets.source()).toBe("unlock");
    expect(await daemon.secrets.get("account")).toBe(CANARY);

    await daemon.close();
    running.pop();
    await expect(daemon.secrets.get("account")).rejects.toThrow(/closed/);

    const log = await readFile(join(dataDir, "logs", "daemon.log"), "utf8");
    const tree = `${lines.join("\n")}\n${log}\n${(await treeBytes(dataDir)).toString("latin1")}`;
    expect(tree).not.toContain(PASSPHRASE);
    expect(tree).not.toContain(WRONG);
    expect(tree).not.toContain(CANARY);
    expect(log).toContain('"event":"secrets.unlock"');
    expect(log).toContain('"event":"secrets.unlock-failed"');
  });

  it("does not print a passphrase when the daemon is down", async () => {
    const { home, dataDir } = tempHome();
    const result = await run(["unlock"], { env: { MARU_HOME: dataDir }, home, stdinText: PASSPHRASE });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toMatch(/not running/);
    expect(result.stderr).not.toContain(PASSPHRASE);
    expect(result.stdout).not.toContain(PASSPHRASE);
  });

  it("drops a daemon reply that echoes the passphrase", async () => {
    const { home } = tempHome();
    const socketPath = join(home, "echo.sock");
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer | string) => {
        chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
      });
      req.on("end", () => {
        let echoed = "";
        try {
          const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          if (isPlainObject(parsed) && typeof parsed.passphrase === "string") echoed = parsed.passphrase;
        } catch (error) {
          if (error instanceof Error) echoed = "";
        }
        res.statusCode = 401;
        res.end(JSON.stringify({ ok: false, error: { code: "wrong-key", message: echoed } }));
      });
    });
    try {
      await listenUnix(server, socketPath);
      try {
        await postUnlock(socketPath, PASSPHRASE);
        expect.fail("unlock should have failed");
      } catch (error) {
        expect(error).toBeInstanceOf(DaemonError);
        const message = error instanceof Error ? error.message : "";
        expect(message).toBe("unlock failed");
        expect(message).not.toContain(PASSPHRASE);
      }
    } finally {
      await closeServer(server);
    }
  });
});

function listenUnix(server: HttpServer, socketPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      reject(error);
    };
    server.once("error", onError);
    server.listen(socketPath, () => {
      server.off("error", onError);
      resolve();
    });
  });
}

function closeServer(server: HttpServer): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => {
      resolve();
    });
  });
}

async function treeBytes(dir: string): Promise<Buffer> {
  const chunks: Buffer[] = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) chunks.push(await treeBytes(path));
    else if (entry.isFile()) chunks.push(await readFile(path));
  }
  return Buffer.concat(chunks);
}
