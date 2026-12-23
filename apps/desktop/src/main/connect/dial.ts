import { createPublicKey, type KeyObject } from 'node:crypto'
import type { Reach } from '@chaeyn/classify-protocol'
import {
  ConnectSession,
  fromBase64url,
  PATH_RANK,
  type ConnectStream,
  type NoiseKeypair,
} from '@chaeyn/classify-protocol/connect'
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
  readonly signal?: AbortSignal
}

const DEFAULT_OPEN_TIMEOUT_MS = 15_000
const REDIAL_OPEN_TIMEOUT_MS = 3_000
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 5_000
const RELAY_ATTACH_TIMEOUT_MS = 5_000

async function openRelayStream(
  relay: string,
  server: string,
  options: OpenRelayOptions = {},
): Promise<{
  readonly stream: ConnectStream
  readonly close: () => void
  readonly terminate: () => void
}> {
  if (options.signal?.aborted) throw new Error('the relay socket was cancelled')
  const ws = new WebSocket(relaySocketUrl(relay, server))
  let cancelled = false
  let cancelOpen: (() => void) | null = null
  const cancelSocket = () => {
    if (cancelled) return
    cancelled = true
    try {
      ws.terminate()
    } catch {} // oxlint-disable-line no-empty
    cancelOpen?.()
  }
  options.onSocket?.(cancelSocket)
  const stream = webSocketStream(ws)
  await new Promise<void>((resolve, reject) => {
    if (cancelled || options.signal?.aborted) {
      try {
        ws.terminate()
      } catch {} // oxlint-disable-line no-empty
      reject(new Error('the relay socket was cancelled'))
      return
    }
    let settled = false
    const onAbort = () => {
      cancelSocket()
    }
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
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
    }, options.timeoutMs ?? DEFAULT_OPEN_TIMEOUT_MS)
    cancelOpen = () => {
      finish(new Error('the relay socket was cancelled'))
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })
    ws.once('open', () => {
      finish()
    })
    ws.once('error', (error: Error) => {
      finish(error)
    })
    ws.on('close', (code: number, reason: Buffer) => {
      const error = new Error('the relay closed before it answered') as Error & {
        code?: number
        reason?: string
      }
      error.code = code
      const text = reason.toString('utf8')
      if (text !== '') error.reason = text
      finish(error)
    })
  })
  return {
    stream,
    close: () => {
      ws.close()
    },
    terminate: () => {
      try {
        ws.terminate()
      } catch {} // oxlint-disable-line no-empty
    },
  }
}

export interface AttachRelayOptions {
  readonly openTimeoutMs?: number
  readonly timeoutMs?: number
  readonly onSocket?: (cancel: () => void) => void
  readonly signal?: AbortSignal
}

export interface AttachedRelay {
  readonly id: number
  close(): void
}

export async function attachKeyRelay(
  session: ConnectSession,
  relay: string,
  server: string,
  options: AttachRelayOptions = {},
): Promise<AttachedRelay> {
  const openTimeoutMs = options.openTimeoutMs ?? REDIAL_OPEN_TIMEOUT_MS
  const timeoutMs = options.timeoutMs ?? RELAY_ATTACH_TIMEOUT_MS
  let opened: {
    readonly stream: ConnectStream
    readonly close: () => void
    readonly terminate: () => void
  }
  try {
    opened = await openRelayStream(relay, server, {
      timeoutMs: openTimeoutMs,
      ...(options.onSocket === undefined ? {} : { onSocket: options.onSocket }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
  } catch (error) {
    const failure = error instanceof Error ? error : new Error(String(error))
    throw Object.assign(failure, { stage: 'open' as const })
  }
  const onAbort = () => {
    opened.terminate()
  }
  if (options.signal?.aborted) {
    opened.terminate()
    throw Object.assign(new Error('the relay socket was cancelled'), { stage: 'attach' as const })
  }
  options.signal?.addEventListener('abort', onAbort, { once: true })
  let rejectTimeout: ((error: Error) => void) | null = null
  const timeoutPromise = new Promise<never>((_, reject) => {
    rejectTimeout = reject
  })
  const timer = setTimeout(() => {
    opened.terminate()
    rejectTimeout?.(new Error('the relay attach timed out'))
  }, timeoutMs)
  try {
    const id = await Promise.race([
      session.attach(opened.stream, { rank: PATH_RANK.relay, kind: 'relay' }),
      timeoutPromise,
    ])
    return { id, close: opened.close }
  } catch (error) {
    opened.terminate()
    const failure = error instanceof Error ? error : new Error(String(error))
    throw Object.assign(failure, { stage: 'attach' as const })
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', onAbort)
  }
}

export interface DialKeyReachOptions {
  readonly openTimeoutMs?: number
  readonly handshakeTimeoutMs?: number
  readonly signal?: AbortSignal
}

export async function dialKeyReach(
  reach: Extract<Reach, { kind: 'key' }>,
  privateKey: KeyObject,
  noise: NoiseKeypair,
  options: DialKeyReachOptions = {},
): Promise<ConnectSession> {
  if (reach.relays.length === 0) throw new Error('the key reach has no relay')
  if (options.signal?.aborted) throw new Error('the relay dial was cancelled')
  const openTimeoutMs = options.openTimeoutMs ?? DEFAULT_OPEN_TIMEOUT_MS
  const handshakeTimeoutMs = options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS
  const identity = {
    ed25519PublicKey: rawEd25519PublicKey(privateKey),
    ed25519PrivateKey: privateKey,
    noise,
  }
  const controller = new AbortController()
  const onParentAbort = () => {
    controller.abort()
  }
  options.signal?.addEventListener('abort', onParentAbort, { once: true })
  const attempts = reach.relays.map(async (relay) => {
    const { stream, terminate } = await openRelayStream(relay, reach.server, {
      timeoutMs: openTimeoutMs,
      signal: controller.signal,
    })
    const isAborted = (): boolean => controller.signal.aborted
    const onAbort = () => {
      terminate()
    }
    if (isAborted()) {
      terminate()
      throw new Error('the relay dial was cancelled')
    }
    controller.signal.addEventListener('abort', onAbort, { once: true })
    let rejectTimeout: ((error: Error) => void) | null = null
    const timeoutPromise = new Promise<never>((_, reject) => {
      rejectTimeout = reject
    })
    const timer = setTimeout(() => {
      terminate()
      rejectTimeout?.(new Error('connect: the handshake timed out'))
    }, handshakeTimeoutMs)
    try {
      const session = await Promise.race([
        ConnectSession.connect(stream, {
          identity,
          serverId: reach.server,
          expectedPeerKey: fromBase64url(reach.publicKey),
          pathRank: PATH_RANK.relay,
          pathKind: 'relay',
        }),
        timeoutPromise,
      ])
      if (isAborted()) {
        session.close()
        throw new Error('the relay dial was cancelled')
      }
      return session
    } catch (error) {
      terminate()
      throw error
    } finally {
      clearTimeout(timer)
      controller.signal.removeEventListener('abort', onAbort)
    }
  })
  let winner: ConnectSession
  try {
    winner = await Promise.any(attempts)
  } catch (error) {
    if (error instanceof AggregateError && error.errors.length > 0) throw error.errors[0]
    throw error
  } finally {
    options.signal?.removeEventListener('abort', onParentAbort)
    controller.abort()
  }
  void Promise.allSettled(attempts).then((results) => {
    for (const result of results) {
      if (result.status === 'fulfilled' && result.value !== winner) result.value.close()
    }
  })
  return winner
}
