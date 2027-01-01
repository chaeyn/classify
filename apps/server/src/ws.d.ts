declare module "ws" {
  import type { ClientRequest, IncomingMessage, Server as HttpServer } from "node:http";
  import type { Duplex } from "node:stream";

  export type RawData = Buffer | ArrayBuffer | Buffer[];

  export class WebSocket {
    static readonly CONNECTING: 0;
    static readonly OPEN: 1;
    static readonly CLOSING: 2;
    static readonly CLOSED: 3;
    constructor(
      url: string,
      options?: {
        readonly perMessageDeflate?: boolean;
        readonly handshakeTimeout?: number;
        readonly headers?: Readonly<Record<string, string>>;
        readonly autoPong?: boolean;
      },
    );
    readonly readyState: number;
    readonly bufferedAmount: number;
    send(data: string | Buffer | Uint8Array, options?: { readonly binary?: boolean }): void;
    close(code?: number, reason?: string): void;
    ping(): void;
    terminate(): void;
    on(event: "message", listener: (data: RawData, isBinary: boolean) => void): void;
    on(event: "error", listener: (error: Error) => void): void;
    on(event: "close", listener: (code: number, reason: Buffer) => void): void;
    on(event: "open" | "ping" | "pong", listener: () => void): void;
    on(event: "unexpected-response", listener: (request: ClientRequest, response: IncomingMessage) => void): void;
    once(event: "open", listener: () => void): void;
    once(event: "error", listener: (error: Error) => void): void;
    once(event: "close", listener: (code: number, reason: Buffer) => void): void;
  }

  export class WebSocketServer {
    constructor(
      options: ({ readonly server: HttpServer } | { readonly noServer: true }) & {
        readonly maxPayload: number;
        readonly perMessageDeflate: boolean;
      },
    );
    handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer, callback: (socket: WebSocket) => void): void;
    emit(event: "connection", socket: WebSocket, request: IncomingMessage): boolean;
    readonly clients: Set<WebSocket>;
    on(event: "connection", listener: (socket: WebSocket, request: IncomingMessage) => void): void;
    on(event: "error", listener: (error: Error) => void): void;
    on(event: "close", listener: () => void): void;
    close(callback?: (error?: Error) => void): void;
  }
}
