import { useEffect, useState, type ReactNode } from 'react'
import type { FeatureMissing, TeamMemoryRule } from '@chaeyn/classify-protocol'
import type { TeamMemoryView } from '../../shared/teamMemory'
import { UpdateNeeded } from '../update/UpdateNeeded'
import { useServerFeature } from '../update/useServerFeature'
import { useT } from '../i18n'
import { ConfirmDelete } from './MemoryFileDialogs'
import { getTeamMemoryApi } from './teamMemoryClient'

type Loaded =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly view: TeamMemoryView }
  | { readonly kind: 'outdated'; readonly missing: FeatureMissing }
  | { readonly kind: 'error'; readonly message: string }

type Status = { readonly text: string; readonly failed: boolean }

type Confirm =
  { readonly kind: 'rule'; readonly rule: TeamMemoryRule } | { readonly kind: 'all' } | null

export function TeamMemoryPanel({
  teamId,
  teamName,
  variant,
}: {
  teamId: string
  teamName: string
  variant: 'settings' | 'rail'
}) {
  const t = useT()
  const feature = useServerFeature('team.memory.read')
  const featureKind = feature.kind
  const api = getTeamMemoryApi()
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' })
  const [status, setStatus] = useState<Status | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<Confirm>(null)

  useEffect(() => {
    if (featureKind !== 'ready' || !api) return
    let cancelled = false
    void api.read(teamId).then((result) => {
      if (cancelled) return
      if (!result.ok) {
        if (result.code === 'outdated') {
          setLoaded({ kind: 'outdated', missing: result.missing })
          return
        }
        setLoaded({ kind: 'error', message: result.error })
        return
      }
      setLoaded({ kind: 'ready', view: result.value })
    })
    return () => {
      cancelled = true
    }
  }, [api, featureKind, teamId])

  const deleteRule = async (rule: TeamMemoryRule) => {
    if (loaded.kind !== 'ready' || !api || busy) return
    setConfirm(null)
    setBusy(true)
    setStatus(null)
    const result = await api.change(teamId, { op: 'remove', old: rule.text })
    setBusy(false)
    if (!result.ok) {
      if (result.code === 'outdated') {
        setLoaded({ kind: 'outdated', missing: result.missing })
        return
      }
      setStatus({
        text: t('memory.teamChangeFailed', { reason: result.error }),
        failed: true,
      })
      return
    }
    setLoaded({ kind: 'ready', view: result.value })
    setStatus({ text: t('memory.deleted'), failed: false })
  }

  const deleteAll = async () => {
    if (loaded.kind !== 'ready' || !api || busy) return
    setConfirm(null)
    setBusy(true)
    setStatus(null)
    const result = await api.change(teamId, { op: 'clear' })
    setBusy(false)
    if (!result.ok) {
      if (result.code === 'outdated') {
        setLoaded({ kind: 'outdated', missing: result.missing })
        return
      }
      setStatus({
        text: t('memory.teamChangeFailed', { reason: result.error }),
        failed: true,
      })
      return
    }
    setLoaded({ kind: 'ready', view: result.value })
    setStatus({ text: t('memory.deleted'), failed: false })
  }

  const title = t('memory.teamTitle')
  const rail = variant === 'rail'
  const noteClass = rail ? 'bot-info-note' : 'settings-row-description'
  const errorClass = rail ? 'bot-info-note' : 'settings-card-note'
  let body: ReactNode
  if (feature.kind === 'checking') {
    body = <p className={noteClass}>{t('common.loading')}</p>
  } else if (feature.kind === 'missing') {
    body = rail ? (
      <UpdateNeeded missing={feature.missing} />
    ) : (
      <TeamOutdated missing={feature.missing} />
    )
  } else if (!api) {
    body = (
      <p className={errorClass} role="alert">
        {t('memory.needsServer')}
      </p>
    )
  } else if (loaded.kind === 'loading') {
    body = <p className={noteClass}>{t('common.loading')}</p>
  } else if (loaded.kind === 'outdated') {
    body = rail ? (
      <UpdateNeeded missing={loaded.missing} />
    ) : (
      <TeamOutdated missing={loaded.missing} />
    )
  } else if (loaded.kind === 'error') {
    body = (
      <p className={errorClass} data-tone={rail ? 'danger' : undefined} role="alert">
        {loaded.message}
      </p>
    )
  } else {
    const view = loaded.view
    const over = view.tokens > view.cap
    const summary = (
      <div className={rail ? 'team-memory-summary' : 'settings-row memory-settings-summary'}>
        <div className={rail ? 'team-memory-summary-text' : 'settings-row-text'}>
          <span className={rail ? 'team-memory-count' : 'settings-row-label'}>
            {t('memory.teamRuleCount', { count: view.rules.length })}
          </span>
          <span className={rail ? 'bot-info-note' : 'settings-row-description'}>
            {t('memory.teamUsage', { tokens: view.tokens, cap: view.cap })}
          </span>
        </div>
        <div className={rail ? 'team-memory-actions' : 'settings-row-actions'}>
          <button
            type="button"
            className="text-button"
            data-variant="danger"
            disabled={view.rules.length === 0 || busy}
            onClick={() => setConfirm({ kind: 'all' })}
          >
            {t('memory.deleteAll')}
          </button>
        </div>
      </div>
    )
    const overNote = over && (
      <p
        className={rail ? 'bot-info-note' : 'settings-card-note'}
        data-tone={rail ? undefined : 'warning'}
        data-over={rail ? 'true' : undefined}
      >
        {t('memory.teamOverCap', { cap: view.cap })}
      </p>
    )
    const statusNote = status && (
      <p
        className={rail ? 'bot-info-note' : 'settings-card-note'}
        data-tone={status.failed ? 'danger' : undefined}
        role={status.failed ? 'alert' : 'status'}
      >
        {status.text}
      </p>
    )
    const description = t('memory.teamDescription', { team: teamName })
    if (rail) {
      body = (
        <div className="team-memory">
          <p className="bot-info-note">{description}</p>
          {summary}
          {overNote}
          {statusNote}
          <ul className="team-memory-list">
            {view.rules.map((rule) => (
              <li key={rule.text}>
                <div className="team-memory-rule">
                  <span>{rule.text}</span>
                  {rule.date !== null && (
                    <span className="bot-info-note">
                      {t('memory.factAsOf', { date: rule.date })}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  className="text-button"
                  data-variant="danger"
                  disabled={busy}
                  onClick={() => setConfirm({ kind: 'rule', rule })}
                >
                  {t('common.delete')}
                </button>
              </li>
            ))}
            {view.rules.length === 0 && <li className="bot-info-note">{t('memory.teamEmpty')}</li>}
          </ul>
        </div>
      )
    } else {
      body = (
        <>
          <p className="settings-lede">{description}</p>
          <div className="settings-card">
            {summary}
            {overNote}
            {statusNote}
            <ul className="memory-settings-list">
              {view.rules.map((rule) => (
                <li key={rule.text} className="settings-row memory-settings-item">
                  <div className="settings-row-text">
                    <span className="settings-row-label">{rule.text}</span>
                    {rule.date !== null && (
                      <span className="settings-row-description">
                        {t('memory.factAsOf', { date: rule.date })}
                      </span>
                    )}
                  </div>
                  <div className="settings-row-actions">
                    <button
                      type="button"
                      className="text-button"
                      data-variant="danger"
                      disabled={busy}
                      onClick={() => setConfirm({ kind: 'rule', rule })}
                    >
                      {t('common.delete')}
                    </button>
                  </div>
                </li>
              ))}
              {view.rules.length === 0 && (
                <li className="settings-row memory-settings-empty">{t('memory.teamEmpty')}</li>
              )}
            </ul>
          </div>
        </>
      )
    }
  }

  const dialogs = (
    <>
      {confirm?.kind === 'rule' && (
        <ConfirmDelete
          title={t('memory.confirm.deleteTeamRule')}
          path={confirm.rule.text}
          confirmWord={t('common.delete')}
          typeText={t('memory.confirm.teamType')}
          busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void deleteRule(confirm.rule)}
        />
      )}
      {confirm?.kind === 'all' && (
        <ConfirmDelete
          title={t('memory.confirm.deleteAllTeam')}
          confirmWord={t('memory.teamTitle')}
          typeText={t('memory.confirm.teamType')}
          busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void deleteAll()}
        />
      )}
    </>
  )

  if (rail) {
    return (
      <>
        <section className="bot-info-section" aria-label={title}>
          <h3 className="bot-info-heading">{title}</h3>
          {body}
        </section>
        {dialogs}
      </>
    )
  }

  return (
    <>
      <section className="settings-group memory-team-group" aria-label={title}>
        <h4 className="settings-group-title">{title}</h4>
        {body}
      </section>
      {dialogs}
    </>
  )
}

function TeamOutdated({ missing }: { missing: FeatureMissing }) {
  return (
    <div className="settings-card">
      <div className="settings-row">
        <UpdateNeeded missing={missing} />
      </div>
    </div>
  )
}
