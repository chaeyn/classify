import * as Dialog from '@radix-ui/react-dialog'
import * as RadioGroup from '@radix-ui/react-radio-group'
import { useEffect, useId, useState, type FormEvent } from 'react'
import type { WorkerEngineOption, WorkerStartOptions } from '../../shared/jobs'
import { DEVICE_KIND_LABEL, choiceLabel } from '../../shared/server-devices'
import { AgentAvatar } from './Avatar'
import { useAssistant, usePortalContainer } from './context'
import { openWorkerTab } from '../workspace/workspaceStore'
import { Icon } from './icons'
import { IconButton } from './ui'
import { useT, type MessageKey } from '../i18n'
import { useServerFeature } from '../update/useServerFeature'

const ENGINE_STATUS_LABEL: Record<Exclude<WorkerEngineOption['status'], 'ready'>, MessageKey> = {
  'signed-out': 'work.start.signedOut',
  unavailable: 'work.start.unavailable',
}

type LoadState =
  | { kind: 'loading' }
  | { kind: 'failed'; error: string }
  | { kind: 'ready'; options: WorkerStartOptions }

type StartWorkerMember = {
  readonly id: string
  readonly name: string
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
  const [account, setAccount] = useState('')
  const [loadPstack, setLoadPstack] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const accountFeature = useServerFeature('worker.switch')
  const ids = {
    bot: useId(),
    account: useId(),
    prompt: useId(),
    title: useId(),
    device: useId(),
    engine: useId(),
    folder: useId(),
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
  const readyEngines = options
    ? options.engines.filter((candidate) => candidate.status === 'ready')
    : []
  const selectedEngine = readyEngines.some((candidate) => candidate.id === chosenEngine)
    ? chosenEngine
    : (readyEngines[0]?.id ?? '')
  const accounts =
    options &&
    accountFeature.kind === 'ready' &&
    selectedEngine === 'claude' &&
    options.accounts.length > 1
      ? options.accounts
      : []
  const chosenAccount = accounts.some((candidate) => candidate.id === account) ? account : ''
  const primaryOnly = chosenAccount !== ''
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
  const canSubmit =
    Boolean(api?.start) &&
    !busy &&
    load.kind === 'ready' &&
    prompt.trim().length > 0 &&
    selectedEngine !== ''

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
      ...(chosenAccount ? { account: chosenAccount } : {}),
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
          </div>

          <div className="worker-start-field">
            <span id={ids.engine} className="worker-start-label">
              {t('work.start.engine')}
            </span>
            <RadioGroup.Root
              className="worker-choice-group"
              aria-labelledby={ids.engine}
              value={selectedEngine}
              onValueChange={setChosenEngine}
            >
              {load.options.engines.map((candidate) => {
                const disabled = busy || candidate.status !== 'ready'
                const note =
                  candidate.status === 'ready'
                    ? t('work.start.ready')
                    : (candidate.reason ?? t(ENGINE_STATUS_LABEL[candidate.status]))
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
                    data-status={candidate.status}
                    disabled={disabled}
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
                value={chosenAccount}
                onValueChange={setAccount}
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
