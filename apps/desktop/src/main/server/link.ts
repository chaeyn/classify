import type { EventFrame } from '@chaeyn/maru-protocol'
import {
  type ConnectPathInfo,
  type ConnectSession,
  type NoiseKeypair,
} from '@chaeyn/maru-protocol/connect'
import { randomBytes, type KeyObject } from 'node:crypto'
import { backoffDelay } from '../connection/backoff'
import { errorStack } from '../nativeCallback'
import { startLocalBridge, type LocalBridge } from '../connect/bridge'
import { attachKeyRelay, dialKeyReach } from '../connect/dial'
import { startDirectPath, type DirectPath } from '../connect/webrtc'
import {
  startSshForward,
  type SshForward,
  type SshForwardOptions,
  type SshForwardStatus,
} from '@chaeyn/maru-runner'
import type { MaruServerPath, MaruServerReach, MaruServerStatus } from '../../shared/connection'
import {
  connectMaruServer,
  EMPTY_ROSTER,
  type MaruServerClient,
  type MaruServerClientOptions,
  type ServerRoster,
} from './client'

export type LinkSink = {
  status(status: MaruServerStatus): void
  rtt(rtt: number | null): void
  roster(roster: ServerRoster): void
  event(frame: EventFrame): void
}

export type ReachLinkOptions = {
  reach: MaruServerReach
  device: string
  sign: (text: string) => string
  headers: (url: string) => Record<string, string> | undefined
  log: (message: string) => void
  logError?: (message: string) => void
  client?: Pick<
    MaruServerClientOptions,
    'delay' | 'silenceMs' | 'appVersion' | 'minServer' | 'onAsk'
  >
  forward?: (options: SshForwardOptions) => SshForward
  privateKey?: KeyObject
  noise?: NoiseKeypair
}

export type ReachLink = {
  status(): MaruServerStatus
  path(): MaruServerPath | null
  url(): string | null
  roster(): ServerRoster
  client(): MaruServerClient | null
  attach(sink: LinkSink): void
  wake(): void
  stop(): void
}

function forwardStatus(status: SshForwardStatus): MaruServerStatus {
  return status.kind === 'down'
    ? { kind: 'reconnecting', retryInMs: status.retryInMs, reason: status.reason }
    : { kind: 'connecting' }
}

function parseRelayLimit(reason: string): { resetAt: string } | null {
  const match = /resets at (.+)$/.exec(reason)
  const parsed = match?.[1] === undefined ? null : Date.parse(match[1])
  return parsed === null || Number.isNaN(parsed)
    ? null
    : { resetAt: new Date(parsed).toISOString() }
}

function errorCode(error: unknown): number | null {
  if (typeof error !== 'object' || error === null || !('code' in error)) return null
  const code = (error as { code?: unknown }).code
  return typeof code === 'number' ? code : null
}

function errorReason(error: unknown): string {
  if (typeof error !== 'object' || error === null || !('reason' in error)) return ''
  const reason = (error as { reason?: unknown }).reason
  return typeof reason === 'string' ? reason : ''
}

