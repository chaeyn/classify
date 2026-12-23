import type { TeamRoute } from '@chaeyn/classify-protocol'
import { useState } from 'react'
import { useT } from '../i18n'
import { useAssistant } from './context'
import { showToast } from './toasts'

type Rerouted = { readonly from: string; readonly route: TeamRoute }

export function useTeamReroute(post: string, route: TeamRoute | undefined) {
  const t = useT()
  const { store } = useAssistant()
  const [rerouted, setRerouted] = useState<Rerouted | null>(null)
  const [busy, setBusy] = useState(false)
  const routeKey = route ? JSON.stringify(route) : ''
  const shown = route ? (rerouted?.from === routeKey ? rerouted.route : route) : undefined

  const reroute = async (bot: string) => {
    if (!route || busy) return
    setBusy(true)
    try {
      const result = await store.rerouteTeamPost(post, bot)
      if (result.ok) setRerouted({ from: routeKey, route: result.route })
      else
        showToast(t('chat.teamRoute.couldnt', { error: result.error }), undefined, {
          tone: 'error',
        })
    } finally {
      setBusy(false)
    }
  }

  return { route: shown, busy, reroute }
}
