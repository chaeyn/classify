import * as Dialog from '@radix-ui/react-dialog'
import * as Switch from '@radix-ui/react-switch'
import * as Tabs from '@radix-ui/react-tabs'
import { HANDOFF_MODES, HANDOFF_SECONDS_DEFAULT, type HandoffMode } from '@chaeyn/maru-protocol'
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { Agent } from '../../shared/assistant'
import { DEFAULT_CHOICE } from '../../shared/session-settings'
import type { MemoryItemSummary } from '../../shared/memory'
import type { MemoryType } from '../../shared/memory-layout'
import { useResolvedAppearance } from './botAppearance'
import { AgentAvatar, Avatar } from './Avatar'
import { botComputerStore, isComputerActive, useBotComputerStore } from './botComputerModel'
import { ChoiceMenu } from './ChatControls'
import { useAssistant, useAssistantState, useNow, usePortalContainer } from './context'
import { EditBotDialog } from './EditBotDialog'
import { getHandoffApi } from './handoffClient'
import { loadPinnedBots, pinBot, subscribePinnedBots, unpinBot } from './pinnedBots'
import { RoutineDialog } from './RoutineDialog'
import { RoutineRow } from './RoutineRow'
import { SoulPanel } from './SoulPanel'
import { selectRoutines } from './store'
import type { SettingsSection } from './Sidebar'
import { showToast } from './toasts'
import { IconButton } from './ui'
import { useServerSettings } from './useServerSettings'
import { useServerFeature } from '../update/useServerFeature'
import { useT, type MessageKey } from '../i18n'
import './bot-computer.css'

const WORK_TYPES: readonly { type: MemoryType; label: string }[] = [
  { type: 'work', label: 'work/' },
  { type: 'artifacts-code', label: 'artifacts/code/' },
  { type: 'artifacts-logs', label: 'artifacts/logs/' },
]

type WorkFiles =
  | { readonly status: 'loading' }
  | { readonly status: 'unavailable' }
  | {
      readonly status: 'ready'
      readonly folders: readonly {
        label: string
        items: readonly MemoryItemSummary[]
        gap: boolean
      }[]
    }

function useWorkFiles(agentId: string): WorkFiles {
  const { memory } = useAssistant()
  const [files, setFiles] = useState<WorkFiles>({ status: 'loading' })
  useEffect(() => {
    if (!memory) return
    let cancelled = false
    void Promise.all(WORK_TYPES.map(({ type }) => memory.listByType(agentId, type))).then(
      (lists) => {
        if (cancelled) return
        setFiles({
          status: 'ready',
          folders: WORK_TYPES.map(({ label }, index) => {
            const list = lists[index]
            if (!list || 'error' in list) return { label, items: [], gap: true }
            return {
              label,
              items: list.items.filter((item) => !item.missing),
              gap: list.gap !== null,
            }
          }),
        })
      },
    )
    return () => {
      cancelled = true
    }
  }, [memory, agentId])
  return memory ? files : { status: 'unavailable' }
}

function WorkFilesSection({ agentId }: { agentId: string }) {
  const t = useT()
  const files = useWorkFiles(agentId)
  if (files.status === 'loading')
    return <p className="bot-info-note">{t('sidebar.info.loadingFiles')}</p>
  if (files.status === 'unavailable') {
    return <p className="bot-info-note">{t('sidebar.info.workFilesNeedDesktop')}</p>
  }
  return (
    <ul className="bot-info-folders">
      {files.folders.map((folder) => (
        <li key={folder.label}>
          <span className="bot-info-folder">{folder.label}</span>
          {folder.items.length > 0 ? (
            <ul className="bot-info-files">
              {folder.items.map((item) => (
                <li key={item.name}>{item.name}</li>
              ))}
            </ul>
          ) : (
            <span className="bot-info-note">
              {folder.gap ? t('sidebar.info.folderUnlisted') : t('sidebar.info.empty')}
            </span>
          )}
        </li>
      ))}
    </ul>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="bot-info-section" aria-label={title}>
      <h3 className="bot-info-heading">{title}</h3>
      {children}
    </section>
  )
}

