import type { FeatureMissing, MethodName } from '@chaeyn/classify-protocol'
import { useState } from 'react'
import { UpdateNeeded } from '../update/UpdateNeeded'
import { useServerFeature } from '../update/useServerFeature'
import { useT } from '../i18n'
import { showToast } from './toasts'

type UndoFailure = {
  ok: false
  code: 'offline' | 'failed' | 'conflict' | 'forbidden' | 'not_found' | 'invalid_params'
  error: string
}

type UndoOutdated = {
  ok: false
  code: 'outdated'
  error: string
  missing: FeatureMissing
}

type UndoResult = { ok: true } | UndoFailure | UndoOutdated

type UndoApi = {
  change(team: string, change: { op: 'undo'; message: string }): Promise<UndoResult>
}

const KEYS = {
  teamMemory: {
    method: 'team.memory.change',
    className: 'system-line system-line-team-memory',
    undo: 'chat.teamMemory.undo',
    undone: 'chat.teamMemory.undone',
    couldnt: 'chat.teamMemory.couldnt',
  },
  teamRouting: {
    method: 'team.routing.change',
    className: 'system-line system-line-team-routing',
    undo: 'chat.teamRouting.undo',
    undone: 'chat.teamRouting.undone',
    couldnt: 'chat.teamRouting.couldnt',
  },
} as const satisfies Record<
  'teamMemory' | 'teamRouting',
  {
    method: MethodName
    className: string
    undo: string
    undone: string
    couldnt: string
  }
>

export function UndoableRuleRow({
  id,
  text,
  team,
  undone: initialUndone,
  kind,
  api,
}: {
  id: string
  text: string
  team: string
  undone: boolean
  kind: keyof typeof KEYS
  api: UndoApi | null
}) {
  const t = useT()
  const labels = KEYS[kind]
  const feature = useServerFeature(labels.method)
  const [undone, setUndone] = useState(initialUndone)
  const [busy, setBusy] = useState(false)
  const [missing, setMissing] = useState<FeatureMissing | null>(null)
  const done = undone || initialUndone
  const canUndo = !done && feature.kind === 'ready' && api !== null

  const undo = async () => {
    if (!api || busy) return
    setBusy(true)
    const result = await api.change(team, { op: 'undo', message: id })
    setBusy(false)
    if (result.ok) {
      setUndone(true)
      return
    }
    if (result.code === 'outdated') {
      setMissing(result.missing)
      return
    }
    showToast(t(labels.couldnt, { error: result.error }), undefined, { tone: 'error' })
  }

  return (
    <div className={labels.className} data-message-id={id}>
      <span>{text}</span>
      {done && <span>{t(labels.undone)}</span>}
      {canUndo && (
        <button type="button" className="link-button" disabled={busy} onClick={() => void undo()}>
          {t(labels.undo)}
        </button>
      )}
      {missing && <UpdateNeeded missing={missing} />}
    </div>
  )
}
