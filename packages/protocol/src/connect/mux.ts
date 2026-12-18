import { FILES_PIECE_BYTES } from "./files.js";
import { CHANNEL_IDS, type ChannelId, type ConnectSession } from "./session.js";
import type { ConnectStream } from "./stream.js";

const MAX_FILE_INFLIGHT_BYTES = 3 * FILES_PIECE_BYTES;

export function screenStreamKey(data: Uint8Array): string {
  let key = "";
  for (const byte of data.subarray(0, 4)) key += byte.toString(16).padStart(2, "0");
  return key;
}

export class ConnectMux {
  readonly session: ConnectSession;
  onclose: ((code: number, reason: string) => void) | null = null;

  readonly #queues: Uint8Array[][] = [[], [], [], [], []];
  readonly #screen = new Map<string, Uint8Array>();
  #messageHandler: ((channel: ChannelId, data: Uint8Array) => void) | null = null;
  #receiveWired = false;
  #scheduled = false;
  #fileScheduled = false;
  #waitingForSendable = false;
  #waitingForFileDrain = false;
  #stopFileDrain: (() => void) | null = null;
  readonly #stopPathListener: () => void;
  #flushing = false;
  #closed = false;

  constructor(session: ConnectSession) {
    this.session = session;
    this.#stopPathListener = session.addPathListener(() => {
      const waiting = this.#waitingForFileDrain || this.#waitingForSendable;
      this.#clearFileDrain();
      this.#waitingForSendable = false;
      if (waiting) this.#schedule();
    });
    session.onclose = (code, reason) => {
      this.#closed = true;
      this.#stopPathListener();
      this.#clearFileDrain();
      this.onclose?.(code, reason);
    };
    session.addSendableListener(() => {
      if (!this.#waitingForSendable) return;
      this.#waitingForSendable = false;
      this.#schedule();
    });
  }

  get onmessage(): ((channel: ChannelId, data: Uint8Array) => void) | null {
    return this.#messageHandler;
  }

  set onmessage(handler: ((channel: ChannelId, data: Uint8Array) => void) | null) {
    this.#messageHandler = handler;
    if (handler === null || this.#receiveWired) return;
    this.#receiveWired = true;
    this.session.onmessage = (channel, data) => {
      this.#messageHandler?.(channel, data);
    };
  }

  get closed(): boolean {
    return this.#closed || this.session.closed;
  }

  get pendingFrames(): number {
    let count = this.#screen.size;
    for (const queue of this.#queues) count += queue.length;
    return count;
  }

  send(channel: ChannelId, data: Uint8Array): void {
    if (this.closed) throw new Error("connect: the mux is closed");
    if (channel === 2) this.#screen.set(screenStreamKey(data), data);
    else this.#queues[channel]?.push(data);
    this.#schedule();
  }

  flush(): void {
    this.#scheduled = false;
    if (this.#flushing || this.closed) return;
    this.#flushing = true;
    try {
      this.#drain();
    } finally {
      this.#flushing = false;
    }
  }

  async attach(stream: ConnectStream): Promise<void> {
    await this.session.attach(stream);
    this.flush();
  }

  close(code = 1000, reason = ""): void {
    if (this.closed) return;
    this.#closed = true;
    this.#stopPathListener();
    this.#clearFileDrain();
    for (const queue of this.#queues) queue.length = 0;
    this.#screen.clear();
    this.session.close(code, reason);
  }

  #schedule(): void {
    if (this.#scheduled) return;
    this.#scheduled = true;
    queueMicrotask(() => {
      this.flush();
    });
  }

  #drain(): void {
    for (;;) {
      if (!this.session.hasPath) return;
      let progressed = false;
      for (const channel of [0, 4] as const) {
        for (;;) {
          const data = this.#queues[channel]?.shift();
          if (data === undefined) break;
          this.session.send(channel, data);
          progressed = true;
        }
      }
      for (;;) {
        const data = this.#queues[1]?.shift();
        if (data === undefined) break;
        this.session.send(1, data);
        progressed = true;
      }
      for (const [key, data] of this.#screen) {
        this.#screen.delete(key);
        this.session.send(2, data);
        progressed = true;
      }
      const file = this.#queues[3]?.shift();
      if (file !== undefined) {
        const buffered = this.session.bufferedAmount(3);
        if (buffered !== null && buffered > 0) {
          this.#queues[3]?.unshift(file);
          this.#waitForFileDrain();
          return;
        }
        if (this.session.unackedBytesOn(3) > MAX_FILE_INFLIGHT_BYTES) {
          this.#queues[3]?.unshift(file);
          this.#waitingForSendable = true;
          return;
        }
        this.session.send(3, file);
        progressed = true;
        if ((this.#queues[3]?.length ?? 0) > 0) {
          this.#scheduleFile();
          return;
        }
      }
      if (!progressed) return;
    }
  }

  #scheduleFile(): void {
    if (this.#fileScheduled || this.closed) return;
    this.#fileScheduled = true;
    const run = (): void => {
      this.#fileScheduled = false;
      this.flush();
    };
    if (typeof setImmediate === "function") setImmediate(run);
    else setTimeout(run, 0);
  }

  #waitForFileDrain(): void {
    if (this.#waitingForFileDrain || this.closed) return;
    this.#waitingForFileDrain = true;
    this.#stopFileDrain = this.session.addBufferedAmountLowListener(3, () => {
      this.#clearFileDrain();
      this.#schedule();
    });
  }

  #clearFileDrain(): void {
    this.#waitingForFileDrain = false;
    this.#stopFileDrain?.();
    this.#stopFileDrain = null;
  }
}

export function isChannelId(value: number): value is ChannelId {
  return (CHANNEL_IDS as readonly number[]).includes(value);
}