function BotRoutines({ agentId }: { agentId: string }) {
  const t = useT()
  const state = useAssistantState()
  const now = useNow(true, 30_000)
  const routines = selectRoutines(state).filter((routine) => routine.agentId === agentId)
  const [creating, setCreating] = useState(false)

  return (
    <Section title={t('sidebar.info.routines')}>
      {routines.length > 0 ? (
        <ul className="rail-list">
          {routines.map((routine) => (
            <RoutineRow key={routine.id} routine={routine} now={now} />
          ))}
        </ul>
      ) : (
        <p className="bot-info-note">{t('sidebar.info.noRoutines')}</p>
      )}
      <button type="button" className="link-button" onClick={() => setCreating(true)}>
        {t('sidebar.info.newRoutine')}
      </button>
      {creating && <RoutineDialog agentId={agentId} onClose={() => setCreating(false)} />}
    </Section>
  )
}

const HANDOFF_LABEL: Record<HandoffMode, MessageKey> = {
  ask: 'sidebar.info.handoffAsk',
  auto: 'sidebar.info.handoffAuto',
  off: 'sidebar.info.handoffOff',
}

type SavedHandoff = {
  readonly from: HandoffMode | undefined
  readonly mode: HandoffMode | undefined
}

function BotHandoff({ agent }: { agent: Agent }) {
  const t = useT()
  const feature = useServerFeature('handoff.answer')
  const { serverSettings = null } = useAssistant()
  const settings = useServerSettings(serverSettings)
  const [saved, setSaved] = useState<SavedHandoff | null>(null)
  const [saving, setSaving] = useState(false)
  const [savedCountdown, setSavedCountdown] = useState<{
    readonly from: false | undefined
    readonly on: boolean
  } | null>(null)
  const holdFeature = useServerFeature('handoff.hold')
  const api = getHandoffApi()
  if (feature.kind === 'missing' || !api) return null
  const mode = saved && saved.from === agent.handoff ? saved.mode : agent.handoff
  const fallback =
    settings.state === 'ready' || settings.state === 'offline'
      ? settings.defaults?.handoff
      : undefined
  const effective = mode ?? fallback
  const countdownLabel = t('sidebar.info.handoffCountdown', {
    seconds:
      settings.state === 'ready' ? settings.defaults.handoffSeconds : HANDOFF_SECONDS_DEFAULT,
  })
  const countdown =
    savedCountdown !== null && savedCountdown.from === agent.handoffCountdown
      ? savedCountdown.on
      : agent.handoffCountdown !== false
  const toggle = async (on: boolean) => {
    setSaving(true)
    const result = await api.setCountdown(agent.id, on)
    setSaving(false)
    if (result.ok) setSavedCountdown({ from: agent.handoffCountdown, on: result.value })
    else {
      showToast(t('system.defaults.couldntSave', { error: result.error }), undefined, {
        tone: 'error',
      })
    }
  }
  const select = async (id: string) => {
    setSaving(true)
    const result = await api.setMode(agent.id, HANDOFF_MODES.find((known) => known === id) ?? null)
    setSaving(false)
    if (result.ok) setSaved({ from: agent.handoff, mode: result.value ?? undefined })
    else {
      showToast(t('system.defaults.couldntSave', { error: result.error }), undefined, {
        tone: 'error',
      })
    }
  }
  return (
    <Section title={t('sidebar.info.handoff')}>
      <ChoiceMenu
        name={t('sidebar.info.handoffName')}
        text={t(mode ? HANDOFF_LABEL[mode] : 'sidebar.info.handoffDefault')}
        availability={
          feature.kind === 'checking'
            ? { ok: false, reason: t('common.loading') }
            : saving
              ? { ok: false, reason: t('common.saving') }
              : { ok: true }
        }
        items={[
          {
            id: DEFAULT_CHOICE,
            label: t('sidebar.info.handoffDefault'),
            ...(fallback ? { detail: t(HANDOFF_LABEL[fallback]) } : {}),
          },
          ...HANDOFF_MODES.map((known) => ({ id: known, label: t(HANDOFF_LABEL[known]) })),
        ]}
        value={mode ?? DEFAULT_CHOICE}
        align="start"
        side="bottom"
        onSelect={(id) => void select(id)}
      />
      {holdFeature.kind === 'ready' && (effective ?? 'ask') === 'ask' && (
        <div className="bot-info-pin">
          <span>{countdownLabel}</span>
          <Switch.Root
            className="switch"
            checked={countdown}
            disabled={saving}
            onCheckedChange={(on) => void toggle(on)}
            aria-label={countdownLabel}
          >
            <Switch.Thumb className="switch-thumb" />
          </Switch.Root>
        </div>
      )}
    </Section>
  )
}

