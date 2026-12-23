import { createServer } from 'node:http'
import type { ConnectSession } from '@chaeyn/classify-protocol/connect'
import { WebSocketServer, type WsSocket } from './ws'

export interface LocalBridge {
  readonly url: string
  close(): Promise<void>
}

function text(data: unknown): string {
  if (Buffer.isBuffer(data)) return data.toString('utf8')
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8')
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8')
  return ''
}

export async function startLocalBridge(session: ConnectSession): Promise<LocalBridge> {
  const http = createServer()
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: 1_000_000,
    perMessageDeflate: false,
  })
  http.on('upgrade', (request, socket, head) => {
    sockets.handleUpgrade(request, socket, head, (upgraded) => {
      onConnection(upgraded)
    })
  })
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  let current: WsSocket | null = null
  let pending: string[] = []
  let pendingSession: Uint8Array[] = []

  const flushSession = (): void => {
    while (pendingSession.length > 0) {
      const frame = pendingSession[0]
      if (frame === undefined || !session.hasPath) return
      try {
        session.send(0, frame)
      } catch {
        return
      }
      pendingSession.shift()
    }
  }

  const sendSession = (frame: Uint8Array): void => {
    if (!session.hasPath) {
      pendingSession.push(frame)
      return
    }
    try {
      session.send(0, frame)
    } catch {
      if (!session.hasPath) {
        pendingSession.push(frame)
        return
      }
      throw new Error('the key reach could not send the frame')
    }
  }

  const stopPath = session.addPathListener((path) => {
    if (path !== null) flushSession()
  })

  const onConnection = (socket: WsSocket): void => {
    current = socket
    for (const text of pending.splice(0)) socket.send(text)
    socket.on('message', (data: unknown, isBinary: boolean) => {
      const body = isBinary ? decoder.decode(new Uint8Array(data as Buffer)) : text(data)
      sendSession(encoder.encode(body))
    })
    socket.on('close', () => {
      if (current === socket) current = null
    })
    socket.on('error', () => undefined)
  }
  sockets.on('connection', onConnection)
  // oxlint-disable-next-line unicorn/prefer-add-event-listener
  session.onmessage = (channel, data) => {
    if (channel !== 0) return
    const text = decoder.decode(data)
    const socket = current
    if (socket === null || socket.readyState !== 1) {
      pending.push(text)
      return
    }
    socket.send(text)
  }
  // oxlint-disable-next-line unicorn/prefer-add-event-listener
  session.onclose = (code, reason) => {
    const socket = current
    current = null
    socket?.close(code, reason)
  }

  await new Promise<void>((resolve) => {
    http.listen(0, '127.0.0.1', () => {
      resolve()
    })
  })
  const address = http.address()
  if (address === null || typeof address === 'string')
    throw new Error('the local bridge did not bind')
  return {
    url: `ws://127.0.0.1:${String(address.port)}/`,
    close: async () => {
      // oxlint-disable-next-line unicorn/prefer-add-event-listener
      session.onmessage = null
      // oxlint-disable-next-line unicorn/prefer-add-event-listener
      session.onclose = null
      stopPath()
      pending = []
      pendingSession = []
      for (const socket of sockets.clients) socket.terminate()
      await new Promise<void>((resolve) => {
        sockets.close(() => {
          resolve()
        })
      })
      await new Promise<void>((resolve) => {
        http.close(() => {
          resolve()
        })
      })
    },
  }
}
