import { useEffect, useId, useRef, useState, type FormEvent, type RefObject } from 'react'
import type { FeatureMissing, TypesafeState } from '@chaeyn/classify-protocol'
import type { TypesafeApi, TypesafeResult } from '../../shared/typesafe'
import { useT } from '../i18n'
import { UpdateNeeded } from '../update/UpdateNeeded'
import { useServerFeature } from '../update/useServerFeature'
import { FieldError, SecretInput } from '../websearch/WebSearchSettings'
import { noteTypesafe, typesafeApi } from './client'
import '../websearch/websearch.css'
import './typesafe.css'

type Loaded =
  | { state: 'loading' }
  | { state: 'ready'; key: TypesafeState }
  | { state: 'outdated'; missing: FeatureMissing }
  | { state: 'failed'; error: string }

type Busy = 'saving' | 'testing' | 'removing' | null

export function TypesafeSettings() {
  const t = useT()
  const feature = useServerFeature('typesafe.get')
  if (feature.kind === 'checking') return <p className="settings-lede">{t('common.loading')}</p>
  if (feature.kind === 'missing') return <Outdated missing={feature.missing} />
  const api = typesafeApi()
  return api ? <TypesafePanel api={api} /> : null
}

function Outdated({ missing }: { missing: FeatureMissing }) {
  const t = useT()
  return (
    <section className="settings-group">
      <h4 className="settings-group-title">{t('typesafe.key')}</h4>
      <div className="settings-card websearch-outdated">
        <UpdateNeeded missing={missing} />
      </div>
    </section>
  )
}

function ErrorLine({ text }: { text: string }) {
  return (
    <p className="status-line" data-tone="error" role="alert">
      <span className="status-line-dot" aria-hidden="true" />
      <span>{text}</span>
    </p>
  )
}

