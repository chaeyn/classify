import { createPublicKey, generateKeyPairSync } from 'node:crypto'
import { createServer } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocketServer } from 'ws'
import {
  acceptSessionPath,
  ConnectSession,
  generateNoiseKeypair,
  memoryStreamPair,
  PATH_RANK,
  type ConnectIdentity,
  type ConnectStream,
} from '@chaeyn/classify-protocol/connect'
import { attachKeyRelay, dialKeyReach } from './dial'

const SERVER_ID = 'aaaaaaaaaaaaaaaaaaaaaaaaaa'
const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function makeIdentity(): ConnectIdentity {
  const { privateKey } = generateKeyPairSync('ed25519')
  const jwk = createPublicKey(privateKey).export({ format: 'jwk' })
  if (typeof jwk.x !== 'string') throw new Error('no public key')
  return {
    ed25519PublicKey: new Uint8Array(Buffer.from(jwk.x, 'base64url')),
    ed25519PrivateKey: privateKey,
    noise: generateNoiseKeypair(),
  }
}

async function relayPair(): Promise<{ client: ConnectSession; server: ConnectSession }> {
  const serverIdentity = makeIdentity()
  const clientIdentity = makeIdentity()
  const streams = memoryStreamPair()
  const [server, client] = await Promise.all([
    ConnectSession.accept(streams.b, {
      identity: serverIdentity,
      serverId: SERVER_ID,
      pathRank: PATH_RANK.relay,
      pathKind: 'relay',
    }),
    ConnectSession.connect(streams.a, {
      identity: clientIdentity,
      serverId: SERVER_ID,
      expectedPeerKey: serverIdentity.ed25519PublicKey,
      pathRank: PATH_RANK.relay,
      pathKind: 'relay',
    }),
  ])
  return { client, server }
}

async function attachRelay(server: ConnectSession): Promise<string> {
  const http = createServer()
  const sockets = new WebSocketServer({ server: http })
  sockets.on('connection', (socket) => {
    const stream: ConnectStream = {
      onmessage: null,
      onclose: null,
      send(data) {
        socket.send(Buffer.from(data))
      },
      close(code, reason) {
        const safe =
          code === 1000 || (code !== undefined && code >= 3000 && code <= 4999) ? code : 1000
        socket.close(safe, reason)
      },
    }
    socket.on('message', (data: unknown, isBinary: boolean) => {
      if (!isBinary) return
      stream.onmessage?.(new Uint8Array(data as Buffer))
    })
    socket.on('close', (code: number, reason: Buffer) => {
      stream.onclose?.(code, reason.toString('utf8'))
    })
    socket.on('error', () => undefined)
    void acceptSessionPath(stream, new Map([[server.id ?? '', server]]), {
      rank: PATH_RANK.relay,
      kind: 'relay',
    })
  })
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  const address = http.address()
  if (address === null || typeof address === 'string') throw new Error('no port')
  cleanups.push(async () => {
    for (const socket of sockets.clients) socket.terminate()
    await new Promise<void>((resolve) => sockets.close(() => resolve()))
    http.closeAllConnections()
    await new Promise<void>((resolve) => http.close(() => resolve()))
  })
  return `http://127.0.0.1:${String(address.port)}`
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

describe('key relay reattach', () => {
  it('attaches a new relay path to the existing session and sends traffic on it', async () => {
    const { client, server } = await relayPair()
    cleanups.push(() => client.close())
    cleanups.push(() => server.close())
    const relay = await attachRelay(server)
    const first = client.path
    const attached = await attachKeyRelay(client, relay, SERVER_ID)
    expect(attached.id).toBeGreaterThan(first?.id ?? 0)
    cleanups.push(() => attached.close())
    const received: string[] = []
    server.subscribe(0, (data) => {
      received.push(new TextDecoder().decode(data))
    })
    client.send(0, new TextEncoder().encode('reattached'))
    await waitFor(() => received.length === 1)
    expect(received).toEqual(['reattached'])
  })

  it('cancels a relay attach through the socket hook', async () => {
    const { client, server } = await relayPair()
    cleanups.push(() => client.close())
    cleanups.push(() => server.close())
    const relay = await attachRelay(server)
    const failure = await new Promise<Error>((resolve) => {
      attachKeyRelay(client, relay, SERVER_ID, {
        onSocket: (cancel) => {
          cancel()
        },
      }).catch((error: Error) => resolve(error))
    })
    expect(failure.message).toMatch(/attach|cancel/i)
  })
})

async function silentRelay(): Promise<string> {
  const http = createServer()
  const sockets = new WebSocketServer({ server: http })
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  const address = http.address()
  if (address === null || typeof address === 'string') throw new Error('no port')
  cleanups.push(async () => {
    for (const socket of sockets.clients) socket.terminate()
    await new Promise<void>((resolve) => sockets.close(() => resolve()))
    http.closeAllConnections()
    await new Promise<void>((resolve) => http.close(() => resolve()))
  })
  return `http://127.0.0.1:${String(address.port)}`
}

describe('dialKeyReach', () => {
  it('fails after the handshake timeout when the peer never answers', async () => {
    const relay = await silentRelay()
    const client = makeIdentity()
    const server = makeIdentity()
    const started = Date.now()
    await expect(
      dialKeyReach(
        {
          kind: 'key',
          server: SERVER_ID,
          publicKey: Buffer.from(server.ed25519PublicKey).toString('base64url'),
          relays: [relay],
        },
        client.ed25519PrivateKey,
        client.noise,
        { handshakeTimeoutMs: 60 },
      ),
    ).rejects.toThrow(/handshake timed out/i)
    expect(Date.now() - started).toBeLessThan(1_000)
  })

  it('cancels an in-flight dial when the abort signal fires', async () => {
    const relay = await silentRelay()
    const client = makeIdentity()
    const server = makeIdentity()
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 30)
    await expect(
      dialKeyReach(
        {
          kind: 'key',
          server: SERVER_ID,
          publicKey: Buffer.from(server.ed25519PublicKey).toString('base64url'),
          relays: [relay],
        },
        client.ed25519PrivateKey,
        client.noise,
        { handshakeTimeoutMs: 5_000, signal: controller.signal },
      ),
    ).rejects.toThrow(/cancel|closed/i)
  })
})
