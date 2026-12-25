import { useEffect, useState, type ReactNode } from 'react'
import type { FeatureMissing, TeamRoutingRule } from '@chaeyn/classify-protocol'
import type { TeamRoutingView } from '../../shared/teamRoutingAdmin'
import { UpdateNeeded } from '../update/UpdateNeeded'
import { useServerFeature } from '../update/useServerFeature'
import { useT } from '../i18n'
import { ConfirmDelete } from './MemoryFileDialogs'
import { getTeamRoutingApi } from './teamRoutingClient'

type Loaded =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly view: TeamRoutingView }
  | { readonly kind: 'outdated'; readonly missing: FeatureMissing }
  | { readonly kind: 'error'; readonly message: string }

type Status = { readonly text: string; readonly failed: boolean }

type Confirm =
  { readonly kind: 'rule'; readonly rule: TeamRoutingRule } | { readonly kind: 'all' } | null

export function TeamRoutingPanel({ teamId, teamName }: { teamId: string; teamName: string }) {
  const t = useT()
  const feature = useServerFeature('team.routing.read')
  const featureKind = feature.kind
  const api = getTeamRoutingApi()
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

  const deleteRule = async (rule: TeamRoutingRule) => {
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
        text: t('memory.routingChangeFailed', { reason: result.error }),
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
        text: t('memory.routingChangeFailed', { reason: result.error }),
        failed: true,
      })
      return
    }
    setLoaded({ kind: 'ready', view: result.value })
    setStatus({ text: t('memory.deleted'), failed: false })
  }

  const title = t('memory.routingTitle')
  let body: ReactNode
  if (feature.kind === 'checking') {
    body = <p className="settings-row-description">{t('common.loading')}</p>
  } else if (feature.kind === 'missing') {
    body = <RoutingOutdated missing={feature.missing} />
  } else if (!api) {
    body = (
      <p className="settings-card-note" role="alert">
        {t('memory.needsServer')}
      </p>
    )
  } else if (loaded.kind === 'loading') {
    body = <p className="settings-row-description">{t('common.loading')}</p>
  } else if (loaded.kind === 'outdated') {
    body = <RoutingOutdated missing={loaded.missing} />
  } else if (loaded.kind === 'error') {
    body = (
      <p className="settings-card-note" role="alert">
        {loaded.message}
      </p>
    )
  } else {
    const view = loaded.view
    const statusNote = status && (
      <p
        className="settings-card-note"
        data-tone={status.failed ? 'danger' : undefined}
        role={status.failed ? 'alert' : 'status'}
      >
        {status.text}
      </p>
    )
    body = (
      <>
        <p className="settings-lede">{t('memory.routingDescription', { team: teamName })}</p>
        <div className="settings-card">
          <div className="settings-row memory-settings-summary">
            <div className="settings-row-text">
              <span className="settings-row-label">
                {t('memory.teamRuleCount', { count: view.rules.length })}
              </span>
              <span className="settings-row-description">
                {t('memory.teamUsage', { tokens: view.tokens, cap: view.cap })}
              </span>
            </div>
            <div className="settings-row-actions">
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
          {statusNote}
          <ul className="memory-settings-list">
            {view.rules.map((rule) => {
              const meta: string[] = []
              if (rule.date !== null) meta.push(t('memory.factAsOf', { date: rule.date }))
              if (rule.learned) meta.push(t('memory.routingLearned'))
              if (!rule.active) meta.push(t('memory.routingNotUsed'))
              return (
                <li key={rule.text} className="settings-row memory-settings-item">
                  <div className="settings-row-text">
                    <span className="settings-row-label">{rule.text}</span>
                    {meta.length > 0 && (
                      <span className="settings-row-description memory-meta">
                        {meta.map((part) => (
                          <span key={part}>{part}</span>
                        ))}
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
              )
            })}
            {view.rules.length === 0 && (
              <li className="settings-row memory-settings-empty">{t('memory.routingEmpty')}</li>
            )}
          </ul>
        </div>
      </>
    )
  }

  return (
    <>
      <section className="settings-group memory-routing-group" aria-label={title}>
        <h4 className="settings-group-title">{title}</h4>
        {body}
      </section>
      {confirm?.kind === 'rule' && (
        <ConfirmDelete
          title={t('memory.confirm.deleteRoutingRule')}
          path={confirm.rule.text}
          confirmWord={t('common.delete')}
          typeText={t('memory.confirm.routingType')}
          busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void deleteRule(confirm.rule)}
        />
      )}
      {confirm?.kind === 'all' && (
        <ConfirmDelete
          title={t('memory.confirm.deleteAllRouting')}
          confirmWord={title}
          typeText={t('memory.confirm.routingType')}
          busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void deleteAll()}
        />
      )}
    </>
  )
}

function RoutingOutdated({ missing }: { missing: FeatureMissing }) {
  return (
    <div className="settings-card">
      <div className="settings-row">
        <UpdateNeeded missing={missing} />
      </div>
    </div>
  )
}
