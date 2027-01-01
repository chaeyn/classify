import type { BotStatus } from './botComputerModel'
import './status-mark.css'

export type ActiveBotStatus = Exclude<BotStatus, 'idle'>

export function WorkingBars() {
  return (
    <span className="status-mark-bars" aria-hidden="true">
      <span className="status-mark-bar" />
      <span className="status-mark-bar" />
      <span className="status-mark-bar" />
    </span>
  )
}

export function StatusMark({
  status,
  label,
  className,
}: {
  status: ActiveBotStatus
  label?: string
  className?: string
}) {
  return (
    <span
      className={className ? `status-mark ${className}` : 'status-mark'}
      data-status={status}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {status === 'working' && <WorkingBars />}
    </span>
  )
}
