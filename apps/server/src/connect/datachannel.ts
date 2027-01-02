import { createRequire } from "node:module";

export interface NativeDataChannel {
  getLabel(): string;
  isOpen(): boolean;
  sendMessageBinary(data: Buffer): boolean;
  bufferedAmount(): number;
  setBufferedAmountLowThreshold(bytes: number): void;
  onBufferedAmountLow(listener: () => void): void;
  close(): void;
  onOpen(listener: () => void): void;
  onClosed(listener: () => void): void;
  onError(listener: (error: string) => void): void;
  onMessage(listener: (data: string | Buffer) => void): void;
}

export interface NativePeerConnection {
  createDataChannel(
    label: string,
    config: {
      negotiated?: boolean;
      id?: number;
      unordered?: boolean;
      maxRetransmits?: number;
    },
  ): NativeDataChannel;
  setLocalDescription(type?: string): void;
  setRemoteDescription(sdp: string, type: string): void;
  addRemoteCandidate(candidate: string, mid: string): void;
  onLocalDescription(listener: (sdp: string, type: string) => void): void;
  onLocalCandidate(listener: (candidate: string, mid: string) => void): void;
  onStateChange(listener: (state: string) => void): void;
  close(): void;
  state(): string;
}

export interface NativeDataChannelModule {
  PeerConnection: new (
    name: string,
    config: { iceServers?: readonly unknown[]; disableAutoNegotiation?: boolean },
  ) => NativePeerConnection;
  getLibraryVersion(): string;
  cleanup(): void;
}

let loaded: NativeDataChannelModule | null = null;

export function loadNodeDataChannel(): NativeDataChannelModule {
  if (loaded !== null) return loaded;
  const require = createRequire(import.meta.url);
  loaded = require("node-datachannel") as NativeDataChannelModule;
  return loaded;
}