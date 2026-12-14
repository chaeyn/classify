import * as Switch from '@radix-ui/react-switch'
import { useEffect, useState } from 'react'
import type { DesignerWeeklyState } from '../../shared/assistant'
import { formatDateTime, useT } from '../i18n'
import { UpdateNeeded } from '../update/UpdateNeeded'
import { useServerFeature } from '../update/useServerFeature'
import { useAssistant } from './context'
import { Group, Row } from './ui'

function when(value: string): string {
  const parsed = Date.parse(value)
  if (Number.isNaN(parsed)) return value
  return formatDateTime(parsed, { dateStyle: 'medium', timeStyle: 'short' })
}

export function DesignerSettings() {
  const t = useT()
  const { store } = useAssistant()
  const feature = useServerFeature('designer.weekly.get')
  const [state, setState] = useState<DesignerWeeklyState | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (feature.kind === 'missing') return
    let live = true
    void store.designerWeeklyGet().then((result) => {
      if (!live) return
      if (result.ok) setState(result.state)
      else setError(result.error)
    })
    return () => {
      live = false
    }
  }, [store, feature.kind])

  if (feature.kind === 'missing') {
    return (
      <Group title={t('settings.designer.title')}>
        <UpdateNeeded missing={feature.missing} />
      </Group>
    )
  }
  if (error !== null) {
    return (
      <Group title={t('settings.designer.title')}>
        <p className="import-alert" role="alert">
          {error}
        </p>
      </Group>
    )
  }
  if (state === null) {
    return (
      <Group title={t('settings.designer.title')}>
        <p className="settings-lede">{t('common.loading')}</p>
      </Group>
    )
  }

  const toggle = (enabled: boolean) => {
    void store.designerWeeklySet(enabled).then((result) => {
      if (result.ok) setState(result.state)
      else setError(result.error)
    })
  }

  return (
    <Group title={t('settings.designer.title')}>
      <Row label={t('settings.designer.weekly')} description={t('settings.designer.weeklyHint')}>
        <Switch.Root
          className="switch"
          checked={state.enabled}
          onCheckedChange={toggle}
          aria-label={t('settings.designer.weekly')}
        >
          <Switch.Thumb className="switch-thumb" />
        </Switch.Root>
      </Row>
      <p className="settings-card-note">
        {state.lastRunAt === null
          ? t('settings.designer.never')
          : t('settings.designer.lastRun', { when: when(state.lastRunAt) })}
      </p>
      {state.nextRunAt !== null ? (
        <p className="settings-card-note">
          {t('settings.designer.nextRun', { when: when(state.nextRunAt) })}
        </p>
      ) : null}
    </Group>
  )
}
