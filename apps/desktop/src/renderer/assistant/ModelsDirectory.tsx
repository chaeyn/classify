import { MODEL_METADATA_FEATURE } from '@chaeyn/classify-protocol'
import { useEffect, useRef, useState } from 'react'
import { filterModelOptions, normalizeModelSearch } from '../../shared/model-picker'
import { shortProviderName } from '../../shared/provider-rows'
import type { ControlsView, ModelOption } from '../../shared/session-settings'
import { useT } from '../i18n'
import { useServerFeature } from '../update/useServerFeature'
import { botConnection, useClassifyServerView } from './connection'
import { useAssistant, useAssistantState } from './context'
import { Icon } from './icons'
import { modelChips, modelEffortLabel, modelIdOf } from './ModelPicker'
import { providerMarkId } from './provider-mark-paths'
import { ProviderMark } from './provider-marks'
import './models-settings.css'

type Section = {
  key: string
  title: string
  provider: string
  models: ModelOption[]
  status: string
  tone: 'ok' | 'warn'
}

type Catalog =
  { kind: 'loading' } | { kind: 'failed'; error: string } | { kind: 'ready'; view: ControlsView }

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '')
}

function providerTitle(model: ModelOption, translate: ReturnType<typeof useT>): string {
  if (model.group) return model.group
  return model.provider ? shortProviderName(model.provider) : translate('models.provider.account')
}

function sectionsOf(models: readonly ModelOption[], translate: ReturnType<typeof useT>): Section[] {
  const byKey = new Map<string, { title: string; provider: string; models: ModelOption[] }>()
  for (const model of models) {
    const title = providerTitle(model, translate)
    const provider = model.provider ?? ''
    const key = `${title}\n${provider}`
    const existing = byKey.get(key)
    if (existing) existing.models.push(model)
    else byKey.set(key, { title, provider, models: [model] })
  }
  return [...byKey.entries()].map(([key, section]) => {
    const unavailable = section.models.find((model) => model.unavailable !== null)?.unavailable
    const allUnavailable = section.models.every((model) => model.unavailable !== null)
    return {
      key,
      ...section,
      status: allUnavailable
        ? (unavailable ?? translate('models.directory.unavailable'))
        : translate('models.directory.connected'),
      tone: allUnavailable ? 'warn' : 'ok',
    }
  })
}

function DirectoryRow({
  model,
  provider,
  metadataReady,
}: {
  model: ModelOption
  provider: string
  metadataReady: boolean
}) {
  const t = useT()
  const label = model.short ?? model.name
  const chips = [
    ...(metadataReady ? modelChips(model, t) : []),
    ...(model.thinkingLevels.length > 0
      ? [
          {
            text: t('models.directory.reasoning'),
            title: model.thinkingLevels.map((level) => modelEffortLabel(level.id)).join(', '),
          },
        ]
      : []),
  ]
  const detail =
    model.unavailable ?? (metadataReady && model.description ? model.description : null)
  return (
    <li
      className="models-directory-row"
      data-model={modelIdOf(model.ref)}
      data-unavailable={model.unavailable !== null ? 'true' : undefined}
    >
      <ProviderMark id={providerMarkId(model.provider ?? provider)} size={16} />
      <div className="models-directory-row-text">
        <span className="models-directory-model-line">
          <span className="models-directory-model-name">{label}</span>
          <span className="models-directory-model-id">{modelIdOf(model.ref)}</span>
          {metadataReady && model.isNew && (
            <span className="model-new-badge">{t('composer.newBadge')}</span>
          )}
          {model.status === 'legacy' && (
            <span className="model-legacy-badge">{t('composer.legacyBadge')}</span>
          )}
        </span>
        {chips.length > 0 && (
          <span className="model-meta">
            {chips.map((chip, index) => (
              <span
                className="model-meta-chip"
                key={`${index}-${chip.text}`}
                {...(chip.title ? { title: chip.title } : {})}
              >
                {chip.text}
              </span>
            ))}
          </span>
        )}
        {detail && <span className="choice-detail">{detail}</span>}
      </div>
    </li>
  )
}

