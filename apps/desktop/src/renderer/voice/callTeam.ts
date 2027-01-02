import { supportsVoiceCallTeam } from '../../shared/voice'
import { useClassifyServerView } from '../assistant/connection'
import { isFake } from '../assistant/demoMode'

export function useVoiceCallTeam(): boolean {
  const query =
    typeof window === 'undefined' ? null : new URLSearchParams(window.location.search)
  const fake = isFake(query?.get('fake') ?? null)
  const api =
    typeof window === 'undefined' ? undefined : window.classify?.connection?.classifyServer
  const view = useClassifyServerView(api)
  if (fake) return query?.get('fakeVoiceCallTeam') !== 'unsupported'
  if (!view || view.status.kind !== 'connected') return false
  return supportsVoiceCallTeam(view.status.features)
}
