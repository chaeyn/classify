import * as Dialog from '@radix-ui/react-dialog'
import {
  MODEL_APPLY_BOTS_MAX,
  MODEL_APPLY_CONVERSATIONS_MAX,
  MODEL_APPLY_FEATURE,
  type TaskTierName,
} from '@chaeyn/classify-protocol'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Agent } from '../../shared/assistant'
import { displayModelName, modelIdName } from '../../shared/chat-default'
import { entryKey, tierChain, type BotModelsView } from '../../shared/bot-models'
import { MAX_FALLBACKS, formatModelRef, parseModelRef } from '../../shared/model-chains'
import { DEFAULT_CHOICE, type Choice, type ModelOption } from '../../shared/session-settings'
import { t, useT, type MessageKey } from '../i18n'
import { useServerFeature, type ServerFeature } from '../update/useServerFeature'
import { ChoiceMenu } from './ChatControls'
import { ComposerUsageRing } from './ComposerUsageRing'
import { botConnection, useClassifyServerView } from './connection'
import { useAssistant, useAssistantState, usePortalContainer } from './context'
import { Icon } from './icons'
import { ModelPicker, modelEffortLabel, type ModelPinAccount } from './ModelPicker'
import { providerMarkId } from './provider-mark-paths'
import { ProviderMark } from './provider-marks'
import { requestOpenSettings } from './settingsNav'
import { SettingsSegmented } from './SettingsSegmented'
import { showToast } from './toasts'
import { IconButton } from './ui'
import './bot-models.css'

const TIER_TITLES: Record<TaskTierName, MessageKey> = {
  default: 'composer.defaultTierTitle',
  fast: 'models.task.fast.title',
  standard: 'models.task.standard.title',
  deep: 'models.task.deep.title',
  visual: 'models.task.visual.title',
}

const TIER_OPTIONS: readonly TaskTierName[] = ['default', 'fast', 'standard', 'deep', 'visual']

type Loaded =
  | { status: 'loading' }
  | { status: 'failed'; error: string; unavailable?: boolean }
  | { status: 'ready'; view: BotModelsView }

type OverrideResult = { readonly text: string; readonly busy: boolean }

type AllBotsRequest =
  { kind: 'model'; ref: string; effort: string | null } | { kind: 'effort'; effort: string | null }

type AllBotsFailure = { readonly name: string; readonly error: string }

type AllBotsResult =
  | {
      kind: 'model'
      updated: number
      tierCleared: number
      failures: readonly AllBotsFailure[]
      defaultUpdated: boolean
      defaultError: string | null
    }
  | {
      kind: 'effort'
      updated: number
      failures: readonly AllBotsFailure[]
      defaultUpdated: boolean
      defaultError: string | null
    }
  | { kind: 'error'; error: string }

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '')
}

function modelIdFromRef(ref: string): string {
  const slash = ref.indexOf('/')
  return slash >= 0 ? ref.slice(slash + 1) : ref
}

function optionFor(view: BotModelsView, ref: string | null): ModelOption | undefined {
  if (!ref) return undefined
  const id = modelIdFromRef(ref)
  return (
    view.models.find((option) => option.ref === ref) ??
    view.accountModels.find((option) => option.ref === ref) ??
    view.models.find((option) => modelIdFromRef(option.ref) === id) ??
    view.accountModels.find((option) => modelIdFromRef(option.ref) === id)
  )
}

function labelFor(view: BotModelsView, ref: string | null): string {
  if (!ref) return t('models.task.noModel')
  const option = optionFor(view, ref)
  if (option?.name) return option.name
  return displayModelName(modelIdName(modelIdFromRef(ref)))
}

function effortLabels(option: ModelOption | undefined): Choice[] {
  return option?.thinkingLevels ?? []
}

function useBotModels(agentId: string) {
  const { store } = useAssistant()
  const storeRef = useRef(store)
  useEffect(() => {
    storeRef.current = store
  }, [store])
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' })
  const requestRef = useRef(0)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      requestRef.current += 1
    }
  }, [])

  const reload = useCallback(
    async (refresh = false): Promise<BotModelsView | null> => {
      const request = ++requestRef.current
      try {
        const result = await storeRef.current.botModels(
          agentId,
          refresh ? { refresh: true } : undefined,
        )
        if (!mounted.current || request !== requestRef.current) return null
        if (result.ok) {
          setLoaded({ status: 'ready', view: result.view })
          return result.view
        }
        setLoaded({
          status: 'failed',
          error: result.error,
          ...(result.unavailable ? { unavailable: true } : {}),
        })
        return null
      } catch (failure: unknown) {
        if (!mounted.current || request !== requestRef.current) return null
        setLoaded({ status: 'failed', error: errorText(failure) })
        return null
      }
    },
    [agentId],
  )

  useEffect(() => {
    void reload(false)
  }, [reload])

  const current: Loaded =
    loaded.status === 'ready' && loaded.view.botId !== agentId ? { status: 'loading' } : loaded
  return { loaded: current, reload }
}

