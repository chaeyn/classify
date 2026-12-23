import { SOUL_HEADINGS, type SoulEvent } from '@chaeyn/classify-protocol'
import { useState } from 'react'
import { useT } from '../i18n'
import { SoulDiffDialog } from './SoulDiffDialog'
import { changeSoul, useSoul } from './soulClient'

const LINE = {
  applied: 'chat.soul.updated',
  pending: 'chat.soul.pending',
  rejected: 'chat.soul.rejected',
  reverted: 'chat.soul.reverted',
} as const

export function SoulChangeRow({ event }: { event: SoulEvent }) {
  const t = useT()
  const [viewing, setViewing] = useState(false)
  const [done, setDone] = useState(false)
  const section = SOUL_HEADINGS[event.section]
  const line = t(LINE[event.status], { section })
  const canRevert = event.status === 'applied' && !done
  const revert = async () => {
    const ok = await changeSoul(event.bot, event.change, 'revert', (error) =>
      t('sidebar.info.soulCouldnt', { error }),
    )
    if (ok) setDone(true)
  }
  return (
    <p className="system-line system-line-soul">
      <span>{line}</span>
      <button type="button" className="link-button" onClick={() => setViewing(true)}>
        {t('chat.soul.view')}
      </button>
      {canRevert && (
        <button type="button" className="link-button" onClick={() => void revert()}>
          {t('chat.soul.revert')}
        </button>
      )}
      {viewing && <SoulDiff event={event} onClose={() => setViewing(false)} />}
    </p>
  )
}

function SoulDiff({ event, onClose }: { event: SoulEvent; onClose(): void }) {
  const { loaded } = useSoul(event.bot)
  const change =
    loaded.state === 'ready'
      ? loaded.view.changes.find((row) => row.id === event.change)
      : undefined
  return (
    <SoulDiffDialog
      section={event.section}
      change={change}
      error={loaded.state === 'failed' ? loaded.result.error : undefined}
      missing={loaded.state === 'ready' && !change}
      onClose={onClose}
    />
  )
}
