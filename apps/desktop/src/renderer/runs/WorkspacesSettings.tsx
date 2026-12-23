import { locationDisplayLabel } from './format'
import * as RadioGroup from '@radix-ui/react-radio-group'
import { useEffect, useId, useState, type ReactNode } from 'react'
import {
  isSshHost,
  LOCAL_LOCATION,
  parseLocationId,
  parseWorkspacesSettings,
  PLACE_DEFAULTS,
  REMOTES_MAX,
  sshLocation,
  type PlaceSettings,
  type RemoteSettings,
  type WorkspacesSettings as Settings,
} from '../../shared/runs'
import { ChoiceMenu } from '../assistant/ChatControls'
import { Hint } from '../assistant/ui'
import { locationControlKind } from './locationControl'
import { refreshRuns } from './useRuns'
import { useT } from '../i18n'

type Status =
  | { kind: 'loading' }
  | { kind: 'editing'; fromEnv: readonly string[] }
  | { kind: 'saved' }
  | { kind: 'invalid'; reason: string }

function Row({
  label,
  description,
  htmlFor,
  children,
}: {
  label: string
  description: ReactNode
  htmlFor?: string
  children: ReactNode
}) {
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        {htmlFor ? (
          <label className="settings-row-label" htmlFor={htmlFor}>
            {label}
          </label>
        ) : (
          <span className="settings-row-label">{label}</span>
        )}
        <span className="settings-row-description">{description}</span>
      </div>
      <div className="settings-row-control">{children}</div>
    </div>
  )
}

function Field({
  id,
  value,
  placeholder,
  onChange,
}: {
  id: string
  value: string
  placeholder?: string
  onChange: (value: string) => void
}) {
  return (
    <input
      id={id}
      className="runs-settings-field"
      spellCheck={false}
      autoComplete="off"
      placeholder={placeholder}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  )
}

function withRemotes(draft: Settings, remotes: RemoteSettings[], edited?: number): Settings {
  const at = (list: readonly RemoteSettings[], index: number) =>
    sshLocation(list[index]?.host.trim() ?? '')
  let defaultLocation = draft.defaultLocation
  if (edited !== undefined && defaultLocation === at(draft.remotes, edited)) {
    defaultLocation = at(remotes, edited)
  }
  if (!remotes.some((_, index) => at(remotes, index) === defaultLocation)) {
    defaultLocation = LOCAL_LOCATION
  }
  return { ...draft, remotes, defaultLocation }
}

function RemoteHost({
  remote,
  onChange,
  onRemove,
}: {
  remote: RemoteSettings
  onChange: (patch: Partial<RemoteSettings>) => void
  onRemove: () => void
}) {
  const t = useT()
  const ids = { host: useId(), session: useId(), root: useId() }
  const name = remote.host.trim() || t('system.workspaces.newHost')
  return (
    <fieldset className="settings-card runs-host">
      <legend className="runs-visually-hidden">{name}</legend>
      <Row
        label={t('system.connection.sshHost')}
        description={t('system.workspaces.sshHostDescription')}
        htmlFor={ids.host}
      >
        <Field
          id={ids.host}
          value={remote.host}
          placeholder="home-server"
          onChange={(host) => onChange({ host })}
        />
      </Row>
      <Row
        label={t('system.workspaces.tmuxSession')}
        description={t('system.workspaces.tmuxSessionRemote')}
        htmlFor={ids.session}
      >
        <Field
          id={ids.session}
          value={remote.session}
          onChange={(session) => onChange({ session })}
        />
      </Row>
      <Row
        label={t('system.workspaces.runsFolder')}
        description={t('system.workspaces.runsFolderRemote')}
        htmlFor={ids.root}
      >
        <Field id={ids.root} value={remote.root} onChange={(root) => onChange({ root })} />
      </Row>
      <div className="runs-host-actions">
        <button type="button" className="runs-button runs-button-danger" onClick={onRemove}>
          {t('system.workspaces.removeHost', { name })}
        </button>
      </div>
    </fieldset>
  )
}

