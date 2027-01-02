import type { EventFrame } from '@chaeyn/classify-protocol'
import {
  watchNetwork,
  type ConnectPathInfo,
  type ConnectSession,
  type NoiseKeypair,
} from '@chaeyn/classify-protocol/connect'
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
} from '@chaeyn/classify-runner'
import type {
  ClassifyServerPath,
  ClassifyServerReach,
  ClassifyServerStatus,
} from '../../shared/connection'
import {
  connectClassifyServer,
  EMPTY_ROSTER,
  type ClassifyServerClient,
  type ClassifyServerClientOptions,
  type ServerRoster,
} from './client'

type LinkSink = {
  status(status: ClassifyServerStatus): void
  rtt(rtt: number | null): void
  roster(roster: ServerRoster): void
  event(frame: EventFrame): void
}

export type ReachLinkOptions = {
  reach: ClassifyServerReach
  device: string
  sign: (text: string) => string
  headers: (url: string) => Record<string, string> | undefined
  log: (message: string) => void
  logError?: (message: string) => void
  client?: Pick<
    ClassifyServerClientOptions,
    'delay' | 'silenceMs' | 'appVersion' | 'minServer' | 'onAsk' | 'sendLatency'
  >
  forward?: (options: SshForwardOptions) => SshForward
  privateKey?: KeyObject
  noise?: NoiseKeypair
  connect?: {
    dial?: typeof dialKeyReach
    attachRelay?: typeof attachKeyRelay
    startDirect?: typeof startDirectPath
    startBridge?: typeof startLocalBridge
    watchNetwork?: typeof watchNetwork
    networkPollMs?: number
    networkDebounceMs?: number
  }
}

export type ReachLink = {
  status(): ClassifyServerStatus
  path(): ClassifyServerPath | null
  url(): string | null
  roster(): ServerRoster
  client(): ClassifyServerClient | null
  attach(sink: LinkSink): void
  wake(): void
  stop(): void
}

