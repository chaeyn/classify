import { createRequire } from 'node:module'

export interface WsSocket {
  readonly readyState: number
  send(data: string | Uint8Array): void
  close(code?: number, reason?: string): void
  terminate(): void
  on(event: 'message', listener: (data: unknown, isBinary: boolean) => void): void
  on(event: 'close', listener: (code: number, reason: Buffer) => void): void
  on(event: 'error', listener: (error: Error) => void): void
  on(event: 'open', listener: () => void): void
  once(event: 'open', listener: () => void): void
  once(event: 'error', listener: (error: Error) => void): void
}

interface WsServer {
  readonly clients: Set<WsSocket>
  on(event: 'connection', listener: (socket: WsSocket) => void): void
  handleUpgrade(
    request: unknown,
    socket: unknown,
    head: unknown,
    listener: (socket: WsSocket) => void,
  ): void
  close(listener: () => void): void
}

type WsModule = {
  WebSocket: new (url: string) => WsSocket
  WebSocketServer: new (options: {
    noServer?: boolean
    maxPayload?: number
    perMessageDeflate?: boolean
  }) => WsServer
}

const require = createRequire(import.meta.url)
const ws = require('ws') as WsModule

export const WebSocket = ws.WebSocket
export const WebSocketServer = ws.WebSocketServer
