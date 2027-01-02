export type VoiceCallSocketData = string | ArrayBuffer | ArrayBufferView;

export type VoiceCallSocketMessageEvent = { readonly data: VoiceCallSocketData };

export type VoiceCallSocketCloseEvent = { readonly code: number; readonly reason: string };

export type VoiceCallSocket = {
  binaryType?: string;
  readonly bufferedAmount?: number;
  send(data: string | ArrayBuffer): void;
  close(code?: number, reason?: string): void;
  onopen: (() => void) | null;
  onmessage: ((event: VoiceCallSocketMessageEvent) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onclose: ((event: VoiceCallSocketCloseEvent) => void) | null;
};

export type VoiceCallSocketFactory = (
  url: string,
  headers: Record<string, string> | undefined,
) => VoiceCallSocket;

export function openVoiceCallSocket(
  url: string,
  headers?: Record<string, string>,
): VoiceCallSocket {
  const Socket = WebSocket as unknown as new (
    target: string,
    protocols?: string | string[],
    options?: { headers?: Record<string, string> },
  ) => WebSocket;
  const socket = new Socket(url, undefined, headers ? { headers } : undefined);
  socket.binaryType = 'arraybuffer';
  return socket as unknown as VoiceCallSocket;
}

export function voiceCallSocketBytes(data: VoiceCallSocketData): Uint8Array | null {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return null;
}

export function voiceCallSendBytes(frame: Uint8Array): ArrayBuffer {
  return frame.buffer.slice(frame.byteOffset, frame.byteOffset + frame.byteLength) as ArrayBuffer;
}