function TypesafePanel({ api }: { api: TypesafeApi }) {
  const t = useT()
  const id = useId()
  const field = useRef<HTMLInputElement>(null)
  const [loaded, setLoaded] = useState<Loaded>({ state: 'loading' })
  const [busy, setBusy] = useState<Busy>(null)
  const [filled, setFilled] = useState(false)
  const [refusal, setRefusal] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [works, setWorks] = useState(false)

  useEffect(() => {
    let live = true
    void api.get().then((result) => {
      if (!live) return
      if (result.ok) {
        noteTypesafe(result.value)
        setLoaded({ state: 'ready', key: result.value })
      } else if (result.code === 'outdated')
        setLoaded({ state: 'outdated', missing: result.missing })
      else setLoaded({ state: 'failed', error: result.error })
    })
    return () => {
      live = false
    }
  }, [api])

  const apply = (result: TypesafeResult): boolean => {
    if (result.ok) {
      noteTypesafe(result.value)
      setLoaded({ state: 'ready', key: result.value })
      return true
    }
    if (result.code === 'outdated') setLoaded({ state: 'outdated', missing: result.missing })
    else setNotice(t('typesafe.failed', { error: result.error }))
    return false
  }

  const run = async (kind: Exclude<Busy, null>, work: () => Promise<TypesafeResult>) => {
    setBusy(kind)
    setNotice(null)
    setWorks(false)
    const result = await work()
    setBusy(null)
    return result
  }

  const save = async (event: FormEvent) => {
    event.preventDefault()
    const apiKey = field.current?.value.trim() ?? ''
    if (!apiKey || busy) return
    setRefusal(null)
    const result = await run('saving', () => api.set(apiKey))
    if (!result.ok && result.code === 'refused') {
      setRefusal(result.error)
      return
    }
    if (apply(result) && field.current) {
      field.current.value = ''
      setFilled(false)
    }
  }

  const test = async () => {
    const result = await run('testing', () => api.test())
    if (apply(result) && result.ok) setWorks(result.value.status === 'set')
  }

  const remove = async () => {
    apply(await run('removing', () => api.remove()))
  }

  if (loaded.state === 'loading') return <p className="settings-lede">{t('common.loading')}</p>
  if (loaded.state === 'outdated') return <Outdated missing={loaded.missing} />

  const key = loaded.state === 'ready' ? loaded.key : null
  const masked = key?.last4 ? ` · ••••${key.last4}` : ''
  const status =
    key === null || key.status === 'none'
      ? { tone: 'muted', text: t('typesafe.none') }
      : key.status === 'invalid'
        ? { tone: 'error', text: `${t('typesafe.invalid')}${masked}` }
        : {
            tone: 'ok',
            text: `${t('typesafe.set')}${masked}${works ? ` · ${t('typesafe.works')}` : ''}`,
          }
  const hasKey = key !== null && key.status !== 'none'

  return (
    <section className="settings-group">
      <h4 className="settings-group-title">{t('typesafe.key')}</h4>
      <p className="settings-lede">{t('typesafe.intro')}</p>
      <div className="settings-card typesafe-card">
        {loaded.state === 'failed' ? (
          <div className="typesafe-status">
            <ErrorLine text={t('typesafe.loadFailed', { error: loaded.error })} />
          </div>
        ) : (
          <div className="settings-row typesafe-status" data-status={key?.status}>
            <div className="settings-row-text">
              <span className="status-line typesafe-status-line" data-tone={status.tone}>
                <span className="status-line-dot" aria-hidden="true" />
                <span>{status.text}</span>
              </span>
              {key?.status === 'invalid' && (
                <span className="settings-row-description">{t('typesafe.invalidHint')}</span>
              )}
            </div>
            {hasKey && (
              <div className="settings-row-actions">
                <button
                  type="button"
                  className="text-button"
                  disabled={busy !== null}
                  onClick={() => void test()}
                >
                  {busy === 'testing' ? t('typesafe.testing') : t('typesafe.test')}
                </button>
                <button
                  type="button"
                  className="text-button"
                  disabled={busy !== null}
                  onClick={() => void remove()}
                >
                  {t('typesafe.remove')}
                </button>
              </div>
            )}
          </div>
        )}
        <TypesafeKeyForm
          id={id}
          hasKey={hasKey}
          saving={busy !== null}
          checking={busy === 'saving'}
          filled={filled}
          refusal={refusal}
          inputRef={field}
          onFilled={setFilled}
          onSubmit={(event) => void save(event)}
        />
      </div>
      {notice && <ErrorLine text={notice} />}
    </section>
  )
}

export function TypesafeKeyForm({
  id,
  hasKey,
  saving,
  checking,
  filled,
  refusal,
  inputRef,
  onFilled,
  onSubmit,
  onCancel,
}: {
  id: string
  hasKey: boolean
  saving: boolean
  checking: boolean
  filled: boolean
  refusal: string | null
  inputRef: RefObject<HTMLInputElement | null>
  onFilled(filled: boolean): void
  onSubmit(event: FormEvent): void
  onCancel?(): void
}) {
  const t = useT()
  return (
    <form className="websearch-form typesafe-form" onSubmit={onSubmit}>
      <label className="websearch-field-label" htmlFor={`${id}-key`}>
        {hasKey ? t('typesafe.replaceLabel') : t('typesafe.keyLabel')}
      </label>
      <SecretInput
        id={`${id}-key`}
        label={hasKey ? t('typesafe.replaceLabel') : t('typesafe.keyLabel')}
        invalid={refusal !== null}
        describedBy={`${id}-error`}
        inputRef={inputRef}
        onFilled={onFilled}
      />
      <FieldError id={`${id}-error`} text={refusal} />
      <div className="inline-controls websearch-form-actions">
        {onCancel ? (
          <button type="button" className="text-button" disabled={saving} onClick={onCancel}>
            {t('common.cancel')}
          </button>
        ) : null}
        <button
          type="submit"
          className="text-button"
          data-variant="primary"
          disabled={saving || !filled}
        >
          {checking ? t('typesafe.checking') : t('common.save')}
        </button>
      </div>
    </form>
  )
}
