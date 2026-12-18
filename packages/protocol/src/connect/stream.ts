export interface ConnectStream {
  send(data: Uint8Array): void;
  sendFrame?(data: Uint8Array): void;
  bufferedAmount?(channel: number): number;
  addBufferedAmountLowListener?(channel: number, listener: () => void): () => void;
  close(code?: number, reason?: string): void;
  onmessage: ((data: Uint8Array) => void) | null;
  onclose: ((code: number, reason: string) => void) | null;
}

type StreamPair = {
  readonly a: ConnectStream;
  readonly b: ConnectStream;
};

export function memoryStreamPair(): StreamPair {
  let aOpen = true;
  let bOpen = true;
  const a: ConnectStream = {
    onmessage: null,
    onclose: null,
    send(data) {
      if (!aOpen || !bOpen) return;
      const copy = new Uint8Array(data);
      queueMicrotask(() => {
        if (bOpen) b.onmessage?.(copy);
      });
    },
    close(code = 1000, reason = "") {
      if (!aOpen) return;
      aOpen = false;
      queueMicrotask(() => {
        if (!bOpen) return;
        bOpen = false;
        b.onclose?.(code, reason);
      });
    },
  };
  const b: ConnectStream = {
    onmessage: null,
    onclose: null,
    send(data) {
      if (!bOpen || !aOpen) return;
      const copy = new Uint8Array(data);
      queueMicrotask(() => {
        if (aOpen) a.onmessage?.(copy);
      });
    },
    close(code = 1000, reason = "") {
      if (!bOpen) return;
      bOpen = false;
      queueMicrotask(() => {
        if (!aOpen) return;
        aOpen = false;
        a.onclose?.(code, reason);
      });
    },
  };
  return { a, b };
}