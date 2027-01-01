import * as Switch from '@radix-ui/react-switch'
import { useId, useState, type FormEvent } from 'react'
import {
  googleMcpEnabled,
  isGoogleAccountUrl,
  isGoogleWorkspaceUrl,
  parseGatewayUrl,
  placeholderProduct,
} from '../../shared/google-workspace'
import { useT } from '../i18n'
import {
  connectionAddress,
  isSlug,
  type ServerConnection,
  type ServerConnector,
  type ServerConnectorsApi,
} from '../../shared/server-connectors'
import { GoogleClientGuide } from './GoogleClientGuide'
import { StatusLine } from './connectorStatus'
import { resultNotice, type Notice } from './connectorView'

export type SignInTarget = {
  connection: ServerConnection | null
  label?: string
  ownApp?: boolean
}

export function SignInForm({
  api,
  connector,
  target,
  gateway = '',
  disabled,
  onDone,
}: {
  api: ServerConnectorsApi
  connector: ServerConnector
  target: SignInTarget
  gateway?: string
  disabled: boolean
  onDone(notice: Notice | null): void
}) {
  const t = useT()
  const existing = target.connection
  const googleNew =
    existing === null &&
    target.label === undefined &&
    connector.auth === 'oauth' &&
    isGoogleAccountUrl(connector.target)
  const googleClient =
    googleMcpEnabled() && connector.auth === 'oauth' && isGoogleWorkspaceUrl(connector.target)
  const [label, setLabel] = useState(
    existing?.label ??
      target.label ??
      (googleNew || connector.connections.length > 0 ? '' : 'default'),
  )
  const [fields, setFields] = useState<Record<string, string>>({})
  const [ownApp, setOwnApp] = useState(target.ownApp ?? false)
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)
  const ids = { label: useId(), client: useId(), secret: useId(), field: useId() }
  const labelOk = isSlug(label) || (googleNew && label === '')
  const missingKey =
    connector.auth === 'key' &&
    connector.keyFields.some((field) => field.secret && !(fields[field.id] ?? '').trim())
  const ready =
    labelOk &&
    !missingKey &&
    (!ownApp || clientId.trim() !== '') &&
    (!googleClient || !ownApp || clientSecret.trim() !== '')

  const shownNotice: Notice | null = busy
    ? connector.auth === 'oauth'
      ? { tone: 'pending', text: t('connectors.finishSignIn', { name: connector.title }) }
      : {
          tone: 'pending',
          text: t('connectors.checkingAddress', { address: `${connector.id}/${label}` }),
        }
    : notice

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!ready) return
    const typed =
      existing === null && placeholderProduct(connector.target) !== null ? gateway.trim() : ''
    if (typed !== '' && parseGatewayUrl(typed) === null) {
      setNotice({ tone: 'error', text: t('connectors.google.gatewayInvalid') })
      return
    }
    setBusy(true)
    setNotice(null)
    const result = await api.connect({
      connector: connector.id,
      label,
      ...(existing ? { connection: existing.id } : {}),
      ...(typed !== '' ? { gateway: typed } : {}),
      ...(connector.auth === 'key'
        ? {
            fields: connector.keyFields.map((field) => ({
              field: field.id,
              value: (fields[field.id] ?? '').trim(),
            })),
          }
        : {}),
      ...(ownApp && clientId.trim() ? { clientId: clientId.trim() } : {}),
      ...(ownApp && clientSecret.trim() ? { clientSecret: clientSecret.trim() } : {}),
    })
    setBusy(false)
    if (result.ok) {
      onDone(resultNotice(result))
      return
    }
    if (result.needsClient) setOwnApp(true)
    setNotice(
      result.needsClient && googleClient
        ? { tone: 'error', text: t('connectors.google.noDefault') }
        : resultNotice(result),
    )
  }

  const cancel = () => {
    if (busy) void api.cancel()
    onDone(null)
  }

  return (
    <form className="connector-signin" onSubmit={(event) => void submit(event)}>
      <div className="settings-row">
        <div className="settings-row-text">
          <label className="settings-row-label" htmlFor={ids.label}>
            {existing
              ? t('connectors.signInFor', { address: connectionAddress(existing) })
              : t('connectors.addAccountTitle', { name: connector.title })}
          </label>
          <span className="settings-row-description">
            {googleNew ? t('connectors.labelHintGoogle') : t('connectors.labelHint')}
          </span>
        </div>
        <div className="settings-row-control">
          <input
            id={ids.label}
            className="text-input"
            autoComplete="off"
            spellCheck={false}
            maxLength={32}
            placeholder="work"
            value={label}
            disabled={existing !== null || target.label !== undefined}
            aria-invalid={label !== '' && !labelOk}
            onChange={(event) => setLabel(event.target.value.toLowerCase())}
          />
        </div>
      </div>
      {connector.auth === 'key' &&
        connector.keyFields.map((field) => (
          <div className="settings-row" key={field.id}>
            <div className="settings-row-text">
              <label className="settings-row-label" htmlFor={`${ids.field}-${field.id}`}>
                {field.label}
              </label>
              <span className="settings-row-description">
                {field.secret ? t('connectors.secretHint') : t('connectors.settingHint')}
              </span>
            </div>
            <div className="settings-row-control">
              <input
                id={`${ids.field}-${field.id}`}
                className="text-input"
                type={field.secret ? 'password' : 'text'}
                autoComplete="off"
                spellCheck={false}
                value={fields[field.id] ?? ''}
                onChange={(event) => setFields({ ...fields, [field.id]: event.target.value })}
              />
            </div>
          </div>
        ))}
      {googleClient && !ownApp && (
        <p className="connector-google-note">{t('connectors.google.unverified')}</p>
      )}
      {connector.auth === 'oauth' && (
        <>
          <div className="settings-row">
            <div className="settings-row-text">
              <span className="settings-row-label">
                {googleClient ? t('connectors.google.ownClient') : t('connectors.ownApp')}
              </span>
              <span className="settings-row-description">
                {googleClient ? t('connectors.google.ownClientHint') : t('connectors.ownAppHint')}
              </span>
            </div>
            <div className="settings-row-control">
              <Switch.Root
                className="switch"
                checked={ownApp}
                onCheckedChange={setOwnApp}
                aria-label={
                  googleClient ? t('connectors.google.ownClient') : t('connectors.ownApp')
                }
              >
                <Switch.Thumb className="switch-thumb" />
              </Switch.Root>
            </div>
          </div>
          {ownApp && googleClient && <GoogleClientGuide />}
          {ownApp && (
            <>
              <div className="settings-row">
                <div className="settings-row-text">
                  <label className="settings-row-label" htmlFor={ids.client}>
                    {t('connectors.clientId')}
                  </label>
                  <span className="settings-row-description">{t('connectors.clientIdHint')}</span>
                </div>
                <div className="settings-row-control">
                  <input
                    id={ids.client}
                    className="text-input"
                    autoComplete="off"
                    spellCheck={false}
                    value={clientId}
                    onChange={(event) => setClientId(event.target.value)}
                  />
                </div>
              </div>
              <div className="settings-row">
                <div className="settings-row-text">
                  <label className="settings-row-label" htmlFor={ids.secret}>
                    {t('connectors.clientSecret')}
                  </label>
                  <span className="settings-row-description">
                    {googleClient
                      ? t('connectors.google.secretHint')
                      : t('connectors.clientSecretHint')}
                  </span>
                </div>
                <div className="settings-row-control">
                  <input
                    id={ids.secret}
                    className="text-input"
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    value={clientSecret}
                    onChange={(event) => setClientSecret(event.target.value)}
                  />
                </div>
              </div>
            </>
          )}
        </>
      )}
      <div className="connector-signin-footer">
        {shownNotice && <StatusLine notice={shownNotice} />}
        <div className="inline-controls connector-form-actions">
          <button type="button" className="text-button" onClick={cancel}>
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            className="text-button"
            data-variant="primary"
            aria-busy={busy || undefined}
            disabled={disabled || busy || !ready}
          >
            <span>
              {busy
                ? connector.auth === 'oauth'
                  ? t('connectors.waitingBrowser')
                  : t('connectors.checking')
                : connector.auth === 'oauth'
                  ? t('connectors.signIn')
                  : t('common.save')}
            </span>
          </button>
        </div>
      </div>
    </form>
  )
}
