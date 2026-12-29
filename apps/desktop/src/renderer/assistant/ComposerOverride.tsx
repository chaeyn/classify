import * as Dialog from '@radix-ui/react-dialog'
import { useEffect, useState } from 'react'
import {
  compactModelName,
  MANIFEST_DEFAULT_CHAT,
  modelIdName,
  shownEffort,
  shownModelRef,
} from '../../shared/chat-default'
import { needsModelSetup, type ModelPickerScope } from '../../shared/model-picker'
import {
  modelName,
  thinkingLevelsFor,
  type Availability,
  type TaskTierName,
} from '../../shared/session-settings'
import { t, useT, type MessageKey } from '../i18n'
import { ComposerUsageRing } from './ComposerUsageRing'
import { usePortalContainer } from './context'
import { Icon } from './icons'
import { ModelPicker, modelEffortLabel } from './ModelPicker'
import { requestOpenSettings } from './settingsNav'
import { showToast } from './toasts'
import { Hint } from './ui'
import { modelListStatus, type ChatControlsModel, type Loaded } from './useChatControls'
import './composer-override.css'
import './model-menu.css'

type ComposerScope = 'chat' | 'bot'

const TIER_TITLES: Record<TaskTierName, MessageKey> = {
  default: 'composer.defaultTierTitle',
  fast: 'models.task.fast.title',
  standard: 'models.task.standard.title',
  deep: 'models.task.deep.title',
  visual: 'models.task.visual.title',
}

function gateFor(loaded: Loaded, saving = t('common.saving')) {
  return (availability: Availability): Availability => {
    if (loaded.status === 'failed') return { ok: false, reason: loaded.error }
    if (!availability.ok) return availability
    if (loaded.status !== 'ready') return { ok: false, reason: t('composer.loadingSettings') }
    return loaded.saving ? { ok: false, reason: saving } : availability
  }
}

