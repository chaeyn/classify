import { useEffect, useRef, useState } from 'react'
import {
  AGENT_ENGINE_SPECS,
  formatElapsed,
  formatUsagePercent,
  isAgentStorageEngine,
  isSubscriptionEngine,
  needsBackupAccount,
  providerSubtitleOf,
  onDeviceStepText,
  signInRowView,
  subscriptionEngineSpec,
  actionErrorText,
  engineCliName,
  type EngineCliState,
  type HttpProvider,
  type SubscriptionAccountGroup,
  type SubscriptionActionInput,
  type SubscriptionActionResult,
  type SubscriptionDeviceState,
  type SubscriptionEngine,
  type SubscriptionRingTone,
  type SignInRowView,
  type SubscriptionsApi,
} from '../../shared/subscriptions'
import { writeClipboardText } from '../clipboard'
import { t, useT, type MessageKey } from '../i18n'
import { ChoiceMenu } from './ChatControls'
import { useAssistant } from './context'
import { formatUsageWindow } from './format'
import { ProviderRingAvatar } from './ProviderRingAvatar'
import { formatStamp } from './timeline'
import { Group, Row } from './ui'
import { useSubscriptions } from './useSubscriptions'

type AddKind = 'api-key' | 'chatgpt' | SubscriptionEngine

type Feedback = { tone: 'ok' | 'error'; text: string }

function addKindLabel(kind: AddKind): string {
  if (kind === 'api-key') return t('models.kind.apiKey')
  if (kind === 'chatgpt') return t('models.kind.chatgptSubscription')
  return subscriptionEngineSpec(kind).addLabel
}

const ADD_KINDS: readonly AddKind[] = [
  'api-key',
  'claude',
  'chatgpt',
  ...AGENT_ENGINE_SPECS.map((spec) => spec.id),
]

function addKindItems(): { id: AddKind; label: string }[] {
  return ADD_KINDS.map((id) => ({ id, label: addKindLabel(id) }))
}

function isAddKind(value: string): value is AddKind {
  return value === 'api-key' || value === 'chatgpt' || isSubscriptionEngine(value)
}

function isSigningIn(
  signingIn: readonly SubscriptionActionInput[],
  serverId: string,
  accountId: string | null,
): boolean {
  return signingIn.some((entry) => entry.serverId === serverId && entry.accountId === accountId)
}

function FeedbackLine({ feedback }: { feedback: Feedback }) {
  useT()
  return (
    <div className="subscription-feedback">
      <p className="status-line" data-tone={feedback.tone} role="status">
        <span className="status-line-dot" aria-hidden="true" />
        {feedback.text}
      </p>
    </div>
  )
}

const HTTP_PROVIDER_OPTIONS: readonly { id: HttpProvider; label: string }[] = [
  { id: 'anthropic', label: 'Anthropic' },
  { id: 'openai', label: 'OpenAI' },
  { id: 'google', label: 'Google' },
  { id: 'xai', label: 'xAI' },
  { id: 'openrouter', label: 'OpenRouter' },
  { id: 'openai-compatible', label: 'OpenAI-compatible' },
]

function httpProviderLabel(item: { id: HttpProvider; label: string }): string {
  return item.id === 'openai-compatible' ? t('models.provider.openaiCompatible') : item.label
}

function statusLineTone(tone: SubscriptionRingTone): 'ok' | 'pending' | 'muted' {
  if (tone === 'ok') return 'ok'
  if (tone === 'warn') return 'pending'
  return 'muted'
}

function slugAccountId(prefix: string, label: string): string {
  const cleaned = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._:-]+/g, '-')
    .replace(/^[^a-z0-9]+|[-]+$/g, '')
    .slice(0, 48)
  return cleaned ? `${prefix}-${cleaned}` : `${prefix}-${Date.now().toString(36)}`
}

const ACTION_LABEL: Record<Exclude<SubscriptionDeviceState['action'], null>, MessageKey> = {
  'sign-in': 'models.signIn',
  'sign-out': 'models.signOut',
  remove: 'common.remove',
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (window.classify?.clipboard) {
      await writeClipboardText(text)
      return true
    }
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    return false
  }
  return false
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])
  return now
}