function forwardStatus(status: SshForwardStatus): ClassifyServerStatus {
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
  let client: ClassifyServerClient | null = null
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

  const status = (): ClassifyServerStatus => {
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

  const path = (): ClassifyServerPath | null => {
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
    client = connectClassifyServer({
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
      const dialKey = options.connect?.dial ?? dialKeyReach
      const attachRelay = options.connect?.attachRelay ?? attachKeyRelay
      const startDirect = options.connect?.startDirect ?? startDirectPath
      const startBridge = options.connect?.startBridge ?? startLocalBridge
      const watch = options.connect?.watchNetwork ?? watchNetwork
      let keyStopped = false
      let keyRetryTimer: ReturnType<typeof setTimeout> | null = null
      let keyAttempt = 0
      let keyConnecting = false
      let keyDialToken = 0
      let keyDialAbort: AbortController | null = null
      let relayRetryTimer: ReturnType<typeof setTimeout> | null = null
      let relayAttempt = 0
      let relayDialToken = 0
      let relayDialInFlight = false
      let cancelRelaySocket: (() => void) | null = null
      let stopWatchingNetwork: () => void = () => undefined
      const keyUnsubscribers: (() => void)[] = []

      const cancelRelayRedial = () => {
        relayDialToken += 1
        relayDialInFlight = false
        if (relayRetryTimer !== null) {
          clearTimeout(relayRetryTimer)
          relayRetryTimer = null
        }
        const cancel = cancelRelaySocket
        cancelRelaySocket = null
        if (cancel !== null) {
          try {
            cancel()
          } catch {} // oxlint-disable-line no-empty
        }
      }

      const stopKeySession = () => {
        cancelRelayRedial()
        for (const unsubscribe of keyUnsubscribers.splice(0)) unsubscribe()
        if (keyRttTimer !== null) clearInterval(keyRttTimer)
        keyRttTimer = null
        direct?.close()
        direct = null
        const bridge = keyBridge
        keyBridge = null
        if (bridge !== null) void bridge.close()
        hangUp()
        const session = keySession
        keySession = null
        keyPath = null
        keyRtt = null
        if (session !== null) {
          try {
            session.close()
          } catch {} // oxlint-disable-line no-empty
        }
      }

      const scheduleKeyReconnect = (delayMs: number) => {
        if (keyStopped || keyRetryTimer !== null) return
        keyRetryTimer = setTimeout(() => {
          keyRetryTimer = null
          void connectKeyReach()
        }, delayMs)
      }

      const restartKeyReach = () => {
        if (keyStopped) return
        keyFailure = 'The secure path is reconnecting.'
        stopKeySession()
        sink?.status(status())
        if (keyRetryTimer !== null) {
          clearTimeout(keyRetryTimer)
          keyRetryTimer = null
        }
        keyAttempt = 0
        scheduleKeyReconnect(0)
      }

      const redialRelay = (force = true) => {
        if (keyStopped) return
        const session = keySession
        if (session === null || session.closed) return
        if (currentRelayLimit() !== null) return
        if (!force && relayDialInFlight) return
        if (relayRetryTimer !== null) {
          clearTimeout(relayRetryTimer)
          relayRetryTimer = null
        }
        relayDialToken += 1
        const token = relayDialToken
        relayDialInFlight = true
        const previous = cancelRelaySocket
        cancelRelaySocket = null
        if (previous !== null) {
          try {
            previous()
          } catch {} // oxlint-disable-line no-empty
        }
        const isCurrent = (): boolean =>
          !keyStopped && keySession === session && !session.closed && token === relayDialToken
        const controller = new AbortController()
        cancelRelaySocket = () => {
          controller.abort()
        }
        const attempt = async (): Promise<void> => {
          if (reach.relays.length === 0) {
            relayDialInFlight = false
            return
          }
          const attempts = reach.relays.map(async (relay) => {
            const attached = await attachRelay(session, relay, reach.server, {
              openTimeoutMs: 3_000,
              signal: controller.signal,
            })
            return { relay, attached }
          })
          try {
            const winner = await Promise.any(attempts)
            controller.abort()
            void Promise.allSettled(attempts).then((results) => {
              for (const result of results) {
                if (result.status !== 'fulfilled' || result.value === winner) continue
                try {
                  session.dropPath(result.value.attached.id, 1006, 'duplicate relay attach')
                } catch {} // oxlint-disable-line no-empty
                try {
                  result.value.attached.close()
                } catch {} // oxlint-disable-line no-empty
              }
            })
            if (!isCurrent()) {
              try {
                session.dropPath(winner.attached.id, 1006, 'cancelled relay attach')
              } catch {} // oxlint-disable-line no-empty
              try {
                winner.attached.close()
              } catch {} // oxlint-disable-line no-empty
              return
            }
            relayDialInFlight = false
            relayAttempt = 0
            cancelRelaySocket = null
            for (const existing of session.paths) {
              if (existing.kind !== 'relay' || existing.id === winner.attached.id) continue
              try {
                session.dropPath(existing.id, 1006, 'replaced relay')
              } catch {} // oxlint-disable-line no-empty
            }
            options.log(`relay path reattached through ${winner.relay}`)
            return
          } catch (error) {
            controller.abort()
            if (!isCurrent()) return
            relayDialInFlight = false
            cancelRelaySocket = null
            const errors = error instanceof AggregateError ? error.errors : [error]
            for (const entry of errors) {
              if (errorCode(entry) === 4429) {
                relayLimit = parseRelayLimit(errorReason(entry))
                sink?.status(status())
                return
              }
            }
            const attachFailure = errors.some(
              (entry) =>
                typeof entry === 'object' &&
                entry !== null &&
                'stage' in entry &&
                String((entry as { stage?: unknown }).stage) === 'attach',
            )
            if (attachFailure) {
              restartKeyReach()
              return
            }
            const lastError = errors.at(-1)
            const nextAttempt = relayAttempt
            relayAttempt += 1
            const retryInMs = nextAttempt === 0 ? 200 : backoffDelay(nextAttempt - 1, Math.random)
            const reason =
              lastError instanceof Error
                ? lastError.message
                : String(lastError ?? 'the key reach has no relay')
            options.log(
              `relay path reconnect failed: ${reason}; retrying in ${String(retryInMs)} ms`,
            )
            relayRetryTimer = setTimeout(() => {
              relayRetryTimer = null
              redialRelay(true)
            }, retryInMs)
            relayRetryTimer.unref?.()
          }
        }
        void attempt()
      }

      const networkChanged = () => {
        if (keyStopped) return
        keyAttempt = 0
        relayAttempt = 0
        if (keySession !== null && !keySession.closed) {
          redialRelay(true)
          void direct?.restart().catch(() => undefined)
          return
        }
        if (keyRetryTimer !== null) {
          clearTimeout(keyRetryTimer)
          keyRetryTimer = null
        }
        if (keyConnecting) {
          keyDialToken += 1
          keyConnecting = false
          const abort = keyDialAbort
          keyDialAbort = null
          abort?.abort()
          void connectKeyReach()
          return
        }
        scheduleKeyReconnect(0)
      }

      const connectKeyReach = async (): Promise<void> => {
        if (keyStopped || keyConnecting) return
        keyConnecting = true
        keyDialToken += 1
        const token = keyDialToken
        const controller = new AbortController()
        keyDialAbort = controller
        const isCurrent = (): boolean => !keyStopped && token === keyDialToken
        try {
          const session = await dialKey(reach, privateKey, noise, { signal: controller.signal })
          if (!isCurrent()) {
            session.close()
            return
          }
          keySession = session
          keyFailure = null
          relayLimit = null
          keyPath = session.path
          keyRtt = keyPath?.rtt ?? null
          const bridge = await startBridge(session)
          if (!isCurrent()) {
            void bridge.close()
            keySession = null
            session.close()
            return
          }
          keyBridge = bridge
          direct = startDirect(session, {
            label: `classify-desktop-${options.device}`,
            report: (label, error) => logError(`${label} callback failed: ${errorStack(error)}`),
            watchNetwork: false,
            onPath: (path) => {
              keyPath = path
              if (path !== null) keyRtt = path.rtt
              sink?.status(status())
            },
          })
          keyUnsubscribers.push(
            session.addPathListener((path) => {
              keyPath = path
              keyRtt = path?.rtt ?? null
              if (path?.kind === 'relay') relayLimit = null
              if (path !== null) void measureKeyRtt(session)
              if (
                keySession === session &&
                (session.pathIdFor('relay') === null ||
                  (path?.kind === 'relay' && path.stale === true))
              ) {
                if (currentRelayLimit() === null) redialRelay(false)
              }
              sink?.status(status())
            }),
          )
          keyUnsubscribers.push(
            session.addCloseListener((code, reason) => {
              if (code === 4429) relayLimit = parseRelayLimit(reason)
              if (keySession === session && code !== 4429) restartKeyReach()
              sink?.status(status())
            }),
          )
          session.onpathlost = (code, reason) => {
            if (code === 4429) relayLimit = parseRelayLimit(reason)
            sink?.status(status())
          }
          keyAttempt = 0
          dial(bridge.url)
          void measureKeyRtt(session)
          keyRttTimer = setInterval(() => {
            void measureKeyRtt(session)
          }, 5_000)
          keyRttTimer.unref?.()
        } catch (error) {
          if (!isCurrent()) return
          const reason = error instanceof Error ? error.message : String(error)
          if (errorCode(error) === 4429) relayLimit = parseRelayLimit(errorReason(error))
          keyFailure = reason
          options.log(`key reach failed: ${reason}`)
          sink?.status(status())
          const retryInMs = backoffDelay(keyAttempt, Math.random)
          keyAttempt += 1
          scheduleKeyReconnect(retryInMs)
        } finally {
          if (keyDialAbort === controller) keyDialAbort = null
          if (token === keyDialToken) keyConnecting = false
        }
      }

      stopWatchingNetwork = watch(
        () => {
          networkChanged()
        },
        {
          intervalMs: options.connect?.networkPollMs ?? 1_000,
          ...(options.connect?.networkDebounceMs === undefined
            ? {}
            : { debounceMs: options.connect.networkDebounceMs }),
        },
      )

      stopKeyRelay = () => {
        keyStopped = true
        keyDialToken += 1
        keyConnecting = false
        stopWatchingNetwork()
        const abort = keyDialAbort
        keyDialAbort = null
        abort?.abort()
        if (keyRetryTimer !== null) clearTimeout(keyRetryTimer)
        keyRetryTimer = null
        cancelRelayRedial()
        stopKeySession()
      }
      void connectKeyReach()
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