export function ComposerOverride({
  model,
  menuOpen,
  onMenuOpenChange,
  scope = 'composer',
  busy = false,
}: {
  model: ChatControlsModel
  menuOpen?: boolean
  onMenuOpenChange?: (open: boolean) => void
  scope?: 'composer' | 'none'
  busy?: boolean
}) {
  const t = useT()
  const container = usePortalContainer()
  const {
    loaded,
    access,
    settings,
    select,
    selectBot,
    reload,
    revalidate,
    checkAgain,
    checkingAgain,
  } = model
  const [targetScope, setTargetScope] = useState<ComposerScope>('chat')
  const [tierPick, setTierPick] = useState<{ ref: string; tier: TaskTierName } | null>(null)
  const [tierPending, setTierPending] = useState(false)
  const allowBotScope = scope !== 'none'
  const activeScope: ComposerScope = allowBotScope ? targetScope : 'chat'

  useEffect(() => {
    if (menuOpen) {
      setTargetScope('chat')
    }
  }, [menuOpen])

  const gateModel = gateFor(loaded, t('composer.switchingModel'))
  const view = loaded.status === 'ready' ? loaded.view : null
  const defaults = view?.defaults
  const shownRef = view ? shownModelRef(settings.model, defaults?.model ?? null, view.models) : null
  const fallbackRef = settings.model ?? defaults?.model ?? null
  const fallbackName = modelIdName(
    fallbackRef ? fallbackRef.slice(fallbackRef.indexOf('/') + 1) : MANIFEST_DEFAULT_CHAT.slug,
  )

  const chatRawName = view && shownRef ? modelName(view, shownRef) : fallbackName
  const chatLevels = view ? thinkingLevelsFor(view, shownRef) : []
  const chatEffort = shownEffort(
    settings.thinkingLevel,
    defaults?.thinkingLevel ?? null,
    chatLevels.map((level) => level.id),
  )
  const chatEffortLabel = modelEffortLabel(chatEffort)
  const chatName = compactModelName(chatRawName)
  const shownOption = view?.models.find((option) => option.ref === shownRef)
  const ring = (
    <ComposerUsageRing
      provider={shownOption?.provider}
      account={shownOption?.account}
      identity={shownOption?.accountIdentity}
    />
  )
  const label = t('composer.modelAndEffortWith', { text: `${chatName} ${chatEffortLabel}` })

  const effectiveRef = activeScope === 'bot' ? (defaults?.model ?? shownRef) : shownRef
  const pickerRawName = view && effectiveRef ? modelName(view, effectiveRef) : fallbackName
  const pickerLevels = view ? thinkingLevelsFor(view, effectiveRef) : []
  const pickerEffort =
    activeScope === 'bot'
      ? shownEffort(
          defaults?.thinkingLevel ?? null,
          null,
          pickerLevels.map((level) => level.id),
        )
      : shownEffort(
          settings.thinkingLevel,
          defaults?.thinkingLevel ?? null,
          pickerLevels.map((level) => level.id),
        )
  const pickerEffortLabel = modelEffortLabel(pickerEffort)
  const pickerOption = view?.models.find((option) => option.ref === effectiveRef)
  const selectedRef = activeScope === 'bot' ? (defaults?.model ?? shownRef) : shownRef
  const effortValue =
    activeScope === 'bot' ? (defaults?.thinkingLevel ?? null) : settings.thinkingLevel

  const overrideActive = settings.model !== null || settings.thinkingLevel !== null
  const botLevels = view ? thinkingLevelsFor(view, defaults?.model ?? null) : []
  const botEffort = shownEffort(
    defaults?.thinkingLevel ?? null,
    null,
    botLevels.map((level) => level.id),
  )
  const botModelName = view ? modelName(view, defaults?.model ?? null) : fallbackName
  const status = modelListStatus(loaded, () => reload(true))
  const availability =
    status?.tone === 'error' && access.model.ok ? access.model : gateModel(access.model)
  const chip = (
    <>
      <span className="control-chip-text">{chatName}</span>
      <span className="composer-model-effort" data-effort={chatEffort}>
        {chatEffortLabel}
      </span>
    </>
  )

  const notifyBusy = (ok: boolean) => {
    if (ok && busy) {
      showToast(t('composer.modelAppliesNextTurn'), undefined, { placement: 'titlebar' })
    }
  }

  const pickModel = async (ref: string) => {
    if (activeScope === 'bot') {
      const tier = view?.defaults.tier ?? null
      if (tier) {
        setTierPick({ ref, tier })
        return
      }
      notifyBusy(await selectBot({ model: ref }))
      return
    }
    notifyBusy(await select({ model: ref }))
  }

  const pickEffort = async (level: string | null) => {
    const ok =
      activeScope === 'bot'
        ? await selectBot({ thinkingLevel: level })
        : await select({ thinkingLevel: level })
    notifyBusy(ok)
  }

  const followBot = async () => {
    notifyBusy(await select({ model: null, thinkingLevel: null }))
  }

  const confirmTierPick = async () => {
    if (!tierPick || tierPending) return
    const ref = tierPick.ref
    setTierPending(true)
    const ok = await selectBot({ model: ref })
    setTierPending(false)
    setTierPick(null)
    notifyBusy(ok)
  }

  const handleMenuOpenChange = (next: boolean) => {
    if (next) {
      revalidate()
      setTargetScope('chat')
    }
    onMenuOpenChange?.(next)
  }

  const pickerScope: ModelPickerScope<ComposerScope> | undefined = allowBotScope
    ? {
        value: targetScope,
        options: [
          {
            value: 'chat',
            label: t('composer.scopeChat'),
            title: t('composer.scopeChatHint'),
          },
          {
            value: 'bot',
            label: t('composer.scopeBot'),
            title: t('composer.scopeBotHint'),
          },
        ],
        onPick: (value) => setTargetScope(value),
      }
    : undefined

  const control = !availability.ok ? (
    <Hint label={availability.reason} side="top">
      <button
        type="button"
        className="control-chip"
        data-tone={status?.tone === 'error' ? 'warning' : undefined}
        aria-label={`${label}. ${availability.reason}`}
        aria-disabled="true"
      >
        {chip}
      </button>
    </Hint>
  ) : (
    <ModelPicker
      models={view?.models ?? []}
      current={{
        name: pickerRawName,
        effort: pickerEffortLabel,
        effortId: pickerEffort,
        ...(pickerOption?.provider ? { provider: pickerOption.provider } : {}),
        ...(pickerOption?.account ? { account: pickerOption.account } : {}),
        ...(pickerOption?.accountIdentity ? { accountIdentity: pickerOption.accountIdentity } : {}),
      }}
      selectedRef={selectedRef}
      follow={
        overrideActive
          ? {
              label: t('composer.followBotModel'),
              detail: `${botModelName} ${modelEffortLabel(botEffort)}`,
              onPick: () => {
                void followBot()
              },
            }
          : undefined
      }
      effort={{
        levels: pickerLevels,
        value: effortValue,
        onPick: (level) => {
          void pickEffort(level)
        },
      }}
      scope={pickerScope}
      status={status}
      checkingAgain={checkingAgain}
      saving={loaded.status === 'ready' && loaded.saving}
      onPickModel={(ref) => {
        void pickModel(ref)
      }}
      onCheckAgain={checkAgain}
      onOpenSettings={needsModelSetup(view) ? () => requestOpenSettings('account') : undefined}
      trigger={
        <button
          type="button"
          className="control-chip"
          data-tone={status?.tone === 'error' ? 'warning' : undefined}
          aria-label={label}
        >
          {chip}
        </button>
      }
      open={menuOpen}
      onOpenChange={handleMenuOpenChange}
      align="end"
      side="top"
    />
  )

  return (
    <div className="composer-model">
      {ring}
      {control}
      <Dialog.Root
        open={tierPick !== null}
        onOpenChange={(next) => {
          if (!next && !tierPending) setTierPick(null)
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
                  <button type="button" className="text-button" disabled={tierPending}>
                    {t('common.cancel')}
                  </button>
                </Dialog.Close>
                <button
                  type="button"
                  className="text-button"
                  disabled={tierPending}
                  onClick={() => {
                    void confirmTierPick()
                  }}
                >
                  {t('composer.tierSwitchConfirm')}
                </button>
              </div>
            </Dialog.Content>
          </Dialog.Overlay>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  )
}
