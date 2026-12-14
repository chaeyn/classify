import { DurableObject } from "cloudflare:workers";

const SERVER_ID = /^[a-z2-7]{26}$/;
const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
const AWAKE_GAP_MS = 30_000;
const DEFAULT_DAILY_MS = 60 * 60 * 1000;
const encoder = new TextEncoder();

export interface Env {
  readonly RENDEZVOUS: DurableObjectNamespace<Rendezvous>;
  readonly ALLOWED_SERVERS?: string;
  readonly RELAY_DAILY_MS?: string;
}

type Attachment =
  | { readonly role: "pending"; readonly nonce: string }
  | { readonly role: "server" }
  | { readonly role: "client"; readonly id: number };

interface Awake {
  readonly day: number;
  readonly ms: number;
  readonly last: number;
  readonly blocked: boolean;
}

export function base32Lower(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32[(value >>> bits) & 31] ?? "";
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31] ?? "";
  return out;
}

export function serverIdFromDigest(digest: Uint8Array): string {
  return base32Lower(digest.subarray(0, 16));
}

export function allowedServers(value: string | undefined): readonly string[] | null {
  if (value === undefined) return null;
  const ids = value
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id.length > 0);
  return ids.length === 0 ? null : ids;
}

export function isAllowed(value: string | undefined, serverId: string): boolean {
  const ids = allowedServers(value);
  return ids === null || ids.includes(serverId);
}

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64url(text: string): Uint8Array {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((text.length + 3) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function u32be(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value, false);
  return out;
}

function tagged(id: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + payload.length);
  out.set(u32be(id), 0);
  out.set(payload, 4);
  return out;
}

function resetReason(day: number): string {
  return `resets at ${new Date((day + 1) * 86_400_000).toISOString()}`;
}

async function verifySignature(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey("raw", publicKey, { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, key, signature, message);
  } catch {
    return false;
  }
}

