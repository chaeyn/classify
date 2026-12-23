import { useRef, useState } from 'react'
import type {
  Agent,
  DesignCard as DesignCardData,
  DesignOverrides,
  DesignProposal,
  Message,
} from '../../shared/assistant'
import { humanSchedule } from '../../shared/routine-schedule'
import { useT } from '../i18n'
import { useAssistant, useAssistantSelector } from './context'
import { DesignEditDialog } from './DesignEditDialog'
import { showToast } from './toasts'
import './design-card.css'

function routineLabel(
  routine: NonNullable<DesignProposal['routine']>,
  t: ReturnType<typeof useT>,
): string {
  const { schedule } = routine
  if (schedule.kind === 'weekly') {
    return t('chat.design.routineWeekly', {
      schedule: humanSchedule(schedule.days, schedule.times, schedule.tz),
    })
  }
  if (schedule.kind === 'every') {
    return t('chat.design.routineEvery', { minutes: schedule.minutes })
  }
  return t('chat.design.routineOnce')
}

function routineLine(
  proposal: DesignProposal,
  agents: readonly Agent[],
  t: ReturnType<typeof useT>,
): string {
  if (proposal.kind === 'finding' && proposal.existingBotId !== undefined) {
    const owner = agents.find((agent) => agent.id === proposal.existingBotId)
    if (owner !== undefined) return t('chat.design.ownerBot', { name: owner.name })
  }
  if (proposal.routine === null) return t('chat.design.noRoutine')
  return t('chat.design.routineOff', { routine: routineLabel(proposal.routine, t) })
}

const STATE_LABELS = {
  created: 'chat.design.state.created',
  added: 'chat.design.state.added',
  applied: 'chat.design.state.applied',
  skipped: 'chat.design.state.skipped',
  error: 'chat.design.state.error',
} as const

