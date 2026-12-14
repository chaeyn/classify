import { useEffect, useState } from 'react'
import {
  MAX_FALLBACKS,
  modelOnlyRef,
  parseModelRef,
  type ModelChain,
  type ModelChainsView,
} from '../../shared/model-chains'
import type { ControlsView } from '../../shared/session-settings'
import { t } from '../../shared/i18n'
import { useT } from '../i18n'
import { ChoiceMenu } from './ChatControls'
import { useAssistant, useAssistantState } from './context'
import { Icon } from './icons'
import { Group, Row } from './ui'
import { modelListStatus, type Loaded } from './useChatControls'

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '')
}

type ModelNames = ReadonlyMap<string, string>

const NO_NAMES: ModelNames = new Map()

function namesOf(options: readonly { ref: string; name: string }[]): ModelNames {
  const names = new Map<string, string>()
  for (const option of options) {
    names.set(option.ref, option.name)
    const model = parseModelRef(option.ref)?.model
    if (model !== undefined) names.set(modelOnlyRef(model), option.name)
  }
  return names
}

function label(names: ModelNames, ref: string): string {
  return names.get(ref) ?? ref
}

function chainSummary(chain: ModelChain, names: ModelNames): string {
  if (!chain.primary) return t('models.fallback.noModel')
  const primary = label(names, chain.primary)
  if (chain.fallbacks.length === 0) {
    return t('models.fallback.only', { model: primary })
  }
  return [primary, ...chain.fallbacks.map((ref) => label(names, ref))].join(' → ')
}

function ChainEditor({
  chain,
  onSaved,
  onCancel,
}: {
  chain: ModelChain
  onSaved(): void
  onCancel(): void
}) {
  const t = useT()
  const { store } = useAssistant()
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' })
  const [attempt, setAttempt] = useState({ count: 0, refresh: false })
  const [primary, setPrimary] = useState(chain.primary)
  const [fallbacks, setFallbacks] = useState(chain.fallbacks)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    const target = { agentId: chain.agentId, sessionKey: null, advanced: true }
    store.controls(attempt.refresh ? { ...target, refresh: true } : target).then(
      (view) => live && setLoaded({ status: 'ready', view, saving: false }),
      (failure: unknown) => live && setLoaded({ status: 'failed', error: errorText(failure) }),
    )
    return () => {
      live = false
    }
  }, [store, chain.agentId, attempt])

  const view: ControlsView | null = loaded.status === 'ready' ? loaded.view : null
  const names = view ? namesOf(view.models) : NO_NAMES
  const status = modelListStatus(loaded, () => {
    setLoaded({ status: 'loading' })
    setAttempt((previous) => ({ count: previous.count + 1, refresh: true }))
  })
  const usable = (view?.models ?? []).filter((option) => !option.unavailable)
  const inChain = new Set([primary, ...fallbacks])
  const automaticModels = new Set(
    [primary, ...fallbacks].flatMap((ref) => {
      const parsed = ref ? parseModelRef(ref) : null
      return parsed && parsed.account === undefined ? [parsed.model] : []
    }),
  )
  const addable = usable.filter((option) => {
    const model = parseModelRef(option.ref)?.model
    return !inChain.has(option.ref) && (model === undefined || !automaticModels.has(model))
  })
  const parsedPrimary = primary ? parseModelRef(primary) : null
  const shownPrimary =
    parsedPrimary && parsedPrimary.account === undefined
      ? (usable.find((option) => parseModelRef(option.ref)?.model === parsedPrimary.model)?.ref ??
        primary)
      : primary
  const move = (index: number, by: -1 | 1) => {
    const next = [...fallbacks]
    const [ref] = next.splice(index, 1)
    if (ref) next.splice(index + by, 0, ref)
    setFallbacks(next)
  }

  const save = async () => {
    if (!primary) return
    setSaving(true)
    setError(null)
    try {
      const result = await store.saveModelChain({ agentId: chain.agentId, primary, fallbacks })
      if (result.ok) onSaved()
      else setError(result.error)
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setSaving(false)
    }
  }

  const unchanged =
    primary === chain.primary &&
    fallbacks.length === chain.fallbacks.length &&
    fallbacks.every((ref, index) => ref === chain.fallbacks[index])

  return (
    <div className="model-chain-editor">
      <Row
        label={t('models.fallback.primary')}
        description={t('models.fallback.primaryDescription')}
      >
        <ChoiceMenu
          name={t('models.fallback.primaryFor', { name: chain.name })}
          text={shownPrimary ? label(names, shownPrimary) : t('models.fallback.pickModel')}
          availability={
            view || status ? { ok: true } : { ok: false, reason: t('models.loadingModels') }
          }
          status={status}
          items={usable.map((option) => ({ id: option.ref, label: option.name }))}
          value={shownPrimary ?? ''}
          align="end"
          side="bottom"
          onSelect={(ref) => {
            setPrimary(ref)
            setFallbacks((current) => current.filter((candidate) => candidate !== ref))
          }}
        />
      </Row>
      <div className="model-chain-fallbacks">
        <span className="settings-row-label">{t('models.fallback.fallbacks')}</span>
        <span className="settings-row-description">
          {t('models.fallback.fallbacksDescription')}
        </span>
        {fallbacks.length === 0 ? (
          <p className="settings-empty">{t('models.fallback.none')}</p>
        ) : (
          <ol
            className="model-chain-list"
            aria-label={t('models.fallback.listFor', { name: chain.name })}
          >
            {fallbacks.map((ref, index) => (
              <li key={ref} className="model-chain-item">
                <span className="model-chain-position">{index + 1}</span>
                <span className="model-chain-name">{label(names, ref)}</span>
                <button
                  type="button"
                  className="icon-button"
                  data-size="sm"
                  aria-label={t('models.fallback.moveUp', { name: label(names, ref) })}
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                >
                  <Icon name="chevronUp" size={14} />
                </button>
                <button
                  type="button"
                  className="icon-button"
                  data-size="sm"
                  aria-label={t('models.fallback.moveDown', { name: label(names, ref) })}
                  disabled={index === fallbacks.length - 1}
                  onClick={() => move(index, 1)}
                >
                  <Icon name="chevronDown" size={14} />
                </button>
                <button
                  type="button"
                  className="icon-button"
                  data-size="sm"
                  aria-label={t('models.fallback.remove', { name: label(names, ref) })}
                  onClick={() => setFallbacks(fallbacks.filter((candidate) => candidate !== ref))}
                >
                  <Icon name="close" size={14} />
                </button>
              </li>
            ))}
          </ol>
        )}
        <div className="inline-controls">
          <ChoiceMenu
            name={t('models.fallback.addFor', { name: chain.name })}
            icon="plus"
            text={t('models.fallback.add')}
            availability={
              fallbacks.length >= MAX_FALLBACKS
                ? { ok: false, reason: t('models.fallback.max', { count: MAX_FALLBACKS }) }
                : addable.length === 0 && !status
                  ? { ok: false, reason: t('models.fallback.allInChain') }
                  : { ok: true }
            }
            status={status}
            items={addable.map((option) => ({ id: option.ref, label: option.name }))}
            value=""
            align="start"
            side="bottom"
            onSelect={(ref) => setFallbacks([...fallbacks, ref])}
          />
        </div>
      </div>
      {error && (
        <p className="status-line" data-tone="error" role="alert">
          <span className="status-line-dot" aria-hidden="true" />
          {t('models.couldNotSave', { error })}
        </p>
      )}
      <div className="form-actions">
        <button type="button" className="text-button" onClick={onCancel} disabled={saving}>
          {t('common.cancel')}
        </button>
        <button
          type="button"
          className="text-button"
          data-variant="primary"
          disabled={saving || unchanged || !primary}
          onClick={() => void save()}
        >
          {saving ? t('common.saving') : t('common.save')}
        </button>
      </div>
    </div>
  )
}

