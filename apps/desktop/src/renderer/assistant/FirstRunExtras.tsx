import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import type { FeatureMissing } from '@chaeyn/classify-protocol'
import { WEB_SEARCH_NAMES, type WebSearchSetInput } from '../../shared/websearch'
import { useT } from '../i18n'
import { TypesafeKeyForm } from '../typesafe/TypesafeSettings'
import { typesafeApi } from '../typesafe/client'
import { UpdateNeeded } from '../update/UpdateNeeded'
import { useServerFeature } from '../update/useServerFeature'
import { WebSearchKeyForm } from '../websearch/WebSearchSettings'
import { webSearchApi } from '../websearch/client'
import { useServerConnectorsApi } from './useServerConnectors'

type Row =
  | { readonly kind: 'loading' }
  | { readonly kind: 'hidden' }
  | { readonly kind: 'ready' }
  | { readonly kind: 'missing'; readonly missing: FeatureMissing }

type SearchProvider = 'exa' | 'brave' | 'tavily'

const SEARCH_PROVIDERS: readonly SearchProvider[] = ['exa', 'brave', 'tavily']

const HIDDEN: Row = { kind: 'hidden' }
const READY: Row = { kind: 'ready' }
const LOADING: Row = { kind: 'loading' }

function sameFeature(feature: ReturnType<typeof useServerFeature>) {
  return feature.kind === 'missing'
    ? `${feature.kind}:${feature.missing.side}:${feature.missing.feature}`
    : feature.kind
}

const SYSTEM_CONNECTORS = new Set(['desktop', 'mac'])

function connected(
  connectors: readonly { id: string; connections: readonly { state: string }[] }[],
): boolean {
  return connectors.some(
    (connector) =>
      !SYSTEM_CONNECTORS.has(connector.id) &&
      connector.connections.some((connection) => connection.state !== 'disabled'),
  )
}

