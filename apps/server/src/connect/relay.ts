import { sign } from "node:crypto";
import { WebSocket, type RawData } from "ws";
import { base64url, type ConnectStream } from "@chaeyn/classify-protocol/connect";
import type { ServerIdentity } from "./keys.js";

export interface RelayHub {
  onconnection: ((stream: ConnectStream, clientId: number) => void) | null;
  close(): void;
}

interface RelayLinkOptions {
  readonly identity: ServerIdentity;
  readonly readRelays: () => Promise<readonly string[]>;
  readonly onLog?: (
    level: "info" | "error",
    event: string,
    fields: Record<string, string | number>,
  ) => void;
  readonly pollMs?: number;
  readonly tombstoneMs?: number;
  readonly now?: () => number;
  readonly createSocket?: (url: string) => WebSocket;
}

interface RelayLink {
  close(): void;
}

const MIN_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 30_000;
const TOMBSTONE_TTL_MS = 60_000;
const MAX_TOMBSTONES = 1_024;

function rawText(data: RawData): string {
  if (Buffer.isBuffer(data)) return data.toString("utf8");
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  return Buffer.from(data).toString("utf8");
}

function socketUrl(url: string, serverId: string): string {
  const base = url.replace(/\/+$/, "").replace(/^http:/, "ws:").replace(/^https:/, "wss:");
  return `${base}/s/${serverId}?role=server`;
}

function backoff(attempt: number): number {
  const base = Math.min(MIN_BACKOFF_MS * 2 ** Math.max(0, attempt - 1), MAX_BACKOFF_MS);
  return Math.round(base * (0.8 + Math.random() * 0.4));
}

