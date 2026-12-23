import {
  parse as parseSchema,
  parsePairingLink,
  reach as reachSchema,
  supports,
} from '@chaeyn/classify-protocol'
import { t } from './i18n'

export interface ConnectionApi {
  readonly classifyServer: ClassifyServerApi
}

export type ClassifyServerRefusal = 'unauthorized' | 'revoked' | 'version_mismatch'

export type ClassifyServerStatus =
  | { kind: 'off' }
  | { kind: 'connecting' }
  | { kind: 'connected'; features?: readonly string[] }
  | {
      kind: 'reconnecting'
      retryInMs: number
      reason: string
      relayLimit?: { resetAt: string }
    }
  | { kind: 'refused'; code: ClassifyServerRefusal; reason: string }
  | { kind: 'moved'; moved: ClassifyServerMoved }

export type ClassifyServerPath =
  | { kind: 'direct'; rtt: number | null }
  | { kind: 'relay'; rtt: number | null }
  | { kind: 'address'; url: string; rtt: number | null }
  | { kind: 'ssh'; host: string; port: number; rtt: number | null }

export function serverHasFeature(status: ClassifyServerStatus, feature: string): boolean {
  return status.kind === 'connected' && supports(status.features ?? [], feature)
}

export type ClassifyServerMoved = { name: string; address: string | null; at: string }

export type ClassifyServerReach =
  | { kind: 'address'; url: string }
  | { kind: 'ssh'; host: string; port: number }
  | { kind: 'key'; server: string; publicKey: string; relays: readonly string[] }

export function isoDay(at: string): string {
  return at.slice(0, 10)
}

export function classifyServerMovedText(moved: ClassifyServerMoved): string {
  return t('system.connection.movedTo', { name: moved.name, day: isoDay(moved.at) })
}

export const CLASSIFY_SERVER_PORT = 8787

export type ClassifyServerView = {
  reach: ClassifyServerReach | null
  status: ClassifyServerStatus
  path?: ClassifyServerPath | null
}

export type ClassifyServerPairInput = { url: string; code: string }

export type ClassifyServerPairResult =
  { ok: true; view: ClassifyServerView } | { ok: false; error: string }

export type PairLinkRequest = { readonly id: number; readonly link: string }

export interface ClassifyServerApi {
  get(): Promise<ClassifyServerView>
  pair(input: ClassifyServerPairInput): Promise<ClassifyServerPairResult>
  pairLink?(link: string): Promise<ClassifyServerPairResult>
  remove(): Promise<ClassifyServerView>
  move(reach: ClassifyServerReach): Promise<ClassifyServerPairResult>
  onChange(listener: (view: ClassifyServerView) => void): () => void
  onRtt?(listener: (rtt: number | null) => void): () => void
}

export const CLASSIFY_SERVER_CHANNELS = {
  get: 'classify-server:get',
  pair: 'classify-server:pair',
  pairLink: 'classify-server:pair-link',
  remove: 'classify-server:remove',
  move: 'classify-server:move',
  changed: 'classify-server:changed',
  rtt: 'classify-server:rtt',
} as const

export function classifyServerUrlError(url: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return t('system.connection.urlFull')
  }
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    return t('system.connection.urlScheme')
  }
  return null
}

export function sshHostError(host: string): string | null {
  if (host === '') return t('system.connection.sshHostEmpty')
  return /^\w[\w.@:-]*$/.test(host) ? null : t('system.connection.sshHostChars')
}

export function serverPortError(port: number): string | null {
  return Number.isInteger(port) && port >= 1 && port <= 65535
    ? null
    : t('system.connection.portRange')
}

export function pairingLinkError(link: string): string | null {
  return parsePairingLink(link) === null ? t('system.connection.keyReachInvalid') : null
}

export function classifyServerReachError(reach: ClassifyServerReach): string | null {
  if (reach.kind === 'key') {
    return parseSchema(reachSchema, reach).ok ? null : t('system.connection.keyReachInvalid')
  }
  return reach.kind === 'address'
    ? classifyServerUrlError(reach.url)
    : (sshHostError(reach.host) ?? serverPortError(reach.port))
}

export function parseClassifyServerReach(raw: unknown): ClassifyServerReach | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { kind, url, host, port, server, publicKey, relays } = raw as Record<string, unknown>
  const reach: ClassifyServerReach | null =
    kind === 'address' && typeof url === 'string'
      ? { kind, url: url.trim() }
      : kind === 'ssh' && typeof host === 'string' && typeof port === 'number'
        ? { kind, host: host.trim(), port }
        : kind === 'key' &&
            typeof server === 'string' &&
            typeof publicKey === 'string' &&
            Array.isArray(relays)
          ? {
              kind,
              server,
              publicKey,
              relays: relays.filter((relay): relay is string => typeof relay === 'string'),
            }
          : null
  return reach && classifyServerReachError(reach) === null ? reach : null
}

export function classifyServerReachLabel(reach: ClassifyServerReach): string {
  if (reach.kind === 'key') return `maru://${reach.server}`
  return reach.kind === 'address'
    ? reach.url
    : `ssh to ${reach.host}${reach.port === CLASSIFY_SERVER_PORT ? '' : `, port ${String(reach.port)}`}`
}

export function classifyServerReachUrl(reach: ClassifyServerReach): string {
  if (reach.kind === 'key') return `maru://${reach.server}`
  return reach.kind === 'address' ? reach.url : `ssh://${reach.host}:${String(reach.port)}`
}

export function sameReach(a: ClassifyServerReach, b: ClassifyServerReach): boolean {
  if (a.kind === 'key') {
    return (
      b.kind === 'key' &&
      a.server === b.server &&
      a.publicKey === b.publicKey &&
      a.relays.length === b.relays.length &&
      a.relays.every((relay, index) => relay === b.relays[index])
    )
  }
  return a.kind === 'address'
    ? b.kind === 'address' && a.url === b.url
    : b.kind === 'ssh' && a.host === b.host && a.port === b.port
}

const LOOPBACK_HOSTS = new Set(['localhost', '[::1]', '::1'])

export function isLoopbackUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname
    return LOOPBACK_HOSTS.has(host) || /^127(\.\d{1,3}){3}$/.test(host)
  } catch {
    return false
  }
}
