import * as Dialog from '@radix-ui/react-dialog'
import { MODEL_APPLY_CONVERSATIONS_MAX, MODEL_APPLY_FEATURE } from '@chaeyn/classify-protocol'
import { useEffect, useRef, useState } from 'react'
import type { Agent } from '../../shared/assistant'
import { shownEffort, shownModelRef } from '../../shared/chat-default'
import { needsModelSetup, type ModelPickerScope } from '../../shared/model-picker'
import {
  modelName,
  thinkingLevelsFor,
  type ControlsView,
  type SettingsPatch,
} from '../../shared/session-settings'
import type { BotTeam } from '../../shared/teamModel'
import { teamMemberModelKey } from '../../shared/teams'
import type { ModelApplyResult } from '../../shared/bot-models'
import { useT } from '../i18n'
import { useServerFeature } from '../update/useServerFeature'
import { AgentAvatar } from './Avatar'
import { botAppearanceStore, useResolvedAppearance } from './botAppearance'
import { ComposerUsageRing } from './ComposerUsageRing'
import { useAssistant, usePortalContainer } from './context'
import { Icon } from './icons'
import { ModelPicker, modelEffortLabel } from './ModelPicker'
import { providerMarkId } from './provider-mark-paths'
import { ProviderMark } from './provider-marks'
import { requestOpenSettings } from './settingsNav'
import { showToast } from './toasts'
import { modelListStatus, useChatControls, type ChatControlsModel } from './useChatControls'
import { Hint } from './ui'
import type { BotConnection } from './connection'
import './team-models.css'

type TeamModelsPanelProps = {
  group: BotTeam
  members: readonly Agent[]
  link: BotConnection
}

type MemberScope = 'member' | 'all'

type MemberTarget = { agent: Agent; sessionKey: string | null }

type KeyedTarget = { agent: Agent; sessionKey: string }

type BulkAction =
  | { kind: 'set'; model: string; effort: string | null }
  | { kind: 'effort'; effort: string | null }
  | { kind: 'clear' }

type BulkFailure = { agentId: string; name: string; error: string }

type BulkSummary = { action: BulkAction; applied: number; cleared: number; failed: BulkFailure[] }

type RowProps = {
  agent: Agent
  sessionKey: string
  link: BotConnection
  controls: ChatControlsModel
  isLeader: boolean
  pending: boolean
  refreshToken: number
  requestBulk(action: BulkAction): void
}

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '')
}

function displayNameOf(agent: Agent): string {
  return botAppearanceStore.resolve(agent.id, agent.name).displayName
}

function roleLabel(t: ReturnType<typeof useT>, agent: Agent, isLeader: boolean): string {
  if (isLeader) return t('sidebar.team.leader')
  return agent.title ?? t('models.team.member')
}

function effortText(t: ReturnType<typeof useT>, level: string | null): string {
  return level === null ? t('composer.default') : modelEffortLabel(level)
}

function shiftedEntries(
  view: ControlsView | null,
  settings: { model: string | null; thinkingLevel: string | null },
) {
  if (!view) return null
  const shownRef = shownModelRef(settings.model, view.defaults.model, view.models)
  const levels = thinkingLevelsFor(view, shownRef)
  const effort = shownEffort(
    settings.thinkingLevel,
    view.defaults.thinkingLevel,
    levels.map((level) => level.id),
  )
  const rawName = modelName(view, shownRef)
  const option = view.models.find((candidate) => candidate.ref === shownRef)
  return {
    shownRef,
    levels,
    effort,
    rawName,
    effortLabel: modelEffortLabel(effort),
    option,
  }
}

function MemberCardHeader({ agent, isLeader }: { agent: Agent; isLeader: boolean }) {
  const t = useT()
  const appearance = useResolvedAppearance(agent.id, agent.name)
  return (
    <div className="team-info-member-head">
      <span className="team-info-member-name">
        <AgentAvatar id={agent.id} name={agent.name} size="sm" />
        <span className="team-info-member-name-text">{appearance.displayName}</span>
      </span>
      <span className="team-info-member-role">{roleLabel(t, agent, isLeader)}</span>
    </div>
  )
}

function UnavailableMemberRow({ agent, isLeader }: { agent: Agent; isLeader: boolean }) {
  const t = useT()
  const appearance = useResolvedAppearance(agent.id, agent.name)
  return (
    <div
      className="team-info-member-model"
      role="group"
      aria-label={t('sidebar.team.memberModel', { name: appearance.displayName })}
    >
      <MemberCardHeader agent={agent} isLeader={isLeader} />
      <p className="bot-info-note">{t('sidebar.team.modelUnavailable')}</p>
    </div>
  )
}