export function startRelayLinks(options: RelayLinkOptions): RelayHub {
  const links = new Map<string, RelayLink>();
  const pollMs = options.pollMs ?? 5_000;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const hub: RelayHub = {
    onconnection: null,
    close() {
      if (closed) return;
      closed = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      for (const link of links.values()) link.close();
      links.clear();
    },
  };

  const startLink = (url: string): RelayLink => {
    let socket: WebSocket | null = null;
    let reconnect: ReturnType<typeof setTimeout> | null = null;
    let linkClosed = false;
    let attempt = 0;
    let stage: "nonce" | "ok" | "ready" = "nonce";
    const clients = new Map<number, ConnectStream>();
    const tombstones = new Map<number, { expiresAt: number; extraCloseSent: boolean }>();
    const now = options.now ?? Date.now;
    const tombstoneMs = options.tombstoneMs ?? TOMBSTONE_TTL_MS;

    const sendClose = (id: number): void => {
      const current = socket;
      if (current === null || current.readyState !== WebSocket.OPEN) return;
      const frame = Buffer.alloc(4);
      frame.writeUInt32BE(id, 0);
      current.send(frame);
    };

    const tombstone = (id: number, extraCloseSent: boolean): void => {
      const currentTime = now();
      tombstones.delete(id);
      if (tombstones.size >= MAX_TOMBSTONES) {
        for (const [entryId, entry] of tombstones) {
          if (entry.expiresAt <= currentTime) tombstones.delete(entryId);
        }
      }
      while (tombstones.size >= MAX_TOMBSTONES) {
        const oldest = tombstones.keys().next().value;
        if (oldest === undefined) break;
        tombstones.delete(oldest);
      }
      tombstones.set(id, { expiresAt: currentTime + tombstoneMs, extraCloseSent });
    };

    const log = (level: "info" | "error", event: string, fields: Record<string, string | number>): void => {
      options.onLog?.(level, event, { url, ...fields });
    };

    const dropClients = (code: number, reason: string): void => {
      for (const [id, stream] of clients) {
        clients.delete(id);
        stream.onclose?.(code, reason);
      }
    };

    const connect = (): void => {
      if (linkClosed) return;
      const target = socketUrl(url, options.identity.serverId);
      const ws = options.createSocket === undefined ? new WebSocket(target) : options.createSocket(target);
      socket = ws;
      stage = "nonce";
      ws.on("open", () => {
        attempt = 0;
      });
      ws.on("message", (data, isBinary) => {
        if (stage !== "ready") {
          if (isBinary) return;
          let parsed: unknown;
          try {
            parsed = JSON.parse(rawText(data));
          } catch {
            ws.close();
            return;
          }
          if (stage === "nonce") {
            const nonce = typeof parsed === "object" && parsed !== null && "nonce" in parsed ? parsed.nonce : undefined;
            if (typeof nonce !== "string") {
              ws.close();
              return;
            }
            const signature = sign(null, Buffer.from(nonce, "utf8"), options.identity.privateKey);
            ws.send(JSON.stringify({ key: options.identity.publicKey, sig: base64url(signature) }));
            stage = "ok";
            return;
          }
          const ok = typeof parsed === "object" && parsed !== null && "ok" in parsed ? parsed.ok : undefined;
          if (ok !== true) {
            ws.close();
            return;
          }
          stage = "ready";
          log("info", "relay-registered", {});
          return;
        }
        if (!isBinary) return;
        const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        if (bytes.length < 4) return;
        const id = bytes.readUInt32BE(0);
        const payload = bytes.subarray(4);
        const existing = clients.get(id);
        if (payload.length === 0) {
          if (existing !== undefined) {
            clients.delete(id);
            tombstone(id, true);
            existing.onclose?.(1000, "closed");
          }
          return;
        }
        let stream = existing;
        if (stream === undefined) {
          const closedEntry = tombstones.get(id);
          if (closedEntry !== undefined) {
            if (closedEntry.expiresAt <= now()) {
              tombstones.delete(id);
            } else {
              if (!closedEntry.extraCloseSent) {
                closedEntry.extraCloseSent = true;
                sendClose(id);
              }
              return;
            }
          }
          stream = makeStream(id);
          clients.set(id, stream);
          hub.onconnection?.(stream, id);
        }
        stream.onmessage?.(new Uint8Array(payload));
      });
      ws.on("close", () => {
        if (socket === ws) socket = null;
        tombstones.clear();
        dropClients(1006, "relay disconnected");
        if (!linkClosed) {
          attempt += 1;
          const delay = backoff(attempt);
          log("info", "relay-reconnect", { delay });
          reconnect = setTimeout(connect, delay);
        }
      });
      ws.on("error", () => undefined);
    };

    const makeStream = (id: number): ConnectStream => {
      const stream: ConnectStream = {
        onmessage: null,
        onclose: null,
        send(data) {
          const current = socket;
          if (current === null || current.readyState !== WebSocket.OPEN) {
            throw new Error("connect: the relay is not connected");
          }
          const frame = Buffer.allocUnsafe(4 + data.length);
          frame.writeUInt32BE(id, 0);
          frame.set(data, 4);
          current.send(frame);
        },
        close(code = 1000, reason = "") {
          tombstone(id, false);
          sendClose(id);
          if (clients.delete(id)) stream.onclose?.(code, reason);
        },
      };
      return stream;
    };

    connect();
    return {
      close() {
        if (linkClosed) return;
        linkClosed = true;
        if (reconnect !== null) clearTimeout(reconnect);
        reconnect = null;
        const current = socket;
        socket = null;
        if (current !== null) current.close();
        dropClients(1000, "relay closed");
      },
    };
  };

  const reconcile = async (): Promise<void> => {
    if (closed) return;
    let urls: readonly string[];
    try {
      urls = await options.readRelays();
    } catch (error) {
      options.onLog?.("error", "relay-config", {
        message: error instanceof Error ? error.message : "the relay list could not be read",
      });
      return;
    }
    const wanted = new Set(urls);
    for (const [url, link] of links) {
      if (wanted.has(url)) continue;
      link.close();
      links.delete(url);
    }
    for (const url of wanted) {
      if (links.has(url)) continue;
      links.set(url, startLink(url));
    }
  };

  const schedule = (): void => {
    if (closed) return;
    timer = setTimeout(() => {
      void reconcile().then(schedule);
    }, pollMs);
    timer.unref();
  };

  void reconcile().then(schedule);
  return hub;
}