export function openReachLink(options: ReachLinkOptions): ReachLink {
  const logError = options.logError ?? options.log
  let sink: LinkSink | null = null
  let client: MaruServerClient | null = null
  let clientUrl: string | null = null
  let roster = EMPTY_ROSTER
  let forwarded: SshForwardStatus | null = null
  let dialing: object | null = null
  let keySession: ConnectSession | null = null
  let keyPath: ConnectPathInfo | null = null
  let keyRtt: number | null = null
  let keyFailure: string | null = null
  let relayLimit: { resetAt: string } | null = null
  let keyRttTimer: ReturnType<typeof setInterval> | null = null
  let stopKeyRelay: () => void = () => undefined

  const currentRelayLimit = () => {
    if (relayLimit === null) return null
    const reset = Date.parse(relayLimit.resetAt)
    if (!Number.isNaN(reset) && reset <= Date.now()) {
      relayLimit = null
      return null
    }
    return relayLimit
  }

  const status = (): MaruServerStatus => {
    if (options.reach.kind === 'key') {
      const limit = currentRelayLimit()
      if (keyFailure !== null) {
        return {
          kind: 'reconnecting',
          retryInMs: 1000,
          reason: keyFailure,
          ...(limit ? { relayLimit: limit } : {}),
        }
      }
      if (keySession !== null && !keySession.hasPath) {
        return {
          kind: 'reconnecting',
          retryInMs: 1000,
          reason: limit
            ? 'The relay reached its daily free limit.'
            : 'The secure path is reconnecting.',
          ...(limit ? { relayLimit: limit } : {}),
        }
      }
    }
    return client?.status() ?? (forwarded ? forwardStatus(forwarded) : { kind: 'off' })
  }

  const path = (): MaruServerPath | null => {
    if (options.reach.kind === 'key') {
      if (keySession === null || !keySession.hasPath || keyPath === null) return null
      return { kind: keyPath.kind === 'direct' ? 'direct' : 'relay', rtt: keyRtt }
    }
    if (client?.status().kind !== 'connected') return null
    const rtt = client.rtt()
    if (options.reach.kind === 'address') {
      return { kind: 'address', url: options.reach.url, rtt }
    }
    return { kind: 'ssh', host: options.reach.host, port: options.reach.port, rtt }
  }

  const measureKeyRtt = async (session: ConnectSession) => {
    if (!session.hasPath) return
    const token = new Uint8Array(randomBytes(8))
    const started = Date.now()
    const pong = session.waitForPong(token, 2_000)
    try {
      session.ping(token)
    } catch {
      return
    }
    if (await pong) {
      keyRtt = Date.now() - started
      sink?.rtt(keyRtt)
    }
  }

  const dial = (url: string) => {
    const token = {}
    dialing = token
    clientUrl = url
    client = connectMaruServer({
      ...options.client,
      url,
      device: options.device,
      sign: options.sign,
      headers: () => options.headers(url),
      log: options.log,
      onStatus: (next) => {
        if (dialing === token) sink?.status(next)
      },
      onRoster: (next) => {
        if (dialing !== token) return
        roster = next
        sink?.roster(next)
      },
      onEvent: (frame) => {
        if (dialing === token) sink?.event(frame)
      },
      onRtt: (rtt) => {
        if (dialing === token) sink?.rtt(rtt)
      },
    })
  }

  const hangUp = () => {
    dialing = null
    client?.stop()
    client = null
    clientUrl = null
  }

  let forward: SshForward | null = null
  let keyBridge: LocalBridge | null = null
  let direct: DirectPath | null = null
  if (options.reach.kind === 'address') {
    dial(options.reach.url)
  } else if (options.reach.kind === 'key') {
    const reach = options.reach
    const privateKey = options.privateKey
    const noise = options.noise
    if (privateKey === undefined || noise === undefined) {
      queueMicrotask(() =>
        sink?.status({
          kind: 'refused',
          code: 'unauthorized',
          reason: 'This app has no key identity. Pair it again.',
        }),
      )
    } else {
      void dialKeyReach(reach, privateKey, noise)
        .then(async (session) => {
          keySession = session
          keyFailure = null
          relayLimit = null
          keyPath = session.path
          keyRtt = keyPath?.rtt ?? null
          let relayRetry: ReturnType<typeof setTimeout> | null = null
          let relayStopped = false
          let relayConnecting = false
          const reconnectRelay = (attempt: number) => {
            if (relayStopped || keySession !== session || session.closed) return
            if (session.pathIdFor('relay') !== null || relayRetry !== null) return
            if (relayConnecting) return
            relayConnecting = true
            void (async () => {
              let lastError: unknown = null
              for (const relay of reach.relays) {
                if (relayStopped || keySession !== session || session.closed) return
                if (session.pathIdFor('relay') !== null) return
                try {
                  await attachKeyRelay(session, relay, reach.server)
                  options.log(`relay path reattached through ${relay}`)
                  return
                } catch (error) {
                  lastError = error
                }
              }
              throw lastError instanceof Error ? lastError : new Error('the key reach has no relay')
            })()
              .catch((error: unknown) => {
                if (relayStopped || keySession !== session || session.closed) return
                const nextAttempt = attempt + 1
                const retryInMs = backoffDelay(nextAttempt, Math.random)
                const reason = error instanceof Error ? error.message : String(error)
                options.log(`relay path reconnect failed: ${reason}; retrying in ${String(retryInMs)} ms`)
                relayRetry = setTimeout(() => {
                  relayRetry = null
                  reconnectRelay(nextAttempt)
                }, retryInMs)
                relayRetry.unref?.()
              })
              .finally(() => {
                relayConnecting = false
              })
          }
          stopKeyRelay = () => {
            relayStopped = true
            if (relayRetry !== null) clearTimeout(relayRetry)
            relayRetry = null
          }
          const bridge = await startLocalBridge(session)
          keyBridge = bridge
          direct = startDirectPath(session, {
            label: `maru-desktop-${options.device}`,
            report: (label, error) => logError(`${label} callback failed: ${errorStack(error)}`),
            onPath: (path) => {
              keyPath = path
              if (path !== null) keyRtt = path.rtt
              sink?.status(status())
            },
          })
          session.addPathListener((path) => {
            keyPath = path
            keyRtt = path?.rtt ?? null
            if (path?.kind === 'relay') relayLimit = null
            if (path !== null) void measureKeyRtt(session)
            if (session.pathIdFor('relay') === null) {
              if (currentRelayLimit() === null) reconnectRelay(0)
            } else if (relayRetry !== null) {
              clearTimeout(relayRetry)
              relayRetry = null
            }
            sink?.status(status())
          })
          session.onpathlost = (code, reason) => {
            if (code === 4429) relayLimit = parseRelayLimit(reason)
            sink?.status(status())
          }
          session.addCloseListener((code, reason) => {
            if (code === 4429) relayLimit = parseRelayLimit(reason)
            sink?.status(status())
          })
          dial(bridge.url)
          void measureKeyRtt(session)
          keyRttTimer = setInterval(() => {
            void measureKeyRtt(session)
          }, 5_000)
          keyRttTimer.unref?.()
        })
        .catch((error: unknown) => {
          const reason = error instanceof Error ? error.message : String(error)
          if (errorCode(error) === 4429) relayLimit = parseRelayLimit(errorReason(error))
          keyFailure = reason
          options.log(`key reach failed: ${reason}`)
          sink?.status(status())
        })
    }
  } else {
    const { host, port } = options.reach
    options.log(`starting ssh forward to ${host}, port ${String(port)}`)
    forward = (options.forward ?? startSshForward)({
      host,
      port,
      onStatus: (next) => {
        forwarded = next
        hangUp()
        if (next.kind === 'up') dial(`ws://127.0.0.1:${String(next.port)}`)
        else if (next.kind === 'down') options.log(`ssh forward down: ${next.reason}`)
        sink?.status(status())
      },
    })
  }

  return {
    status,
    path,
    url: () => clientUrl,
    roster: () => roster,
    client: () => client,
    attach(next) {
      sink = next
    },
    wake: () => client?.wake(),
    stop() {
      sink = null
      stopKeyRelay()
      hangUp()
      forward?.stop()
      direct?.close()
      direct = null
      if (keyRttTimer !== null) clearInterval(keyRttTimer)
      keyRttTimer = null
      const bridge = keyBridge
      keyBridge = null
      if (bridge !== null) void bridge.close()
    },
  }
}