export function FirstRunExtras({
  visible,
  onDone,
  onEmpty,
  onOpenApps,
}: {
  visible: boolean
  onDone(): void
  onEmpty(): void
  onOpenApps(): void
}) {
  const t = useT()
  const searchFeature = useServerFeature('websearch.get')
  const typesafeFeature = useServerFeature('typesafe.get')
  const appsFeature = useServerFeature('connection.add')
  const searchFeatureKey = sameFeature(searchFeature)
  const typesafeFeatureKey = sameFeature(typesafeFeature)
  const appsFeatureKey = sameFeature(appsFeature)
  const searchApi = useMemo(() => webSearchApi(), [])
  const typesafe = useMemo(() => typesafeApi(), [])
  const connectorsApi = useServerConnectorsApi()
  const [searchLoaded, setSearchLoaded] = useState<Row>(LOADING)
  const [typesafeLoaded, setTypesafeLoaded] = useState<Row>(LOADING)
  const [appsLoaded, setAppsLoaded] = useState<Row>(LOADING)
  const [searchSaved, setSearchSaved] = useState(false)
  const [typesafeSaved, setTypesafeSaved] = useState(false)
  const [open, setOpen] = useState<'search' | 'typesafe' | null>(null)
  const [searchProvider, setSearchProvider] = useState<SearchProvider | null>(null)
  const [searchSaving, setSearchSaving] = useState(false)
  const [searchRefusal, setSearchRefusal] = useState<string | null>(null)
  const [typesafeSaving, setTypesafeSaving] = useState(false)
  const [typesafeRefusal, setTypesafeRefusal] = useState<string | null>(null)
  const [typesafeFilled, setTypesafeFilled] = useState(false)
  const typesafeId = useId()
  const typesafeField = useRef<HTMLInputElement>(null)

  const searchRow: Row =
    searchFeature.kind === 'checking'
      ? LOADING
      : searchFeature.kind === 'missing'
        ? { kind: 'missing', missing: searchFeature.missing }
        : searchApi
          ? searchLoaded
          : HIDDEN
  const typesafeRow: Row =
    typesafeFeature.kind === 'checking'
      ? LOADING
      : typesafeFeature.kind === 'missing'
        ? { kind: 'missing', missing: typesafeFeature.missing }
        : typesafe
          ? typesafeLoaded
          : HIDDEN
  const appsRow: Row =
    appsFeature.kind === 'checking'
      ? LOADING
      : appsFeature.kind === 'missing'
        ? { kind: 'missing', missing: appsFeature.missing }
        : connectorsApi
          ? appsLoaded
          : HIDDEN

  useEffect(() => {
    if (searchFeature.kind !== 'ready' || !searchApi) return
    let live = true
    void searchApi.get().then((result) => {
      if (!live) return
      if (result.ok) setSearchLoaded(result.value.providers.length > 0 ? HIDDEN : READY)
      else if (result.code === 'outdated')
        setSearchLoaded({ kind: 'missing', missing: result.missing })
      else setSearchLoaded(READY)
    })
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchApi, searchFeatureKey])

  useEffect(() => {
    if (typesafeFeature.kind !== 'ready' || !typesafe) return
    let live = true
    void typesafe.get().then((result) => {
      if (!live) return
      if (result.ok) setTypesafeLoaded(result.value.status === 'set' ? HIDDEN : READY)
      else if (result.code === 'outdated')
        setTypesafeLoaded({ kind: 'missing', missing: result.missing })
      else setTypesafeLoaded(READY)
    })
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typesafe, typesafeFeatureKey])

  useEffect(() => {
    if (appsFeature.kind !== 'ready' || !connectorsApi) return
    let live = true
    const apply = (snapshot: {
      state: string
      connectors?: readonly { id: string; connections: readonly { state: string }[] }[] | null
    }) => {
      if (!live) return
      if (snapshot.state === 'loading') return
      if (snapshot.state !== 'ready' && snapshot.state !== 'offline') {
        setAppsLoaded(HIDDEN)
        return
      }
      setAppsLoaded(connected(snapshot.connectors ?? []) ? HIDDEN : READY)
    }
    void connectorsApi.snapshot().then(apply)
    const off = connectorsApi.onChange(apply)
    return () => {
      live = false
      off()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectorsApi, appsFeatureKey])

  const rows = [appsRow, searchRow, typesafeRow]
  const loading = rows.some((row) => row.kind === 'loading')
  const hasRows = rows.some((row) => row.kind !== 'hidden')
  const emptyFired = useRef(false)
  useEffect(() => {
    if (loading || emptyFired.current || hasRows) return
    emptyFired.current = true
    onEmpty()
  }, [loading, hasRows, onEmpty])

  const saveSearch = async (input: WebSearchSetInput): Promise<boolean> => {
    if (!searchApi) return false
    setSearchSaving(true)
    setSearchRefusal(null)
    const result = await searchApi.set(input)
    setSearchSaving(false)
    if (result.ok) {
      setSearchSaved(true)
      setOpen(null)
      setSearchProvider(null)
      return true
    }
    if (result.code === 'outdated') {
      setSearchLoaded({ kind: 'missing', missing: result.missing })
      setOpen(null)
      return false
    }
    setSearchRefusal(result.error)
    return false
  }

  const saveTypesafe = async (event: FormEvent) => {
    event.preventDefault()
    const apiKey = typesafeField.current?.value.trim() ?? ''
    if (!apiKey || !typesafe) return
    setTypesafeSaving(true)
    setTypesafeRefusal(null)
    const result = await typesafe.set(apiKey)
    setTypesafeSaving(false)
    if (result.ok) {
      setTypesafeSaved(true)
      setOpen(null)
      if (typesafeField.current) typesafeField.current.value = ''
      setTypesafeFilled(false)
      return
    }
    if (result.code === 'outdated') {
      setTypesafeLoaded({ kind: 'missing', missing: result.missing })
      setOpen(null)
      return
    }
    setTypesafeRefusal(result.error)
  }

  if (!visible || loading || !hasRows) return null

  const row = (
    id: 'apps' | 'search' | 'typesafe',
    state: Row,
    title: string,
    why: string,
    saved: boolean,
    action: ReactNode,
  ) => {
    if (state.kind === 'hidden') return null
    return (
      <li className="first-run-extras-row" data-row={id}>
        <div className="first-run-extras-text">
          <span className="first-run-extras-label">{title}</span>
          <span className="first-run-extras-why">{why}</span>
        </div>
        {saved ? (
          <span className="first-run-extras-works">{t('typesafe.works')}</span>
        ) : state.kind === 'missing' ? (
          <UpdateNeeded missing={state.missing} />
        ) : (
          action
        )}
      </li>
    )
  }

  return (
    <section className="first-run-extras" aria-label={t('firstRun.extras.title')}>
      <h3 className="first-run-extras-title">{t('firstRun.extras.title')}</h3>
      <ul className="first-run-extras-list">
        {row(
          'apps',
          appsRow,
          t('firstRun.extras.apps'),
          t('firstRun.extras.appsWhy'),
          false,
          <button type="button" className="text-button" onClick={onOpenApps}>
            {t('firstRun.extras.setUp')}
          </button>,
        )}
        {row(
          'search',
          searchRow,
          t('firstRun.extras.search'),
          t('firstRun.extras.searchWhy'),
          searchSaved,
          open === 'search' ? (
            <div className="first-run-extras-form">
              {searchProvider === null ? (
                <div
                  className="first-run-extras-providers"
                  role="group"
                  aria-label={t('firstRun.extras.search')}
                >
                  {SEARCH_PROVIDERS.map((provider) => (
                    <button
                      key={provider}
                      type="button"
                      className="text-button"
                      onClick={() => {
                        setSearchRefusal(null)
                        setSearchProvider(provider)
                      }}
                    >
                      {WEB_SEARCH_NAMES[provider]}
                    </button>
                  ))}
                  <button type="button" className="text-button" onClick={() => setOpen(null)}>
                    {t('common.cancel')}
                  </button>
                </div>
              ) : (
                <WebSearchKeyForm
                  provider={searchProvider}
                  saving={searchSaving}
                  refusal={searchRefusal}
                  onSave={saveSearch}
                  onCancel={() => {
                    setSearchProvider(null)
                    setSearchRefusal(null)
                  }}
                />
              )}
            </div>
          ) : (
            <button
              type="button"
              className="text-button"
              onClick={() => {
                setSearchRefusal(null)
                setOpen('search')
              }}
            >
              {t('firstRun.extras.setUp')}
            </button>
          ),
        )}
        {row(
          'typesafe',
          typesafeRow,
          t('firstRun.extras.typesafe'),
          t('firstRun.extras.typesafeWhy'),
          typesafeSaved,
          open === 'typesafe' ? (
            <TypesafeKeyForm
              id={typesafeId}
              hasKey={false}
              saving={typesafeSaving}
              checking={typesafeSaving}
              filled={typesafeFilled}
              refusal={typesafeRefusal}
              inputRef={typesafeField}
              onFilled={setTypesafeFilled}
              onSubmit={(event) => void saveTypesafe(event)}
              onCancel={() => {
                setOpen(null)
                setTypesafeRefusal(null)
              }}
            />
          ) : (
            <button
              type="button"
              className="text-button"
              onClick={() => {
                setTypesafeRefusal(null)
                setOpen('typesafe')
              }}
            >
              {t('firstRun.extras.setUp')}
            </button>
          ),
        )}
      </ul>
      <div className="first-run-extras-actions">
        <button type="button" className="text-button" data-variant="primary" onClick={onDone}>
          {t('firstRun.extras.done')}
        </button>
        <button type="button" className="link-button" onClick={onDone}>
          {t('firstRun.extras.notNow')}
        </button>
      </div>
    </section>
  )
}