function MemberModelRow({
  agent,
  sessionKey: _sessionKey,
  link,
  controls,
  isLeader,
  pending,
  refreshToken,
  requestBulk,
}: RowProps) {
  const t = useT()
  const appearance = useResolvedAppearance(agent.id, agent.name)
  const label = t('sidebar.team.memberModel', { name: appearance.displayName })
  const [targetScope, setTargetScope] = useState<MemberScope>('member')
  const lastRefresh = useRef(refreshToken)

  useEffect(() => {
    if (lastRefresh.current === refreshToken) return
    lastRefresh.current = refreshToken
    controls.revalidate()
  }, [refreshToken, controls])

  const { loaded, settings, select, reload, revalidate } = controls
  const view = loaded.status === 'ready' ? loaded.view : null
  const effective = shiftedEntries(view, settings)
  const status = modelListStatus(loaded, () => reload(true))
  const overrideActive = settings.model !== null || settings.thinkingLevel !== null
  const botLevels = view ? thinkingLevelsFor(view, view.defaults.model) : []
  const botEffort = view
    ? shownEffort(
        view.defaults.thinkingLevel,
        null,
        botLevels.map((level) => level.id),
      )
    : null
  const botModelName = view ? modelName(view, view.defaults.model) : ''
  const botEffortLabel = botEffort === null ? '' : modelEffortLabel(botEffort)
  const controlLabel = t('composer.modelAndEffortWith', {
    text: `${effective?.rawName ?? ''} ${effective?.effortLabel ?? ''}`,
  })

  const triggerContent = (
    <>
      {effective?.option?.provider && (
        <ProviderMark id={providerMarkId(effective.option.provider)} size={14} />
      )}
      <span className="control-chip-text">{effective?.rawName}</span>
      <span className="composer-model-effort" data-effort={effective?.effort}>
        {effective?.effortLabel}
      </span>
    </>
  )
  const sourceBadge = (
    <span className="team-info-member-badge" data-source={overrideActive ? 'team' : 'bot'}>
      {overrideActive ? t('models.team.sourceTeam') : t('models.team.sourceBot')}
    </span>
  )
  const usageRing = (
    <ComposerUsageRing
      provider={effective?.option?.provider}
      account={effective?.option?.account}
      identity={effective?.option?.accountIdentity}
    />
  )

  const pickModel = async (ref: string) => {
    if (targetScope === 'all') {
      requestBulk({ kind: 'set', model: ref, effort: null })
      return
    }
    const ok = await select({ model: ref })
    if (ok && (agent.status === 'working' || agent.status === 'thinking')) {
      showToast(t('composer.modelAppliesNextTurn'), undefined, { placement: 'titlebar' })
    }
  }

  const pickEffort = async (level: string | null) => {
    if (targetScope === 'all') {
      requestBulk({ kind: 'effort', effort: level })
      return
    }
    await select({ thinkingLevel: level })
  }

  const handleMenuOpenChange = (next: boolean) => {
    if (!next) return
    revalidate()
    setTargetScope('member')
  }

  const scope: ModelPickerScope<MemberScope> = {
    value: targetScope,
    options: [
      { value: 'member', label: t('models.team.scopeMember') },
      { value: 'all', label: t('models.team.scopeAll') },
    ],
    onPick: (value) => setTargetScope(value),
  }

  const disconnectedReason = controls.access.model.ok
    ? t('models.connectToChange')
    : controls.access.model.reason

  return (
    <div className="team-info-member-model" role="group" aria-label={label}>
      <MemberCardHeader agent={agent} isLeader={isLeader} />
      {!link.connected ? (
        <div className="team-info-member-model-row">
          <Hint label={disconnectedReason} side="top">
            <button
              type="button"
              className="control-chip team-info-member-model-trigger"
              aria-label={`${controlLabel}. ${disconnectedReason}`}
              aria-disabled="true"
            >
              {triggerContent}
            </button>
          </Hint>
          {sourceBadge}
          {usageRing}
        </div>
      ) : loaded.status === 'loading' ? (
        <p className="bot-info-note">{t('models.loadingModels')}</p>
      ) : loaded.status === 'failed' ? (
        <div className="team-info-member-model-error">
          <p className="bot-info-note" role="alert" data-tone="danger">
            {loaded.error}
          </p>
          <button type="button" className="text-button" data-size="sm" onClick={() => reload(true)}>
            {t('common.retry')}
          </button>
        </div>
      ) : (
        <>
          <div className="team-info-member-model-row">
            <ModelPicker
              models={view?.models ?? []}
              current={{
                name: effective?.rawName ?? '',
                effort: effective?.effortLabel ?? '',
                ...(effective?.effort ? { effortId: effective.effort } : {}),
                ...(effective?.option?.provider ? { provider: effective.option.provider } : {}),
                ...(effective?.option?.account ? { account: effective.option.account } : {}),
                ...(effective?.option?.accountIdentity
                  ? { accountIdentity: effective.option.accountIdentity }
                  : {}),
              }}
              selectedRef={effective?.shownRef ?? null}
              follow={
                overrideActive
                  ? {
                      label: t('composer.followBotModel'),
                      detail: `${botModelName} ${botEffortLabel}`,
                      onPick: () => {
                        void select({ model: null, thinkingLevel: null })
                      },
                    }
                  : undefined
              }
              effort={{
                levels: effective?.levels ?? [],
                value: settings.thinkingLevel,
                onPick: (level) => {
                  void pickEffort(level)
                },
              }}
              scope={scope}
              status={status}
              checkingAgain={controls.checkingAgain}
              saving={(loaded.status === 'ready' && loaded.saving) || pending}
              onPickModel={(ref) => {
                void pickModel(ref)
              }}
              onCheckAgain={controls.checkAgain}
              onOpenSettings={
                needsModelSetup(view) ? () => requestOpenSettings('account') : undefined
              }
              trigger={
                <button
                  type="button"
                  className="control-chip team-info-member-model-trigger"
                  data-tone={status?.tone === 'error' ? 'warning' : undefined}
                  aria-label={controlLabel}
                >
                  {triggerContent}
                </button>
              }
              onOpenChange={handleMenuOpenChange}
              align="end"
              side="bottom"
            />
            {sourceBadge}
            {usageRing}
          </div>
          {controls.error && (
            <p className="bot-info-note" role="alert" data-tone="danger">
              {controls.error}
            </p>
          )}
        </>
      )}
    </div>
  )
}

