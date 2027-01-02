import { randomBytes } from "node:crypto";
import {
  PROTOCOL_VERSION,
  type EventFrame,
  type Params,
  type RequestFrame,
  type ResponseFrame,
} from "@chaeyn/classify-protocol";
import { checkHello } from "../devices/devices.js";
import { deviceAsks, type DeviceConnection } from "../join/ask.js";
import { readDataId } from "../documents/data-id.js";
import { dropDocumentConnection } from "../documents/store.js";
import { dispatch, type Services } from "./dispatch.js";
import { beginSendLatency, dropSendLatencySubscriber, noteSendLatencyOutbound, type SendLatencyHandle } from "./send-latency.js";
import { newestSeq, planResume } from "./events.js";
import type { Subscriber } from "./hub.js";

export const CLOSE_REFUSED = 4401;

export const SLOW_SOCKET_BYTES = 4 * 1024 * 1024;

const DRAIN_CHECK_MS = 1_000;

interface Transport {
  send(text: string): void;
  sendFile?(data: Uint8Array): void;
  close(code: number, reason: string): void;
  buffered(): number;
}

type State =
  | { readonly kind: "challenged"; readonly nonce: string }
  | { readonly kind: "live"; readonly subscriber: Subscriber; readonly connection: DeviceConnection }
  | { readonly kind: "closed" };

export class Session {
  readonly #services: Services;
  readonly #transport: Transport;
  #state: State;
  #stalled: ReturnType<typeof setInterval> | null = null;

  constructor(services: Services, transport: Transport) {
    this.#services = services;
    this.#transport = transport;
    const nonce = randomBytes(32).toString("base64url");
    this.#state = { kind: "challenged", nonce };
    this.#sendEvent({
      event: "challenge",
      seq: newestSeq(services.db),
      data: { nonce, protocol: PROTOCOL_VERSION },
    });
  }

  receive(request: RequestFrame): void {
    this.#services.quiet?.activity();
    this.#handle(request).catch(() => undefined);
  }

  async #handle(request: RequestFrame): Promise<void> {
    let latency: SendLatencyHandle | null = null;
    try {
      const state = this.#state;
      if (state.kind === "closed") return;
      if (state.kind === "challenged") {
        if (request.method === "hello") {
          this.#hello(request.id, request.params, state.nonce);
          return;
        }
        this.#refuse(request.id, "hello_required", "send hello first");
        return;
      }
      if (!this.#services.hub.has(state.subscriber)) return;
      if (request.method === "conversation.send") {
        latency = beginSendLatency(this.#services.db, state.subscriber, request.params);
      }
      const frame = await dispatch(
        this.#services,
        {
          kind: "device",
          id: state.subscriber.device,
          connection: state.subscriber,
          ...(latency === null ? {} : { latency }),
        },
        request,
      );
      if (this.#state.kind === "closed") {
        latency?.drop();
        return;
      }
      if (latency !== null) {
        if (frame.ok) latency.noteAck();
        else latency.drop();
      }
      this.#send(frame);
      this.#services.hub.flush();
    } catch (error) {
      latency?.drop();
      if (this.#state.kind === "closed") return;
      const message = error instanceof Error && error.name === "Cancelled" ? "cancelled" : "internal error";
      this.#send({ id: request.id, ok: false, error: { code: "internal", message } });
    }
  }

  deviceFrame(value: unknown): void {
    const state = this.#state;
    if (state.kind !== "live" || !this.#services.hub.has(state.subscriber)) return;
    deviceAsks(this.#services.db).receive(state.connection, value);
  }

  deviceFile(data: Uint8Array): void {
    const state = this.#state;
    if (state.kind !== "live" || !this.#services.hub.has(state.subscriber)) return;
    deviceAsks(this.#services.db).receiveFile(state.connection, data);
  }

  closed(): string | null {
    const state = this.#state;
    this.#state = { kind: "closed" };
    if (this.#stalled !== null) clearInterval(this.#stalled);
    if (state.kind !== "live") return null;
    dropSendLatencySubscriber(state.subscriber);
    dropDocumentConnection(this.#services.db, state.subscriber);
    this.#services.voice?.drop(state.subscriber);
    this.#services.hub.remove(state.subscriber);
    deviceAsks(this.#services.db).detach(state.connection);
    return state.subscriber.device;
  }

  #hello(id: number, params: Params<"hello">, nonce: string): void {
    const { db, hub, now } = this.#services;
    if (params.protocol !== PROTOCOL_VERSION) {
      this.#refuseAndClose(id, "version_mismatch", `this server speaks protocol ${String(PROTOCOL_VERSION)}`);
      return;
    }
    const check = checkHello(db, params.device, nonce, params.signature, now().toISOString());
    if (!check.ok) {
      const message = check.code === "revoked" ? "this device was revoked" : "unknown device or bad signature";
      this.#refuseAndClose(id, check.code, message);
      return;
    }
    const eventSeq = newestSeq(db);
    const resume = planResume(db, params.lastSeq);
    const result = check.joined ? { device: params.device, eventSeq } : { device: params.device, eventSeq, dataId: readDataId(db) };
    this.#send({ id, ok: true, result });
    if (resume.kind === "reset") this.#sendEvent({ event: "reset", seq: eventSeq, data: {} });
    const transport = this.#transport;
    const subscriber: Subscriber = {
      device: params.device,
      sentSeq: resume.kind === "reset" ? eventSeq : resume.after,
      send: (frame) => {
        this.#offer(subscriber, frame);
      },
      close: (code, reason) => {
        transport.close(code, reason);
      },
    };
    const connection: DeviceConnection = {
      device: params.device,
      send: (text) => {
        transport.send(text);
      },
      ...(transport.sendFile === undefined
        ? {}
        : {
            sendFile: (data: Uint8Array) => {
              transport.sendFile?.(data);
            },
          }),
    };
    this.#state = { kind: "live", subscriber, connection };
    hub.add(subscriber);
    deviceAsks(db).attach(connection);
  }

  #offer(subscriber: Subscriber, frame: EventFrame): void {
    if (this.#stalled !== null) return;
    if (this.#transport.buffered() <= SLOW_SOCKET_BYTES) {
      this.#sendEvent(frame, subscriber);
      return;
    }
    this.#stalled = setInterval(() => {
      this.#resync(subscriber);
    }, DRAIN_CHECK_MS);
    this.#stalled.unref();
  }

  #resync(subscriber: Subscriber): void {
    if (this.#stalled === null || this.#transport.buffered() > 0) return;
    clearInterval(this.#stalled);
    this.#stalled = null;
    subscriber.sentSeq = newestSeq(this.#services.db);
    this.#sendEvent({ event: "reset", seq: subscriber.sentSeq, data: {} }, subscriber);
  }

  #refuse(id: number, code: "hello_required", message: string): void {
    this.#send({ id, ok: false, error: { code, message } });
  }

  #refuseAndClose(id: number, code: "version_mismatch" | "unauthorized" | "revoked", message: string): void {
    this.#send({ id, ok: false, error: { code, message } });
    this.#state = { kind: "closed" };
    this.#transport.close(CLOSE_REFUSED, code);
  }

  #send(frame: ResponseFrame): void {
    this.#transport.send(JSON.stringify(frame));
  }

  #sendEvent(frame: EventFrame, subscriber?: Subscriber): void {
    if (subscriber !== undefined) noteSendLatencyOutbound(subscriber, frame);
    this.#transport.send(JSON.stringify(frame));
  }
}
