import type { Server as HttpServer } from "node:http";
import { isDeviceFrame, isPlainObject, isVoiceCallPath, parseJson, parseRequestFrame, type ErrorCode } from "@chaeyn/classify-protocol";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { proxyDesktopUpgrade } from "../desktop/proxy.js";
import { HeartbeatDiagnostics, readBufferedBytes } from "../heartbeat.js";
import type { Services } from "../protocol/dispatch.js";
import { Session } from "../protocol/session.js";
import { isTerminalPath, type TerminalHandler } from "../terminal/attach.js";
import type { Logger } from "./log.js";

const MAX_FRAME_BYTES = 1_000_000;

const PING_INTERVAL_MS = 25_000;

export const CLOSE_GOING_AWAY = 1001;

const CLOSE_HANDSHAKE_MS = 1_000;

export interface WebSocketHub {
  close(): Promise<void>;
  dropClients(): void;
}

export function attachWebSocket(
  server: HttpServer,
  logger: Logger,
  services: Services,
  terminals: TerminalHandler,
  pingIntervalMs: number = PING_INTERVAL_MS,
): WebSocketHub {
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_FRAME_BYTES,
    perMessageDeflate: false,
  });
  server.on("upgrade", (request, socket, head) => {
    if (isTerminalPath(request.url)) {
      terminals.handle(request, socket, head);
      return;
    }
    if (isVoiceCallPath(request.url)) {
      if (services.voiceCalls === undefined) socket.destroy();
      else services.voiceCalls.handleUpgrade(request, socket, head);
      return;
    }
    if (proxyDesktopUpgrade(request, socket, head, services.dataDir)) return;
    sockets.handleUpgrade(request, socket, head, (upgraded) => {
      sockets.emit("connection", upgraded, request);
    });
  });
  const unanswered = new WeakSet<WebSocket>();
  const ended = new WeakMap<WebSocket, string>();
  const diagnostics = new Map<WebSocket, HeartbeatDiagnostics>();
  const closeDiagnostics = (socket: WebSocket): void => {
    const current = diagnostics.get(socket);
    if (current === undefined) return;
    diagnostics.delete(socket);
    current.close();
  };
  const closeAllDiagnostics = (): void => {
    for (const socket of [...diagnostics.keys()]) closeDiagnostics(socket);
  };
  const end = (socket: WebSocket, reason: string): void => {
    ended.set(socket, reason);
    closeDiagnostics(socket);
    socket.terminate();
  };
  const pinger = setInterval(() => {
    for (const socket of sockets.clients) {
      const heartbeat = diagnostics.get(socket);
      if (unanswered.has(socket)) {
        heartbeat?.missingPong(readBufferedBytes(socket));
        end(socket, `no pong within ${String(pingIntervalMs)} ms`);
        continue;
      }
      unanswered.add(socket);
      socket.ping();
      heartbeat?.pingSent(readBufferedBytes(socket));
    }
  }, pingIntervalMs);
  pinger.unref();
  sockets.on("close", () => {
    clearInterval(pinger);
    closeAllDiagnostics();
  });
  sockets.on("error", (error: Error) => {
    logger.write("error", "websocket", { message: error.message });
  });
  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    if (closing !== undefined) return closing;
    clearInterval(pinger);
    closeAllDiagnostics();
    for (const socket of [...sockets.clients]) {
      ended.set(socket, "the server is stopping");
      socket.close(CLOSE_GOING_AWAY, "going away");
    }
    const protocolClosed = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        for (const socket of [...sockets.clients]) socket.terminate();
      }, CLOSE_HANDSHAKE_MS);
      sockets.close((error) => {
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      });
    });
    closing = Promise.all([terminals.close(), services.voiceCalls?.shutdown() ?? Promise.resolve(), protocolClosed]).then(() => undefined);
    return closing;
  };
  sockets.on("connection", (socket) => {
    let heartbeat: HeartbeatDiagnostics | null;
    try {
      heartbeat = new HeartbeatDiagnostics({
        side: "primary",
        log: (level, event, fields) => {
          logger.write(level, event, fields);
        },
        pingIntervalMs,
      });
    } catch {
      heartbeat = null;
    }
    if (heartbeat !== null) diagnostics.set(socket, heartbeat);
    socket.on("pong", () => {
      unanswered.delete(socket);
      diagnostics.get(socket)?.pongReceived(readBufferedBytes(socket));
    });
    socket.on("error", (error: Error) => {
      logger.write("error", "websocket-client", { message: error.message });
    });
    const session = new Session(services, {
      send: (text) => {
        socket.send(text);
      },
      close: (code, reason) => {
        ended.set(socket, reason);
        socket.close(code, reason);
      },
      buffered: () => socket.bufferedAmount,
    });
    socket.on("close", (code, reason) => {
      closeDiagnostics(socket);
      const device = session.closed();
      if (device === null) return;
      const why = ended.get(socket) ?? (reason.length > 0 ? reason.toString("utf8") : "the device closed the connection");
      logger.write("info", "device-dropped", { device, code, reason: why });
    });
    socket.on("message", (data, isBinary) => {
      try {
        answer(socket, session, data, isBinary, logger);
      } catch (error) {
        const message = error instanceof Error ? error.message : "internal error";
        reply(socket, 0, "internal", clip(message));
      }
    });
  });
  const dropClients = (): void => {
    for (const socket of [...sockets.clients]) end(socket, "the server dropped its clients");
  };
  return { close, dropClients };
}

function answer(socket: WebSocket, session: Session, data: RawData, isBinary: boolean, logger: Logger): void {
  if (isBinary) {
    reply(socket, 0, "bad_frame", "frames are JSON text");
    return;
  }
  const text = frameText(data);
  if (text === null) {
    reply(socket, 0, "bad_frame", "frames are JSON text");
    return;
  }
  if (Buffer.byteLength(text) > MAX_FRAME_BYTES) {
    reply(socket, 0, "bad_frame", "frame is too large");
    return;
  }
  const json = parseJson(text);
  if (!json.ok) {
    reply(socket, 0, "bad_frame", clip(json.issues.map((issue) => issue.message).join("; ")));
    return;
  }
  if (isDeviceFrame(json.value)) {
    session.deviceFrame(json.value);
    return;
  }
  const request = parseRequestFrame(json.value);
  if (!request.ok) {
    const id = request.id ?? readId(json.value);
    reply(socket, id, request.code, clip(request.issues.map((issue) => issue.message).join("; ")));
    logger.write("info", "ws-reject", { code: request.code });
    return;
  }
  session.receive(request.value);
}

function reply(socket: WebSocket, id: number, code: ErrorCode, message: string): void {
  socket.send(JSON.stringify({ id, ok: false, error: { code, message } }));
}

function frameText(data: RawData): string | null {
  if (Buffer.isBuffer(data)) return data.toString("utf8");
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  return null;
}

function readId(value: unknown): number {
  if (!isPlainObject(value)) return 0;
  const id = value.id;
  if (typeof id === "number" && Number.isSafeInteger(id) && id >= 0) return id;
  return 0;
}

function clip(message: string): string {
  return message.length > 2000 ? message.slice(0, 2000) : message;
}