export function WorkspacesSettings() {
  const t = useT()
  const [draft, setDraft] = useState<Settings | null>(null)
  const [serverLocalLabel, setLocalLabel] = useState<string | null>(null)
  const [status, setStatus] = useState<Status>({ kind: 'loading' })
  const ids = {
    session: useId(),
    root: useId(),
  }

  useEffect(() => {
    let live = true
    void window.classify?.runs.settings().then((view) => {
      if (!live) return
      setDraft(view.settings)
      setLocalLabel(view.locations.find((location) => location.kind === 'local')?.label ?? null)
      setStatus({ kind: 'editing', fromEnv: view.fromEnv })
    })
    return () => {
      live = false
    }
  }, [])

  if (!window.classify?.runs) {
    return <p className="settings-value">{t('system.workspaces.needsDesktop')}</p>
  }
  if (!draft) return <p className="settings-value">{t('common.loading')}</p>
  const localLabel = locationDisplayLabel('local', serverLocalLabel ?? '')

  const edit = (next: Settings) => {
    setDraft(next)
    if (status.kind !== 'editing') setStatus({ kind: 'editing', fromEnv: [] })
  }
  const editLocal = (patch: Partial<PlaceSettings>) =>
    edit({ ...draft, local: { ...draft.local, ...patch } })
  const editRemote = (index: number, patch: Partial<RemoteSettings>) =>
    edit(
      withRemotes(
        draft,
        draft.remotes.map((remote, i) => (i === index ? { ...remote, ...patch } : remote)),
        index,
      ),
    )
  const removeRemote = (index: number) =>
    edit(
      withRemotes(
        draft,
        draft.remotes.filter((_, i) => i !== index),
      ),
    )
  const addRemote = () =>
    edit({ ...draft, remotes: [...draft.remotes, { host: '', ...PLACE_DEFAULTS.ssh }] })

  const choices = [
    { id: LOCAL_LOCATION, label: localLabel },
    ...draft.remotes
      .map((remote) => remote.host.trim())
      .filter(isSshHost)
      .map((host) => ({ id: sshLocation(host), label: host })),
  ]

  async function save(settings: Settings) {
    const parsed = parseWorkspacesSettings(settings)
    if (typeof parsed === 'string') return setStatus({ kind: 'invalid', reason: parsed })
    const result = await window.classify.runs.saveSettings(parsed)
    if (!result.ok) return setStatus({ kind: 'invalid', reason: result.reason })
    setDraft(result.view.settings)
    setStatus({ kind: 'saved' })
    refreshRuns()
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        void save(draft)
      }}
    >
      <section className="settings-group">
        <h4 className="settings-group-title">{localLabel}</h4>
        <div className="settings-card">
          <Row
            label={t('system.workspaces.tmuxSession')}
            description={t('system.workspaces.tmuxSessionLocal')}
            htmlFor={ids.session}
          >
            <Field
              id={ids.session}
              value={draft.local.session}
              onChange={(session) => editLocal({ session })}
            />
          </Row>
          <Row
            label={t('system.workspaces.runsFolder')}
            description={t('system.workspaces.runsFolderLocal')}
            htmlFor={ids.root}
          >
            <Field
              id={ids.root}
              value={draft.local.root}
              onChange={(root) => editLocal({ root })}
            />
          </Row>
        </div>
      </section>
      <section className="settings-group">
        <h4 className="settings-group-title">{t('system.workspaces.remoteHosts')}</h4>
        {draft.remotes.length === 0 && (
          <div className="settings-card">
            <p className="settings-empty">{t('system.workspaces.noRemotes')}</p>
          </div>
        )}
        {draft.remotes.map((remote, index) => (
          <RemoteHost
            key={index}
            remote={remote}
            onChange={(patch) => editRemote(index, patch)}
            onRemove={() => removeRemote(index)}
          />
        ))}
        <div className="runs-settings-actions">
          <button
            type="button"
            className="runs-button"
            disabled={draft.remotes.length >= REMOTES_MAX}
            onClick={addRemote}
          >
            {t('system.workspaces.addHost')}
          </button>
        </div>
      </section>
      <section className="settings-group">
        <h4 className="settings-group-title">{t('system.workspaces.newTerminals')}</h4>
        <div className="settings-card">
          <Row
            label={t('system.defaults.location')}
            description={t('system.workspaces.defaultLocationDescription')}
          >
            {locationControlKind(choices.map((choice) => choice.label)) === 'segmented' ? (
              <RadioGroup.Root
                className="segmented"
                aria-label={t('system.defaults.location')}
                orientation="horizontal"
                value={draft.defaultLocation}
                onValueChange={(raw) => {
                  const defaultLocation = parseLocationId(raw)
                  if (defaultLocation) edit({ ...draft, defaultLocation })
                }}
              >
                {choices.map((choice) => (
                  <Hint key={choice.id} label={choice.label}>
                    <RadioGroup.Item value={choice.id} className="segment">
                      {choice.label}
                    </RadioGroup.Item>
                  </Hint>
                ))}
              </RadioGroup.Root>
            ) : (
              <ChoiceMenu
                name={t('system.defaults.location')}
                text={
                  choices.find((choice) => choice.id === draft.defaultLocation)?.label ?? localLabel
                }
                availability={{ ok: true }}
                items={choices}
                value={draft.defaultLocation}
                align="end"
                side="bottom"
                onSelect={(raw) => {
                  const defaultLocation = parseLocationId(raw)
                  if (defaultLocation) edit({ ...draft, defaultLocation })
                }}
              />
            )}
          </Row>
        </div>
        <div className="runs-settings-actions">
          <button type="submit" className="runs-button">
            {t('common.save')}
          </button>
          <p
            className="runs-settings-result"
            role="status"
            data-ok={status.kind === 'invalid' ? 'false' : undefined}
          >
            {status.kind === 'saved' && t('system.workspaces.saved')}
            {status.kind === 'invalid' && status.reason}
            {status.kind === 'editing' &&
              status.fromEnv.length > 0 &&
              t('system.workspaces.fromEnv', { names: status.fromEnv.join(', ') })}
          </p>
        </div>
      </section>
    </form>
  )
}