function ConnectedDirectory({
  metadataReady,
  onConnect,
}: {
  metadataReady: boolean
  onConnect(): void
}) {
  const t = useT()
  const { store } = useAssistant()
  const [catalog, setCatalog] = useState<Catalog>({ kind: 'loading' })
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let live = true
    store.controls({ agentId: null, sessionKey: null }).then(
      (view) => {
        if (live) setCatalog({ kind: 'ready', view })
      },
      (failure: unknown) => {
        if (live) setCatalog({ kind: 'failed', error: errorText(failure) })
      },
    )
    return () => {
      live = false
    }
  }, [store])

  const view = catalog.kind === 'ready' ? catalog.view : null
  const models = view?.models ?? []
  const searching = normalizeModelSearch(query) !== ''
  const matches = searching ? filterModelOptions(models, query) : []
  const sections = sectionsOf(searching ? matches : models, t)
  const connectButton = (
    <div className="models-directory-actions">
      <button type="button" className="text-button" data-size="sm" onClick={onConnect}>
        {t('models.directory.connect')}
      </button>
    </div>
  )
  const loadFailure = t('models.couldNotLoadModels')

  if (catalog.kind === 'loading') {
    return (
      <p className="settings-empty" role="status">
        {t('models.loadingModels')}
      </p>
    )
  }
  if (catalog.kind === 'failed') {
    return (
      <>
        <p className="settings-card-note" data-tone="danger" role="alert">
          {catalog.error.trim().length > 0 && catalog.error !== loadFailure
            ? t('composer.modelsLoadFailed', { error: catalog.error })
            : loadFailure}
        </p>
        {connectButton}
      </>
    )
  }
  if (!view) return null
  return (
    <>
      <div className="models-directory-search">
        <Icon name="search" size={14} />
        <input
          ref={searchRef}
          type="search"
          className="models-directory-search-input"
          value={query}
          placeholder={t('models.directory.search')}
          aria-label={t('models.directory.search')}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setQuery(event.target.value)}
        />
        {query !== '' && (
          <button
            type="button"
            className="models-directory-search-clear"
            aria-label={t('models.directory.clearSearch')}
            onClick={() => {
              setQuery('')
              searchRef.current?.focus()
            }}
          >
            <Icon name="close" size={14} />
          </button>
        )}
      </div>
      <p className="models-directory-place">{t('models.directory.place')}</p>
      {view.modelsNotice && (
        <p className="models-directory-notice" role="status">
          {view.modelsNotice}
        </p>
      )}
      {view.modelsError ? (
        <>
          <p className="settings-card-note" data-tone="danger" role="alert">
            {view.modelsError}
          </p>
          {connectButton}
        </>
      ) : (
        <>
          {searching ? (
            <>
              <p
                role="status"
                className={
                  matches.length === 0
                    ? 'models-directory-count models-directory-empty'
                    : 'models-directory-count'
                }
              >
                {matches.length === 0
                  ? t('models.directory.noMatch', { query: query.trim() })
                  : t('models.directory.modelsFound', { count: matches.length })}
              </p>
              {matches.length > 0 && (
                <div className="models-directory-results">
                  {sections.map((section) => (
                    <div
                      key={section.key}
                      role="group"
                      aria-label={section.title}
                      className="models-directory-section"
                    >
                      <div className="models-directory-group-heading">
                        <ProviderMark id={providerMarkId(section.provider)} size={14} />
                        <span>{section.title}</span>
                      </div>
                      <ul className="models-directory-models">
                        {section.models.map((model) => (
                          <DirectoryRow
                            key={model.ref}
                            model={model}
                            provider={section.provider}
                            metadataReady={metadataReady}
                          />
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : models.length === 0 ? (
            <p className="settings-empty">{t('models.directory.empty')}</p>
          ) : (
            <ul className="models-directory-providers">
              {sections.map((section) => (
                <li key={section.key}>
                  <button
                    type="button"
                    className="models-directory-provider"
                    aria-label={`${section.title}, ${t('models.directory.modelCount', {
                      count: section.models.length,
                    })}, ${section.status}`}
                    onClick={onConnect}
                  >
                    <ProviderMark id={providerMarkId(section.provider)} size={16} />
                    <span className="models-directory-provider-name">{section.title}</span>
                    <span className="models-directory-provider-count">
                      {t('models.directory.modelCount', { count: section.models.length })}
                    </span>
                    <span className="models-directory-provider-status" data-tone={section.tone}>
                      {section.status}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {connectButton}
        </>
      )}
    </>
  )
}

export function ModelsDirectory({ onConnect }: { onConnect(): void }) {
  const t = useT()
  const { connection } = useAssistant()
  const state = useAssistantState()
  const serverView = useClassifyServerView(connection?.classifyServer)
  const connected = botConnection(state.index, serverView).connected
  const metadataReady = useServerFeature(MODEL_METADATA_FEATURE).kind === 'ready'
  return (
    <section className="settings-group models-directory" aria-label={t('models.directory.title')}>
      <h4 className="settings-group-title">{t('models.directory.title')}</h4>
      <div className="settings-card models-directory-card">
        {connected ? (
          <ConnectedDirectory metadataReady={metadataReady} onConnect={onConnect} />
        ) : (
          <p className="settings-empty">{t('models.directory.offline')}</p>
        )}
      </div>
    </section>
  )
}
