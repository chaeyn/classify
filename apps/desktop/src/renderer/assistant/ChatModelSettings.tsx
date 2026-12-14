import { useEffect, useState } from 'react'
import { DEFAULT_EFFORT, MANIFEST_DEFAULT_CHAT } from '../../shared/chat-default'
import { modelOnlyRef, parseModelRef, type ModelChain } from '../../shared/model-chains'
import type { ServerSettingsApi, ServerSettingsSnapshot } from '../../shared/server-settings'
import {
  modelName,
  thinkingLabel,
  type Availability,
  type ControlsView,
} from '../../shared/session-settings'
import type { TaskModelsApi, TaskModelsSnapshot } from '../../shared/task-models'
import { useT } from '../i18n'
import { ChoiceMenu } from './ChatControls'
import { useAssistant } from './context'
import { showToast } from './toasts'
import { Group, Row } from './ui'
import { modelListStatus, type Loaded } from './useChatControls'
import './chat-model.css'

type Draft = { model: string | null; effort: string }

function taskDefault(snapshot: TaskModelsSnapshot | null): {
  ref: string | null
  effort: string | null
} {
  if (!snapshot || (snapshot.state !== 'ready' && snapshot.state !== 'offline') || !snapshot.view) {
    return { ref: null, effort: null }
  }
  const model = snapshot.view.tasks.default.model
  return {
    ref: model ? modelOnlyRef(model.model) : null,
    effort: snapshot.view.tasks.default.effort,
  }
}

function autoRefFor(ref: string | null, models: ControlsView['models']): string | null {
  if (!ref) return null
  const parsed = parseModelRef(ref)
  if (!parsed) return ref
  const automatic = modelOnlyRef(parsed.model)
  return models.some((option) => option.ref === automatic) ? automatic : ref
}

function settingsEffort(snapshot: ServerSettingsSnapshot | null): string | null {
  if (!snapshot || (snapshot.state !== 'ready' && snapshot.state !== 'offline')) return null
  return snapshot.defaults?.effort ?? null
}

function manifestRef(view: ControlsView | null): string | null {
  if (!view) return null
  const slug = `/${MANIFEST_DEFAULT_CHAT.slug}`
  return view.models.find((option) => option.ref.endsWith(slug) && !option.unavailable)?.ref ?? null
}

function modelText(view: ControlsView | null, ref: string | null): string {
  if (!ref) return MANIFEST_DEFAULT_CHAT.name
  return view ? modelName(view, ref) : ref.slice(ref.indexOf('/') + 1)
}

