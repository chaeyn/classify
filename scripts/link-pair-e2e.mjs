#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const classifyBin = path.join(root, "apps", "server", "dist", "cli", "bin.js");
const wranglerBin = path.join(
  path.dirname(require.resolve("wrangler/package.json")),
  "bin",
  "wrangler.js",
);
const relayDir = path.join(root, "workers", "relay");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  const { port } = address;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function waitFor(label, predicate, timeoutMs = 60_000) {
  const started = Date.now();
  for (;;) {
    if (await predicate()) return;
    if (Date.now() - started > timeoutMs) throw new Error(`timed out: ${label}`);
    await sleep(100);
  }
}

function kill(child) {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    return;
  }
}

async function startRelay(port, home) {
  const inspector = await freePort();
  const child = spawn(
    process.execPath,
    [
      wranglerBin,
      "dev",
      "--local",
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--inspector-port",
      String(inspector),
      "--persist-to",
      path.join(home, "relay-state"),
    ],
    {
      cwd: relayDir,
      env: {
        ...process.env,
        HOME: home,
        XDG_CONFIG_HOME: path.join(home, ".config"),
        WRANGLER_SEND_METRICS: "false",
        WRANGLER_HIDE_BANNER: "true",
        CI: "1",
        NO_COLOR: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    },
  );
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk.toString()));
  child.stderr.on("data", (chunk) => (output += chunk.toString()));
  return {
    child,
    output: () => output,
    stop: () => kill(child),
  };
}


function childEnv(home, dataDir) {
  const env = {
    ...process.env,
    MARU_HOME: dataDir,
    HOME: home,
    CLASSIFY_ENGINE_GUARD: "1",
    CREDENTIALS_DIRECTORY: "",
    TMUX_TMPDIR: path.join(home, "tmux"),
  };
  delete env.TMUX;
  delete env.TMUX_PANE;
  mkdirSync(env.TMUX_TMPDIR, { recursive: true });
  return env;
}

function startServer(dataDir, home, port, args = []) {
  const child = spawn(process.execPath, [classifyBin, "serve", "--port", String(port), ...args], {
    cwd: root,
    env: childEnv(home, dataDir),
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk.toString()));
  child.stderr.on("data", (chunk) => (output += chunk.toString()));
  return { child, output: () => output, stop: () => kill(child) };
}

function runCli(args, dataDir, home) {
  const result = spawnSync(process.execPath, [classifyBin, ...args], {
    cwd: root,
    env: childEnv(home, dataDir),
    encoding: "utf8",
    timeout: 60_000,
  });
  if (result.status !== 0) {
    throw new Error(`classify ${args.join(" ")} failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout;
}

async function main() {
  const home = mkdtempSync(path.join(tmpdir(), "classify-link-e2e-"));
  const serverDir = path.join(home, "server");
  const joinedDir = path.join(home, "joined");
  const relayPort = await freePort();
  const serverPort = await freePort();
  const joinedPort = await freePort();
  const relay = await startRelay(relayPort, home);
  const children = [relay];
  let server = null;
  let joined = null;
  try {
    await waitFor("relay", async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${String(relayPort)}/`);
        return response.status === 200;
      } catch {
        return false;
      }
    });
    mkdirSync(serverDir, { recursive: true });
    writeFileSync(
      path.join(serverDir, "relays.json"),
      `${JSON.stringify({ relays: [`http://127.0.0.1:${String(relayPort)}`] }, null, 2)}\n`,
      { flag: "wx" },
    );
    server = startServer(serverDir, home, serverPort);
    children.push(server);
    await waitFor("server socket", () => existsSync(path.join(serverDir, "server.sock")));
    await waitFor("server status", () => {
      const status = spawnSync(process.execPath, [classifyBin, "status"], {
        env: childEnv(home, serverDir),
        encoding: "utf8",
      });
      return status.status === 0;
    });
    const paired = runCli(["device", "pair", "Link laptop", "--joined"], serverDir, home);
    const link = /^link: (\S+)$/m.exec(paired)?.[1];
    if (link === undefined) throw new Error(`no pairing link in:\n${paired}`);
    if (!link.startsWith("maru://pair?")) throw new Error(`bad link ${link}`);

    runCli(["join", link], joinedDir, home);
    const joinRecord = JSON.parse(readFileSync(path.join(joinedDir, "join.json"), "utf8"));
    const keyReach = joinRecord.reaches?.find((reach) => reach.kind === "key");
    if (!keyReach) throw new Error(`join.json has no key reach: ${JSON.stringify(joinRecord)}`);

    if (/^https?:/.test(joinRecord.primary)) {
      throw new Error(`the saved primary is a URL: ${joinRecord.primary}`);
    }
    joined = startServer(joinedDir, home, joinedPort, ["--join", joinRecord.primary]);
    children.push(joined);
    const deviceId = joinRecord.device;
    await waitFor("joined hello", () => {
      try {
        const db = new DatabaseSync(path.join(serverDir, "maru.db"), { readOnly: true });
        try {
          const row = db.prepare("SELECT last_seen_at FROM devices WHERE id = ?").get(deviceId);
          return row !== undefined && row.last_seen_at !== null;
        } finally {
          db.close();
        }
      } catch {
        return false;
      }
    });
    await waitFor("joined device online", () => {
      const found = spawnSync(process.execPath, [classifyBin, "device", "find", deviceId, "~/no-match"], {
        env: childEnv(home, serverDir),
        encoding: "utf8",
      });
      return found.status === 0;
    });
    mkdirSync(path.join(home, "e2ee"), { recursive: true });
    const source = Buffer.alloc(1_200_000);
    for (let index = 0; index < source.length; index += 1) source[index] = index % 251;
    const sourcePath = path.join(serverDir, "upload.bin");
    const pulledPath = path.join(serverDir, "pulled.bin");
    writeFileSync(sourcePath, source);
    runCli(["device", "push", deviceId, sourcePath, "~/e2ee/roundtrip.bin"], serverDir, home);
    runCli(["device", "pull", deviceId, "~/e2ee/roundtrip.bin", "--out", pulledPath], serverDir, home);
    if (!readFileSync(pulledPath).equals(source)) {
      throw new Error("the file copied over the Connect link did not match the source");
    }
    console.log("link-pair e2e passed: paired by link through the local relay, connected by key with no URL, and copied a file");
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    if (server !== null) console.error(`server log:
${server.output()}`);
    if (joined !== null) console.error(`joined log:
${joined.output()}`);
    throw error;
  } finally {
    for (const child of children.reverse()) child.stop();
    await sleep(500);
    rmSync(home, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});