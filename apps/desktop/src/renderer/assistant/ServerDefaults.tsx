import * as Switch from '@radix-ui/react-switch'
import { useState } from 'react'
import type { ServerDefaultsPatch, ServerSettingsSnapshot } from '../../shared/server-settings'
import { useAssistant } from './context'
import { Group, Row } from './ui'
import { useServerSettings } from './useServerSettings'
import { useServerFeature } from '../update/useServerFeature'
import { UpdateNeeded } from '../update/UpdateNeeded'
import { t, useT } from '../i18n'

type Availability = { readonly ok: true } | { readonly ok: false; readonly reason: string }

function availabilityOf(snapshot: ServerSettingsSnapshot, saving: boolean): Availability {
  switch (snapshot.state) {
    case 'loading':
    case 'off':
      return { ok: false, reason: t('system.defaults.loading') }
    case 'offline':
      return { ok: false, reason: t('system.defaults.offline') }
    case 'failed':
      return { ok: false, reason: snapshot.error }
    case 'ready':
      return saving ? { ok: false, reason: t('common.saving') } : { ok: true }
  }
}

export function ServerDefaults() {
  const t = useT()
  const { serverSettings = null } = useAssistant()
  const snapshot = useServerSettings(serverSettings)
  const replySuggest = useServerFeature('conversation.suggestReply')
  const [saving, setSaving] = useState(false)

  if (!serverSettings || snapshot.state === 'off') return null

  const defaults =
    snapshot.state === 'ready' || snapshot.state === 'offline' ? snapshot.defaults : null
  const availability = availabilityOf(snapshot, saving)

  const save = async (patch: ServerDefaultsPatch) => {
    setSaving(true)
    await serverSettings.update(patch)
    setSaving(false)
  }

  return (
    <Group title={t('system.defaults.title')}>
      {replySuggest.kind === 'missing' ? (
        <div className="settings-row">
          <div className="settings-row-text">
            <UpdateNeeded missing={replySuggest.missing} />
          </div>
        </div>
      ) : (
        <Row
          label={t('system.defaults.replySuggest')}
          description={t('system.defaults.replySuggestDescription')}
        >
          <Switch.Root
            className="switch"
            checked={defaults?.replySuggest ?? true}
            disabled={!availability.ok}
            onCheckedChange={(replySuggestEnabled) =>
              void save({ replySuggest: replySuggestEnabled })
            }
            aria-label={t('system.defaults.replySuggest')}
          >
            <Switch.Thumb className="switch-thumb" />
          </Switch.Root>
        </Row>
      )}
    </Group>
  )
}
