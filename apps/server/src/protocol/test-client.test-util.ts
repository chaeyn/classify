import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import {
  helloSignedText,
  isPrimaryFrame,
  parseJson,
  parsePrimaryFrame,
  parseServerFrame,
  PROTOCOL_VERSION,
  type DeviceRequestName,
  type ErrorCode,
  type EventFrame,
  type MethodName,
  type ResponseFrame,
} from "@chaeyn/maru-protocol";
import { WebSocket, type RawData } from "ws";

export interface TestKey {
  readonly publicKey: string;
  readonly privateKey: KeyObject;
}

export function newKey(): TestKey {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const jwk = publicKey.export({ format: "jwk" });
  if (typeof jwk.x !== "string") throw new Error("no raw key");
  return { publicKey: jwk.x, privateKey };
}

export async function pairOver(port: number, code: string, key: TestKey, name = "test-box"): Promise<Response> {
  return fetch(`http://127.0.0.1:${String(port)}/pair`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, publicKey: key.publicKey, name }),
  });
}

export type TestAsk = {
  readonly ask: number;
  readonly name: DeviceRequestName;
  readonly params: Record<string, unknown>;
};

export type TestAskReply =
  | { readonly ok: true; readonly result?: unknown }
  | { readonly ok: false; readonly error: { readonly code: ErrorCode; readonly message: string } };

export class TestClient {
  readonly events: EventFrame[] = [];
  readonly asks: TestAsk[] = [];
  readonly #socket: WebSocket;
  readonly #onAsk: ((ask: TestAsk) => TestAskReply | Promise<TestAskReply>) | undefined;
  readonly #pending = new Map<number, { method: MethodName; resolve: (frame: ResponseFrame) => void }>();
  readonly #waiters: (() => void)[] = [];
  #recording = true;
  #nextId = 1;
  pings = 0;
  closeCode: number | null = null;
  readonly closed: Promise<number>;

  private constructor(
    socket: WebSocket,
    onAsk?: (ask: TestAsk) => TestAskReply | Promise<TestAskReply>,
  ) {
    this.#socket = socket;
    this.#onAsk = onAsk;
    socket.on("message", (data) => {
      this.#receive(data);
    });
    socket.on("ping", () => {
      this.pings += 1;
    });
    this.closed = new Promise((resolve) => {
      socket.on("close", (code) => {
        this.closeCode = code;
        resolve(code);
      });
    });
  }

  static async connect(
    port: number,
    onAsk?: (ask: TestAsk) => TestAskReply | Promise<TestAskReply>,
  ): Promise<TestClient> {
    const socket = new WebSocket(`ws://127.0.0.1:${String(port)}`);
    const client = new TestClient(socket, onAsk);
    await new Promise<void>((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    return client;
  }

  async challenge(): Promise<EventFrame & { event: "challenge" }> {
    const frame = await this.waitFor((event) => event.event === "challenge");
    if (frame.event !== "challenge") throw new Error("not a challenge");
    return frame;
  }

  async hello(deviceId: string, key: TestKey, lastSeq: number | null): Promise<ResponseFrame> {
    const { data } = await this.challenge();
    const signature = sign(null, Buffer.from(helloSignedText(data.nonce), "utf8"), key.privateKey).toString("base64url");
    return this.call("hello", { protocol: PROTOCOL_VERSION, device: deviceId, signature, lastSeq });
  }

  call(method: MethodName, params: Record<string, unknown>): Promise<ResponseFrame> {
    const id = this.#nextId;
    this.#nextId += 1;
    return new Promise((resolve) => {
      this.#pending.set(id, { method, resolve });
      this.#socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async waitFor(match: (event: EventFrame) => boolean): Promise<EventFrame> {
    for (;;) {
      const found = this.events.find(match);
      if (found !== undefined) return found;
      await new Promise<void>((resolve) => {
        this.#waiters.push(resolve);
      });
    }
  }

  stopRecording(): void {
    this.#recording = false;
  }

  cut(): void {
    this.stopRecording();
    this.#socket.terminate();
  }

  close(): void {
    this.#socket.close();
  }

  lastSeq(): number {
    return this.events.filter((event) => event.event !== "challenge").at(-1)?.seq ?? 0;
  }

  #receive(data: RawData): void {
    if (!this.#recording) return;
    if (!Buffer.isBuffer(data)) throw new Error("server sent a binary frame");
    const json = parseJson(data.toString("utf8"));
    if (!json.ok) throw new Error("server sent non-JSON");
    if (isPrimaryFrame(json.value)) {
      this.#ask(json.value);
      return;
    }
    const parsed = parseServerFrame(json.value, (id) => this.#pending.get(id)?.method, "closed");
    if (!parsed.ok) throw new Error(`server sent an invalid frame: ${JSON.stringify(parsed.issues)}`);
    if (parsed.value.kind === "response") {
      const pending = this.#pending.get(parsed.value.frame.id);
      this.#pending.delete(parsed.value.frame.id);
      pending?.resolve(parsed.value.frame);
      return;
    }
    if (parsed.value.kind === "unknown event") throw new Error(`server sent an unknown event ${parsed.value.event}`);
    this.events.push(parsed.value.frame);
    for (const wake of this.#waiters.splice(0)) wake();
  }

  #ask(value: unknown): void {
    const parsed = parsePrimaryFrame(value);
    if (!parsed.ok || parsed.value.kind !== "ask") return;
    const { ask, name, params } = parsed.value.frame;
    this.asks.push({ ask, name, params: params as Record<string, unknown> });
    const answer = async (): Promise<void> => {
      if (this.#onAsk === undefined) return;
      let reply: TestAskReply;
      try {
        reply = await this.#onAsk({ ask, name, params: params as Record<string, unknown> });
      } catch (error) {
        reply = {
          ok: false,
          error: {
            code: "internal",
            message: error instanceof Error ? error.message : "internal error",
          },
        };
      }
      this.#socket.send(
        JSON.stringify(
          reply.ok
            ? { answer: ask, ok: true, result: reply.result ?? {} }
            : { answer: ask, ok: false, error: reply.error },
        ),
      );
    };
    void answer();
  }
}