function effortChoices(
  view: ControlsView | null,
  ref: string | null,
): { id: string; label: string }[] {
  const listed = view?.models.find((option) => option.ref === ref)?.thinkingLevels ?? []
  const ids =
    listed.length > 0 ? listed.map((level) => level.id) : [...MANIFEST_DEFAULT_CHAT.efforts]
  return ids.map((id) => ({ id, label: thinkingLabel(id) }))
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function ChatModelSettings({
  taskModels,
  serverSettings,
}: {
  taskModels?: TaskModelsApi | null
  serverSettings?: ServerSettingsApi | null
} = {}) {
  const t = useT()
  const assistant = useAssistant()
  const { store } = assistant
  const tasks = taskModels === undefined ? (window.maru?.taskModels ?? null) : taskModels
  const server = serverSettings === undefined ? (assistant.serverSettings ?? null) : serverSettings
  const [chains, setChains] = useState<ModelChain[] | null>(null)
  const [chainError, setChainError] = useState<string | null>(null)
  const [readOnly, setReadOnly] = useState<string | null>(null)
  const [models, setModels] = useState<ControlsView | null>(null)
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' })
  const [bots, setBots] = useState<Record<string, Draft>>({})
  const [account, setAccount] = useState<Draft>({ model: null, effort: DEFAULT_EFFORT })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    void (async () => {
      try {
        const [listed, taskSnap, serverSnap] = await Promise.all([
          store.modelChains(),
          tasks ? tasks.snapshot() : Promise.resolve(null),
          server ? server.snapshot() : Promise.resolve(null),
        ])
        if (!live) return
        if (!listed.ok) {
          setChainError(listed.error)
          setChains([])
          return
        }
        setChains(listed.chains)
        setReadOnly(listed.readOnlyReason)
        const views = await Promise.all(
          listed.chains.map((chain) =>
            store.controls({ agentId: chain.agentId, sessionKey: null }).catch(() => null),
          ),
        )
        let failureDetail = ''
        const first =
          views.find((view): view is ControlsView => view !== null) ??
          (await store.controls({ agentId: null, sessionKey: null }).catch((failure: unknown) => {
            failureDetail = errorText(failure)
            return null
          }))
        if (!live) return
        setModels(first)
        setLoaded(
          first
            ? { status: 'ready', view: first, saving: false }
            : { status: 'failed', error: failureDetail },
        )
        const nextBots: Record<string, Draft> = {}
        listed.chains.forEach((chain, index) => {
          nextBots[chain.agentId] = {
            model: autoRefFor(chain.primary, first?.models ?? []),
            effort: views[index]?.defaults.thinkingLevel ?? DEFAULT_EFFORT,
          }
        })
        setBots(nextBots)
        const task = taskDefault(taskSnap)
        const effort = settingsEffort(serverSnap) ?? task.effort ?? DEFAULT_EFFORT
        setAccount({ model: task.ref ?? manifestRef(first), effort })
      } catch (failure) {
        if (!live) return
        setChainError(errorText(failure))
        setChains([])
      }
    })()
    return () => {
      live = false
    }
  }, [store, tasks, server])

  const locked: Availability = readOnly
    ? { ok: false, reason: readOnly }
    : saving
      ? { ok: false, reason: t('common.saving') }
      : { ok: true }
  const status = modelListStatus(loaded)
  const modelNotice = status?.tone === 'notice' ? status : null
  const notifyModelLoadFailure = () => {
    if (status?.tone === 'error') showToast(status.text, undefined, { tone: 'error' })
  }

  const saveAccount = async (next: Draft) => {
    setAccount(next)
    if (!tasks && !server) return
    setSaving(true)
    setError(null)
    try {
      if (tasks) {
        const parsed = next.model ? parseModelRef(next.model) : null
        const result = await tasks.update({
          tier: 'default',
          ...(parsed ? { model: parsed } : {}),
          effort: next.effort,
        })
        if (!result.ok) {
          setError(result.error)
          return
        }
      }
      if (server) {
        const result = await server.update({ effort: next.effort })
        if (!result.ok) setError(result.error)
      }
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setSaving(false)
    }
  }

  const saveBot = async (agentId: string, next: Draft, modelPicked: boolean) => {
    setBots((current) => ({ ...current, [agentId]: next }))
    const chain = chains?.find((item) => item.agentId === agentId)
    if (!chain || !next.model) return
    const original = chain.primary ? parseModelRef(chain.primary) : null
    const picked = parseModelRef(next.model)
    const primary =
      !modelPicked && original && picked && original.model === picked.model
        ? chain.primary
        : next.model
    const fallbacks =
      modelPicked && picked
        ? chain.fallbacks.filter((ref) => {
            const parsed = parseModelRef(ref)
            return parsed === null || parsed.model !== picked.model
          })
        : chain.fallbacks
    setSaving(true)
    setError(null)
    try {
      const result = await store.saveModelChain({
        agentId,
        primary: primary ?? next.model,
        fallbacks,
        effort: next.effort,
      })
      if (!result.ok) setError(result.error)
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="chat-model-settings">
      <Group title={t('models.chat.title')}>
        {chains === null ? (
          <p className="settings-empty">{t('models.loadingModels')}</p>
        ) : chainError ? (
          <p className="settings-empty" role="alert">
            {chainError}
          </p>
        ) : (
          <>
            <Row
              label={t('models.chat.accountDefault')}
              description={t('models.chat.accountDefaultDescription')}
            >
              <div className="chat-model-split">
                <ChoiceMenu
                  name={t('models.chat.accountDefaultModel')}
                  text={modelText(models, account.model)}
                  availability={locked}
                  status={modelNotice}
                  onOpen={notifyModelLoadFailure}
                  items={(models?.models ?? []).map((option) => ({
                    id: option.ref,
                    label: option.name,
                    disabledReason: option.unavailable,
                  }))}
                  value={account.model ?? ''}
                  align="end"
                  side="bottom"
                  onSelect={(id) => void saveAccount({ ...account, model: id || null })}
                />
                <ChoiceMenu
                  name={t('models.chat.accountDefaultEffort')}
                  text={thinkingLabel(account.effort)}
                  availability={locked}
                  items={effortChoices(models, account.model)}
                  value={account.effort}
                  align="end"
                  side="bottom"
                  onSelect={(id) => void saveAccount({ ...account, effort: id || DEFAULT_EFFORT })}
                />
              </div>
            </Row>
            {chains.map((chain) => {
              const draft = bots[chain.agentId] ?? {
                model: chain.primary,
                effort: DEFAULT_EFFORT,
              }
              return (
                <Row
                  key={chain.agentId}
                  label={chain.name}
                  description={t('models.chat.botDescription')}
                >
                  <div className="chat-model-split">
                    <ChoiceMenu
                      name={t('models.chat.botModel', { name: chain.name })}
                      text={
                        draft.model ? modelText(models, draft.model) : t('models.chat.chooseModel')
                      }
                      availability={locked}
                      status={modelNotice}
                      onOpen={notifyModelLoadFailure}
                      items={(models?.models ?? []).map((option) => ({
                        id: option.ref,
                        label: option.name,
                        disabledReason: option.unavailable,
                      }))}
                      value={draft.model ?? ''}
                      align="end"
                      side="bottom"
                      onSelect={(id) =>
                        void saveBot(chain.agentId, { ...draft, model: id || draft.model }, true)
                      }
                    />
                    <ChoiceMenu
                      name={t('models.chat.botEffort', { name: chain.name })}
                      text={thinkingLabel(draft.effort)}
                      availability={locked}
                      items={effortChoices(models, draft.model)}
                      value={draft.effort}
                      align="end"
                      side="bottom"
                      onSelect={(id) =>
                        void saveBot(
                          chain.agentId,
                          { ...draft, effort: id || DEFAULT_EFFORT },
                          false,
                        )
                      }
                    />
                  </div>
                </Row>
              )
            })}
            {error && (
              <p className="status-line" data-tone="error" role="alert">
                {error}
              </p>
            )}
          </>
        )}
      </Group>
    </div>
  )
}
