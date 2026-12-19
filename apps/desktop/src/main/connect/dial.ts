import { createPublicKey, type KeyObject } from 'node:crypto'
import type { Reach } from '@chaeyn/maru-protocol'
import {
  ConnectSession,
  fromBase64url,
  PATH_RANK,
  type ConnectStream,
  type NoiseKeypair,
} from '@chaeyn/maru-protocol/connect'
import { WebSocket, type WsSocket } from './ws'

function rawEd25519PublicKey(privateKey: KeyObject): Uint8Array {
  const jwk = createPublicKey(privateKey).export({ format: 'jwk' })
  if (typeof jwk.x !== 'string') throw new Error('the device key has no public part')
  return fromBase64url(jwk.x)
}

function relaySocketUrl(relay: string, server: string): string {
  const base = relay
    .replace(/\/+$/, '')
    .replace(/^http:/, 'ws:')
    .replace(/^https:/, 'wss:')
  return `${base}/s/${server}`
}

function bytesOf(data: unknown): Uint8Array {
  if (Buffer.isBuffer(data)) return new Uint8Array(data)
  if (Array.isArray(data)) return new Uint8Array(Buffer.concat(data))
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  throw new Error('unexpected websocket data')
}

function webSocketStream(ws: WsSocket): ConnectStream {
  const stream: ConnectStream = {
    onmessage: null,
    onclose: null,
    send(data) {
      ws.send(Buffer.from(data))
    },
    close(code, reason) {
      ws.close(code, reason)
    },
  }
  ws.on('message', (data: unknown, isBinary: boolean) => {
    if (!isBinary) return
    stream.onmessage?.(bytesOf(data))
  })
  ws.on('close', (code: number, reason: Buffer) => {
    stream.onclose?.(code, reason.toString('utf8'))
  })
  ws.on('error', () => undefined)
  return stream
}

async function openRelayStream(
  relay: string,
  server: string,
): Promise<{ readonly stream: ConnectStream; readonly close: () => void }> {
  const ws = new WebSocket(relaySocketUrl(relay, server))
  const stream = webSocketStream(ws)
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('the relay did not answer'))
    }, 15_000)
    ws.once('open', () => {
      clearTimeout(timer)
      resolve()
    })
    ws.once('error', (error: Error) => {
      clearTimeout(timer)
      reject(error)
    })
  })
  return {
    stream,
    close: () => {
      ws.close()
    },
  }
}

export async function attachKeyRelay(
  session: ConnectSession,
  relay: string,
  server: string,
): Promise<() => void> {
  const { stream, close } = await openRelayStream(relay, server)
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    await Promise.race([
      session.attach(stream, { rank: PATH_RANK.relay, kind: 'relay' }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error('the relay attach timed out'))
        }, 15_000)
      }),
    ])
  } catch (error) {
    if (timer !== null) clearTimeout(timer)
    close()
    throw error
  }
  if (timer !== null) clearTimeout(timer)
  return close
}

export async function dialKeyReach(
  reach: Extract<Reach, { kind: 'key' }>,
  privateKey: KeyObject,
  noise: NoiseKeypair,
): Promise<ConnectSession> {
  if (reach.relays.length === 0) throw new Error('the key reach has no relay')
  const identity = {
    ed25519PublicKey: rawEd25519PublicKey(privateKey),
    ed25519PrivateKey: privateKey,
    noise,
  }
  const attempts = reach.relays.map(async (relay) => {
    const { stream } = await openRelayStream(relay, reach.server)
    return ConnectSession.connect(stream, {
      identity,
      serverId: reach.server,
      expectedPeerKey: fromBase64url(reach.publicKey),
      pathRank: PATH_RANK.relay,
      pathKind: 'relay',
    })
  })
  let winner: ConnectSession
  try {
    winner = await Promise.any(attempts)
  } catch (error) {
    if (error instanceof AggregateError && error.errors.length > 0) throw error.errors[0]
    throw error
  }
  void Promise.allSettled(attempts).then((results) => {
    for (const result of results) {
      if (result.status === 'fulfilled' && result.value !== winner) result.value.close()
    }
  })
  return winner
}