export function BotInfoRail({
  agent,
  onClose,
  onOpenMemory,
}: {
  agent: Agent
  onClose(): void
  onOpenMemory(): void
}) {
  const t = useT()
  const state = useAssistantState()
  const appearance = useResolvedAppearance(agent.id, agent.name)
  const { view, workers } = useBotComputerStore()
  const computerActive = isComputerActive(agent, Object.values(state.runs), workers[agent.id] ?? [])
  const previewOpen = view?.agentId === agent.id
  const computerStatus = t(computerActive ? 'work.computer.inUse' : 'sidebar.info.computerIdle')
  const [editing, setEditing] = useState(false)

  return (
    <aside
      id="bot-info-rail"
      className="right-rail bot-info-rail"
      data-avatar-gaze-agent={agent.id}
      aria-labelledby="bot-info-rail-name"
    >
      <header className="bot-info-rail-header">
        <IconButton label={t('sidebar.info.close')} icon="close" iconSize={14} onClick={onClose} />
        <Avatar appearance={appearance} size="xl" variant="animated-character" />
        <div className="bot-info-rail-names">
          <h2 id="bot-info-rail-name">{appearance.displayName}</h2>
          <IconButton
            label={t('sidebar.editBot')}
            icon="edit"
            iconSize={14}
            size="sm"
            onClick={() => setEditing(true)}
          />
        </div>
        {agent.title && <p className="bot-info-title">{agent.title}</p>}
      </header>
      <Tabs.Root className="rail-tabs" defaultValue="activity">
        <Tabs.List className="bot-info-rail-tabs" aria-label={t('sidebar.botInfo')}>
          <Tabs.Trigger value="activity">{t('sidebar.info.activity')}</Tabs.Trigger>
          <Tabs.Trigger value="library">{t('composer.library')}</Tabs.Trigger>
          <Tabs.Trigger value="soul">{t('sidebar.info.soul')}</Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content className="rail-scroll bot-info-rail-content" value="activity">
          <BotRoutines agentId={agent.id} />
          <Section title={t('work.computer.kicker')}>
            <div className="bot-info-computer">
              <div>
                <div>{t('sidebar.info.botComputer')}</div>
                <span className="bot-info-note">{computerStatus}</span>
              </div>
              <IconButton
                label={
                  computerActive
                    ? t(previewOpen ? 'work.computer.hide' : 'work.computer.showPreview')
                    : computerStatus
                }
                icon="computer"
                iconSize={16}
                disabled={!computerActive}
                aria-pressed={previewOpen}
                onClick={() => botComputerStore.togglePreview(agent.id)}
              />
            </div>
          </Section>
          <Section title={t('sidebar.info.voiceChat')}>
            <p className="bot-info-note">{t('sidebar.info.voiceChatSoon')}</p>
          </Section>
        </Tabs.Content>
        <Tabs.Content className="rail-scroll bot-info-rail-content" value="library">
          <Section title={t('sidebar.info.workFiles')}>
            <WorkFilesSection agentId={agent.id} />
          </Section>
          <Section title={t('sidebar.info.memory')}>
            <button type="button" className="link-button" onClick={onOpenMemory}>
              {t('sidebar.info.openMemory')}
            </button>
          </Section>
        </Tabs.Content>
        <Tabs.Content className="rail-scroll bot-info-rail-content" value="soul">
          <BotHandoff agent={agent} />
          <Section title={t('sidebar.info.soul')}>
            <SoulPanel bot={agent.id} />
          </Section>
        </Tabs.Content>
      </Tabs.Root>
      {editing && <EditBotDialog agent={agent} onClose={() => setEditing(false)} />}
    </aside>
  )
}