export class Rendezvous extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const match = /^\/s\/([a-z2-7]{26})$/.exec(url.pathname);
    if (match === null) return new Response("not found", { status: 404 });
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("expected a websocket", { status: 426 });
    }
    const pair = new WebSocketPair();
    const client = pair[0];
    const socket = pair[1];
    const role = url.searchParams.get("role") === "server" ? "server" : "client";
    if (role === "server") {
      const nonce = base64url(crypto.getRandomValues(new Uint8Array(32)));
      this.ctx.acceptWebSocket(socket);
      socket.serializeAttachment({ role: "pending", nonce } satisfies Attachment);
      socket.send(JSON.stringify({ nonce }));
      if (await this.#blocked()) this.#close(socket, 4429, resetReason(this.#day()));
      return new Response(null, { status: 101, webSocket: client });
    }
    if (await this.#blocked()) {
      this.ctx.acceptWebSocket(socket);
      this.#close(socket, 4429, resetReason(this.#day()));
      return new Response(null, { status: 101, webSocket: client });
    }
    const id = this.#clientId();
    this.ctx.acceptWebSocket(socket);
    socket.serializeAttachment({ role: "client", id } satisfies Attachment);
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const attachment = ws.deserializeAttachment() as Attachment | null;
    if (attachment === null) return;
    if (attachment.role === "pending") {
      await this.#register(ws, attachment.nonce, message);
      return;
    }
    if (typeof message === "string") return;
    const bytes = new Uint8Array(message);
    if (attachment.role === "server") {
      if (bytes.length < 4) return;
      const id = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, false);
      const payload = bytes.subarray(4);
      const client = this.#client(id);
      if (client === null) return;
      if (payload.length === 0) {
        this.#close(client, 1000, "closed");
        return;
      }
      if (!(await this.#noteAwake())) return;
      client.send(payload);
      return;
    }
    const server = this.#server();
    if (server === null) {
      this.#close(ws, 4403, "server offline");
      return;
    }
    if (!(await this.#noteAwake())) return;
    server.send(tagged(attachment.id, bytes));
  }

  override webSocketClose(ws: WebSocket, code: number, reason: string, wasClean: boolean): void {
    this.#leave(ws, code, wasClean ? reason : "connection lost");
  }

  override webSocketError(ws: WebSocket, error: unknown): void {
    const message = error instanceof Error ? error.message : "";
    if (/limit|quota|exceeded|refused/i.test(message)) {
      this.#close(ws, 4429, resetReason(this.#day()));
      return;
    }
    this.#leave(ws, 1011, "socket error");
  }

  async #register(ws: WebSocket, nonce: string, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string") {
      this.#close(ws, 4403, "registration refused");
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(message);
    } catch {
      this.#close(ws, 4403, "registration refused");
      return;
    }
    const key = typeof parsed === "object" && parsed !== null && "key" in parsed ? parsed.key : undefined;
    const sig = typeof parsed === "object" && parsed !== null && "sig" in parsed ? parsed.sig : undefined;
    if (typeof key !== "string" || typeof sig !== "string") {
      this.#close(ws, 4403, "registration refused");
      return;
    }
    let publicKey: Uint8Array;
    let signature: Uint8Array;
    try {
      publicKey = fromBase64url(key);
      signature = fromBase64url(sig);
    } catch {
      this.#close(ws, 4403, "registration refused");
      return;
    }
    const serverId = this.ctx.id.name;
    if (
      publicKey.length !== 32 ||
      signature.length !== 64 ||
      serverId === undefined ||
      !SERVER_ID.test(serverId) ||
      serverIdFromDigest(await this.#sha256(publicKey)) !== serverId ||
      !isAllowed(this.env.ALLOWED_SERVERS, serverId) ||
      !(await verifySignature(publicKey, encoder.encode(nonce), signature))
    ) {
      this.#close(ws, 4403, "registration refused");
      return;
    }
    ws.serializeAttachment({ role: "server" } satisfies Attachment);
    ws.send(JSON.stringify({ ok: true }));
  }

  async #sha256(data: Uint8Array): Promise<Uint8Array> {
    return new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  }

  #server(): WebSocket | null {
    for (const ws of this.ctx.getWebSockets()) {
      const attachment = ws.deserializeAttachment() as Attachment | null;
      if (attachment?.role === "server") return ws;
    }
    return null;
  }

  #client(id: number): WebSocket | null {
    for (const ws of this.ctx.getWebSockets()) {
      const attachment = ws.deserializeAttachment() as Attachment | null;
      if (attachment?.role === "client" && attachment.id === id) return ws;
    }
    return null;
  }

  #clientId(): number {
    const used = new Set<number>();
    for (const ws of this.ctx.getWebSockets()) {
      const attachment = ws.deserializeAttachment() as Attachment | null;
      if (attachment?.role === "client") used.add(attachment.id);
    }
    for (;;) {
      const id = crypto.getRandomValues(new Uint32Array(1))[0] ?? 0;
      if (id !== 0 && !used.has(id)) return id;
    }
  }

  #day(): number {
    return Math.floor(Date.now() / 86_400_000);
  }

  async #blocked(): Promise<boolean> {
    const awake = await this.ctx.storage.get<Awake>("awake");
    return awake?.day === this.#day() && awake.blocked;
  }

  async #noteAwake(): Promise<boolean> {
    const day = this.#day();
    const now = Date.now();
    const stored = await this.ctx.storage.get<Awake>("awake");
    const previous = stored?.day === day ? stored : { day, ms: 0, last: now, blocked: false };
    const elapsed = now - previous.last;
    const ms = previous.ms + (elapsed > 0 && elapsed <= AWAKE_GAP_MS ? elapsed : 0);
    const cap = Number.parseInt(this.env.RELAY_DAILY_MS ?? String(DEFAULT_DAILY_MS), 10);
    const blocked = previous.blocked || (Number.isFinite(cap) && cap > 0 && ms >= cap);
    await this.ctx.storage.put("awake", { day, ms, last: now, blocked } satisfies Awake);
    if (!blocked) return true;
    const reason = resetReason(day);
    for (const ws of this.ctx.getWebSockets()) this.#close(ws, 4429, reason);
    return false;
  }

  #close(ws: WebSocket, code: number, reason: string): void {
    try {
      ws.close(code, reason);
    } catch {
      return;
    }
  }

  #leave(ws: WebSocket, code: number, reason: string): void {
    const attachment = ws.deserializeAttachment() as Attachment | null;
    if (attachment?.role === "client") {
      const server = this.#server();
      if (server !== null) {
        try {
          server.send(tagged(attachment.id, new Uint8Array(0)));
        } catch {
          return;
        }
      }
      return;
    }
    if (attachment?.role !== "server") return;
    for (const client of this.ctx.getWebSockets()) {
      const other = client.deserializeAttachment() as Attachment | null;
      if (other?.role === "client") this.#close(client, code, reason.length > 0 ? reason : "server left");
    }
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const match = /^\/s\/([a-z2-7]{26})$/.exec(url.pathname);
    if (match === null) return new Response("maru relay", { status: 200 });
    const serverId = match[1] ?? "";
    const stub = env.RENDEZVOUS.get(env.RENDEZVOUS.idFromName(serverId));
    return stub.fetch(request);
  },
};
