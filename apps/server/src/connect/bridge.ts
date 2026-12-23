import { createServer } from "node:http";
import { ConnectMux, type ConnectSession } from "@chaeyn/classify-protocol/connect";
import { WebSocketServer, type RawData, type WebSocket } from "ws";

export interface LocalBridge {
  readonly url: string;
  close(): Promise<void>;
}

function bytes(data: RawData): Uint8Array {
  if (Buffer.isBuffer(data)) return new Uint8Array(data);
  if (Array.isArray(data)) return new Uint8Array(Buffer.concat(data));
  return new Uint8Array(data);
}

function text(data: RawData): string {
  if (Buffer.isBuffer(data)) return data.toString("utf8");
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  return Buffer.from(data).toString("utf8");
}

type Pending = { readonly text: string; readonly binary: false } | { readonly bytes: Uint8Array; readonly binary: true };

export async function startLocalBridge(session: ConnectSession): Promise<LocalBridge> {
  const http = createServer();
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: 1_000_000,
    perMessageDeflate: false,
  });
  http.on("upgrade", (request, socket, head) => {
    sockets.handleUpgrade(request, socket, head, (upgraded: WebSocket) => {
      onConnection(upgraded);
    });
  });
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const mux = new ConnectMux(session);
  let current: WebSocket | null = null;
  let pending: Pending[] = [];

  const flush = (socket: WebSocket, item: Pending): void => {
    if (item.binary) socket.send(Buffer.from(item.bytes));
    else socket.send(item.text);
  };

  const onConnection = (socket: WebSocket): void => {
    current = socket;
    for (const item of pending.splice(0)) flush(socket, item);
    socket.on("message", (data, isBinary) => {
      if (isBinary) {
        mux.send(3, bytes(data));
        return;
      }
      mux.send(0, encoder.encode(text(data)));
    });
    socket.on("close", () => {
      if (current === socket) current = null;
    });
    socket.on("error", () => undefined);
  };
  sockets.on("connection", onConnection);
  session.onmessage = (channel, data) => {
    if (channel !== 0 && channel !== 3) return;
    const item: Pending =
      channel === 0 ? { text: decoder.decode(data), binary: false } : { bytes: new Uint8Array(data), binary: true };
    const socket = current;
    if (socket === null || socket.readyState !== 1) {
      pending.push(item);
      return;
    }
    flush(socket, item);
  };
  session.onclose = (code, reason) => {
    const socket = current;
    current = null;
    socket?.close(code, reason);
  };

  await new Promise<void>((resolve) => {
    http.listen(0, "127.0.0.1", () => { resolve(); });
  });
  const address = http.address();
  if (address === null || typeof address === "string") throw new Error("the local bridge did not bind");
  return {
    url: `ws://127.0.0.1:${String(address.port)}/`,
    close: async () => {
      session.onmessage = null;
      session.onclose = null;
      pending = [];
      for (const socket of sockets.clients) socket.terminate();
      await new Promise<void>((resolve) => {
        sockets.close(() => { resolve(); });
      });
      await new Promise<void>((resolve) => {
        http.close(() => { resolve(); });
      });
    },
  };
}