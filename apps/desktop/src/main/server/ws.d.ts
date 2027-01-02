declare module 'ws' {
  export type RawData = Buffer | ArrayBuffer | Buffer[]

  export class WebSocket {
    static readonly OPEN: number
    constructor(url: string, options?: { readonly headers?: Record<string, string> })
    readonly readyState: number
    readonly bufferedAmount: number
    send(data: string | Buffer, options?: { readonly binary?: boolean }): void
    close(code?: number, reason?: string): void
    ping(): void
    terminate(): void
    on(event: 'message', listener: (data: RawData, isBinary: boolean) => void): void
    on(event: 'error', listener: (error: Error) => void): void
    on(event: 'close', listener: (code: number, reason: Buffer) => void): void
    on(event: 'open' | 'ping' | 'pong', listener: () => void): void
    once(event: 'open', listener: () => void): void
    once(event: 'error', listener: (error: Error) => void): void
    once(event: 'close', listener: (code: number, reason: Buffer) => void): void
    once(
      event: 'unexpected-response',
      listener: (
        request: unknown,
        response: { readonly statusCode?: number; resume(): void },
      ) => void,
    ): void
  }

  export class WebSocketServer {
    constructor(options: { readonly server: import('node:http').Server })
    readonly clients: Set<WebSocket>
    on(
      event: 'connection',
      listener: (
        socket: WebSocket,
        request: { url?: string; headers: Record<string, string | undefined> },
      ) => void,
    ): void
    close(callback?: (error?: Error) => void): void
  }
}
