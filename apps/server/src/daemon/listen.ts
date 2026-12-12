import { chmod, mkdir, stat, unlink } from "node:fs/promises";
import type { Server as HttpServer } from "node:http";
import { connect } from "node:net";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { DaemonError, errorCode } from "./errors.js";
import { DIRECTORY_MODE, SOCKET_MODE, type DataPaths } from "./paths.js";

export const STOP_DEADLINE_MS = 5_000;

export async function ensureLayout(paths: DataPaths): Promise<void> {
  try {
    for (const dir of [paths.root, paths.logDir, join(paths.root, "runs"), join(paths.root, "ssh")]) {
      await mkdir(dir, { recursive: true, mode: DIRECTORY_MODE });
      await chmod(dir, DIRECTORY_MODE);
    }
  } catch (error) {
    if (errorCode(error) === "ENOTDIR") {
      throw new DaemonError("refused", "the data directory is not a directory", { cause: error });
    }
    throw error;
  }
}

export function assertListenPort(port: number): void {
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535) {
    throw new DaemonError("invalid-port", "port must be an integer from 0 to 65535");
  }
}

export function ignoreClientErrors(server: HttpServer): void {
  server.on("clientError", (_error, socket: Duplex) => {
    if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
    else socket.destroy();
  });
}

export function listenTcp(server: HttpServer, port: number, host: string): Promise<void> {
  return listen(server, () => {
    server.listen(port, host);
  }).catch((error: unknown) => {
    throw explainListen(error, "tcp", port);
  });
}

export async function listenUnix(server: HttpServer, socketPath: string): Promise<void> {
  const previous = process.umask(0o177);
  try {
    await listen(server, () => {
      server.listen(socketPath);
    });
  } catch (error) {
    throw explainListen(error, "unix", 0);
  } finally {
    process.umask(previous);
  }
  await chmod(socketPath, SOCKET_MODE);
}

function listen(server: HttpServer, start: () => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    try {
      start();
    } catch (error) {
      server.off("error", onError);
      server.off("listening", onListening);
      reject(error instanceof Error ? error : new DaemonError("internal", "listen failed"));
    }
  });
}

function explainListen(error: unknown, kind: "tcp" | "unix", port: number): Error {
  const code = errorCode(error);
  if (kind === "tcp" && code === "EADDRINUSE") {
    return new DaemonError("busy", `port ${String(port)} is already in use`, { cause: error });
  }
  if (kind === "unix" && (code === "EADDRINUSE" || code === "EEXIST")) {
    return new DaemonError("running", "a daemon is already running for this data directory", { cause: error });
  }
  if (error instanceof Error) return error;
  return new DaemonError("internal", "listen failed");
}

export function boundPort(server: HttpServer): number {
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new DaemonError("internal", "the HTTP listener has no TCP port");
  }
  return address.port;
}

export async function prepareSocket(socketPath: string): Promise<void> {
  try {
    await stat(socketPath);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return;
    throw error;
  }
  if (await socketIsLive(socketPath)) {
    throw new DaemonError("running", "a daemon is already running for this data directory");
  }
  await unlink(socketPath);
}

export function socketIsLive(socketPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(socketPath);
    const finish = (live: boolean) => {
      socket.destroy();
      resolve(live);
    };
    socket.once("connect", () => {
      finish(true);
    });
    socket.once("error", () => {
      finish(false);
    });
  });
}

export function closeServer(server: HttpServer): Promise<void> {
  if (!server.listening) return Promise.resolve();
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

export async function unlinkIfPresent(socketPath: string): Promise<void> {
  try {
    await unlink(socketPath);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return;
    throw error;
  }
}

export async function closeQuietly(step: () => Promise<void>): Promise<void> {
  await Promise.resolve().then(step).catch(() => undefined);
}

export function writeStderr(line: string): void {
  process.stderr.write(line);
}

export function armExitDeadline(exitProcess: boolean | undefined): void {
  if (exitProcess !== true) return;
  const timer = setTimeout(() => {
    process.exit(0);
  }, STOP_DEADLINE_MS);
  timer.unref();
}