export function DesignCard({ message, card }: { message: Message; card: DesignCardData }) {
  const t = useT()
  const { store } = useAssistant()
  const agents = useAssistantSelector((state) => state.index.agents)
  const [local, setLocal] = useState<{
    source: DesignCardData
    design: DesignCardData
  } | null>(null)
  const [editing, setEditing] = useState<DesignProposal | null>(null)
  const [pending, setPending] = useState<readonly string[]>([])
  const [acted, setActed] = useState<readonly string[]>([])
  const locked = useRef(new Set<string>())
  const design = local !== null && local.source === card ? local.design : card
  const setDesign = (next: DesignCardData) => setLocal({ source: card, design: next })

  const lock = (id: string): boolean => {
    if (locked.current.has(id)) return false
    locked.current.add(id)
    setActed((current) => [...current, id])
    setPending((current) => [...current, id])
    return true
  }

  const release = (id: string) => setPending((current) => current.filter((entry) => entry !== id))

  const apply = async (proposal: DesignProposal, overrides?: DesignOverrides) => {
    if (!lock(proposal.id)) return
    const result = await store.designerApply({
      message: message.id,
      proposal: proposal.id,
      ...(overrides === undefined ? {} : { overrides }),
      key: crypto.randomUUID(),
    })
    release(proposal.id)
    if (result.ok) setDesign(result.design)
    else showToast(result.error, undefined, { tone: 'error' })
  }

  const skip = async (proposal: DesignProposal) => {
    if (!lock(proposal.id)) return
    const result = await store.designerDismiss({
      message: message.id,
      proposal: proposal.id,
      key: crypto.randomUUID(),
    })
    release(proposal.id)
    if (result.ok) setDesign(result.design)
    else showToast(result.error, undefined, { tone: 'error' })
  }

  const createAll = async () => {
    if (!lock('*')) return
    const result = await store.designerApply({
      message: message.id,
      all: true,
      key: crypto.randomUUID(),
    })
    release('*')
    if (result.ok) setDesign(result.design)
    else showToast(result.error, undefined, { tone: 'error' })
  }

  const open = design.proposals.filter((proposal) => proposal.state === 'proposed')
  const isBusy = (id: string) =>
    pending.includes('*') || pending.includes(id) || acted.includes('*') || acted.includes(id)

  return (
    <article
      className="design-card"
      data-message-id={message.id}
      aria-label={t('chat.design.title')}
    >
      <span className="sr-only">{message.text}</span>
      <header className="design-card-head">
        <span className="design-card-title">{t('chat.design.title')}</span>
      </header>
      <ul className="design-card-list">
        {design.proposals.map((proposal) => (
          <li key={proposal.id} className="design-proposal" data-state={proposal.state}>
            <div className="design-proposal-head">
              <span className="design-proposal-name">{proposal.name}</span>
              {proposal.state !== 'proposed' && proposal.state in STATE_LABELS ? (
                <span className="design-proposal-state">
                  {t(STATE_LABELS[proposal.state as keyof typeof STATE_LABELS])}
                </span>
              ) : null}
            </div>
            <p className="design-proposal-job">{proposal.job}</p>
            {proposal.notDo.length > 0 ? (
              <p className="design-proposal-not">
                <span className="design-proposal-label">{t('chat.design.notFor')}</span>
                {proposal.notDo.join('; ')}
              </p>
            ) : null}
            {proposal.skills.length > 0 || proposal.connectors.length > 0 ? (
              <ul className="design-proposal-chips" aria-label={t('chat.design.uses')}>
                {proposal.connectors.map((connector) => (
                  <li key={`connector-${connector}`} className="design-chip" data-kind="connector">
                    {connector}
                  </li>
                ))}
                {proposal.skills.map((skill) => (
                  <li key={`skill-${skill}`} className="design-chip" data-kind="skill">
                    {skill}
                  </li>
                ))}
              </ul>
            ) : null}
            <p className="design-proposal-routine">{routineLine(proposal, agents, t)}</p>
            <div className="design-proposal-reasons">
              <span className="design-proposal-label">{t('chat.design.basedOn')}</span>
              <ul>
                {proposal.reasons.map((reason, index) => (
                  <li key={index}>{reason}</li>
                ))}
              </ul>
            </div>
            {proposal.error !== undefined ? (
              <p className="design-proposal-error" role="alert">
                {proposal.error}
              </p>
            ) : null}
            {proposal.state === 'proposed' ? (
              <div className="design-proposal-actions">
                <button
                  type="button"
                  className="text-button"
                  data-variant="primary"
                  disabled={isBusy(proposal.id)}
                  onClick={() => void apply(proposal)}
                >
                  {proposal.kind === 'existing'
                    ? t('chat.design.addTo', { name: proposal.name })
                    : proposal.kind === 'finding'
                      ? t('chat.design.apply')
                      : t('common.create')}
                </button>
                {proposal.kind === 'finding' ? null : (
                  <button
                    type="button"
                    className="text-button"
                    disabled={isBusy(proposal.id)}
                    onClick={() => setEditing(proposal)}
                  >
                    {t('chat.design.editFirst')}
                  </button>
                )}
                <button
                  type="button"
                  className="text-button"
                  disabled={isBusy(proposal.id)}
                  onClick={() => void skip(proposal)}
                >
                  {t('chat.design.skip')}
                </button>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      {open.length > 1 ? (
        <footer className="design-card-footer">
          <button
            type="button"
            className="text-button"
            data-variant="primary"
            disabled={pending.length > 0}
            onClick={() => void createAll()}
          >
            {t('chat.design.createAll')}
          </button>
        </footer>
      ) : null}
      {editing !== null ? (
        <DesignEditDialog
          proposal={editing}
          onClose={() => setEditing(null)}
          onSubmit={(overrides) => {
            const chosen = editing
            setEditing(null)
            void apply(chosen, overrides)
          }}
        />
      ) : null}
    </article>
  )
}
