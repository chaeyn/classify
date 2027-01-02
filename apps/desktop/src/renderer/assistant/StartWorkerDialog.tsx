import * as Dialog from '@radix-ui/react-dialog'
import * as RadioGroup from '@radix-ui/react-radio-group'
import type { TaskTierName } from '@chaeyn/classify-protocol'
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { DSH_WORKER } from '../../shared/dsh-worker'
import type {
  WorkerEngineInstallState,
  WorkerEngineOption,
  WorkerModelOption,
  WorkerStartModels,
  WorkerStartOptions,
} from '../../shared/jobs'
import { resolveWorkerModelDefault } from '../../shared/worker-model'
import { DEVICE_KIND_LABEL, choiceLabel } from '../../shared/server-devices'
import { writeClipboardText } from '../clipboard'
import { AgentAvatar } from './Avatar'
import { useAssistant, usePortalContainer } from './context'
import { openWorkerTab } from '../workspace/workspaceStore'
import { Icon } from './icons'
import { requestOpenSettings } from './settingsNav'
import { showToast } from './toasts'
import { IconButton } from './ui'
import { WorkerModelPicker } from './WorkerModelPicker'
import { useT, type MessageKey } from '../i18n'
import { useServerFeature } from '../update/useServerFeature'

const ENGINE_STATUS_LABEL: Record<Exclude<WorkerEngineOption['status'], 'ready'>, MessageKey> = {
  'signed-out': 'work.start.signedOut',
  unavailable: 'work.start.unavailable',
}

const TIER_LABEL_KEY: Record<TaskTierName, MessageKey> = {
  default: 'composer.defaultTierTitle',
  fast: 'models.task.fast.title',
  standard: 'models.task.standard.title',
  deep: 'models.task.deep.title',
  visual: 'models.task.visual.title',
}

type LoadState =
  | { kind: 'loading' }
  | { kind: 'failed'; error: string }
  | { kind: 'ready'; options: WorkerStartOptions }

type ModelsLoad =
  | { kind: 'idle' }
  | { kind: 'ready'; result: WorkerStartModels }
  | { kind: 'failed'; error: string | null }

function modelLabelOf(models: readonly WorkerModelOption[], id: string): string {
  return models.find((model) => model.id === id)?.label ?? id
}

type StartWorkerMember = {
  readonly id: string
  readonly name: string
}