export function BotInfo({
  agent,
  onClose,
  onOpenSettings,
}: {
  agent: Agent
  onClose(): void
  onOpenSettings(section: SettingsSection, memoryAgentId?: string): void
}) {
  const t = useT()
  const container = usePortalContainer()
  const appearance = useResolvedAppearance(agent.id, agent.name)
  const pinnedIds = useSyncExternalStore(subscribePinnedBots, loadPinnedBots, loadPinnedBots)
  const pinned = pinnedIds.includes(agent.id)
  const [editing, setEditing] = useState(false)

  const openMemory = () => {
    onClose()
    onOpenSettings('memory', agent.id)
  }

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal container={container}>
        <Dialog.Overlay className="scrim" data-align="center">
          <Dialog.Content className="modal bot-info" aria-describedby={undefined}>
            <header className="modal-header">
              <Dialog.Title className="modal-title">{t('sidebar.botInfo')}</Dialog.Title>
              <Dialog.Close asChild>
                <IconButton label={t('sidebar.info.close')} icon="close" iconSize={16} />
              </Dialog.Close>
            </header>
            <div className="bot-info-body">
              <div className="bot-info-identity">
                <span className="bot-avatar-frame">
                  <AgentAvatar id={agent.id} name={agent.name} size="lg" />
                </span>
                <div className="bot-info-names">
                  <span className="bot-info-name-row">
                    <span className="bot-info-name">{appearance.displayName}</span>
                    <IconButton
                      label={t('sidebar.editBot')}
                      icon="edit"
                      iconSize={14}
                      size="sm"
                      onClick={() => setEditing(true)}
                    />
                  </span>
                  {agent.title ? <span className="bot-info-title">{agent.title}</span> : null}
                </div>
              </div>
              <div className="bot-info-pin">
                <span>{t('sidebar.info.pinned')}</span>
                <Switch.Root
                  className="switch"
                  checked={pinned}
                  onCheckedChange={(next) => (next ? pinBot(agent.id) : unpinBot(agent.id))}
                  aria-label={t('sidebar.info.pinned')}
                >
                  <Switch.Thumb className="switch-thumb" />
                </Switch.Root>
              </div>

              <Section title={t('sidebar.info.memory')}>
                <p className="bot-info-note">{t('sidebar.info.memoryNote')}</p>
                <button type="button" className="link-button" onClick={openMemory}>
                  {t('sidebar.info.openMemory')}
                </button>
              </Section>

              <BotRoutines key={agent.id} agentId={agent.id} />

              <Section title={t('sidebar.info.workFiles')}>
                <WorkFilesSection agentId={agent.id} />
              </Section>

              <Section title={t('sidebar.info.skills')}>
                <p className="bot-info-note">{t('sidebar.info.skillsNote')}</p>
                <button
                  type="button"
                  className="link-button"
                  onClick={() => {
                    onClose()
                    onOpenSettings('account')
                  }}
                >
                  {t('sidebar.info.openAccountSettings')}
                </button>
              </Section>
            </div>
            {editing && <EditBotDialog agent={agent} onClose={() => setEditing(false)} />}
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
