import * as Switch from '@radix-ui/react-switch'
import { useCallback, useEffect, useState } from 'react'
import type { CleanupItem, CleanupPlan, CleanupSettings } from '../../shared/cleanup'
import { CLEANUP_DEFAULTS, type CleanupKind } from '../../shared/cleanup'
import { t, useT, type MessageKey } from '../i18n'
import { formatBytes } from './formatBytes'

const KIND_LABEL: Record<CleanupKind, MessageKey> = {
  worktree: 'system.cleanup.kind.worktree',
  'run-dir': 'system.cleanup.kind.runDir',
  cache: 'system.cleanup.kind.cache',
  'tmux-window': 'system.cleanup.kind.tmuxWindow',
}

function refuseLabel(item: CleanupItem): string {
  switch (item.refuse) {
    case 'dirty-worktree':
      return t('system.cleanup.refuse.dirty')
    case 'unpushed-commits':
      return t('system.cleanup.refuse.unpushed')
    case 'no-upstream':
      return t('system.cleanup.refuse.noUpstream')
    case 'running-run':
      return t('system.cleanup.refuse.running')
    case 'too-new':
      return t('system.cleanup.refuse.tooNew')
    case 'protected':
      return t('system.cleanup.refuse.protected')
    case null:
      return ''
  }
}

export function CleanupSettings() {
  const t = useT()
  const [settings, setSettings] = useState<CleanupSettings | null>(null)
  const [plan, setPlan] = useState<CleanupPlan | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    void window.classify?.cleanup.settings().then((value) => {
      if (live) setSettings(value)
    })
    return () => {
      live = false
    }
  }, [])

  const scan = useCallback(async () => {
    if (!window.classify?.cleanup) return
    setBusy(true)
    setMessage(null)
    try {
      const next = await window.classify.cleanup.scan()
      setPlan(next)
      setSelected(new Set(next.items.filter((item) => item.refuse === null).map((item) => item.id)))
    } catch {
      setMessage(t('system.cleanup.scanFailed'))
    } finally {
      setBusy(false)
    }
  }, [t])

  async function save(patch: Partial<CleanupSettings>) {
    if (!settings || !window.classify?.cleanup) return
    const next = { ...settings, ...patch }
    setSettings(next)
    try {
      setSettings(await window.classify.cleanup.saveSettings(next))
      setMessage(t('system.cleanup.saved'))
    } catch {
      setMessage(t('system.cleanup.saveFailed'))
    }
  }

  async function apply() {
    if (!plan || !window.classify?.cleanup) return
    setBusy(true)
    setMessage(null)
    try {
      const result = await window.classify.cleanup.apply(plan.scannedAt, [...selected])
      if (!result.ok) setMessage(result.reason)
      else {
        setMessage(
          t('system.cleanup.removed', {
            count: result.removed.length,
            size: formatBytes(result.bytes),
          }),
        )
        setPlan(null)
        setSelected(new Set())
      }
    } catch {
      setMessage(t('system.cleanup.applyFailed'))
    } finally {
      setBusy(false)
    }
  }

  if (!window.classify?.cleanup) {
    return <p className="settings-value">{t('system.cleanup.needsDesktop')}</p>
  }
  if (!settings) return <p className="settings-value">{t('common.loading')}</p>

  const safeCount = plan?.items.filter((item) => item.refuse === null).length ?? 0

  return (
    <div className="cleanup-settings">
      <section className="settings-group" aria-labelledby="cleanup-rules-title">
        <h4 className="settings-group-title" id="cleanup-rules-title">
          {t('system.cleanup.title')}
        </h4>
        <p className="settings-lede">{t('system.cleanup.lede')}</p>
        <div className="settings-row">
          <div className="settings-row-text">
            <label className="settings-row-label" htmlFor="cleanup-age">
              {t('system.cleanup.age')}
            </label>
            <span className="settings-row-description">
              {t('system.cleanup.ageDescription', { count: CLEANUP_DEFAULTS.maxAgeDays })}
            </span>
          </div>
          <div className="settings-row-control">
            <input
              id="cleanup-age"
              className="runs-settings-field"
              type="number"
              min={1}
              max={3650}
              value={settings.maxAgeDays}
              onChange={(event) => {
                const value = Number(event.target.value)
                if (Number.isInteger(value)) void save({ maxAgeDays: value })
              }}
            />
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-label">{t('system.cleanup.auto')}</span>
            <span className="settings-row-description">
              {t('system.cleanup.autoDescription', { size: formatBytes(settings.autoMinBytes) })}
            </span>
          </div>
          <div className="settings-row-control">
            <Switch.Root
              className="switch"
              checked={settings.autoEnabled}
              onCheckedChange={(autoEnabled) => void save({ autoEnabled })}
              aria-label={t('system.cleanup.autoAria')}
            >
              <Switch.Thumb className="switch-thumb" />
            </Switch.Root>
          </div>
        </div>
      </section>

      <section className="settings-group" aria-labelledby="cleanup-scan-title">
        <h4 className="settings-group-title" id="cleanup-scan-title">
          {t('system.cleanup.dryRun')}
        </h4>
        <div className="cleanup-actions">
          <button type="button" className="runs-button" disabled={busy} onClick={() => void scan()}>
            {busy ? t('system.devices.working') : t('system.cleanup.scan')}
          </button>
          <button
            type="button"
            className="runs-button"
            disabled={busy || !plan || selected.size === 0}
            onClick={() => void apply()}
          >
            {t('system.cleanup.deleteSelected', { count: selected.size })}
          </button>
        </div>
        {plan && (
          <p className="settings-lede">
            {t('system.cleanup.summary', {
              count: plan.items.length,
              reclaimable: formatBytes(plan.reclaimableBytes),
              refused: formatBytes(plan.refusedBytes),
              safe: safeCount,
            })}
          </p>
        )}
        {plan && plan.items.length > 0 && (
          <ul className="cleanup-list">
            {plan.items.map((item) => {
              const disabled = item.refuse !== null
              return (
                <li
                  key={item.id}
                  className="cleanup-item"
                  data-refused={disabled ? 'true' : undefined}
                >
                  <div className="cleanup-item-label">
                    <input
                      id={`cleanup-${item.id}`}
                      type="checkbox"
                      checked={selected.has(item.id)}
                      disabled={disabled}
                      onChange={(event) => {
                        setSelected((current) => {
                          const next = new Set(current)
                          if (event.target.checked) next.add(item.id)
                          else next.delete(item.id)
                          return next
                        })
                      }}
                    />
                    <label htmlFor={`cleanup-${item.id}`} className="cleanup-item-text">
                      <span className="cleanup-item-path">
                        {t(KIND_LABEL[item.kind])}: {item.path}
                      </span>
                      <span className="cleanup-item-meta">
                        {formatBytes(item.bytes)} · {item.detail}
                        {item.refuse ? ` · ${refuseLabel(item)}` : ''}
                      </span>
                    </label>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
        {message && <p className="settings-value">{message}</p>}
      </section>
    </div>
  )
}