export function ModelFallbackSettings() {
  const t = useT()
  const { store } = useAssistant()
  const connection = useAssistantState().index.server?.kind ?? 'off'
  const [view, setView] = useState<ModelChainsView | null>(null)
  const [names, setNames] = useState<ModelNames>(NO_NAMES)
  const [attempt, setAttempt] = useState(0)
  const [editing, setEditing] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    store.modelChains().then(
      (next) => live && setView(next),
      (failure: unknown) => live && setView({ ok: false, error: errorText(failure) }),
    )
    void store
      .controls({ agentId: null, sessionKey: null, advanced: true })
      .then((view) => live && setNames(namesOf(view.models)))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [store, connection, attempt])

  const reload = () => {
    setView(null)
    setAttempt((count) => count + 1)
  }

  let body
  if (!view) body = <p className="settings-empty">{t('models.fallback.loadingBots')}</p>
  else if (!view.ok) {
    body = (
      <div className="model-chain-card">
        <p className="status-line" data-tone="error">
          <span className="status-line-dot" aria-hidden="true" />
          {view.error}
        </p>
        <div className="inline-controls">
          <button type="button" className="text-button" onClick={reload}>
            {t('common.retry')}
          </button>
        </div>
      </div>
    )
  } else if (view.chains.length === 0)
    body = <p className="settings-empty">{t('models.fallback.noBots')}</p>
  else {
    body = (
      <>
        {view.readOnlyReason && (
          <p className="settings-card-note model-chain-note" role="status">
            {view.readOnlyReason}
          </p>
        )}
        {view.chains.map((chain) =>
          editing === chain.agentId ? (
            <ChainEditor
              key={chain.agentId}
              chain={chain}
              onCancel={() => setEditing(null)}
              onSaved={() => {
                setEditing(null)
                reload()
              }}
            />
          ) : (
            <Row key={chain.agentId} label={chain.name} description={chainSummary(chain, names)}>
              <div className="settings-row-actions">
                <button
                  type="button"
                  className="text-button"
                  aria-label={t('models.fallback.editFor', { name: chain.name })}
                  disabled={editing !== null}
                  onClick={() => setEditing(chain.agentId)}
                >
                  {t('common.edit')}
                </button>
              </div>
            </Row>
          ),
        )}
      </>
    )
  }

  return (
    <>
      <p className="settings-lede">{t('models.fallback.lede')}</p>
      <Group title={t('models.fallback.title')}>{body}</Group>
    </>
  )
}
