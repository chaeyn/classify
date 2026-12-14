import { useEffect, useState } from 'react'
import type { AssistantIndex } from '../../shared/assistant'
import {
  MARU_SERVER_PORT,
  maruServerMovedText,
  type MaruServerApi,
  type MaruServerReach,
  type MaruServerStatus,
  type MaruServerView,
} from '../../shared/connection'
import { t } from '../i18n'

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