function MarkAndName({ view, refValue }: { view: BotModelsView; refValue: string | null }) {
  const option = optionFor(view, refValue)
  return (
    <span className="bot-model-entry-name">
      {option?.provider && <ProviderMark id={providerMarkId(option.provider)} size={14} />}
      <span>{labelFor(view, refValue)}</span>
    </span>
  )
}

function AllBotsDialog({
  request,
  view,
  modelName,
  feature,
  taskModels,
  onClose,
  onReload,
}: {
  request: AllBotsRequest
  view: BotModelsView
  modelName: string
  feature: ServerFeature
  taskModels: ReturnType<typeof useAssistant>['taskModels']
  onClose(): void
  onReload(): Promise<BotModelsView | null>
}) {
  const t = useT()
  const container = usePortalContainer()
  const { store } = useAssistant()
  const [updateDefault, setUpdateDefault] = useState(true)
  const [working, setWorking] = useState(false)
  const [result, setResult] = useState<AllBotsResult | null>(null)

  const bots = view.bots
  const tierCount = bots.filter((bot) => bot.tier !== null).length
  const changedCount =
    request.kind === 'model'
      ? bots.filter(
          (bot) =>
            bot.tier !== null || bot.primary !== request.ref || bot.effort !== request.effort,
        ).length
      : bots.filter((bot) => bot.effort !== request.effort).length

  const updateDefaultTier = async (
    patch:
      | { model: NonNullable<ReturnType<typeof parseModelRef>>; effort: string | null }
      | { effort: string | null },
  ): Promise<string | null> => {
    if (!taskModels) return t('models.panel.needNewer')
    try {
      const answer = await taskModels.update({ tier: 'default', ...patch })
      return answer.ok ? null : answer.error
    } catch (failure: unknown) {
      return errorText(failure)
    }
  }

  const applySequential = async (): Promise<AllBotsResult> => {
    const failures: AllBotsFailure[] = []
    let updated = 0
    let tierCleared = 0
    for (const bot of bots) {
      try {
        const patch =
          request.kind === 'model'
            ? { model: request.ref, thinkingLevel: request.effort }
            : { thinkingLevel: request.effort }
        const answer = await store.updateBotModel({ agentId: bot.id, sessionKey: null }, patch)
        if (answer.ok) {
          updated += 1
          if (request.kind === 'model' && bot.tier !== null) tierCleared += 1
        } else {
          failures.push({ name: bot.name, error: answer.error })
        }
      } catch (failure: unknown) {
        failures.push({ name: bot.name, error: errorText(failure) })
      }
    }
    let defaultError: string | null = null
    if (updateDefault) {
      if (request.kind === 'model') {
        const entry = parseModelRef(request.ref)
        defaultError = entry
          ? await updateDefaultTier({ model: entry, effort: request.effort })
          : t('models.chain.pickPrimary')
      } else {
        defaultError = await updateDefaultTier({ effort: request.effort })
      }
    }
    if (request.kind === 'model') {
      return {
        kind: 'model',
        updated,
        tierCleared,
        failures,
        defaultUpdated: updateDefault && defaultError === null,
        defaultError,
      }
    }
    return {
      kind: 'effort',
      updated,
      failures,
      defaultUpdated: updateDefault && defaultError === null,
      defaultError,
    }
  }

  const confirm = async () => {
    if (working) return
    setWorking(true)
    setResult(null)
    let next: AllBotsResult
    if (request.kind === 'model') {
      const canBulk =
        feature.kind === 'ready' && bots.length > 0 && bots.length <= MODEL_APPLY_BOTS_MAX
      let bulk: AllBotsResult | null = null
      if (canBulk) {
        try {
          const answer = await store.applyModel({
            scope: 'bots',
            ids: bots.map((bot) => bot.id),
            model: request.ref,
            effort: request.effort,
            keepFallbacks: true,
            includesNewBotDefault: updateDefault,
          })
          if (answer.ok && answer.scope === 'bots') {
            bulk = {
              kind: 'model',
              updated: answer.changed,
              tierCleared: answer.tierCleared,
              failures: [],
              defaultUpdated: updateDefault,
              defaultError: null,
            }
          } else if (!answer.ok && !answer.unavailable) {
            bulk = { kind: 'error', error: answer.error }
          }
        } catch (failure: unknown) {
          bulk = { kind: 'error', error: errorText(failure) }
        }
      }
      next = bulk ?? (await applySequential())
    } else {
      next = await applySequential()
    }
    setResult(next)
    setWorking(false)
    await onReload()
  }

  const close = () => {
    if (working) return
    onClose()
  }

  return (
    <Dialog.Root open onOpenChange={(open) => !open && close()}>
      <Dialog.Portal container={container}>
        <Dialog.Overlay className="scrim" data-align="center">
          <Dialog.Content className="confirm-dialog bot-model-all-bots" role="alertdialog">
            <Dialog.Title className="confirm-dialog-title">
              <Icon name="alert" size={16} />
              {t(
                request.kind === 'model'
                  ? 'models.panel.allBotsTitle'
                  : 'models.panel.allBotsTitleEffort',
              )}
            </Dialog.Title>
            {result === null && (
              <>
                <Dialog.Description className="confirm-dialog-description bot-model-all-bots-summary">
                  {request.kind === 'model' ? (
                    <>
                      <span>
                        {t('models.panel.allBotsBodyModel', {
                          count: changedCount,
                          total: bots.length,
                          model: modelName,
                        })}
                      </span>
                      {tierCount > 0 && (
                        <span>{t('models.panel.allBotsBodyTier', { count: tierCount })}</span>
                      )}
                      {changedCount === 0 && <span>{t('models.panel.allBotsNoChange')}</span>}
                    </>
                  ) : (
                    <>
                      <span>
                        {t('models.panel.allBotsBodyEffort', {
                          count: changedCount,
                          total: bots.length,
                        })}
                      </span>
                      {changedCount === 0 && <span>{t('models.panel.allBotsNoChange')}</span>}
                    </>
                  )}
                </Dialog.Description>
                <label className="bot-model-all-bots-default">
                  <input
                    type="checkbox"
                    checked={updateDefault}
                    disabled={working}
                    onChange={(event) => setUpdateDefault(event.target.checked)}
                  />
                  <span>{t('models.panel.allBotsDefault')}</span>
                </label>
                <p className="bot-info-note bot-model-all-bots-busy">
                  {t('models.panel.busyNote')}
                </p>
              </>
            )}
            {result !== null && <AllBotsResultView result={result} />}
            <div className="confirm-dialog-actions">
              {result === null ? (
                <>
                  <button type="button" className="text-button" disabled={working} onClick={close}>
                    {t('common.cancel')}
                  </button>
                  <button
                    type="button"
                    className="text-button"
                    data-variant="primary"
                    disabled={working}
                    aria-busy={working || undefined}
                    onClick={() => void confirm()}
                  >
                    {t('models.panel.allBotsConfirm')}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="text-button"
                  data-variant="primary"
                  onClick={close}
                >
                  {t('common.close')}
                </button>
              )}
            </div>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function AllBotsResultView({ result }: { result: AllBotsResult }) {
  const t = useT()
  if (result.kind === 'error') {
    return (
      <p className="bot-info-note bot-model-error" role="alert">
        {t('models.couldNotSave', { error: result.error })}
      </p>
    )
  }
  const names = result.failures.map((failure) => failure.name).join(', ')
  return (
    <div className="bot-model-all-bots-result">
      <p role="status">
        {result.kind === 'model' ? (
          <>
            {t('models.panel.allBotsResult', { count: result.updated })}{' '}
            {t('models.panel.allBotsTierCleared', { count: result.tierCleared })}
          </>
        ) : (
          t('models.panel.allBotsEffortResult', { count: result.updated })
        )}
      </p>
      {result.defaultUpdated && (
        <p className="bot-info-note">{t('models.panel.allBotsDefaultUpdated')}</p>
      )}
      {result.defaultError && (
        <p className="bot-info-note bot-model-error" role="alert">
          {t('models.panel.allBotsDefaultFailed', { error: result.defaultError })}
        </p>
      )}
      {result.failures.length > 0 && (
        <>
          <p className="bot-info-note bot-model-error" role="alert">
            {t('models.panel.allBotsFailed', { count: result.failures.length, names })}
          </p>
          <ul className="bot-model-failure-list">
            {result.failures.map((failure) => (
              <li key={failure.name}>
                {failure.name}: {failure.error}
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="bot-info-note">{t('models.panel.busyNote')}</p>
    </div>
  )
}

export function BotModelCard({ agent }: { agent: Agent }) {
  const t = useT()
  const container = usePortalContainer()
  const { store, taskModels = null, connection = null } = useAssistant()
  const state = useAssistantState()
  const serverView = useClassifyServerView(connection?.classifyServer ?? null)
  const link = botConnection(state.index, serverView)
  const feature = useServerFeature(MODEL_APPLY_FEATURE)
  const { loaded, reload } = useBotModels(agent.id)

  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [checkingAgain, setCheckingAgain] = useState(false)
  const [pickScope, setPickScope] = useState<'bot' | 'all'>('bot')
  const [tierPick, setTierPick] = useState<{
    ref: string
    tier: TaskTierName
    effort: string | null
  } | null>(null)
  const [allBots, setAllBots] = useState<AllBotsRequest | null>(null)
  const [mode, setMode] = useState<'tier' | 'chain' | null>(null)
  const [draft, setDraft] = useState<string[] | null>(null)
  const [overrideResult, setOverrideResult] = useState<OverrideResult | null>(null)

  const view = loaded.status === 'ready' ? loaded.view : null
  const editingDisabled = saving || !link.connected
  const isBotBusy = Object.values(state.runs).some(
    (run) => run.state === 'running' && run.agentId === agent.id,
  )
  const busySessionKeys = new Set(
    Object.values(state.runs)
      .filter((run) => run.state === 'running')
      .map((run) => run.sessionKey),
  )

  const notifyBusy = (ok: boolean) => {
    if (ok && isBotBusy) {
      showToast(t('composer.modelAppliesNextTurn'), undefined, { placement: 'titlebar' })
    }
  }

  const checkAgain = () => {
    if (checkingAgain || saving) return
    setCheckingAgain(true)
    void reload(true).finally(() => setCheckingAgain(false))
  }

  const confirmTierPick = async () => {
    if (!tierPick || saving || !view) return
    const target = tierPick
    setTierPick(null)
    await saveBotModel(target.ref, target.effort)
  }

  const saveBotModel = async (ref: string, effort: string | null): Promise<boolean> => {
    if (saving) return false
    setSaving(true)
    setError(null)
    let answer
    try {
      answer = await store.updateBotModel(
        { agentId: agent.id, sessionKey: null },
        { model: ref, thinkingLevel: effort },
      )
    } catch (failure: unknown) {
      setSaving(false)
      setError(errorText(failure))
      return false
    }
    setSaving(false)
    if (!answer.ok) {
      setError(answer.error)
      return false
    }
    notifyBusy(true)
    setDraft(null)
    setMode(null)
    await reload()
    return true
  }

  const saveBotEffort = async (level: string | null) => {
    if (saving) return
    setSaving(true)
    setError(null)
    let answer
    try {
      answer = await store.updateBotModel(
        { agentId: agent.id, sessionKey: null },
        { thinkingLevel: level },
      )
    } catch (failure: unknown) {
      setSaving(false)
      setError(errorText(failure))
      return
    }
    setSaving(false)
    if (!answer.ok) {
      setError(answer.error)
      return
    }
    notifyBusy(true)
    await reload()
  }

  const chooseTier = async (tier: TaskTierName) => {
    if (saving || !view || tier === view.tier) return
    setSaving(true)
    setError(null)
    const answer = await store.saveModelChain({ agentId: agent.id, tier })
    setSaving(false)
    if (!answer.ok) {
      setError(answer.error)
      return
    }
    setMode(null)
    setDraft(null)
    await reload()
  }

  const saveChain = async () => {
    if (saving || draft === null || draft.length === 0) return
    const [primary, ...fallbacks] = draft
    if (!primary) return
    setSaving(true)
    setError(null)
    const answer = await store.saveModelChain({ agentId: agent.id, primary, fallbacks })
    setSaving(false)
    if (!answer.ok) {
      setError(answer.error)
      return
    }
    setDraft(null)
    setMode(null)
    await reload()
  }

  const cancelChain = () => {
    setDraft(null)
    setError(null)
    if (view?.tier != null) setMode(null)
  }

  const clearOverrides = async () => {
    if (!view || saving || editingDisabled || view.conversations.length === 0) return
    const conversations = view.conversations
    setSaving(true)
    setError(null)
    setOverrideResult(null)
    let updated = 0
    const failures: AllBotsFailure[] = []
    const busy = conversations.some((conversation) => busySessionKeys.has(conversation.sessionKey))
    const canBulk =
      feature.kind === 'ready' && conversations.length <= MODEL_APPLY_CONVERSATIONS_MAX
    let settled = false
    if (canBulk) {
      try {
        const answer = await store.applyModel({
          scope: 'overrides',
          conversations: conversations.map((conversation) => conversation.id),
          model: null,
          effort: null,
        })
        if (answer.ok && answer.scope === 'overrides') {
          updated = answer.changed
          settled = true
        } else if (!answer.ok && !answer.unavailable) {
          setSaving(false)
          setError(answer.error)
          await reload()
          return
        }
      } catch (failure: unknown) {
        setSaving(false)
        setError(errorText(failure))
        await reload()
        return
      }
    }
    if (!settled) {
      for (const conversation of conversations) {
        try {
          const answer = await store.patchSession(conversation.sessionKey, {
            model: null,
            thinkingLevel: null,
          })
          if (answer.ok) updated += 1
          else failures.push({ name: conversation.id, error: answer.error })
        } catch (failure: unknown) {
          failures.push({ name: conversation.id, error: errorText(failure) })
        }
      }
    }
    setSaving(false)
    if (failures.length > 0) {
      setError(
        t('models.panel.overridesPartial', {
          count: failures.length,
          names: failures.map((failure) => `${failure.name}: ${failure.error}`).join(', '),
        }),
      )
    } else {
      setOverrideResult({
        text: t('models.panel.overridesCleared', { count: updated }),
        busy,
      })
    }
    await reload()
  }

  if (loaded.status === 'loading') {
    return (
      <div
        className="bot-model-card"
        role="group"
        aria-label={t('models.panel.title')}
        data-dismiss=""
      >
        <p className="bot-info-note" role="status">
          {t('models.panel.loading')}
        </p>
      </div>
    )
  }

  if (loaded.status === 'failed') {
    const offline = !link.connected
    if (loaded.unavailable) {
      return (
        <div
          className="bot-model-card"
          role="group"
          aria-label={t('models.panel.title')}
          data-dismiss=""
        >
          <p className="bot-info-note">{t('models.panel.needNewer')}</p>
        </div>
      )
    }
    return (
      <div
        className="bot-model-card"
        role="group"
        aria-label={t('models.panel.title')}
        data-dismiss=""
      >
        {offline ? (
          <p className="bot-info-note">{t('models.panel.offline')}</p>
        ) : (
          <p className="bot-info-note bot-model-error" role="alert">
            {t('composer.modelsLoadFailed', { error: loaded.error })}
          </p>
        )}
        {link.connected && (
          <button type="button" className="text-button" data-size="sm" onClick={checkAgain}>
            {t('common.retry')}
          </button>
        )}
      </div>
    )
  }

  if (!view) return null

  const effectiveRef = view.effective.model === null ? null : formatModelRef(view.effective.model)
  const effectiveOption = optionFor(view, effectiveRef)
  const effectiveEffort = view.effective.effort
  const effectiveLevels = effortLabels(effectiveOption)
  const effortValue =
    view.tier !== null ? (view.effort ?? view.tasks[view.tier].effort ?? null) : view.effort
  const effectiveEffortLabel = effectiveEffort
    ? modelEffortLabel(effectiveEffort)
    : t('composer.default')
  const currentName = labelFor(view, effectiveRef)
  const activeMode: 'tier' | 'chain' = mode ?? (view.tier !== null ? 'tier' : 'chain')
  const serverChainRefs = view.chain.map(formatModelRef)
  const tierRefs = view.tier === null ? [] : tierChain(view.tasks, view.tier).map(formatModelRef)
  const convertingTier = activeMode === 'chain' && view.tier !== null
  const displayChain = draft ?? (convertingTier ? tierRefs : serverChainRefs)
  const dirtyChain = draft !== null || convertingTier
  const usedRefs = new Set(displayChain)
  const fallbackOptions = view.models.filter((option) => !usedRefs.has(option.ref))
  const fallbackCount = Math.max(0, displayChain.length - 1)
  const atMaxFallbacks = fallbackCount >= MAX_FALLBACKS
  const status = view.modelsError
    ? {
        tone: 'error' as const,
        text: t('composer.modelsLoadFailed', { error: view.modelsError }),
        onRetry: checkAgain,
      }
    : view.modelsNotice
      ? { tone: 'notice' as const, text: view.modelsNotice, onRetry: checkAgain }
      : null
  const needsSetup =
    view.models.length === 0 || view.models.every((option) => option.unavailable !== null)

  const pickerScope = {
    value: pickScope,
    options: [
      {
        value: 'bot' as const,
        label: t('models.panel.scopeThisBot'),
        title: t('models.panel.scopeThisBotHint'),
      },
      {
        value: 'all' as const,
        label: t('models.panel.scopeAllBots'),
        title: t('models.panel.scopeAllBotsHint'),
      },
    ],
    onPick: (value: 'bot' | 'all') => setPickScope(value),
  }

  const addFallback = (ref: string) => {
    if (atMaxFallbacks || displayChain.length === 0 || usedRefs.has(ref)) return
    setDraft([...displayChain, ref])
  }

  const pinAccounts = (model: ModelOption): ModelPinAccount[] => {
    const id = modelIdFromRef(model.ref)
    return view.accountModels
      .filter(
        (option) =>
          modelIdFromRef(option.ref) === id &&
          option.ref !== model.ref &&
          !usedRefs.has(option.ref),
      )
      .map((option) => ({
        ref: option.ref,
        name: option.name,
        unavailable: option.unavailable,
      }))
  }

  const pickModel = (ref: string) => {
    if (pickScope === 'all') {
      setAllBots({ kind: 'model', ref, effort: effortValue })
      return
    }
    if (view.tier !== null) {
      setTierPick({ ref, tier: view.tier, effort: effortValue })
      return
    }
    void saveBotModel(ref, effortValue)
  }

  const pickEffort = (level: string | null) => {
    if (pickScope === 'all') {
      setAllBots({ kind: 'effort', effort: level })
      return
    }
    void saveBotEffort(level)
  }

  const triggerContent = (
    <>
      {effectiveOption?.provider && (
        <ProviderMark id={providerMarkId(effectiveOption.provider)} size={14} />
      )}
      <span className="bot-model-trigger-name">{currentName}</span>
      <span className="composer-model-effort" data-effort={effectiveEffort ?? undefined}>
        {effectiveEffortLabel}
      </span>
      <Icon name="chevronDown" size={12} />
    </>
  )
  const triggerLabel = t('composer.modelAndEffortWith', {
    text: `${currentName} ${effectiveEffortLabel}`,
  })

  const modelRow = (
    <div className="bot-model-row">
      {editingDisabled ? (
        <button
          type="button"
          className="control-chip bot-model-trigger"
          aria-label={`${triggerLabel}. ${!link.connected ? t('models.panel.offline') : t('common.saving')}`}
          aria-disabled="true"
        >
          {triggerContent}
        </button>
      ) : (
        <ModelPicker
          models={view.models}
          current={{
            name: currentName,
            effort: effectiveEffortLabel,
            ...(effectiveEffort ? { effortId: effectiveEffort } : {}),
            ...(effectiveOption?.provider ? { provider: effectiveOption.provider } : {}),
            ...(effectiveOption?.account ? { account: effectiveOption.account } : {}),
            ...(effectiveOption?.accountIdentity
              ? { accountIdentity: effectiveOption.accountIdentity }
              : {}),
          }}
          selectedRef={effectiveRef}
          effort={{
            levels: effectiveLevels,
            value: effortValue,
            onPick: pickEffort,
          }}
          scope={pickerScope}
          status={status}
          checkingAgain={checkingAgain}
          saving={saving}
          onPickModel={pickModel}
          onCheckAgain={checkAgain}
          onOpenSettings={needsSetup ? () => requestOpenSettings('account') : undefined}
          onOpenChange={(open) => {
            if (open) setPickScope('bot')
          }}
          trigger={
            <button
              type="button"
              className="control-chip bot-model-trigger"
              aria-label={triggerLabel}
            >
              {triggerContent}
            </button>
          }
          align="start"
          side="bottom"
        />
      )}
      <ComposerUsageRing
        provider={effectiveOption?.provider}
        account={effectiveOption?.account}
        identity={effectiveOption?.accountIdentity}
      />
    </div>
  )

  return (
    <div
      className="bot-model-card"
      role="group"
      aria-label={t('models.panel.title')}
      aria-busy={saving || undefined}
      data-dismiss=""
    >
      {!link.connected && <p className="bot-info-note">{t('models.panel.offline')}</p>}
      {modelRow}
      <p className="bot-model-source-line">
        {view.tier !== null
          ? t('models.panel.sourceTierLine', { tier: t(TIER_TITLES[view.tier]) })
          : t('models.panel.sourceChain')}
      </p>
      {error && (
        <p className="bot-info-note bot-model-error" role="alert">
          {error}
        </p>
      )}
      {view.conversations.length > 0 && (
        <div className="bot-model-overrides">
          <p className="bot-info-note">
            {view.conversations.length === 1
              ? t('models.panel.overrideOne')
              : t('models.panel.overrideMany', { count: view.conversations.length })}
          </p>
          <button
            type="button"
            className="text-button"
            data-size="sm"
            disabled={editingDisabled || saving}
            onClick={() => void clearOverrides()}
          >
            {t('models.panel.useBotModelToo')}
          </button>
        </div>
      )}
      {overrideResult && (
        <p className="bot-info-note bot-model-override-result" role="status">
          {overrideResult.text}
          {overrideResult.busy ? ` ${t('models.panel.busyNote')}` : ''}
        </p>
      )}
      <div className="bot-model-source">
        <span className="bot-model-label">{t('models.panel.source')}</span>
        <fieldset className="bot-model-source-field" disabled={editingDisabled || saving}>
          <SettingsSegmented
            label={t('models.panel.source')}
            value={activeMode}
            choices={[
              { id: 'tier', label: t('models.panel.sourceTier') },
              { id: 'chain', label: t('models.panel.sourceChain') },
            ]}
            onValueChange={(value) => {
              if (saving || !link.connected) return
              if (value === 'chain') {
                if (view.tier !== null && draft === null) setDraft(tierRefs)
                setMode('chain')
              } else {
                setMode('tier')
              }
            }}
          />
        </fieldset>
      </div>
      <p className="bot-info-note">{t('models.panel.sourceNote')}</p>
      {activeMode === 'tier' && (
        <div className="bot-model-tier">
          <ChoiceMenu
            name={t('models.panel.sourceTier')}
            text={view.tier !== null ? t(TIER_TITLES[view.tier]) : t('models.panel.pickTier')}
            availability={
              editingDisabled || saving
                ? {
                    ok: false,
                    reason: !link.connected ? t('models.panel.offline') : t('common.saving'),
                  }
                : { ok: true }
            }
            items={TIER_OPTIONS.map((tier) => ({
              id: tier,
              label: t(TIER_TITLES[tier]),
            }))}
            value={view.tier ?? DEFAULT_CHOICE}
            align="start"
            side="bottom"
            onSelect={(id) => {
              const tier = TIER_OPTIONS.find((option) => option === id)
              if (tier) void chooseTier(tier)
            }}
          />
          {view.tier !== null ? (
            <>
              <p className="bot-info-note">{t('models.panel.tierNote')}</p>
              {tierRefs.length > 0 ? (
                <ul
                  className="bot-model-chain"
                  aria-label={t('models.fallback.listFor', { name: agent.name })}
                >
                  {tierChain(view.tasks, view.tier).map((entry, index) => {
                    const refValue = formatModelRef(entry)
                    return (
                      <li key={entryKey(entry)} className="bot-model-chain-row">
                        <span className="bot-model-position">
                          {index === 0
                            ? t('models.fallback.primary')
                            : t('models.panel.fallbackPosition', { position: index + 1 })}
                        </span>
                        <MarkAndName view={view} refValue={refValue} />
                      </li>
                    )
                  })}
                </ul>
              ) : (
                <p className="bot-info-note">{t('models.fallback.noModel')}</p>
              )}
              <button
                type="button"
                className="text-button"
                data-size="sm"
                disabled={editingDisabled || saving}
                onClick={() => {
                  setDraft(tierRefs)
                  setMode('chain')
                }}
              >
                {t('models.panel.useDirectChain')}
              </button>
            </>
          ) : null}
        </div>
      )}
      {activeMode === 'chain' && (
        <div className="bot-model-chain-editor">
          {displayChain.length === 0 ? (
            <p className="bot-info-note">{t('models.panel.noDirectChain')}</p>
          ) : (
            <ul
              className="bot-model-chain"
              aria-label={t('models.fallback.listFor', { name: agent.name })}
            >
              {displayChain.map((refValue, index) => {
                const entryLabel = labelFor(view, refValue)
                const position =
                  index === 0
                    ? t('models.fallback.primary')
                    : t('models.panel.fallbackPosition', { position: index + 1 })
                return (
                  <li key={`${refValue}-${index}`} className="bot-model-chain-row">
                    <span className="bot-model-position">{position}</span>
                    <MarkAndName view={view} refValue={refValue} />
                    {index > 0 && (
                      <span className="bot-model-chain-actions">
                        <IconButton
                          label={t('models.fallback.moveUp', { name: entryLabel })}
                          icon="chevronUp"
                          iconSize={14}
                          size="sm"
                          disabled={editingDisabled || saving || index <= 1}
                          onClick={() => {
                            const target = index - 1
                            if (target < 1) return
                            const next = [...displayChain]
                            const current = next[index]
                            const previous = next[target]
                            if (current === undefined || previous === undefined) return
                            next[index] = previous
                            next[target] = current
                            setDraft(next)
                          }}
                        />
                        <IconButton
                          label={t('models.fallback.moveDown', { name: entryLabel })}
                          icon="chevronDown"
                          iconSize={14}
                          size="sm"
                          disabled={editingDisabled || saving || index >= displayChain.length - 1}
                          onClick={() => {
                            const target = index + 1
                            if (target >= displayChain.length) return
                            const next = [...displayChain]
                            const current = next[index]
                            const following = next[target]
                            if (current === undefined || following === undefined) return
                            next[index] = following
                            next[target] = current
                            setDraft(next)
                          }}
                        />
                        <IconButton
                          label={t('models.fallback.remove', { name: entryLabel })}
                          icon="trash"
                          iconSize={14}
                          size="sm"
                          disabled={editingDisabled || saving}
                          onClick={() => {
                            setDraft(displayChain.filter((_, at) => at !== index))
                          }}
                        />
                      </span>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
          <ModelPicker
            models={fallbackOptions}
            showCurrent={false}
            selectedRef={null}
            saving={saving}
            onPickModel={addFallback}
            pinAccount={{
              label: t('models.panel.pinAccount'),
              ariaLabel: (model) =>
                t('models.panel.pinAccountFor', { name: labelFor(view, model.ref) }),
              accountsFor: pinAccounts,
              onPick: addFallback,
            }}
            trigger={
              <button
                type="button"
                className="text-button"
                data-size="sm"
                disabled={
                  editingDisabled ||
                  saving ||
                  displayChain.length === 0 ||
                  atMaxFallbacks ||
                  fallbackOptions.length === 0
                }
              >
                {t('models.fallback.add')}
              </button>
            }
            align="start"
            side="bottom"
          />
          {atMaxFallbacks && <p className="bot-info-note">{t('models.panel.maxReached')}</p>}
          {displayChain.length > 0 && fallbackOptions.length === 0 && !atMaxFallbacks && (
            <p className="bot-info-note">{t('models.fallback.allInChain')}</p>
          )}
          {dirtyChain && (
            <div className="bot-model-actions">
              <button
                type="button"
                className="text-button"
                data-size="sm"
                disabled={saving}
                onClick={cancelChain}
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="text-button"
                data-size="sm"
                data-variant="primary"
                disabled={saving || displayChain.length === 0}
                onClick={() => void saveChain()}
              >
                {t('common.save')}
              </button>
            </div>
          )}
        </div>
      )}
      <Dialog.Root
        open={tierPick !== null}
        onOpenChange={(next) => {
          if (!next && !saving) setTierPick(null)
        }}
      >
        <Dialog.Portal container={container}>
          <Dialog.Overlay className="scrim" data-align="center">
            <Dialog.Content className="confirm-dialog" role="alertdialog">
              <Dialog.Title className="confirm-dialog-title">
                <Icon name="alert" size={16} />
                {t('composer.tierSwitchTitle')}
              </Dialog.Title>
              <Dialog.Description className="confirm-dialog-description">
                {t('composer.tierSwitchBody', {
                  tier: tierPick ? t(TIER_TITLES[tierPick.tier]) : '',
                })}
              </Dialog.Description>
              <div className="confirm-dialog-actions">
                <Dialog.Close asChild>
                  <button type="button" className="text-button" disabled={saving}>
                    {t('common.cancel')}
                  </button>
                </Dialog.Close>
                <button
                  type="button"
                  className="text-button"
                  data-variant="primary"
                  disabled={saving}
                  onClick={() => void confirmTierPick()}
                >
                  {t('composer.tierSwitchConfirm')}
                </button>
              </div>
            </Dialog.Content>
          </Dialog.Overlay>
        </Dialog.Portal>
      </Dialog.Root>
      {allBots && (
        <AllBotsDialog
          request={allBots}
          view={view}
          modelName={allBots.kind === 'model' ? labelFor(view, allBots.ref) : ''}
          feature={feature}
          taskModels={taskModels}
          onClose={() => {
            setAllBots(null)
            void reload()
          }}
          onReload={() => reload()}
        />
      )}
    </div>
  )
}
