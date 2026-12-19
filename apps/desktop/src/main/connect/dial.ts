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
      const safe =
        code !== undefined && (code === 1000 || (code >= 3000 && code <= 4999)) ? code : 1000
      ws.close(safe, reason)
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

interface OpenRelayOptions {
  readonly timeoutMs?: number
  readonly onSocket?: (cancel: () => void) => void
}

async function openRelayStream(
  relay: string,
  server: string,
  options: OpenRelayOptions = {},
): Promise<{ readonly stream: ConnectStream; readonly close: () => void }> {
  const ws = new WebSocket(relaySocketUrl(relay, server))
  let cancelled = false
  let cancelOpen: (() => void) | null = null
  options.onSocket?.(() => {
    if (cancelled) return
    cancelled = true
    try {
      ws.terminate()
    } catch {} // oxlint-disable-line no-empty
    cancelOpen?.()
  })
  const stream = webSocketStream(ws)
  await new Promise<void>((resolve, reject) => {
    if (cancelled) {
      reject(new Error('the relay socket was cancelled'))
      return
    }
    let settled = false
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error === undefined) {
        resolve()
      } else {
        if (!cancelled) {
          try {
            ws.terminate()
          } catch {} // oxlint-disable-line no-empty
        }
        reject(error)
      }
    }
    const timer = setTimeout(() => {
      finish(new Error('the relay did not answer'))
    }, options.timeoutMs ?? 15_000)
    cancelOpen = () => {
      finish(new Error('the relay socket was cancelled'))
    }
    ws.once('open', () => {
      finish()
    })
    ws.once('error', (error: Error) => {
      finish(error)
    })
    ws.on('close', () => {
      finish(new Error('the relay closed before it answered'))
    })
  })
  return {
    stream,
    close: () => {
      ws.close()
    },
  }
}

export interface AttachRelayOptions {
  readonly timeoutMs?: number
  readonly onSocket?: (cancel: () => void) => void
}

export interface AttachedRelay {
  readonly id: number
  close(): void
}

const RELAY_ATTACH_TIMEOUT_MS = 5_000

export async function attachKeyRelay(
  session: ConnectSession,
  relay: string,
  server: string,
  options: AttachRelayOptions = {},
): Promise<AttachedRelay> {
  const timeoutMs = options.timeoutMs ?? RELAY_ATTACH_TIMEOUT_MS
  let opened: { readonly stream: ConnectStream; readonly close: () => void }
  try {
    opened = await openRelayStream(relay, server, {
      timeoutMs: 15_000,
      ...(options.onSocket === undefined ? {} : { onSocket: options.onSocket }),
    })
  } catch (error) {
    const failure = error instanceof Error ? error : new Error(String(error))
    throw Object.assign(failure, { stage: 'open' as const })
  }
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    const id = await Promise.race([
      session.attach(opened.stream, { rank: PATH_RANK.relay, kind: 'relay' }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error('the relay attach timed out'))
        }, timeoutMs)
      }),
    ])
    if (timer !== null) clearTimeout(timer)
    return { id, close: opened.close }
  } catch (error) {
    if (timer !== null) clearTimeout(timer)
    opened.close()
    const failure = error instanceof Error ? error : new Error(String(error))
    throw Object.assign(failure, { stage: 'attach' as const })
  }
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
