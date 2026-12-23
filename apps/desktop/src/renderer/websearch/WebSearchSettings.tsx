import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import {
  WEB_SEARCH_PROVIDERS,
  type FeatureMissing,
  type WebSearchProvider,
  type WebSearchProviderName,
  type WebSearchState,
} from '@chaeyn/classify-protocol'
import {
  WEB_SEARCH_NAMES,
  type GoogleKeyAccount,
  type WebSearchApi,
  type WebSearchResult,
  type WebSearchSetInput,
} from '../../shared/websearch'
import { ChoiceMenu } from '../assistant/ChatControls'
import { IconButton } from '../assistant/ui'
import { useT, type MessageKey } from '../i18n'
import { UpdateNeeded } from '../update/UpdateNeeded'
import { useServerFeature } from '../update/useServerFeature'
import { webSearchApi } from './client'
import { credentialLine, monthLine, todayLine, warningLine } from './present'
import './websearch.css'

type Loaded =
  | { state: 'loading' }
  | { state: 'ready'; providers: readonly WebSearchProvider[] }
  | { state: 'outdated'; missing: FeatureMissing }
  | { state: 'failed'; error: string }

type Save = (input: WebSearchSetInput) => Promise<boolean>

type FormProps = {
  saving: boolean
  refusal: string | null
  onSave: Save
  onCancel(): void
}

const ABOUT: Record<WebSearchProviderName, MessageKey> = {
  exa: 'websearch.about.exa',
  brave: 'websearch.about.brave',
  tavily: 'websearch.about.tavily',
  google: 'websearch.about.google',
  searxng: 'websearch.about.searxng',
}

const URL_PATTERN = /^https?:\/\/\S+$/

export function WebSearchSettings({ onOpenModels }: { onOpenModels(): void }) {
  const t = useT()
  const feature = useServerFeature('websearch.get')
  if (feature.kind === 'checking') return <p className="settings-lede">{t('common.loading')}</p>
  if (feature.kind === 'missing') return <Outdated missing={feature.missing} />
  const api = webSearchApi()
  return api ? <WebSearchPanel api={api} onOpenModels={onOpenModels} /> : null
}

function Outdated({ missing }: { missing: FeatureMissing }) {
  const t = useT()
  return (
    <section className="settings-group">
      <h4 className="settings-group-title">{t('websearch.providers')}</h4>
      <div className="settings-card websearch-outdated">
        <UpdateNeeded missing={missing} />
      </div>
    </section>
  )
}

function ErrorLine({ children }: { children: ReactNode }) {
  return (
    <p className="status-line" data-tone="error" role="alert">
      <span className="status-line-dot" aria-hidden="true" />
      <span>{children}</span>
    </p>
  )
}

