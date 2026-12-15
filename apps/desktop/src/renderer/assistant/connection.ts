import { useEffect, useState } from 'react'
import type { AssistantIndex } from '../../shared/assistant'
import {
  MARU_SERVER_PORT,
  maruServerMovedText,
  type MaruServerApi,
  type MaruServerPath,
  type MaruServerReach,
  type MaruServerStatus,
  type MaruServerView,
} from '../../shared/connection'
import { t } from '../i18n'
import { showToast } from './toasts'

export type Tone = 'ok' | 'pending' | 'error'

export type Summary = {
  tone: Tone
  text: string
  detail?: string
  action?: string
}

export function maruServerSummary(status: MaruServerStatus): Summary {
  switch (status.kind) {
    case 'off':
      return { tone: 'pending', text: t('system.connection.off') }
    case 'connecting':
      return { tone: 'pending', text: t('system.connection.connecting') }
    case 'connected':
      return { tone: 'ok', text: t('system.connection.connected') }
    case 'reconnecting':
      return {
        tone: 'pending',
        text: t('system.connection.reconnectingIn', {
          seconds: Math.max(1, Math.round(status.retryInMs / 1000)),
        }),
        detail: status.reason,
      }
    case 'refused':
      return { tone: 'error', text: status.reason }
    case 'moved':
      return { tone: 'error', text: maruServerMovedText(status.moved) }
  }
}

export function reachLabel(reach: MaruServerReach): string {
  if (reach.kind === 'address') return reach.url
  if (reach.kind === 'key') return `maru://${reach.server}`
  return reach.port === MARU_SERVER_PORT
    ? t('system.connection.sshTo', { host: reach.host })
    : t('system.connection.sshToPort', { host: reach.host, port: String(reach.port) })
}

function isTailscaleUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname
    if (host.endsWith('.ts.net')) return true
    const match = /^100\.(\d+)\./.exec(host)
    if (match === null) return false
    const second = Number(match[1])
    return second >= 64 && second <= 127
  } catch {
    return false
  }
}

const PATH_LABELS = {
  direct: ['system.devices.path.direct', 'system.devices.path.directRtt'],
  relay: ['system.devices.path.relay', 'system.devices.path.relayRtt'],
  address: ['system.devices.path.address', 'system.devices.path.addressRtt'],
  tailscale: ['system.devices.path.tailscale', 'system.devices.path.tailscaleRtt'],
  ssh: ['system.devices.path.ssh', 'system.devices.path.sshRtt'],
} as const

export function pathLabel(path: MaruServerPath): string {
  const kind =
    path.kind === 'address' ? (isTailscaleUrl(path.url) ? 'tailscale' : 'address') : path.kind
  const [base, withRtt] = PATH_LABELS[kind]
  return path.rtt === null ? t(base) : t(withRtt, { ms: Math.max(0, Math.round(path.rtt)) })
}

let announcedRelayLimit: string | null = null

export function resetRelayLimitNotice(): void {
  announcedRelayLimit = null
}

export function useRelayLimitNotice(view: MaruServerView | null): void {
  const status = view?.status
  const resetAt = status?.kind === 'reconnecting' ? status.relayLimit?.resetAt : undefined
  useEffect(() => {
    if (resetAt === undefined || announcedRelayLimit === resetAt) return
    announcedRelayLimit = resetAt
    const time = new Date(resetAt).toLocaleTimeString([], {
      hour: 'numeric',
      minute: '2-digit',
    })
    showToast(
      t('system.devices.relayLimit', { time }),
      {
        label: t('system.devices.useOwnRelay'),
        run: () => {
          void window.maru?.clipboard?.writeText('maru relay deploy')
          showToast(t('system.devices.relayDeployCopied'))
        },
      },
      { placement: 'titlebar' },
    )
  }, [resetAt])
}

export type BotConnection = { connected: boolean; status: MaruServerStatus }

export function botConnection(
  index: AssistantIndex,
  serverView?: MaruServerView | null,
): BotConnection {
  const status =
    serverView && (serverView.reach !== null || index.server === undefined)
      ? serverView.status
      : (index.server ?? { kind: 'off' })
  return { connected: status.kind === 'connected', status }
}

export function serverOfflineSummary(status: MaruServerStatus): Summary | null {
  switch (status.kind) {
    case 'connected':
      return null
    case 'off':
      return { tone: 'error', text: t('system.connection.notPaired') }
    case 'connecting':
      return { tone: 'pending', text: t('system.connection.connectingServer') }
    case 'reconnecting':
      return {
        tone: 'pending',
        text: t('system.connection.offlineReconnecting'),
        detail: status.reason,
      }
    case 'refused':
      if (status.code === 'version_mismatch') return { tone: 'error', text: status.reason }
      return { tone: 'error', text: t('system.connection.refused'), detail: status.reason }
    case 'moved':
      return { tone: 'error', text: maruServerMovedText(status.moved) }
  }
}

export function useMaruServerView(api: MaruServerApi | null | undefined): MaruServerView | null {
  const [state, setState] = useState<{ api: MaruServerApi; view: MaruServerView } | null>(null)
  useEffect(() => {
    if (!api) return
    let live = true
    let pushed = false
    const off = api.onChange((view) => {
      pushed = true
      setState({ api, view })
    })
    void api.get().then((view) => {
      if (live && !pushed) setState({ api, view })
    })
    return () => {
      live = false
      off()
    }
  }, [api])
  return api && state?.api === api ? state.view : null
}

export function useMaruServerRtt(
  api: MaruServerApi | null | undefined,
  initial: number | null,
): number | null {
  const [state, setState] = useState<{
    api: MaruServerApi
    initial: number | null
    rtt: number | null
  } | null>(null)
  useEffect(() => {
    if (!api?.onRtt) return
    return api.onRtt((rtt) => setState({ api, initial, rtt }))
  }, [api, initial])
  return state && state.api === api && state.initial === initial ? state.rtt : initial
}