function ConnectedMemberRow(props: Omit<RowProps, 'controls'>) {
  const controls = useChatControls(props.agent.id, props.sessionKey, props.link)
  return <MemberModelRow {...props} controls={controls} />
}

export function TeamModelsPanel({ group, members, link }: TeamModelsPanelProps) {
  const t = useT()
  const container = usePortalContainer()
  const { store } = useAssistant()
  const applyFeature = useServerFeature(MODEL_APPLY_FEATURE)
  const targets: MemberTarget[] = members.map((agent) => ({
    agent,
    sessionKey: teamMemberModelKey(group, agent.id),
  }))
  const allKeysAvailable =
    targets.length > 0 && targets.every((target) => target.sessionKey !== null)
  const keyedTargets = targets.filter((target): target is KeyedTarget => target.sessionKey !== null)
  const primary = targets[0]
  const primaryKey = primary?.sessionKey ?? null
  const primaryAgentId = primaryKey !== null && primary ? primary.agent.id : null
  const primaryControls = useChatControls(primaryAgentId, primaryKey, link)
  const [pending, setPending] = useState(false)
  const pendingRef = useRef(false)
  const [summary, setSummary] = useState<BulkSummary | null>(null)
  const [confirm, setConfirm] = useState<BulkAction | null>(null)
  const [applyOpen, setApplyOpen] = useState(false)
  const [applyEffort, setApplyEffort] = useState<string | null>(null)
  const [refreshToken, setRefreshToken] = useState(0)

  const primaryView = primaryControls.loaded.status === 'ready' ? primaryControls.loaded.view : null
  const primaryStatus = modelListStatus(primaryControls.loaded, () => primaryControls.reload(true))
  const primaryModelsFailing =
    primaryControls.loaded.status === 'failed' || primaryStatus?.tone === 'error'
  const applyDisabled =
    !link.connected ||
    !allKeysAvailable ||
    pending ||
    primaryControls.loaded.status !== 'ready' ||
    primaryModelsFailing ||
    primaryView === null
  const primaryEffective = primaryView
    ? shiftedEntries(primaryView, primaryControls.settings)
    : null

  const requestBulk = (action: BulkAction) => {
    if (pendingRef.current) return
    setApplyOpen(false)
    setConfirm(action)
  }

  const executeBulk = async (
    action: BulkAction,
    actionTargets: KeyedTarget[],
    merge?: BulkSummary,
  ) => {
    if (pendingRef.current || actionTargets.length === 0) return
    pendingRef.current = true
    setPending(true)
    if (merge === undefined) setSummary(null)
    let applied = 0
    let cleared = 0
    let failed: BulkFailure[] = []
    try {
      if (
        applyFeature.kind === 'ready' &&
        action.kind !== 'effort' &&
        actionTargets.length <= MODEL_APPLY_CONVERSATIONS_MAX
      ) {
        let result: ModelApplyResult
        try {
          result = await store.applyModel({
            scope: 'overrides',
            sessionKeys: actionTargets.map((target) => target.sessionKey),
            model: action.kind === 'set' ? action.model : null,
            effort: action.kind === 'set' ? action.effort : null,
          })
        } catch (error) {
          result = { ok: false, error: errorText(error) }
        }
        if (result.ok && result.scope === 'overrides') {
          if (action.kind === 'set') applied = result.changed
          else cleared = result.changed
        } else {
          const failure = result.ok ? 'Invalid model change' : result.error
          failed = actionTargets.map((target) => ({
            agentId: target.agent.id,
            name: displayNameOf(target.agent),
            error: failure,
          }))
        }
      } else {
        const patch: SettingsPatch =
          action.kind === 'set'
            ? { model: action.model, thinkingLevel: action.effort }
            : action.kind === 'clear'
              ? { model: null, thinkingLevel: null }
              : { thinkingLevel: action.effort }
        for (const target of actionTargets) {
          try {
            const result = await store.patchSession(target.sessionKey, patch)
            if (!result.ok) {
              failed.push({
                agentId: target.agent.id,
                name: displayNameOf(target.agent),
                error: result.error,
              })
              continue
            }
            if (action.kind === 'clear') cleared += 1
            else applied += 1
          } catch (error) {
            failed.push({
              agentId: target.agent.id,
              name: displayNameOf(target.agent),
              error: errorText(error),
            })
          }
        }
      }
    } finally {
      setSummary({
        action,
        applied: (merge?.applied ?? 0) + applied,
        cleared: (merge?.cleared ?? 0) + cleared,
        failed,
      })
      setRefreshToken((token) => token + 1)
      pendingRef.current = false
      setPending(false)
      setConfirm(null)
    }
  }

  const runConfirm = () => {
    if (!confirm || pendingRef.current) return
    void executeBulk(confirm, keyedTargets)
  }

  const retryFailed = () => {
    if (!summary || summary.failed.length === 0 || pendingRef.current) return
    const failedIds = new Set(summary.failed.map((failure) => failure.agentId))
    const retryTargets = keyedTargets.filter((target) => failedIds.has(target.agent.id))
    void executeBulk(summary.action, retryTargets, summary)
  }

  const handleApplyOpenChange = (next: boolean) => {
    if (pendingRef.current) return
    setApplyOpen(next)
    if (next) {
      setApplyEffort(null)
      primaryControls.revalidate()
    }
  }

  const confirmTitle =
    confirm?.kind === 'clear' ? t('models.team.applyClearTitle') : t('models.team.applyTitle')
  const confirmBody =
    confirm === null
      ? ''
      : confirm.kind === 'set'
        ? t('models.team.applySetBody', {
            model: primaryView ? modelName(primaryView, confirm.model) : confirm.model,
            effort: effortText(t, confirm.effort),
          })
        : confirm.kind === 'effort'
          ? t('models.team.applyEffortBody', { effort: effortText(t, confirm.effort) })
          : t('models.team.applyClearBody')
  const confirmLabel =
    confirm?.kind === 'clear' ? t('models.team.clearConfirm') : t('models.team.applyConfirm')

  const applyTrigger = (
    <button type="button" className="text-button" data-variant="primary">
      {t('models.team.applyToAll')}
    </button>
  )

  return (
    <div className="team-info-models">
      <div className="team-info-models-apply">
        <div className="team-info-models-apply-action">
          {applyDisabled ? (
            <button type="button" className="text-button" data-variant="primary" disabled>
              {t('models.team.applyToAll')}
            </button>
          ) : (
            <ModelPicker
              models={primaryView?.models ?? []}
              showCurrent={false}
              selectedRef={null}
              follow={{
                label: t('models.team.followEachBot'),
                onPick: () => requestBulk({ kind: 'clear' }),
              }}
              effort={{
                levels: primaryEffective?.levels ?? [],
                value: applyEffort,
                onPick: (level) => setApplyEffort(level),
                keepOpen: true,
              }}
              status={primaryStatus}
              checkingAgain={primaryControls.checkingAgain}
              saving={pending}
              onPickModel={(ref) => requestBulk({ kind: 'set', model: ref, effort: applyEffort })}
              onCheckAgain={primaryControls.checkAgain}
              onOpenSettings={
                needsModelSetup(primaryView) ? () => requestOpenSettings('account') : undefined
              }
              trigger={applyTrigger}
              open={applyOpen}
              onOpenChange={handleApplyOpenChange}
              align="end"
              side="bottom"
            />
          )}
        </div>
        {!allKeysAvailable && <p className="bot-info-note">{t('models.team.applyUnavailable')}</p>}
        {summary && (
          <div className="team-info-models-summary" role="status" aria-live="polite">
            {summary.action.kind === 'effort' ? (
              summary.applied > 0 && (
                <p className="bot-info-note">
                  {t('models.team.summaryUpdated', { count: summary.applied })}
                </p>
              )
            ) : (
              <>
                {summary.applied > 0 && (
                  <p className="bot-info-note">
                    {t('models.team.summaryApplied', { count: summary.applied })}
                  </p>
                )}
                {summary.cleared > 0 && (
                  <p className="bot-info-note">
                    {t('models.team.summaryCleared', { count: summary.cleared })}
                  </p>
                )}
              </>
            )}
            {summary.failed.length > 0 && (
              <ul className="team-info-models-failed">
                {summary.failed.map((failure) => (
                  <li key={failure.agentId} className="bot-info-note" data-tone="danger">
                    {t('models.team.failedMember', {
                      name: failure.name,
                      error: failure.error,
                    })}
                  </li>
                ))}
              </ul>
            )}
            {summary.failed.length > 0 && (
              <button
                type="button"
                className="text-button"
                data-size="sm"
                disabled={pending}
                onClick={retryFailed}
              >
                {t('common.retry')}
              </button>
            )}
            <p className="bot-info-note">{t('composer.modelAppliesNextTurn')}</p>
          </div>
        )}
      </div>
      <div className="team-info-member-models">
        {targets.map((target, index) => {
          const isLeader = target.agent.id === group.coordinatorId
          if (target.sessionKey === null) {
            return (
              <UnavailableMemberRow
                key={target.agent.id}
                agent={target.agent}
                isLeader={isLeader}
              />
            )
          }
          if (index === 0) {
            return (
              <MemberModelRow
                key={target.agent.id}
                agent={target.agent}
                sessionKey={target.sessionKey}
                link={link}
                controls={primaryControls}
                isLeader={isLeader}
                pending={pending}
                refreshToken={refreshToken}
                requestBulk={requestBulk}
              />
            )
          }
          return (
            <ConnectedMemberRow
              key={target.agent.id}
              agent={target.agent}
              sessionKey={target.sessionKey}
              link={link}
              isLeader={isLeader}
              pending={pending}
              refreshToken={refreshToken}
              requestBulk={requestBulk}
            />
          )
        })}
      </div>
      <Dialog.Root
        open={confirm !== null}
        onOpenChange={(next) => {
          if (!next && !pending) setConfirm(null)
        }}
      >
        <Dialog.Portal container={container}>
          <Dialog.Overlay className="scrim" data-align="center">
            <Dialog.Content className="confirm-dialog" role="alertdialog">
              <Dialog.Title className="confirm-dialog-title">
                <Icon name="alert" size={16} />
                {confirmTitle}
              </Dialog.Title>
              <Dialog.Description className="confirm-dialog-description">
                {confirmBody}
              </Dialog.Description>
              <div className="confirm-dialog-actions">
                <Dialog.Close asChild>
                  <button type="button" className="text-button" disabled={pending}>
                    {t('common.cancel')}
                  </button>
                </Dialog.Close>
                <button
                  type="button"
                  className="text-button"
                  data-variant="primary"
                  disabled={pending}
                  onClick={runConfirm}
                >
                  {confirmLabel}
                </button>
              </div>
            </Dialog.Content>
          </Dialog.Overlay>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  )
}
