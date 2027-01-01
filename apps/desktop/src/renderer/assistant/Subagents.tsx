import type { RunState, Subagent } from '../../shared/assistant'
import { useAssistant } from './context'
import { runStateLabel } from './format'
import { Icon } from './icons'
import { WorkingBars } from './StatusMark'
import { useT } from '../i18n'
import { subagentColor, subagentElapsed } from './work'

export function StatusMark({ status }: { status: RunState }) {
  useT()
  return (
    <span
      className="status-mark"
      data-status={status}
      role="img"
      aria-label={runStateLabel(status)}
    >
      {status === 'running' ? (
        <WorkingBars />
      ) : (
        <Icon name={status === 'done' ? 'check' : 'alert'} size={14} />
      )}
    </span>
  )
}

export function SubagentDot({ sessionKey }: { sessionKey: string }) {
  return (
    <span
      className="subagent-dot"
      style={{ background: subagentColor(sessionKey) }}
      aria-hidden="true"
    />
  )
}

function SubagentRow({ subagent, now }: { subagent: Subagent; now: number }) {
  const t = useT()
  const { store } = useAssistant()
  const meta = [subagent.model, subagentElapsed(subagent, now)].filter(Boolean).join(' · ')
  return (
    <li>
      <button
        type="button"
        className="subagent-row"
        onClick={() => store.dispatch({ type: 'select-subagent', sessionKey: subagent.sessionKey })}
      >
        <SubagentDot sessionKey={subagent.sessionKey} />
        <span className="subagent-row-text">
          <span className="subagent-row-label">{subagent.label}</span>
          <span className="subagent-row-activity">
            {subagent.activity ||
              (subagent.state === 'running' ? t('work.working') : runStateLabel(subagent.state))}
          </span>
        </span>
        <span className="subagent-row-meta" aria-hidden="true">
          {meta}
        </span>
        <StatusMark status={subagent.state} />
      </button>
    </li>
  )
}

export function SubagentList({
  subagents,
  now,
  label,
}: {
  subagents: Subagent[]
  now: number
  label: string
}) {
  return (
    <ul className="subagent-list" aria-label={label}>
      {subagents.map((subagent) => (
        <SubagentRow key={subagent.sessionKey} subagent={subagent} now={now} />
      ))}
    </ul>
  )
}
