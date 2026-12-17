import type { FeatureMissing, TeamMemoryEvent } from '@chaeyn/maru-protocol'
import { useState } from 'react'
import { UpdateNeeded } from '../update/UpdateNeeded'
import { useServerFeature } from '../update/useServerFeature'
import { useT } from '../i18n'
import { getTeamMemoryApi } from './teamMemoryClient'
import { showToast } from './toasts'

export function TeamMemoryRow({
  id,
  text,
  event,
}: {
  id: string
  text: string
  event: TeamMemoryEvent
}) {
  const t = useT()
  const feature = useServerFeature('team.memory.change')
  const [undone, setUndone] = useState(event.undone)
  const [busy, setBusy] = useState(false)
  const [missing, setMissing] = useState<FeatureMissing | null>(null)
  const api = getTeamMemoryApi()
  const done = undone || event.undone
  const canUndo = !done && feature.kind === 'ready' && api !== null

  const undo = async () => {
    if (!api || busy) return
    setBusy(true)
    const result = await api.change(event.team, { op: 'undo', message: id })
    setBusy(false)
    if (result.ok) {
      setUndone(true)
      return
    }
    if (result.code === 'outdated') {
      setMissing(result.missing)
      return
    }
    showToast(t('chat.teamMemory.couldnt', { error: result.error }), undefined, { tone: 'error' })
  }

  return (
    <div className="system-line system-line-team-memory" data-message-id={id}>
      <span>{text}</span>
      {done && <span>{t('chat.teamMemory.undone')}</span>}
      {canUndo && (
        <button type="button" className="link-button" disabled={busy} onClick={() => void undo()}>
          {t('chat.teamMemory.undo')}
        </button>
      )}
      {missing && <UpdateNeeded missing={missing} />}
    </div>
  )
}
