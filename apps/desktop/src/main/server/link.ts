import type { EventFrame } from '@chaeyn/maru-protocol'
import { type NoiseKeypair } from '@chaeyn/maru-protocol/connect'
import type { KeyObject } from 'node:crypto'
import { startLocalBridge, type LocalBridge } from '../connect/bridge'
import { dialKeyReach } from '../connect/dial'
import { startDirectPath, type DirectPath } from '../connect/webrtc'
import {
  startSshForward,
  type SshForward,
  type SshForwardOptions,
  type SshForwardStatus,
} from '@chaeyn/maru-runner'
import type { MaruServerReach, MaruServerStatus } from '../../shared/connection'
import {
  connectMaruServer,
  EMPTY_ROSTER,
  type MaruServerClient,
  type MaruServerClientOptions,
  type ServerRoster,
} from './client'

export type LinkSink = {
  status(status: MaruServerStatus): void
  roster(roster: ServerRoster): void
  event(frame: EventFrame): void
}

export type ReachLinkOptions = {
  reach: MaruServerReach
  device: string
  sign: (text: string) => string
  headers: (url: string) => Record<string, string> | undefined
  log: (message: string) => void
  client?: Pick<MaruServerClientOptions, 'delay' | 'silenceMs' | 'appVersion' | 'minServer'>
  forward?: (options: SshForwardOptions) => SshForward
  privateKey?: KeyObject
  noise?: NoiseKeypair
}

export type ReachLink = {
  status(): MaruServerStatus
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

export function openReachLink(options: ReachLinkOptions): ReachLink {
  let sink: LinkSink | null = null
  let client: MaruServerClient | null = null
  let clientUrl: string | null = null
  let roster = EMPTY_ROSTER
  let forwarded: SshForwardStatus | null = null
  let dialing: object | null = null

  const status = (): MaruServerStatus =>
    client?.status() ?? (forwarded ? forwardStatus(forwarded) : { kind: 'off' })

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
          const bridge = await startLocalBridge(session)
          keyBridge = bridge
          direct = startDirectPath(session, { label: `maru-desktop-${options.device}` })
          dial(bridge.url)
        })
        .catch((error: unknown) => {
          const reason = error instanceof Error ? error.message : String(error)
          options.log(`key reach failed: ${reason}`)
          sink?.status({ kind: 'reconnecting', retryInMs: 1000, reason })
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
    url: () => clientUrl,
    roster: () => roster,
    client: () => client,
    attach(next) {
      sink = next
    },
    wake: () => client?.wake(),
    stop() {
      sink = null
      hangUp()
      forward?.stop()
      direct?.close()
      direct = null
      const bridge = keyBridge
      keyBridge = null
      if (bridge !== null) void bridge.close()
    },
  }
}