function planText(device: SubscriptionDeviceState, view: SignInRowView | null, now: number) {
  if (view) {
    const startedAt =
      device.signIn?.phase?.phase === 'on-device' || device.signIn?.phase?.phase === 'not-installed'
        ? null
        : (device.signIn?.startedAt ?? null)
    return startedAt === null ? view.text : `${view.text} ${formatElapsed(now - startedAt)}`
  }
  if (device.planShared === true) return t('models.subs.planShared')
  return null
}

function retryText(device: SubscriptionDeviceState, now: number): string | null {
  if (device.signingIn || device.skipUntil === null) return null
  const at = Date.parse(device.skipUntil)
  return Number.isFinite(at) && at > now
    ? t('models.subs.triesAgain', { time: formatStamp(at, now) })
    : null
}

function SignInPanel({
  device,
  view,
  onSubmitCode,
  onCheck,
  onInstall,
  onUseApiKey,
}: {
  device: SubscriptionDeviceState
  view: SignInRowView
  onSubmitCode(code: string): Promise<SubscriptionActionResult>
  onCheck(): Promise<SubscriptionActionResult>
  onInstall(): Promise<SubscriptionActionResult>
  onUseApiKey?(): void
}) {
  const t = useT()
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState<'url' | 'code' | null>(null)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(
    () => () => {
      if (copyTimer.current !== null) clearTimeout(copyTimer.current)
    },
    [],
  )

  if (!view.panel || (view.panel !== 'on-device' && view.panel !== 'not-installed' && !view.url)) {
    return null
  }
  const verificationUrl = view.url
  const spec = device.engine ? subscriptionEngineSpec(device.engine) : null
  const engineLabel = spec?.label ?? 'Claude'
  const reportsStatus = spec?.reportsStatus ?? true
  const phase = device.signIn?.phase ?? null
  const notInstalledDetails = phase?.phase === 'not-installed' ? phase.details : ''

  const copyField = async (kind: 'url' | 'code', value: string) => {
    const ok = await copyText(value)
    if (!ok) {
      setFeedback({ tone: 'error', text: t('models.subs.copyFailed') })
      return
    }
    if (copyTimer.current !== null) clearTimeout(copyTimer.current)
    setCopied(kind)
    copyTimer.current = setTimeout(() => setCopied(null), 1500)
  }

  const run = async (action: () => Promise<SubscriptionActionResult>) => {
    setBusy(true)
    setFeedback(null)
    try {
      const result = await action()
      setFeedback(
        result.ok
          ? { tone: 'ok', text: result.message ?? t('models.subs.done') }
          : { tone: 'error', text: result.error },
      )
      return result.ok
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="subscription-signin-panel" data-panel={view.panel}>
      {view.panel === 'device-code' && verificationUrl ? (
        <>
          <span className="subscription-device-hint">
            {view.code ? t('models.subs.deviceCodeHint') : t('models.subs.deviceLinkHint')}
          </span>
          <div className="subscription-device-field">
            <span className="subscription-device-field-label">
              {t('models.subs.verificationUrl')}
            </span>
            <div className="subscription-device-field-value">
              <code
                className="subscription-device-url"
                aria-label={t('models.subs.verificationUrlFor', { device: device.deviceName })}
              >
                {verificationUrl}
              </code>
              <button
                type="button"
                className="text-button"
                aria-label={t('models.subs.copyVerificationUrlFor', { device: device.deviceName })}
                onClick={() => void copyField('url', verificationUrl)}
              >
                {copied === 'url' ? t('common.copied') : t('common.copy')}
              </button>
            </div>
          </div>
          {view.code && (
            <div className="subscription-device-field">
              <span className="subscription-device-field-label">{t('models.subs.code')}</span>
              <div className="subscription-device-field-value">
                <code
                  className="subscription-user-code"
                  aria-label={t('models.subs.codeFor', { device: device.deviceName })}
                >
                  {view.code}
                </code>
                <button
                  type="button"
                  className="text-button"
                  aria-label={t('models.subs.copyCodeFor', { device: device.deviceName })}
                  onClick={() => void copyField('code', view.code ?? '')}
                >
                  {copied === 'code' ? t('common.copied') : t('common.copy')}
                </button>
              </div>
            </div>
          )}
        </>
      ) : view.panel === 'not-installed' ? (
        <>
          <span className="subscription-device-hint">
            {t('models.signIn.notInstalledOn', {
              engine: engineCliName(device.engine ?? 'claude'),
              device: device.deviceName,
            })}
          </span>
          {view.code && (
            <div className="subscription-device-field">
              <span className="subscription-device-field-label">{t('models.subs.command')}</span>
              <div className="subscription-device-field-value">
                <code
                  className="subscription-device-url"
                  aria-label={t('models.subs.commandFor', { device: device.deviceName })}
                >
                  {view.code}
                </code>
              </div>
            </div>
          )}
          {view.message && (
            <p className="status-line" data-tone="error" role="status">
              {view.message}
              {view.url && (
                <>
                  {' '}
                  <a className="link-button" href={view.url} target="_blank" rel="noreferrer">
                    {t('models.signIn.installPage')}
                  </a>
                </>
              )}
            </p>
          )}
          {notInstalledDetails && (
            <details className="subscription-device-details">
              <summary>{t('models.signIn.details')}</summary>
              <code className="subscription-device-url">{notInstalledDetails}</code>
            </details>
          )}
        </>
      ) : view.panel === 'on-device' ? (
        <>
          <span className="subscription-device-hint">
            {view.message ??
              (device.engine
                ? onDeviceStepText(device.engine, device.deviceName)
                : t('models.subs.signInOn', { engine: engineLabel, device: device.deviceName }))}
          </span>
          {view.code && (
            <div className="subscription-device-field">
              <span className="subscription-device-field-label">{t('models.subs.command')}</span>
              <div className="subscription-device-field-value">
                <code
                  className="subscription-device-url"
                  aria-label={t('models.subs.commandFor', { device: device.deviceName })}
                >
                  {view.code}
                </code>
                <button
                  type="button"
                  className="text-button"
                  aria-label={t('models.subs.copyCommandFor', { device: device.deviceName })}
                  onClick={() => void copyField('code', view.code ?? '')}
                >
                  {copied === 'code' ? t('common.copied') : t('common.copy')}
                </button>
              </div>
            </div>
          )}
        </>
      ) : (
        <span className="subscription-device-hint">
          {spec?.codePaste?.hint ?? t('models.subs.pasteCodeHint', { engine: engineLabel })}
        </span>
      )}
      {view.panel === 'code' && (
        <form
          className="subscription-code-form"
          onSubmit={(event) => {
            event.preventDefault()
            const value = code.trim()
            if (!value) return
            void run(() => onSubmitCode(value)).then((ok) => ok && setCode(''))
          }}
        >
          <input
            className="text-input"
            aria-label={t('models.signInCodeFor', { device: device.deviceName })}
            placeholder={spec?.codePaste?.placeholder ?? t('models.engine.pasteCode')}
            autoComplete="off"
            spellCheck={false}
            value={code}
            disabled={busy}
            onChange={(event) => setCode(event.target.value)}
          />
          <button type="submit" className="text-button" disabled={busy || code.trim() === ''}>
            {t('models.subs.submitCode')}
          </button>
        </form>
      )}
      <div className="inline-controls">
        {verificationUrl && (
          <a className="link-button" href={verificationUrl} target="_blank" rel="noreferrer">
            {view.panel === 'device-code'
              ? t('models.subs.openBrowser')
              : t('models.subs.openSignInPage')}
          </a>
        )}
        {view.panel === 'code' && verificationUrl && (
          <button
            type="button"
            className="text-button"
            aria-label={t('models.subs.copySignInUrlFor', { device: device.deviceName })}
            onClick={() => void copyField('url', verificationUrl)}
          >
            {copied === 'url' ? t('common.copied') : t('common.copy')}
          </button>
        )}
        {view.panel === 'not-installed' && view.code && (
          <>
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={() => void run(onInstall)}
            >
              {t('models.signIn.install')}
            </button>
            <button
              type="button"
              className="text-button"
              aria-label={t('models.subs.copyCommandFor', { device: device.deviceName })}
              onClick={() => void copyField('code', view.code ?? '')}
            >
              {copied === 'code' ? t('common.copied') : t('models.signIn.copyCommand')}
            </button>
          </>
        )}
        {view.panel === 'on-device' && device.canUseApiKey && onUseApiKey && (
          <button type="button" className="text-button" disabled={busy} onClick={onUseApiKey}>
            {t('models.subs.useApiKey')}
          </button>
        )}
        {reportsStatus && view.panel !== 'not-installed' && (
          <button
            type="button"
            className="text-button"
            disabled={busy}
            onClick={() => void run(onCheck)}
          >
            {t('models.subs.checkAgain')}
          </button>
        )}
      </div>
      {feedback && <FeedbackLine feedback={feedback} />}
    </div>
  )
}

function ApiKeyPanel({
  device,
  onSubmitKey,
  onClose,
}: {
  device: SubscriptionDeviceState
  onSubmitKey(apiKey: string): Promise<SubscriptionActionResult>
  onClose(): void
}) {
  const t = useT()
  const [apiKey, setApiKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const spec = device.engine ? subscriptionEngineSpec(device.engine) : null
  const hint =
    spec?.apiKey?.hint.replace('{device}', device.deviceName) ??
    t('models.subs.keyHint', { device: device.deviceName })
  const placeholder = spec?.apiKey?.placeholder ?? t('models.engine.pasteApiKey')

  const submit = async (value: string) => {
    setBusy(true)
    setFeedback(null)
    try {
      const result = await onSubmitKey(value)
      if (result.ok) {
        onClose()
        return
      }
      setFeedback({ tone: 'error', text: result.error })
    } catch (caught) {
      setFeedback({
        tone: 'error',
        text: caught instanceof Error ? caught.message : String(caught),
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="subscription-signin-panel" data-panel="api-key">
      <span className="subscription-device-hint">{hint}</span>
      <form
        className="subscription-code-form"
        onSubmit={(event) => {
          event.preventDefault()
          const value = apiKey.trim()
          setApiKey('')
          if (!value) return
          void submit(value)
        }}
      >
        <input
          ref={inputRef}
          className="text-input"
          type="password"
          aria-label={t('models.subs.apiKeyFor', { device: device.deviceName })}
          placeholder={placeholder}
          autoComplete="off"
          spellCheck={false}
          value={apiKey}
          disabled={busy}
          onChange={(event) => setApiKey(event.target.value)}
        />
        <button type="submit" className="text-button" disabled={busy || apiKey.trim() === ''}>
          {busy ? t('models.status.signingIn') : t('models.subs.submitKey')}
        </button>
        <button type="button" className="text-button" disabled={busy} onClick={onClose}>
          {t('common.cancel')}
        </button>
      </form>
      {feedback && (
        <div className="subscription-feedback">
          <p className="status-line" data-tone={feedback.tone} role="status">
            <span className="status-line-dot" aria-hidden="true" />
            {feedback.text}
            {feedback.tone === 'error' && (
              <button
                type="button"
                className="link-button"
                disabled={busy}
                onClick={() => {
                  setFeedback(null)
                  inputRef.current?.focus()
                }}
              >
                {t('common.retry')}
              </button>
            )}
          </p>
        </div>
      )}
    </div>
  )
}

function CliLine({ cli }: { cli: EngineCliState }) {
  const t = useT()
  const [copied, setCopied] = useState(false)
  const status = !cli.installed
    ? t('models.cli.notInstalled')
    : cli.signedIn === true
      ? t('models.cli.signedIn')
      : cli.signedIn === false
        ? t('models.cli.signedOut')
        : t('models.cli.installed')
  return (
    <span className="subscription-device-cli" data-installed={cli.installed}>
      <span>{t('models.cli.label')}</span>
      <span>{status}</span>
      {cli.version && <span>{cli.version}</span>}
      {cli.installCommand && (
        <>
          <code className="subscription-device-command">{cli.installCommand}</code>
          <button
            type="button"
            className="link-button"
            onClick={() => {
              void navigator.clipboard?.writeText(cli.installCommand ?? '').then(
                () => setCopied(true),
                () => undefined,
              )
            }}
          >
            {copied ? t('models.cli.copied') : t('models.cli.copy')}
          </button>
        </>
      )}
    </span>
  )
}

function DeviceRow({
  device,
  busy,
  onSignIn,
  onSignOut,
  onTest,
  onCancel,
  onSubmitCode,
  onSubmitKey,
  onCheck,
  onInstall,
}: {
  device: SubscriptionDeviceState
  busy: boolean
  onSignIn(): void
  onSignOut(): void
  onTest(): void
  onCancel(): void
  onSubmitCode(code: string): Promise<SubscriptionActionResult>
  onSubmitKey(apiKey: string): Promise<SubscriptionActionResult>
  onCheck(): Promise<SubscriptionActionResult>
  onInstall(): Promise<SubscriptionActionResult>
}) {
  const t = useT()
  const [keyOpen, setKeyOpen] = useState(false)
  const view = device.signingIn ? signInRowView(device.signIn?.phase ?? null) : null
  const now = useNow(
    device.signIn?.startedAt != null &&
      device.signIn?.phase?.phase !== 'on-device' &&
      device.signIn?.phase?.phase !== 'not-installed',
  )
  const showError =
    !device.signingIn &&
    device.error !== null &&
    device.error.trim() !== '' &&
    device.error.trim().toLowerCase() !== device.statusLabel.toLowerCase()
  const plan = planText(device, view, now)
  const retry = retryText(device, now)
  const usageWindows = device.signingIn
    ? []
    : device.usageWindows.filter((window) => window.resetsAt === null || window.resetsAt > now)
  const showUsage = device.usageUrl !== null && device.planShared === true && !device.signingIn
  const showKeyPanel = keyOpen && !device.signingIn && device.canUseApiKey

  return (
    <div className="subscription-device-row" data-signing-in={device.signingIn || undefined}>
      <div className="subscription-device-info">
        <span className="subscription-device-name">{device.deviceName}</span>
        <span className="subscription-device-status" data-tone={device.tone}>
          <span className="subscription-device-dot" aria-hidden="true" />
          <span>{device.statusLabel}</span>
          {plan && <span className="subscription-device-error">{plan}</span>}
          {showError && <span className="subscription-device-error">{device.error}</span>}
          {retry && <span className="subscription-device-error">{retry}</span>}
        </span>
        {usageWindows.length > 0 && (
          <ul
            className="subscription-usage-list"
            aria-label={t('models.usage.onDevice', { device: device.deviceName })}
          >
            {usageWindows.map((window) => (
              <li key={window.id} className="subscription-usage-row">
                <span className="subscription-usage-label">{window.label}</span>
                <span>{formatUsageWindow(window.usedPercent, window.resetsAt, now)}</span>
              </li>
            ))}
          </ul>
        )}
        {device.planShared === false && !device.signingIn && (
          <span className="subscription-device-hint">{t('models.subs.planNotShared')}</span>
        )}
        {device.cli && <CliLine cli={device.cli} />}
      </div>
      <div className="inline-controls">
        {showUsage && device.usageUrl && (
          <a
            className="link-button"
            href={device.usageUrl}
            target="_blank"
            rel="noreferrer"
            aria-label={t('models.usage.chatgptOnDevice', { device: device.deviceName })}
          >
            {t('models.usage')}
          </a>
        )}
        {device.signingIn ? (
          <button type="button" className="text-button" onClick={onCancel}>
            {t('common.cancel')}
          </button>
        ) : (
          <>
            {device.canTest && (
              <button type="button" className="text-button" disabled={busy} onClick={onTest}>
                {t('models.subs.test')}
              </button>
            )}
            {device.canUseApiKey && !showKeyPanel && (
              <button
                type="button"
                className="text-button"
                disabled={busy}
                onClick={() => setKeyOpen(true)}
              >
                {t('models.subs.useApiKey')}
              </button>
            )}
            {device.action !== null && (
              <button
                type="button"
                className="text-button"
                disabled={busy}
                onClick={() => {
                  setKeyOpen(false)
                  if (device.action === 'sign-in') onSignIn()
                  else onSignOut()
                }}
              >
                {t(ACTION_LABEL[device.action])}
              </button>
            )}
          </>
        )}
      </div>
      {view?.panel && (
        <SignInPanel
          device={device}
          view={view}
          onSubmitCode={onSubmitCode}
          onCheck={onCheck}
          onInstall={onInstall}
          onUseApiKey={
            device.canUseApiKey
              ? () => {
                  onCancel()
                  setKeyOpen(true)
                }
              : undefined
          }
        />
      )}
      {showKeyPanel && (
        <ApiKeyPanel device={device} onSubmitKey={onSubmitKey} onClose={() => setKeyOpen(false)} />
      )}
      {!device.signingIn && device.notice && (
        <p
          className="status-line subscription-device-notice"
          data-tone={device.notice.tone}
          role="status"
        >
          <span className="status-line-dot" aria-hidden="true" />
          {device.notice.text}
          {device.notice.retry && (
            <button
              type="button"
              className="link-button"
              disabled={busy}
              onClick={device.notice.retry === 'sign-in' ? onSignIn : onTest}
            >
              {t('common.retry')}
            </button>
          )}
        </p>
      )}
    </div>
  )
}

function AccountCard({ group, api }: { group: SubscriptionAccountGroup; api: SubscriptionsApi }) {
  const t = useT()
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const usage = formatUsagePercent(group.usage)

  const runAction = async (key: string, action: () => Promise<SubscriptionActionResult>) => {
    setBusyKey(key)
    setFeedback(null)
    try {
      const result = await action()
      if (!result.ok) {
        const shownOnRow =
          result.onRow === true || (result.reason !== undefined && result.reason !== 'cancelled')
        if (!shownOnRow) setFeedback({ tone: 'error', text: actionErrorText(result) })
        return
      }
      if (result.message) setFeedback({ tone: 'ok', text: result.message })
    } catch (caught) {
      setFeedback({
        tone: 'error',
        text: caught instanceof Error ? caught.message : String(caught),
      })
    } finally {
      setBusyKey(null)
    }
  }

  return (
    <div
      className="settings-card subscription-account-card"
      data-tone={group.tone}
      data-provider={group.provider}
    >
      <div className="subscription-account-head">
        <div className="subscription-account-id">
          <ProviderRingAvatar
            provider={group.provider}
            tone={group.tone}
            usage={group.usage}
            size="md"
          />
          <div className="subscription-account-meta">
            <div className="settings-row-label">{group.label}</div>
            <div className="settings-row-description subscription-account-detail">
              <span>{providerSubtitleOf(group.provider, group.providerLabel)}</span>
              {group.devices.length > 1 && (
                <span>{t('models.subs.devices', { count: group.devices.length })}</span>
              )}
            </div>
          </div>
        </div>
        <p className="status-line" data-tone={statusLineTone(group.tone)}>
          <span className="status-line-dot" aria-hidden="true" />
          <span>{group.statusLabel}</span>
          {usage && <span>{usage}</span>}
        </p>
      </div>
      <div
        className="subscription-device-list"
        role="list"
        aria-label={t('models.subs.devicesOf', { name: group.label })}
      >
        {group.devices.map((device) => {
          const rowKey = `${device.serverId}:${device.engine ?? 'account'}:${device.accountId}`
          const agentEngine = isAgentStorageEngine(device.engine) ? device.engine : undefined
          const input: SubscriptionActionInput = {
            serverId: device.serverId,
            accountId: device.accountId,
            ...(agentEngine ? { engine: agentEngine } : {}),
          }
          return (
            <div key={rowKey} role="listitem">
              <DeviceRow
                device={device}
                busy={busyKey !== null}
                onSignIn={() => void runAction(rowKey, () => api.signIn(input))}
                onSignOut={() => void runAction(rowKey, () => api.signOut(input))}
                onTest={() => void runAction(rowKey, () => api.test(input))}
                onCancel={() => void api.cancel(input)}
                onSubmitCode={(code) => api.submitCode({ ...input, code })}
                onSubmitKey={(apiKey) => api.submitKey({ ...input, apiKey })}
                onCheck={() => api.check(input)}
                onInstall={() => api.signIn({ ...input, intent: 'install' })}
              />
            </div>
          )
        })}
      </div>
      {feedback && <FeedbackLine feedback={feedback} />}
    </div>
  )
}

function AddSubscriptionCard({
  api,
  servers,
  signingIn,
  initialKind,
  onDone,
}: {
  api: SubscriptionsApi
  servers: readonly { serverId: string; deviceName: string }[]
  signingIn: readonly SubscriptionActionInput[]
  initialKind: AddKind
  onDone(): void
}) {
  const t = useT()
  const [serverId, setServerId] = useState(servers[0]?.serverId ?? '')
  const [kind, setKind] = useState<AddKind>(initialKind)
  const [provider, setProvider] = useState<HttpProvider>('anthropic')
  const [label, setLabel] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [pendingId, setPendingId] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<Feedback | null>(null)

  const targetServer = servers.find((server) => server.serverId === serverId) ?? servers[0]
  const resolvedServerId = targetServer?.serverId ?? ''
  const waiting = isSigningIn(signingIn, resolvedServerId, pendingId)
  const providerOption = HTTP_PROVIDER_OPTIONS.find((item) => item.id === provider)
  const providerText = providerOption ? httpProviderLabel(providerOption) : provider

  const submit = async () => {
    if (!resolvedServerId) return
    setBusy(true)
    setFeedback(null)
    try {
      if (kind === 'chatgpt') {
        const id = slugAccountId('chatgpt', label || 'chatgpt')
        setPendingId(id)
        const result = await api.add({
          serverId: resolvedServerId,
          kind: 'chatgpt',
          id,
          label: label.trim() || 'ChatGPT',
        })
        setPendingId(null)
        if (!result.ok) {
          setFeedback({ tone: 'error', text: actionErrorText(result) })
          return
        }
        setLabel('')
        onDone()
        return
      }
      if (isSubscriptionEngine(kind)) {
        const spec = subscriptionEngineSpec(kind)
        const result = await api.add({
          serverId: resolvedServerId,
          kind: 'subscription',
          id: slugAccountId(spec.id, label || spec.id),
          label: label.trim() || spec.label,
          engine: spec.id,
        })
        if (!result.ok) {
          setFeedback({ tone: 'error', text: result.error })
          return
        }
        setLabel('')
        onDone()
        return
      }
      if (kind === 'api-key') {
        const keyToSend = apiKey
        setApiKey('')
        const result = await api.add({
          serverId: resolvedServerId,
          kind: 'api-key',
          id: slugAccountId(provider, label || provider),
          label: label.trim() || provider,
          provider,
          apiKey: keyToSend,
          baseUrl: baseUrl.trim() === '' ? null : baseUrl.trim(),
        })
        if (!result.ok) {
          setFeedback({ tone: 'error', text: result.error })
          return
        }
        setLabel('')
        setBaseUrl('')
        onDone()
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <Group title={t('models.subs.add')}>
      {servers.length > 1 && (
        <Row label={t('models.subs.device')} description={t('models.subs.deviceDescription')}>
          <ChoiceMenu
            name={t('models.subs.device')}
            text={targetServer?.deviceName ?? t('models.subs.selectDevice')}
            availability={{ ok: true }}
            items={servers.map((server) => ({ id: server.serverId, label: server.deviceName }))}
            value={resolvedServerId}
            align="end"
            side="bottom"
            onSelect={setServerId}
          />
        </Row>
      )}
      <Row label={t('models.subs.kind')} description={t('models.subs.kindDescription')}>
        <ChoiceMenu
          name={t('models.subs.kindName')}
          text={addKindLabel(kind)}
          availability={
            busy ? { ok: false, reason: t('models.subs.finishSignInFirst') } : { ok: true }
          }
          items={addKindItems()}
          value={kind}
          align="end"
          side="bottom"
          onSelect={(next) => {
            if (isAddKind(next)) setKind(next)
          }}
        />
      </Row>
      <Row
        label={t('models.subs.label')}
        description={
          kind === 'chatgpt' ? t('models.subs.labelChatgpt') : t('models.subs.labelOther')
        }
      >
        <input
          className="text-input"
          aria-label={t('models.subs.labelName')}
          autoComplete="off"
          spellCheck={false}
          disabled={busy}
          placeholder={
            isSubscriptionEngine(kind)
              ? subscriptionEngineSpec(kind).addPlaceholder
              : kind === 'chatgpt'
                ? 'ChatGPT Plus'
                : t('models.subs.anthropicBackup')
          }
          value={label}
          onChange={(event) => setLabel(event.target.value)}
        />
      </Row>
      {kind === 'chatgpt' && (
        <p className="settings-row-description subscription-add-note">
          {t('models.subs.chatgptNote', {
            device: targetServer?.deviceName ?? t('models.subs.yourServer'),
          })}
        </p>
      )}
      {isSubscriptionEngine(kind) && (
        <p className="settings-row-description subscription-add-note">
          {subscriptionEngineSpec(kind).addNote.replace(
            '{device}',
            targetServer?.deviceName ?? t('models.subs.yourServer'),
          )}
        </p>
      )}
      {kind === 'api-key' && (
        <>
          <Row label={t('models.subs.provider')} description={t('models.subs.providerDescription')}>
            <ChoiceMenu
              name={t('models.subs.providerName')}
              text={providerText}
              availability={{ ok: true }}
              items={HTTP_PROVIDER_OPTIONS.map((item) => ({
                id: item.id,
                label: httpProviderLabel(item),
              }))}
              value={provider}
              align="end"
              side="bottom"
              onSelect={(next) => {
                const matched = HTTP_PROVIDER_OPTIONS.find((item) => item.id === next)
                if (matched) setProvider(matched.id)
              }}
            />
          </Row>
          <Row label={t('models.kind.apiKey')} description={t('models.subs.apiKeyDescription')}>
            <input
              className="text-input"
              type="password"
              aria-label={t('models.subs.apiKeyName')}
              autoComplete="off"
              spellCheck={false}
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
            />
          </Row>
          {provider === 'openai-compatible' && (
            <Row label={t('models.baseUrl')} description={t('models.subs.baseUrlDescription')}>
              <input
                className="text-input"
                aria-label={t('models.subs.baseUrlName')}
                autoComplete="off"
                spellCheck={false}
                placeholder="https://api.example.com/v1"
                value={baseUrl}
                onChange={(event) => setBaseUrl(event.target.value)}
              />
            </Row>
          )}
        </>
      )}
      <div className="subscription-add-actions">
        {waiting && pendingId ? (
          <>
            <p className="status-line" data-tone="pending" role="status">
              <span className="status-line-dot" aria-hidden="true" />
              {t('models.signIn.waitingForBrowser')}
            </p>
            <button
              type="button"
              className="text-button"
              onClick={() => void api.cancel({ serverId: resolvedServerId, accountId: pendingId })}
            >
              {t('models.subs.cancelSignIn')}
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="text-button"
              data-variant="primary"
              disabled={busy || (kind === 'api-key' && apiKey.trim() === '')}
              onClick={() => void submit()}
            >
              {kind === 'chatgpt'
                ? t('models.subs.signInChatgpt')
                : busy
                  ? t('common.saving')
                  : t('common.save')}
            </button>
            <button type="button" className="text-button" disabled={busy} onClick={onDone}>
              {t('common.cancel')}
            </button>
          </>
        )}
      </div>
      {feedback && <FeedbackLine feedback={feedback} />}
    </Group>
  )
}

export function SubscriptionsSettings({ onOpenConnection }: { onOpenConnection?(): void }) {
  const t = useT()
  const { subscriptions: api } = useAssistant()
  const { snapshot, loading } = useSubscriptions()
  const [adding, setAdding] = useState<AddKind | null>(null)

  if (!api) return null

  const connectedServers = snapshot.servers.filter((server) => server.connected)

  return (
    <section className="settings-group" aria-labelledby="subscriptions-settings-title">
      <div className="subscriptions-settings-header">
        <h4 className="settings-group-title" id="subscriptions-settings-title">
          {t('models.subs.title')}
        </h4>
        {connectedServers.length > 0 && (
          <button
            type="button"
            className="text-button"
            onClick={() => setAdding((open) => (open ? null : 'api-key'))}
          >
            {adding ? t('common.close') : t('models.subs.add')}
          </button>
        )}
      </div>
      <p className="settings-lede">{t('models.subs.lede')}</p>
      {adding && connectedServers.length > 0 && (
        <AddSubscriptionCard
          key={adding}
          api={api}
          servers={connectedServers}
          signingIn={snapshot.signingIn}
          initialKind={adding}
          onDone={() => setAdding(null)}
        />
      )}
      {loading && snapshot.accounts.length === 0 ? (
        <div className="settings-card">
          <p className="settings-empty">{t('models.subs.loading')}</p>
        </div>
      ) : snapshot.accounts.length === 0 ? (
        <div className="settings-card subscription-empty-card">
          <p className="settings-empty">
            {connectedServers.length > 0
              ? t('models.subs.emptyConnected')
              : t('models.subs.emptyNoServer')}
          </p>
          <div className="subscription-empty-actions">
            {connectedServers.length > 0 ? (
              <button
                type="button"
                className="text-button"
                data-variant="primary"
                onClick={() => setAdding('api-key')}
              >
                {t('models.subs.add')}
              </button>
            ) : (
              onOpenConnection && (
                <button
                  type="button"
                  className="text-button"
                  data-variant="primary"
                  onClick={onOpenConnection}
                >
                  {t('models.openConnectionSettings')}
                </button>
              )
            )}
          </div>
        </div>
      ) : (
        <div className="subscription-account-list">
          {snapshot.accounts.map((group) => (
            <AccountCard key={group.key} group={group} api={api} />
          ))}
          {needsBackupAccount(snapshot.accounts) && (
            <div className="settings-card subscription-advice" role="note">
              <p className="settings-row-description">{t('models.subs.backupAdvice')}</p>
              {connectedServers.length > 0 && (
                <button type="button" className="text-button" onClick={() => setAdding('api-key')}>
                  {t('models.subs.addApiKey')}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  )
}