function WebSearchPanel({ api, onOpenModels }: { api: WebSearchApi; onOpenModels(): void }) {
  const t = useT()
  const [loaded, setLoaded] = useState<Loaded>({ state: 'loading' })
  const [accounts, setAccounts] = useState<readonly GoogleKeyAccount[]>([])
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [adding, setAdding] = useState<WebSearchProviderName | null>(null)
  const [refusal, setRefusal] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    void Promise.all([api.get(), api.googleAccounts()]).then(([state, keys]) => {
      if (!live) return
      if (state.ok) setLoaded({ state: 'ready', providers: state.value.providers })
      else if (state.code === 'outdated') setLoaded({ state: 'outdated', missing: state.missing })
      else setLoaded({ state: 'failed', error: state.error })
      if (keys.ok) setAccounts(keys.value)
    })
    return () => {
      live = false
    }
  }, [api])

  const apply = (result: WebSearchResult<WebSearchState>): boolean => {
    if (result.ok) {
      setLoaded({ state: 'ready', providers: result.value.providers })
      return true
    }
    if (result.code === 'outdated') setLoaded({ state: 'outdated', missing: result.missing })
    else setNotice(t('websearch.failed', { error: result.error }))
    return false
  }

  const change = async (work: () => Promise<WebSearchResult<WebSearchState>>) => {
    setBusy(true)
    setNotice(null)
    apply(await work())
    setBusy(false)
  }

  const save: Save = async (input) => {
    setBusy(true)
    setNotice(null)
    setRefusal(null)
    const result = await api.set(input)
    setBusy(false)
    if (!result.ok && result.code === 'refused') {
      setRefusal(result.error)
      return false
    }
    const saved = apply(result)
    if (saved) setAdding(null)
    return saved
  }

  if (loaded.state === 'loading') return <p className="settings-lede">{t('common.loading')}</p>
  if (loaded.state === 'outdated') return <Outdated missing={loaded.missing} />
  if (loaded.state === 'failed') {
    return (
      <section className="settings-group">
        <h4 className="settings-group-title">{t('websearch.providers')}</h4>
        <ErrorLine>{t('websearch.loadFailed', { error: loaded.error })}</ErrorLine>
      </section>
    )
  }

  const { providers } = loaded
  const names = providers.map((item) => item.provider)
  const addable = WEB_SEARCH_PROVIDERS.filter((name) => !names.includes(name))
  const move = (index: number, step: -1 | 1) => {
    const next = [...names]
    const [moved] = next.splice(index, 1)
    if (!moved) return
    next.splice(index + step, 0, moved)
    void change(() => api.order(next))
  }
  const form: FormProps = {
    saving: busy,
    refusal,
    onSave: save,
    onCancel: () => {
      setAdding(null)
      setRefusal(null)
    },
  }

  return (
    <>
      <section className="settings-group">
        <h4 className="settings-group-title">{t('websearch.providers')}</h4>
        <p className="settings-lede">{t('websearch.intro')}</p>
        {providers.length === 0 ? (
          <div className="settings-card">
            <p className="settings-empty">{t('websearch.empty')}</p>
          </div>
        ) : (
          <ol className="settings-card websearch-list" aria-label={t('websearch.list')}>
            {providers.map((provider, index) => {
              const name = WEB_SEARCH_NAMES[provider.provider]
              const warning = warningLine(provider, t)
              const details = [
                credentialLine(provider, accounts, t),
                monthLine(provider, t),
                todayLine(provider, t),
              ].filter((line): line is string => line !== null)
              return (
                <li
                  key={provider.provider}
                  className="settings-row websearch-provider"
                  data-provider={provider.provider}
                  data-warn={warning ? 'true' : undefined}
                >
                  <div className="settings-row-text">
                    <span className="settings-row-label">
                      <span className="websearch-position" aria-hidden="true">
                        {index + 1}
                      </span>
                      {name}
                    </span>
                    {details.map((line) => (
                      <span key={line} className="settings-row-description websearch-detail">
                        {line}
                      </span>
                    ))}
                    {warning && (
                      <span className="status-line websearch-warning">
                        <span className="status-line-dot" aria-hidden="true" />
                        <span>{warning}</span>
                      </span>
                    )}
                    {!provider.ready && (
                      <span className="status-line websearch-warning" data-tone="error">
                        <span className="status-line-dot" aria-hidden="true" />
                        <span>{t('websearch.accountGone')}</span>
                      </span>
                    )}
                  </div>
                  <div className="websearch-actions">
                    <IconButton
                      icon="chevronUp"
                      iconSize={14}
                      size="sm"
                      label={t('websearch.moveUp', { name })}
                      disabled={busy || index === 0}
                      onClick={() => move(index, -1)}
                    />
                    <IconButton
                      icon="chevronDown"
                      iconSize={14}
                      size="sm"
                      label={t('websearch.moveDown', { name })}
                      disabled={busy || index === providers.length - 1}
                      onClick={() => move(index, 1)}
                    />
                    <IconButton
                      icon="close"
                      iconSize={14}
                      size="sm"
                      label={t('websearch.remove', { name })}
                      disabled={busy}
                      onClick={() => void change(() => api.remove(provider.provider))}
                    />
                  </div>
                </li>
              )
            })}
          </ol>
        )}
        {providers.length > 0 && (
          <p className="settings-lede websearch-order">{t('websearch.order')}</p>
        )}
        {notice && <ErrorLine>{notice}</ErrorLine>}
      </section>
      {addable.length > 0 && (
        <section className="settings-group">
          <h4 className="settings-group-title">{t('websearch.add')}</h4>
          <div className="settings-card websearch-add">
            {addable.map((name) => {
              const needsKey = name === 'google' && accounts.length === 0
              const open = adding === name
              return (
                <div key={name} className="websearch-add-item" data-open={open || undefined}>
                  <div className="settings-row">
                    <div className="settings-row-text">
                      <span className="settings-row-label">{WEB_SEARCH_NAMES[name]}</span>
                      <span className="settings-row-description">
                        {t(needsKey ? 'websearch.google.none' : ABOUT[name])}
                      </span>
                    </div>
                    {!open && (
                      <div className="settings-row-actions">
                        {needsKey ? (
                          <button type="button" className="text-button" onClick={onOpenModels}>
                            {t('websearch.google.openModels')}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="text-button"
                            aria-label={t('websearch.addName', { name: WEB_SEARCH_NAMES[name] })}
                            disabled={busy}
                            onClick={() => {
                              setRefusal(null)
                              setAdding(name)
                            }}
                          >
                            {t('websearch.addButton')}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                  {open && name === 'google' && <GoogleForm accounts={accounts} {...form} />}
                  {open && name === 'searxng' && <SearxngForm {...form} />}
                  {open && name !== 'google' && name !== 'searxng' && (
                    <WebSearchKeyForm provider={name} {...form} />
                  )}
                </div>
              )
            })}
          </div>
        </section>
      )}
    </>
  )
}

function FormActions({
  saving,
  ready,
  onCancel,
}: {
  saving: boolean
  ready: boolean
  onCancel(): void
}) {
  const t = useT()
  return (
    <div className="inline-controls websearch-form-actions">
      <button type="button" className="text-button" disabled={saving} onClick={onCancel}>
        {t('common.cancel')}
      </button>
      <button
        type="submit"
        className="text-button"
        data-variant="primary"
        disabled={saving || !ready}
      >
        {saving ? t('websearch.checking') : t('common.save')}
      </button>
    </div>
  )
}

export function FieldError({ id, text }: { id: string; text: string | null }) {
  return text ? (
    <p id={id} className="websearch-field-error" role="alert">
      {text}
    </p>
  ) : null
}

export function SecretInput({
  id,
  label,
  invalid,
  describedBy,
  inputRef,
  onFilled,
}: {
  id: string
  label: string
  invalid: boolean
  describedBy?: string
  inputRef: RefObject<HTMLInputElement | null>
  onFilled?(filled: boolean): void
}) {
  const t = useT()
  const [visible, setVisible] = useState(false)
  return (
    <div className="websearch-secret">
      <input
        id={id}
        ref={inputRef}
        className="text-input websearch-input websearch-secret-input"
        type={visible ? 'text' : 'password'}
        aria-label={label}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? describedBy : undefined}
        placeholder={t('websearch.keyPlaceholder')}
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        onInput={(event) => onFilled?.(event.currentTarget.value.trim() !== '')}
      />
      <IconButton
        icon={visible ? 'eyeOff' : 'eye'}
        iconSize={14}
        size="sm"
        label={t('websearch.show')}
        aria-pressed={visible}
        onClick={() => setVisible((current) => !current)}
      />
    </div>
  )
}

export function WebSearchKeyForm({
  provider,
  saving,
  refusal,
  onSave,
  onCancel,
}: FormProps & { provider: 'exa' | 'brave' | 'tavily' }) {
  const t = useT()
  const id = useId()
  const field = useRef<HTMLInputElement>(null)
  const [filled, setFilled] = useState(false)
  useEffect(() => field.current?.focus(), [])
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const apiKey = field.current?.value.trim() ?? ''
    if (!apiKey) return
    if ((await onSave({ provider, apiKey })) && field.current) field.current.value = ''
  }
  return (
    <form className="websearch-form" onSubmit={(event) => void submit(event)}>
      <label className="websearch-field-label" htmlFor={`${id}-key`}>
        {t('websearch.keyLabel', { name: WEB_SEARCH_NAMES[provider] })}
      </label>
      <SecretInput
        id={`${id}-key`}
        label={t('websearch.keyLabel', { name: WEB_SEARCH_NAMES[provider] })}
        invalid={refusal !== null}
        describedBy={`${id}-error`}
        inputRef={field}
        onFilled={setFilled}
      />
      <FieldError id={`${id}-error`} text={refusal} />
      <FormActions saving={saving} ready={filled} onCancel={onCancel} />
    </form>
  )
}

function GoogleForm({
  accounts,
  saving,
  refusal,
  onSave,
  onCancel,
}: FormProps & { accounts: readonly GoogleKeyAccount[] }) {
  const t = useT()
  const id = useId()
  const [account, setAccount] = useState(accounts[0]?.id ?? '')
  const label = accounts.find((item) => item.id === account)?.label ?? t('websearch.pickAccount')
  return (
    <form
      className="websearch-form"
      onSubmit={(event) => {
        event.preventDefault()
        if (account) void onSave({ provider: 'google', account })
      }}
    >
      <span className="websearch-field-label">{t('websearch.googleAccount')}</span>
      <div className="websearch-picker" aria-describedby={refusal ? `${id}-error` : undefined}>
        <ChoiceMenu
          name={t('websearch.googleAccount')}
          icon="providerApiKey"
          text={label}
          availability={saving ? { ok: false, reason: t('websearch.checking') } : { ok: true }}
          items={accounts.map((item) => ({ id: item.id, label: item.label }))}
          value={account}
          align="start"
          side="bottom"
          onSelect={setAccount}
        />
      </div>
      <FieldError id={`${id}-error`} text={refusal} />
      <FormActions saving={saving} ready={account !== ''} onCancel={onCancel} />
    </form>
  )
}

function SearxngForm({ saving, refusal, onSave, onCancel }: FormProps) {
  const t = useT()
  const id = useId()
  const token = useRef<HTMLInputElement>(null)
  const address = useRef<HTMLInputElement>(null)
  const [baseUrl, setBaseUrl] = useState('')
  const [shape, setShape] = useState<string | null>(null)
  const error = shape ?? refusal
  useEffect(() => address.current?.focus(), [])
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const address = baseUrl.trim()
    if (!URL_PATTERN.test(address)) {
      setShape(t('websearch.urlInvalid'))
      return
    }
    setShape(null)
    const secret = token.current?.value.trim() ?? ''
    const saved = await onSave({
      provider: 'searxng',
      baseUrl: address,
      ...(secret ? { token: secret } : {}),
    })
    if (saved && token.current) token.current.value = ''
  }
  return (
    <form className="websearch-form" noValidate onSubmit={(event) => void submit(event)}>
      <label className="websearch-field-label" htmlFor={`${id}-url`}>
        {t('websearch.baseUrl')}
      </label>
      <input
        id={`${id}-url`}
        ref={address}
        className="text-input websearch-input"
        type="url"
        inputMode="url"
        placeholder="https://search.example.com"
        autoComplete="off"
        spellCheck={false}
        value={baseUrl}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(event) => setBaseUrl(event.target.value)}
      />
      <FieldError id={`${id}-error`} text={error} />
      <label className="websearch-field-label" htmlFor={`${id}-token`}>
        {t('websearch.token')}
      </label>
      <SecretInput
        id={`${id}-token`}
        label={t('websearch.token')}
        invalid={false}
        inputRef={token}
      />
      <p className="websearch-note">{t('websearch.jsonNote')}</p>
      <FormActions saving={saving} ready={baseUrl.trim() !== ''} onCancel={onCancel} />
    </form>
  )
}