async function copyCommand(text: string): Promise<boolean> {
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

function StartWorkerForm({
  agentId,
  agentName,
  teamId,
  sessionKey,
  members,
  busy,
  onBusyChange,
  onClose,
}: {
  agentId: string
  agentName: string
  teamId?: string
  sessionKey?: string | null
  members?: readonly StartWorkerMember[]
  busy: boolean
  onBusyChange(busy: boolean): void
  onClose(): void
}) {
  const t = useT()
  const { workers: api, platform } = useAssistant()
  const [load, setLoad] = useState<LoadState>({ kind: 'loading' })
  const [selectedBot, setSelectedBot] = useState(agentId)
  const [prompt, setPrompt] = useState('')
  const [title, setTitle] = useState('')
  const [device, setDevice] = useState('')
  const [chosenEngine, setChosenEngine] = useState('')
  const [folder, setFolder] = useState('')
  const [claudeAccount, setClaudeAccount] = useState('')
  const [dshAccount, setDshAccount] = useState('')
  const [dshInstall, setDshInstall] = useState<WorkerEngineInstallState | null>(null)
  const [modelsLoad, setModelsLoad] = useState<ModelsLoad>({ kind: 'idle' })
  const [pickedModel, setPickedModel] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [loadPstack, setLoadPstack] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const copyTimer = useRef<number | undefined>(undefined)
  const modelsStarted = useRef(false)
  const mounted = useRef(true)
  const accountFeature = useServerFeature('worker.switch')
  const ids = {
    bot: useId(),
    account: useId(),
    dshAccount: useId(),
    install: useId(),
    prompt: useId(),
    title: useId(),
    device: useId(),
    engine: useId(),
    folder: useId(),
    model: useId(),
  }
  const hasMembers = Boolean(members && members.length > 1)
  const ownerId =
    hasMembers && members?.some((member) => member.id === selectedBot) ? selectedBot : agentId
  const ownerName = members?.find((member) => member.id === ownerId)?.name ?? agentName

  useEffect(() => {
    if (!api?.startOptions) return
    let active = true
    void api
      .startOptions()
      .then((options) => {
        if (!active) return
        setLoad({ kind: 'ready', options })
        setDevice('')
        setFolder(options.defaultFolder ?? '')
        const firstReady = options.engines.find((candidate) => candidate.status === 'ready')
        setChosenEngine(firstReady?.id ?? '')
      })
      .catch((failed: unknown) => {
        if (!active) return
        setLoad({
          kind: 'failed',
          error: failed instanceof Error ? failed.message : String(failed),
        })
      })
    return () => {
      active = false
    }
  }, [api])

  const options = load.kind === 'ready' ? load.options : null
  const dshOffered = options?.engines.some((candidate) => candidate.id === DSH_WORKER.id) ?? false

  useEffect(() => {
    const check = api?.dshInstall
    if (!dshOffered || !check) return
    let active = true
    void check().then(
      (result) => {
        if (active) setDshInstall(result)
      },
      () => {
        if (active) setDshInstall({ state: 'unknown' })
      },
    )
    return () => {
      active = false
    }
  }, [api, dshOffered])

  useEffect(() => () => window.clearTimeout(copyTimer.current), [])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const dshInstallState = dshInstall ?? (api?.dshInstall ? null : ({ state: 'unknown' } as const))
  const dshMissing = dshInstallState?.state === 'missing'
  const dshStartable = dshInstallState !== null && !dshMissing
  const readyEngines = options
    ? options.engines.filter((candidate) => candidate.status === 'ready')
    : []
  const selectableEngines = readyEngines.filter(
    (candidate) => candidate.id !== DSH_WORKER.id || dshStartable,
  )
  const selectedEngine = selectableEngines.some((candidate) => candidate.id === chosenEngine)
    ? chosenEngine
    : (selectableEngines[0]?.id ?? '')
  const dshSelected = selectedEngine === DSH_WORKER.id
  const accounts =
    options &&
    accountFeature.kind === 'ready' &&
    selectedEngine === 'claude' &&
    options.accounts.length > 1
      ? options.accounts
      : []
  const chosenClaudeAccount = accounts.some((candidate) => candidate.id === claudeAccount)
    ? claudeAccount
    : ''
  const dshAccounts = dshSelected ? (options?.dshAccounts ?? []) : []
  const chosenDshAccount = dshAccounts.some((candidate) => candidate.id === dshAccount)
    ? dshAccount
    : (dshAccounts[0]?.id ?? '')

  useEffect(() => {
    if (!dshSelected || chosenDshAccount === '' || modelsStarted.current) return
    const load = api?.startModels
    if (!load) return
    modelsStarted.current = true
    void load().then(
      (result) => {
        if (mounted.current) setModelsLoad({ kind: 'ready', result })
      },
      (failed: unknown) => {
        if (!mounted.current) return
        setModelsLoad({
          kind: 'failed',
          error: failed instanceof Error ? failed.message : String(failed),
        })
      },
    )
  }, [api, chosenDshAccount, dshSelected])

  const modelsResult = modelsLoad.kind === 'ready' ? modelsLoad.result : null
  const modelAccounts = modelsResult?.models.ok ? modelsResult.models.accounts : null
  const accountModelList =
    modelAccounts && chosenDshAccount !== ''
      ? (modelAccounts.find((account) => account.account === chosenDshAccount) ?? null)
      : null
  const accountModels = accountModelList?.models ?? []
  const offeredModelIds = new Set(accountModels.map((model) => model.id))
  let modelState: 'loading' | 'unavailable' | 'empty' | 'ready'
  let modelProblem: string | null = null
  if (modelsLoad.kind === 'idle') {
    if (api?.startModels) {
      modelState = 'loading'
    } else {
      modelState = 'unavailable'
      modelProblem = t('work.start.modelsUnavailable')
    }
  } else if (modelsLoad.kind === 'failed') {
    modelState = 'unavailable'
    modelProblem =
      modelsLoad.error !== null
        ? t('work.start.modelsLoadFailed', { error: modelsLoad.error })
        : t('work.start.modelsUnavailable')
  } else if (!modelsLoad.result.models.ok) {
    modelState = 'unavailable'
    modelProblem = t('work.start.modelsLoadFailed', { error: modelsLoad.result.models.error })
  } else if (accountModels.length === 0) {
    modelState = 'empty'
    modelProblem =
      accountModelList?.state === 'failed' && accountModelList.error
        ? accountModelList.error
        : accountModelList?.state === 'stale' && accountModelList.reason
          ? accountModelList.reason
          : t('work.start.dshNoModels')
  } else {
    modelState = 'ready'
  }
  const modelDefault =
    modelsResult !== null
      ? resolveWorkerModelDefault({
          defaults: modelsResult.defaults.ok ? modelsResult.defaults.defaults : null,
          settings: modelsResult.settings.ok
            ? { folder: modelsResult.settings.folder, tasks: modelsResult.settings.tasks }
            : null,
          bot: ownerId,
          folder,
        })
      : null
  const pickedOffered =
    pickedModel !== null && offeredModelIds.has(pickedModel) ? pickedModel : null
  let usableDefault: { kind: 'model' | 'tier'; model: string; tier?: TaskTierName } | null = null
  let blockedDefault: string | null = null
  if (modelState === 'ready' && modelDefault !== null) {
    if (modelDefault.kind === 'model') {
      if (offeredModelIds.has(modelDefault.model)) {
        usableDefault = { kind: 'model', model: modelDefault.model }
      } else {
        blockedDefault = t('work.start.dshDefaultNotOffered', { model: modelDefault.model })
      }
    } else if (modelDefault.kind === 'tier') {
      const tier = t(TIER_LABEL_KEY[modelDefault.tier])
      if (offeredModelIds.has(modelDefault.model)) {
        usableDefault = { kind: 'tier', model: modelDefault.model, tier: modelDefault.tier }
      } else {
        blockedDefault = t('work.start.dshDefaultTierNotOffered', {
          tier,
          model: modelDefault.model,
        })
      }
    } else if (modelDefault.kind === 'tier-unset') {
      blockedDefault = t('work.start.dshDefaultTierUnset', {
        tier: t(TIER_LABEL_KEY[modelDefault.tier]),
      })
    } else if (modelDefault.kind === 'unreadable' || modelDefault.kind === 'tier-unreadable') {
      blockedDefault = t('work.start.dshDefaultsUnreadable')
    }
  }
  const shownModelId = pickedOffered ?? usableDefault?.model ?? null
  const submitModel = dshSelected
    ? (pickedOffered ??
      (usableDefault === null
        ? null
        : usableDefault.kind === 'tier'
          ? (usableDefault.tier ?? null)
          : usableDefault.model))
    : null
  const modelNote =
    modelState !== 'ready'
      ? null
      : pickedOffered !== null
        ? null
        : usableDefault !== null
          ? usableDefault.kind === 'tier' && usableDefault.tier
            ? t('work.start.dshDefaultTier', {
                tier: t(TIER_LABEL_KEY[usableDefault.tier]),
                model: modelLabelOf(accountModels, usableDefault.model),
              })
            : t('work.start.dshDefault', {
                model: modelLabelOf(accountModels, usableDefault.model),
              })
          : (blockedDefault ?? t('work.start.dshModelRequired'))
  const primaryOnly = chosenClaudeAccount !== '' || dshSelected
  const chosenDevice =
    primaryOnly && options?.devices.find((candidate) => candidate.id === device)?.kind !== 'primary'
      ? ''
      : device
  const pstack = options?.pstack ?? null
  const selectedDevice = options?.devices.find((candidate) => candidate.id === chosenDevice)
  const pstackTargetEligible =
    pstack !== null &&
    (!pstack.primaryOnly || selectedDevice === undefined || selectedDevice.kind === 'primary')
  const pstackActive =
    pstack !== null &&
    pstackTargetEligible &&
    selectedEngine !== '' &&
    pstack.engines.includes(selectedEngine)
  const submittedAccount = dshSelected ? chosenDshAccount : chosenClaudeAccount
  const canSubmit =
    Boolean(api?.start) &&
    !busy &&
    load.kind === 'ready' &&
    prompt.trim().length > 0 &&
    selectedEngine !== '' &&
    (!dshSelected || (chosenDshAccount !== '' && modelState === 'ready' && submitModel !== null))

  const copyInstall = () => {
    void copyCommand(DSH_WORKER.installCommand).then((ok) => {
      if (!ok) {
        showToast(t('work.start.copyFailed'), undefined, { tone: 'error' })
        return
      }
      setCopied(true)
      window.clearTimeout(copyTimer.current)
      copyTimer.current = window.setTimeout(() => setCopied(false), 1500)
    })
  }

  const openModelSettings = () => {
    onClose()
    requestOpenSettings('account')
  }

  const chooseEngine = (next: string) => {
    if (next !== DSH_WORKER.id) setPickedModel(null)
    setChosenEngine(next)
  }

  const chooseDshAccount = (next: string) => {
    setDshAccount(next)
    setPickedModel((current) => {
      if (current === null) return null
      const lists = modelsResult?.models.ok ? modelsResult.models.accounts : null
      const nextModels = lists?.find((account) => account.account === next)?.models ?? []
      return nextModels.some((model) => model.id === current) ? current : null
    })
  }

  const pickDshModel = (id: string) => {
    if (usableDefault?.kind === 'tier' && usableDefault.model === id) {
      setPickedModel(null)
      return
    }
    setPickedModel(id)
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!api?.start || !canSubmit) return
    onBusyChange(true)
    setError(null)
    const result = await api.start({
      agentId: ownerId,
      prompt: prompt.trim(),
      engine: selectedEngine,
      ...(title.trim() ? { title: title.trim() } : {}),
      ...(chosenDevice ? { device: chosenDevice } : {}),
      ...(folder.trim() ? { folder: folder.trim() } : {}),
      ...(submittedAccount ? { account: submittedAccount } : {}),
      ...(dshSelected && submitModel ? { model: submitModel } : {}),
      ...(pstackActive && !loadPstack ? { withoutPstack: true } : {}),
    })
    onBusyChange(false)
    if (!result.ok) {
      setError(result.error)
      return
    }
    onClose()
    openWorkerTab({
      agentId: ownerId,
      workerId: result.worker.id,
      teamId,
      sessionKey,
    })
  }

  return (
    <>
      <header className="worker-start-header">
        <div className="worker-start-heading">
          <Dialog.Title className="worker-start-title">{t('work.newWorker')}</Dialog.Title>
          <p className="worker-start-owner">{t('work.start.runsUnder', { name: ownerName })}</p>
        </div>
        <Dialog.Close asChild>
          <IconButton label={t('common.close')} icon="close" iconSize={16} disabled={busy} />
        </Dialog.Close>
      </header>

      {load.kind === 'loading' ? (
        <p className="worker-start-status" role="status">
          {t('work.start.loading')}
        </p>
      ) : load.kind === 'failed' ? (
        <p className="worker-start-error" role="alert">
          {load.error}
        </p>
      ) : (
        <form className="worker-start-form" onSubmit={(event) => void submit(event)}>
          {hasMembers && members ? (
            <div className="worker-start-field">
              <span id={ids.bot} className="worker-start-label">
                {t('work.start.bot')}
              </span>
              <RadioGroup.Root
                className="worker-choice-group"
                aria-labelledby={ids.bot}
                value={ownerId}
                onValueChange={setSelectedBot}
              >
                {members.map((member) => (
                  <RadioGroup.Item
                    key={member.id}
                    value={member.id}
                    className="worker-choice"
                    disabled={busy}
                  >
                    <span className="worker-choice-main">
                      <AgentAvatar id={member.id} name={member.name} size="xs" />
                      <span className="worker-choice-label">{member.name}</span>
                    </span>
                  </RadioGroup.Item>
                ))}
              </RadioGroup.Root>
            </div>
          ) : null}

          <div className="worker-start-field">
            <label htmlFor={ids.prompt} className="worker-start-label">
              {t('work.start.prompt')}
            </label>
            <textarea
              id={ids.prompt}
              className="worker-start-textarea"
              rows={3}
              placeholder={t('work.start.promptPlaceholder')}
              value={prompt}
              disabled={busy}
              onChange={(event) => setPrompt(event.target.value)}
            />
          </div>

          <div className="worker-start-field">
            <label htmlFor={ids.title} className="worker-start-label">
              {t('work.start.title')}
            </label>
            <input
              id={ids.title}
              type="text"
              className="worker-start-input"
              placeholder={t('work.start.titlePlaceholder')}
              value={title}
              disabled={busy}
              onChange={(event) => setTitle(event.target.value)}
            />
          </div>

          <div className="worker-start-field">
            <span id={ids.device} className="worker-start-label">
              {t('work.start.device')}
            </span>
            <RadioGroup.Root
              className="worker-choice-group"
              aria-labelledby={ids.device}
              value={chosenDevice}
              onValueChange={setDevice}
            >
              <RadioGroup.Item value="" className="worker-choice" disabled={busy}>
                <span className="worker-choice-main">
                  <Icon name="computer" size={12} />
                  <span className="worker-choice-label">{t('work.start.automatic')}</span>
                </span>
                <span className="worker-choice-note">{t('work.start.automaticNote')}</span>
              </RadioGroup.Item>
              {load.options.devices.map((candidate) => (
                <RadioGroup.Item
                  key={candidate.id}
                  value={candidate.id}
                  className="worker-choice"
                  disabled={busy || (primaryOnly && candidate.kind !== 'primary')}
                >
                  <span className="worker-choice-main">
                    <Icon name="computer" size={12} />
                    <span className="worker-choice-label">{choiceLabel(candidate, platform)}</span>
                  </span>
                  <span className="worker-choice-note">{t(DEVICE_KIND_LABEL[candidate.kind])}</span>
                </RadioGroup.Item>
              ))}
            </RadioGroup.Root>
            {dshSelected ? (
              <p className="worker-start-note">{t('work.start.dshPrimaryOnly')}</p>
            ) : null}
          </div>

          <div className="worker-start-field">
            <span id={ids.engine} className="worker-start-label">
              {t('work.start.engine')}
            </span>
            <RadioGroup.Root
              className="worker-choice-group"
              aria-labelledby={ids.engine}
              value={selectedEngine}
              onValueChange={chooseEngine}
            >
              {load.options.engines.map((candidate) => {
                const isDsh = candidate.id === DSH_WORKER.id
                const engineReady = candidate.status === 'ready'
                const disabled = busy || !engineReady || (isDsh && !dshStartable)
                const note =
                  isDsh && engineReady
                    ? dshInstallState === null
                      ? t('work.start.dshChecking')
                      : dshInstallState.state === 'installed'
                        ? t('work.start.dshInstalled', { version: dshInstallState.version })
                        : dshInstallState.state === 'missing'
                          ? t('work.start.dshNotFound')
                          : t('work.start.dshUnknown')
                    : engineReady
                      ? t('work.start.ready')
                      : (candidate.reason ?? t(ENGINE_STATUS_LABEL[candidate.status]))
                const status = isDsh && dshMissing ? 'unavailable' : candidate.status
                const pstackNote = pstack
                  ? pstack.engines.includes(candidate.id)
                    ? t('work.start.pstackLoads', { version: pstack.version })
                    : t('work.start.pstackUnsupportedEngine')
                  : null
                return (
                  <RadioGroup.Item
                    key={candidate.id}
                    value={candidate.id}
                    className="worker-choice"
                    data-status={status}
                    disabled={disabled}
                    aria-describedby={isDsh && dshMissing ? ids.install : undefined}
                  >
                    <span className="worker-choice-main">
                      <span className="worker-choice-label">{candidate.label}</span>
                    </span>
                    <span className="worker-choice-note">{note}</span>
                    {pstackNote ? <span className="worker-choice-pstack">{pstackNote}</span> : null}
                  </RadioGroup.Item>
                )
              })}
            </RadioGroup.Root>
            {readyEngines.length === 0 ? (
              <p className="worker-start-status" role="status">
                {t('work.start.noEngine')}
              </p>
            ) : null}
            {dshMissing ? (
              <div className="worker-start-install" id={ids.install}>
                <p className="worker-start-install-title">{t('work.start.dshMissing')}</p>
                <div className="worker-start-install-row">
                  <code className="worker-start-install-command">{DSH_WORKER.installCommand}</code>
                  <button
                    type="button"
                    className="text-button"
                    disabled={busy}
                    onClick={copyInstall}
                  >
                    {copied ? t('common.copied') : t('work.start.copyCommand')}
                  </button>
                </div>
                <p className="worker-start-install-node">
                  {t('work.start.dshNode', { range: DSH_WORKER.nodeRange })}
                </p>
              </div>
            ) : null}
          </div>

          {pstackActive ? (
            <div className="worker-start-field">
              <label className="worker-start-check">
                <input
                  type="checkbox"
                  checked={loadPstack}
                  disabled={busy}
                  onChange={(event) => setLoadPstack(event.target.checked)}
                />
                <span>{t('work.start.pstackToggle')}</span>
              </label>
            </div>
          ) : pstack !== null && !pstackTargetEligible ? (
            <div className="worker-start-field">
              <p className="worker-start-pstack-note">{t('work.start.pstackUnavailableTarget')}</p>
            </div>
          ) : null}

          {accounts.length > 0 ? (
            <div className="worker-start-field">
              <span id={ids.account} className="worker-start-label">
                {t('work.start.account')}
              </span>
              <RadioGroup.Root
                className="worker-choice-group"
                aria-labelledby={ids.account}
                value={chosenClaudeAccount}
                onValueChange={setClaudeAccount}
              >
                <RadioGroup.Item value="" className="worker-choice" disabled={busy}>
                  <span className="worker-choice-main">
                    <span className="worker-choice-label">{t('work.start.automatic')}</span>
                  </span>
                  <span className="worker-choice-note">{t('work.start.accountShared')}</span>
                </RadioGroup.Item>
                {accounts.map((candidate) => (
                  <RadioGroup.Item
                    key={candidate.id}
                    value={candidate.id}
                    className="worker-choice"
                    data-status={candidate.signedIn ? 'ready' : 'signed-out'}
                    disabled={busy || !candidate.signedIn}
                  >
                    <span className="worker-choice-main">
                      <span className="worker-choice-label">{candidate.label}</span>
                    </span>
                    <span className="worker-choice-note">
                      {candidate.signedIn ? t('work.start.accountNote') : t('work.start.signedOut')}
                    </span>
                  </RadioGroup.Item>
                ))}
              </RadioGroup.Root>
            </div>
          ) : null}

          {dshSelected ? (
            <div className="worker-start-field">
              {dshAccounts.length > 0 ? (
                <>
                  <span id={ids.dshAccount} className="worker-start-label">
                    {t('work.start.dshAccount')}
                  </span>
                  <RadioGroup.Root
                    className="worker-choice-group"
                    aria-labelledby={ids.dshAccount}
                    value={chosenDshAccount}
                    onValueChange={chooseDshAccount}
                  >
                    {dshAccounts.map((candidate) => (
                      <RadioGroup.Item
                        key={candidate.id}
                        value={candidate.id}
                        className="worker-choice"
                        disabled={busy}
                      >
                        <span className="worker-choice-main">
                          <span className="worker-choice-label">{candidate.label}</span>
                        </span>
                      </RadioGroup.Item>
                    ))}
                  </RadioGroup.Root>
                </>
              ) : (
                <>
                  <p className="worker-start-note">{t('work.start.dshNoAccount')}</p>
                  <div>
                    <button
                      type="button"
                      className="text-button"
                      disabled={busy}
                      onClick={openModelSettings}
                    >
                      {t('composer.openModelSettings')}
                    </button>
                  </div>
                </>
              )}
            </div>
          ) : null}

          <div className="worker-start-field">
            <label htmlFor={ids.folder} className="worker-start-label">
              {t('work.start.folder')}
            </label>
            <input
              id={ids.folder}
              type="text"
              className="worker-start-input"
              spellCheck={false}
              autoComplete="off"
              placeholder={t('work.start.folderPlaceholder')}
              value={folder}
              disabled={busy}
              onChange={(event) => setFolder(event.target.value)}
            />
          </div>

          {dshSelected && dshAccounts.length > 0 ? (
            <div className="worker-start-field worker-start-model" data-model-state={modelState}>
              <span id={ids.model} className="worker-start-label">
                {t('work.start.model')}
              </span>
              {modelState === 'loading' ? (
                <>
                  <button
                    type="button"
                    className="worker-start-input worker-start-model-trigger"
                    disabled
                    aria-labelledby={`${ids.model} ${ids.model}-loading`}
                  >
                    <span id={`${ids.model}-loading`} role="status">
                      {t('work.start.modelsLoading')}
                    </span>
                  </button>
                </>
              ) : modelState === 'ready' ? (
                <>
                  <WorkerModelPicker
                    labelId={ids.model}
                    models={accountModels}
                    value={shownModelId}
                    placeholder={t('work.start.chooseModel')}
                    disabled={busy}
                    onPick={pickDshModel}
                  />
                  {modelNote ? <p className="worker-start-note">{modelNote}</p> : null}
                </>
              ) : (
                <>
                  <p className="worker-start-note">{modelProblem ?? t('work.start.dshNoModels')}</p>
                  <div>
                    <button
                      type="button"
                      className="text-button"
                      disabled={busy}
                      onClick={openModelSettings}
                    >
                      {t('composer.openModelSettings')}
                    </button>
                  </div>
                </>
              )}
            </div>
          ) : null}

          {error ? (
            <p className="worker-start-error" role="alert">
              {error}
            </p>
          ) : null}

          <div className="worker-start-actions">
            <Dialog.Close asChild>
              <button type="button" className="text-button" disabled={busy}>
                {t('common.cancel')}
              </button>
            </Dialog.Close>
            <button
              type="submit"
              className="text-button"
              data-variant="primary"
              disabled={!canSubmit}
            >
              {busy ? t('work.start.starting') : t('work.start.submit')}
            </button>
          </div>
        </form>
      )}
    </>
  )
}

export function StartWorkerDialog({
  agentId,
  agentName,
  teamId,
  sessionKey,
  members,
  open,
  onOpenChange,
}: {
  agentId: string
  agentName: string
  teamId?: string
  sessionKey?: string | null
  members?: readonly StartWorkerMember[]
  open: boolean
  onOpenChange(open: boolean): void
}) {
  const container = usePortalContainer()
  const [busy, setBusy] = useState(false)

  return (
    <Dialog.Root open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <Dialog.Portal container={container}>
        <Dialog.Overlay className="scrim" data-align="center">
          <Dialog.Content className="worker-start-dialog" aria-describedby={undefined}>
            {open ? (
              <StartWorkerForm
                agentId={agentId}
                agentName={agentName}
                teamId={teamId}
                sessionKey={sessionKey}
                members={members}
                busy={busy}
                onBusyChange={setBusy}
                onClose={() => onOpenChange(false)}
              />
            ) : null}
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
