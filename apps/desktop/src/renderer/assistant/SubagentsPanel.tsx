import { useEffect, useMemo } from 'react'
import type { Subagent } from '../../shared/assistant'
import { Composer } from './Composer'
import { useAssistant, useAssistantState, useNow } from './context'
import { selectActiveRun, selectSessionTimeline, selectStopping } from './store'
import { StatusMark, SubagentDot } from './Subagents'
import { Thread } from './Thread'
import { IconButton } from './ui'
import { useT } from '../i18n'

function ChildView({ subagent, onBack }: { subagent: Subagent; onBack?: () => void }) {
  const t = useT()
  const { store } = useAssistant()
  const state = useAssistantState()
  const key = subagent.sessionKey
  const running = subagent.state === 'running' || selectActiveRun(state, key) !== null
  const stopping = selectStopping(state, key)
  const now = useNow(true, 60_000)
  const transcript = state.transcripts[key]
  const items = useMemo(() => selectSessionTimeline(state, key, now), [state, key, now])

  useEffect(() => {
    void store.loadTranscript(key)
  }, [store, key])

  let body
  if (transcript?.status === 'ready') {
    body =
      items.length > 0 ? (
        <Thread
          key={key}
          items={items}
          label={t('work.conversation', { name: subagent.label })}
          conversationKey={key}
        />
      ) : (
        <p className="rail-empty child-note">{t('work.subagents.noMessages')}</p>
      )
  } else if (transcript?.status === 'failed') {
    body = (
      <p className="rail-empty child-note">
        {t('work.subagents.loadFailed', { error: transcript.error })}
      </p>
    )
  } else {
    body = <p className="rail-empty child-note">{t('common.loading')}</p>
  }

  return (
    <div className="child-view">
      <header className="child-header">
        <IconButton
          label={t('work.subagents.back')}
          icon="chevronLeft"
          size="sm"
          onClick={() => {
            store.dispatch({ type: 'select-subagent', sessionKey: null })
            onBack?.()
          }}
        />
        <SubagentDot sessionKey={key} />
        <h3 className="child-title">{subagent.label}</h3>
        <StatusMark status={subagent.state} />
      </header>
      {body}
      <div className="child-composer">
        <Composer
          key={key}
          placeholder={t('work.subagents.followUp')}
          compact
          running={running}
          stopping={stopping}
          disabled={state.index.server?.kind !== 'connected'}
          uploads={store}
          onSend={(text, files) => void store.send(text, files, key)}
          onAbort={() => void store.abort(key)}
        />
      </div>
    </div>
  )
}

export function SubagentPane({ sessionKey, onBack }: { sessionKey: string; onBack?: () => void }) {
  const t = useT()
  const state = useAssistantState()
  const subagent = state.subagents[sessionKey] ?? null
  if (!subagent) {
    return (
      <div className="subagent-pane">
        <p className="rail-empty child-note">{t('common.loading')}</p>
      </div>
    )
  }
  return (
    <div className="subagent-pane">
      <ChildView subagent={subagent} onBack={onBack} />
    </div>
  )
}
