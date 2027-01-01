import { useContext, useEffect, useSyncExternalStore } from 'react'
import { Icon } from '../assistant/icons'
import { ThreadContext } from '../assistant/thread-context'
import { Hint } from '../assistant/ui'
import { useT } from '../i18n'
import type { ReadAloud } from './readAloud'
import { replyPhase } from './readAloudMachine'
import './voice.css'

export function ReadAloudButton({
  reader,
  reply,
  text,
  tabIndex,
  onFocus,
}: {
  reader: ReadAloud
  reply: string
  text: string
  tabIndex: number
  onFocus(): void
}) {
  const t = useT()
  const { visible = true } = useContext(ThreadContext)
  const state = useSyncExternalStore(reader.subscribe, reader.getState, reader.getState)
  const phase = replyPhase(state, reply)

  useEffect(() => (visible ? () => reader.leave(reply) : undefined), [reader, reply, visible])

  const label = t(phase === 'idle' ? 'voice.readAloud' : 'voice.stopReading')
  return (
    <Hint label={label} side="top">
      <button
        type="button"
        className="icon-button read-aloud-button"
        data-size="sm"
        data-phase={phase}
        aria-label={label}
        aria-busy={phase === 'loading' || undefined}
        data-toolbar-item=""
        tabIndex={tabIndex}
        onFocus={onFocus}
        onClick={() => reader.toggle(reply, text)}
      >
        <Icon name={phase === 'idle' ? 'speaker' : 'stop'} size={14} />
      </button>
    </Hint>
  )
}
