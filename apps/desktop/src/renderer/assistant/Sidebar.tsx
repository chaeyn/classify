import { CompactTitle } from './CompactTitle'
import * as Collapsible from '@radix-ui/react-collapsible'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import {
  createElement,
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { avatarColor } from '../../shared/bot-appearance'
import { mainSessionKey, type Agent, type Session } from '../../shared/assistant'
import {
  normalizeTeamMembers,
  parseTeamSessionKey,
  type BotTeam,
} from '../../shared/teamModel'
import { useResolvedAppearance } from './botAppearance'
import {
  loadBotOrder,
  mergeReorderedIds,
  moveIdBy,
  orderBots,
  reorderIds,
  saveBotOrder,
  subscribeBotOrder,
  type BotDropPosition,
} from './botOrder'
import {
  botPresence,
  useBotRunningStart,
  useBotRunningSummary,
  useBotWorking,
  useTeamRunningStart,
  useTeamRunningSummary,
} from './avatarActivity'
import { AgentAvatar, CountBadge } from './Avatar'
import { TeamAvatarTile } from './AvatarStack'
import {
  shortcutLabel,
  useAssistant,
  useNow,
  usePortalContainer,
  useSteadyAssistantState,
} from './context'
import { PointerMenuAnchor } from './PointerMenuAnchor'
import { formatDuration } from './format'
import { DeleteBotDialog } from './DeleteBotDialog'
import { BotStatusMark } from './BotComputer'
import { StatusMark, type ActiveBotStatus } from './StatusMark'
import { TEAM_STATUS_LABEL, useTeamBotStatus } from './teamRowStatus'
import { useDialogModule } from './useDialogModule'
import { bindConnectAppsNav, type ConnectAppsTarget } from './connectAppsNav'
import { attentionCount } from './connect-apps'
const loadConnectApps = () => import('./ConnectApps').then((mod) => mod.ConnectAppsDialog)
const EditBotDialog = lazy(() =>
  import('./EditBotDialog').then((mod) => ({ default: mod.EditBotDialog })),
)
import { loadBotTeams, loadPendingBotTeams, subscribeBotTeams } from './teams'
import { loadTeamOrder, orderTeams, saveTeamOrder, subscribeTeamOrder } from './teamOrder'
import { revealChatPane } from '../workspace/workspaceStore'
import { useCallPresence } from '../voice/callPresence'
import { callAgentId } from '../voice/call/callView'
import { CallIndicator } from '../voice/call/CallIndicator'
import {
  hideBot,
  loadHiddenBots,
  saveHiddenBots,
  subscribeHiddenBots,
  unhideBot,
} from './hiddenBots'
import { Icon } from './icons'
import { SidebarUpdateButton } from './SidebarUpdateButton'
import { ManageTeamDialog } from './ManageTeamDialog'
import { setAgentMuted, setGroupMuted, useNotificationSettings } from './notificationPrefs'
import { NewTeamDialog } from './NewTeamDialog'
import { updateTeamOptimistic } from './teamMutations'
import { loadPinnedBots, pinBot, savePinnedBots, subscribePinnedBots, unpinBot } from './pinnedBots'
import { PanelResizeHandle } from './PanelResizeHandle'
import { useServerConnectors, useServerConnectorsApi } from './useServerConnectors'
import { rosterLayout, type RosterLayout } from './rosterLayout'
import { sidebarScrollVelocity } from './sidebarDragScroll'
import { selectAgentPending, selectAgents } from './store'
import { UpdateNeeded } from '../update/UpdateNeeded'
import { useServerFeature } from '../update/useServerFeature'
import { resolveTheme, sidebarSurfaceColor, useAppearance } from './settings'
import { Hint, IconButton } from './ui'
import { t as translate, useT, type T } from '../i18n'
import { useJobSubtitles } from './useJobSubtitles'
import './sidebar-account-menu.css'
import { demoAccountName } from './demoMode'
import { useServerDevices } from './useServerDevices'
import { useApprovals } from '../approvals/useApprovals'
import { bindNewTeamNav } from './settingsNav'
import { personDisplayName } from '../../shared/person-name'
import { selfDeviceName } from '../../shared/server-devices'
import { useLocalAccountName, usePersonName } from './usePersonName'

export type SettingsSection =
  | 'general'
  | 'notifications'
  | 'connection'
  | 'account'
  | 'memory'
  | 'keys'
  | 'workspaces'
  | 'devices'
  | 'import'
  | 'cleanup'
  | 'usage'
  | 'updates'

type Props = {
  collapsed: boolean
  onOpenSettings(section: SettingsSection): void
  onOpenBotInfo?(agentId: string): void
  onOpenQuickChat?(agentId: string): void
  onNewBot?(): void
  onDesignBots?(): void
  width: number
  widthMin: number
  widthMax: number
  onWidthChange(width: number): void
  onWidthReset(): void
  onCollapseToRail(): void
  onResizeDragChange(dragging: boolean): void
}

function deleteDisabledReason(agent: Agent, serverConnected: boolean, t: T): string | null {
  if (agent.isDefault) return t('sidebar.deleteDefaultBot')
  if (!serverConnected) return t('sidebar.deleteNeedsServer')
  return null
}

function botLabel(
  name: string,
  agent: Agent,
  working: boolean,
  summary: string | null = null,
  elapsed: string | null = null,
): string {
  const action = botPresence(agent, working, summary)
  const parts = [name]
  if (agent.title) parts.push(agent.title)
  if (action) parts.push(action)
  if (working && elapsed) parts.push(elapsed)
  if (agent.unread) parts.push(translate('sidebar.unreadCount', { count: agent.unread }))
  return parts.join(', ')
}

function railTooltip(
  name: string,
  agent: Agent,
  working: boolean,
  subtitle: string | null = null,
  summary: string | null = null,
  elapsed: string | null = null,
): string {
  const action = botPresence(agent, working, summary)
  if (action) return elapsed ? `${name} · ${action} ${elapsed}` : `${name} · ${action}`
  if (subtitle) return `${name} · ${subtitle}`
  return name
}

function elapsedLabel(startedAt: number | null, now: number): string | null {
  return startedAt === null ? null : formatDuration(Math.max(0, now - startedAt))
}

function mainPreview(sessions: readonly Session[], agentId: string): string {
  return sessions.find((session) => session.key === mainSessionKey(agentId))?.preview ?? ''
}

function teamUnread(
  sessions: readonly Session[],
  sessionKey: string,
  openKey: string | null,
): number {
  if (sessionKey === openKey) return 0
  return sessions.find((session) => session.key === sessionKey)?.unreadCount ?? 0
}

function useUnreadBadgeCount(agentId: string, unread: number): number {
  const muted = useNotificationSettings().mutedBots.includes(agentId)
  return muted ? 0 : unread
}

const BOT_DRAG_MIME = 'application/x-classify-bot'
const TEAM_DRAG_MIME = 'application/x-classify-team'
const SIDEBAR_SECTION_DRAG_MIME = 'application/x-classify-sidebar-section'
const SIDEBAR_FIRST_SECTION_KEY = 'maru.sidebar-first-section'
const DROP_ROW_SELECTOR = '[data-bot-section], [data-team-id], [data-hidden-drop]'

type BotSection = 'pinned' | 'unpinned' | 'hidden'
type SidebarSection = 'created' | 'groups'

type DragPayload = {
  section: BotSection
  agentId: string
}

type RowDropZone = BotDropPosition | 'add'

type BotDropTarget = DragPayload & { position: RowDropZone }

type TeamDropTarget = {
  teamId: string
  position: RowDropZone
}

type DropTargetAtPointer =
  | { kind: 'bot'; section: BotSection; agentId: string; zone: RowDropZone }
  | { kind: 'team'; teamId: string }
  | { kind: 'hidden-header' }

type BotReorderProps = {
  section: BotSection
  agentId: string
  dragging: boolean
  dropPosition?: RowDropZone
  onDragStart(event: DragEvent<HTMLButtonElement>): void
  onDragOver(event: DragEvent<HTMLButtonElement>): void
  onDragLeave(event: DragEvent<HTMLButtonElement>): void
  onDrop(event: DragEvent<HTMLButtonElement>): void
  onDragEnd(): void
  onKeyDown(event: KeyboardEvent<HTMLButtonElement>): void
}

type TeamRowDragProps = {
  dragging: boolean
  dropPosition?: RowDropZone
  onDragStart(event: DragEvent<HTMLButtonElement>): void
  onDragOver(event: DragEvent<HTMLButtonElement>): void
  onDragLeave(event: DragEvent<HTMLButtonElement>): void
  onDrop(event: DragEvent<HTMLButtonElement>): void
  onDragEnd(): void
  onKeyDown(event: KeyboardEvent<HTMLButtonElement>): void
}

function botDropZoneForRect(
  section: BotSection,
  layout: RosterLayout,
  rect: { left: number; width: number; top: number; height: number },
  clientX: number,
  clientY: number,
): RowDropZone {
  if (section === 'pinned' && layout !== 'rail') {
    const edge = rect.width / 3
    const x = clientX - rect.left
    if (x < edge) return 'before'
    if (x > rect.width - edge) return 'after'
    return 'add'
  }
  const edge = rect.height / 3
  const y = clientY - rect.top
  if (y < edge) return 'before'
  if (y > rect.height - edge) return 'after'
  return 'add'
}

function botDropZone(
  event: DragEvent<HTMLButtonElement>,
  section: BotSection,
  layout: RosterLayout,
): RowDropZone {
  return botDropZoneForRect(
    section,
    layout,
    event.currentTarget.getBoundingClientRect(),
    event.clientX,
    event.clientY,
  )
}

function teamDropPosition(event: DragEvent<HTMLButtonElement>): BotDropPosition {
  const { top, height } = event.currentTarget.getBoundingClientRect()
  return event.clientY - top < height / 2 ? 'before' : 'after'
}

function parseTeamDrag(dataTransfer: DataTransfer | null): string | null {
  const raw = dataTransfer?.getData(TEAM_DRAG_MIME)
  if (!raw) return null
  const id = raw.trim()
  return id || null
}

function crossSectionAllowed(from: BotSection, to: BotSection): boolean {
  return from !== to && (from === 'hidden' || to === 'hidden')
}

function parseDragPayload(dataTransfer: DataTransfer | null): DragPayload | null {
  if (!dataTransfer) return null
  const raw = dataTransfer.getData(BOT_DRAG_MIME)
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    const row = parsed as Record<string, unknown>
    if (
      (row.section !== 'pinned' && row.section !== 'unpinned' && row.section !== 'hidden') ||
      typeof row.agentId !== 'string'
    ) {
      return null
    }
    return { section: row.section, agentId: row.agentId }
  } catch {
    return null
  }
}

function GroupAvatars({
  memberIds,
  agents,
  status,
  statusLabel,
}: {
  memberIds: readonly string[]
  agents: readonly Agent[]
  status?: ActiveBotStatus
  statusLabel?: string
}) {
  return (
    <TeamAvatarTile
      members={memberIds.map((id) => ({
        id,
        name: agents.find((candidate) => candidate.id === id)?.name ?? id,
      }))}
      status={status}
      statusLabel={statusLabel}
    />
  )
}

function GroupRow({
  group,
  agents,
  pending,
  selected,
  unread,
  layout,
  drag,
  onSelect,
  onEdit,
  onDelete,
}: {
  group: BotTeam
  agents: readonly Agent[]
  pending: boolean
  selected: boolean
  unread: number
  layout: RosterLayout
  drag: TeamRowDragProps
  onSelect(): void
  onEdit(): void
  onDelete(): void
}) {
  const t = useT()
  const container = usePortalContainer()
  const [menuOpen, setMenuOpen] = useState(false)
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null)
  const muted = useNotificationSettings().mutedTeams.includes(group.sessionKey)
  const status = useTeamBotStatus(group.memberIds, agents)
  const statusLabel = status === 'idle' ? null : t(TEAM_STATUS_LABEL[status])
  const working = status === 'working'
  const startedAt = useTeamRunningStart(group.memberIds)
  const runningSummary = useTeamRunningSummary(group.memberIds, agents)
  const now = useNow(working, 1000)
  const elapsed = working ? elapsedLabel(startedAt, now) : null
  const memberActivity =
    agents
      .find((agent) => group.memberIds.includes(agent.id) && agent.activity?.trim())
      ?.activity?.trim() ?? null
  const activity = working ? (runningSummary ?? memberActivity) : null
  const memberNames = group.memberIds
    .map((id) => agents.find((agent) => agent.id === id)?.name ?? id)
    .join(', ')
  const compact = layout === 'rail'
  const labelParts = [group.name]
  if (statusLabel) labelParts.push(statusLabel)
  if (activity) labelParts.push(activity)
  if (elapsed) labelParts.push(elapsed)
  const rowLabel = labelParts.join(', ')
  const baseHint = compact
    ? memberNames
      ? `${group.name} · ${memberNames}`
      : group.name
    : memberNames
  const workHint = working
    ? [activity, elapsed].filter((part): part is string => part !== null).join(' ')
    : null
  const hintLabel = workHint ? (baseHint ? `${baseHint} · ${workHint}` : workHint) : baseHint

  return (
    <>
      <span
        onContextMenu={(event) => {
          event.preventDefault()
          setAnchor({ x: event.clientX, y: event.clientY })
          setMenuOpen(true)
        }}
      >
        <Hint label={hintLabel} side="right">
          <button
            type="button"
            className={compact ? 'team-row team-row-rail' : 'team-row'}
            draggable
            data-team-id={group.id}
            data-status={status}
            data-pending={pending || undefined}
            data-dragging={drag.dragging || undefined}
            data-drop-target={drag.dropPosition}
            aria-busy={pending || undefined}
            aria-pressed={selected}
            aria-label={rowLabel}
            aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
            onClick={onSelect}
            onDragStart={drag.onDragStart}
            onDragOver={drag.onDragOver}
            onDragLeave={drag.onDragLeave}
            onDrop={drag.onDrop}
            onDragEnd={drag.onDragEnd}
            onKeyDown={drag.onKeyDown}
          >
            <span className={compact ? 'team-rail-avatar' : 'team-row-avatar'}>
              <GroupAvatars
                memberIds={group.memberIds}
                agents={agents}
                status={compact && status !== 'idle' ? status : undefined}
                statusLabel={compact && status !== 'idle' ? (statusLabel ?? undefined) : undefined}
              />
            </span>
            {!compact && <span className="team-row-name">{group.name}</span>}
            {!compact && status !== 'idle' && statusLabel && (
              <StatusMark status={status} label={statusLabel} className="team-status-mark" />
            )}
            <CountBadge count={muted ? 0 : unread} />
          </button>
        </Hint>
      </span>
      <DropdownMenu.Root
        open={menuOpen}
        onOpenChange={(open) => {
          setMenuOpen(open)
          if (!open) setAnchor(null)
        }}
      >
        <DropdownMenu.Trigger asChild>
          <PointerMenuAnchor className="bot-tile-menu-anchor" x={anchor?.x} y={anchor?.y} />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal container={container}>
          <DropdownMenu.Content className="menu" side="bottom" align="start" sideOffset={4}>
            <DropdownMenu.Item className="menu-item" onSelect={onEdit}>
              {t('sidebar.editTeam')}
            </DropdownMenu.Item>
            <DropdownMenu.Item
              className="menu-item"
              onSelect={() => void setGroupMuted(group.sessionKey, !muted)}
            >
              {muted ? t('sidebar.unmuteNotifications') : t('sidebar.muteNotifications')}
            </DropdownMenu.Item>
            <DropdownMenu.Separator className="menu-separator" />
            <DropdownMenu.Item className="menu-item" data-tone="danger" onSelect={onDelete}>
              {t('sidebar.deleteTeam')}
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </>
  )
}

function BotMenu({
  agent,
  pinned,
  hidden,
  serverConnected,
  onQuickChat,
  onEdit,
  onInfo,
  onDelete,
  className,
  children,
}: {
  agent: Agent
  pinned: boolean
  hidden: boolean
  serverConnected: boolean
  onQuickChat?(): void
  onEdit(): void
  onInfo(): void
  onDelete(): void
  className?: string
  children: ReactNode
}) {
  const t = useT()
  const container = usePortalContainer()
  const [menuOpen, setMenuOpen] = useState(false)
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null)
  const deleteReason = deleteDisabledReason(agent, serverConnected, t)
  const muted = useNotificationSettings().mutedBots.includes(agent.id)

  return (
    <>
      <span
        className={className}
        onContextMenu={(event) => {
          event.preventDefault()
          setAnchor({ x: event.clientX, y: event.clientY })
          setMenuOpen(true)
        }}
      >
        {children}
      </span>
      <DropdownMenu.Root
        open={menuOpen}
        onOpenChange={(open) => {
          setMenuOpen(open)
          if (!open) setAnchor(null)
        }}
      >
        <DropdownMenu.Trigger asChild>
          <PointerMenuAnchor className="bot-tile-menu-anchor" x={anchor?.x} y={anchor?.y} />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal container={container}>
          <DropdownMenu.Content className="menu" side="bottom" align="start" sideOffset={4}>
            <DropdownMenu.Item
              className="menu-item"
              onSelect={() => {
                if (pinned) {
                  unpinBot(agent.id)
                  return
                }
                unhideBot(agent.id)
                pinBot(agent.id)
              }}
            >
              {pinned ? t('sidebar.unpin') : t('sidebar.pin')}
            </DropdownMenu.Item>
            {onQuickChat && (
              <DropdownMenu.Item className="menu-item" onSelect={onQuickChat}>
                {t('chat.quick.title')}
              </DropdownMenu.Item>
            )}
            <DropdownMenu.Item
              className="menu-item"
              onSelect={() => {
                if (hidden) {
                  unhideBot(agent.id)
                  return
                }
                unpinBot(agent.id)
                hideBot(agent.id)
              }}
            >
              {hidden ? t('sidebar.showInRoster') : t('sidebar.hideBot')}
            </DropdownMenu.Item>
            <DropdownMenu.Item
              className="menu-item"
              onSelect={() => void setAgentMuted(agent.id, !muted)}
            >
              {muted ? t('sidebar.unmuteNotifications') : t('sidebar.muteNotifications')}
            </DropdownMenu.Item>
            <DropdownMenu.Item className="menu-item" onSelect={onInfo}>
              {t('sidebar.botInfo')}
            </DropdownMenu.Item>
            <DropdownMenu.Item className="menu-item" onSelect={onEdit}>
              {t('sidebar.editBot')}
            </DropdownMenu.Item>
            <DropdownMenu.Separator className="menu-separator" />
            <DropdownMenu.Item
              className="menu-item"
              data-tone="danger"
              disabled={deleteReason !== null}
              title={deleteReason ?? undefined}
              onSelect={onDelete}
            >
              {t('sidebar.deleteBot')}
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </>
  )
}

function PinnedRow({
  agent,
  selected,
  layout,
  serverConnected,
  subtitle,
  reorder,
  onSelect,
  onQuickChat,
  onEdit,
  onInfo,
  onDelete,
}: {
  agent: Agent
  selected: boolean
  layout: RosterLayout
  serverConnected: boolean
  subtitle: string | null
  reorder: BotReorderProps
  onSelect(): void
  onQuickChat?(): void
  onEdit(): void
  onInfo(): void
  onDelete(): void
}) {
  const state = useSteadyAssistantState()
  const pending = selectAgentPending(state, agent.id)
  const appearance = useResolvedAppearance(agent.id, agent.name)
  const badgeCount = useUnreadBadgeCount(agent.id, agent.unread)
  const working = useBotWorking(agent.id)
  const summary = useBotRunningSummary(agent)
  const startedAt = useBotRunningStart(agent.id)
  const now = useNow(working, 1000)
  const elapsed = working ? elapsedLabel(startedAt, now) : null
  const action = botPresence(agent, working, summary)
  const actionText = action && elapsed ? `${action} ${elapsed}` : action
  const hover =
    layout === 'rail'
      ? railTooltip(appearance.displayName, agent, working, subtitle, summary, elapsed)
      : (actionText ?? appearance.displayName)
  const rail = layout === 'rail'
  const selectedColor = rail && selected ? avatarColor(appearance.colorSlot).body : undefined

  return (
    <BotMenu
      agent={agent}
      pinned
      className={rail ? undefined : 'pinned-bot-item'}
      hidden={false}
      serverConnected={serverConnected}
      onQuickChat={onQuickChat}
      onEdit={onEdit}
      onInfo={onInfo}
      onDelete={onDelete}
    >
      <Hint
        label={hover}
        side={rail ? 'right' : 'bottom'}
        railExtension={rail ? { selectedColor } : undefined}
      >
        <button
          type="button"
          className={rail ? 'bot-rail-item' : 'pinned-bot-row'}
          draggable
          data-bot-section={reorder.section}
          data-bot-id={reorder.agentId}
          aria-pressed={selected}
          aria-label={botLabel(appearance.displayName, agent, working, summary, elapsed)}
          style={
            selectedColor ? ({ '--rail-bot-color': selectedColor } as CSSProperties) : undefined
          }
          aria-keyshortcuts={
            rail
              ? 'Alt+ArrowUp Alt+ArrowDown'
              : 'Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight'
          }
          data-pending={pending || undefined}
          data-dragging={reorder.dragging || undefined}
          data-drop-target={reorder.dropPosition}
          onClick={onSelect}
          onDragStart={reorder.onDragStart}
          onDragOver={reorder.onDragOver}
          onDragLeave={reorder.onDragLeave}
          onDrop={reorder.onDrop}
          onDragEnd={reorder.onDragEnd}
          onKeyDown={reorder.onKeyDown}
        >
          <span className={rail ? 'bot-rail-avatar' : 'pinned-bot-avatar'}>
            <AgentAvatar
              id={agent.id}
              name={agent.name}
              size={rail ? 'md' : 'lg'}
              variant="character"
            />
            <BotStatusMark agent={agent} />
            <CountBadge count={badgeCount} />
          </span>
          {!rail && <span className="pinned-bot-name">{appearance.displayName}</span>}
        </button>
      </Hint>
    </BotMenu>
  )
}

function UnpinnedRow({
  agent,
  selected,
  layout,
  preview,
  hidden = false,
  serverConnected,
  subtitle,
  reorder,
  onSelect,
  onQuickChat,
  onEdit,
  onInfo,
  onDelete,
}: {
  agent: Agent
  selected: boolean
  layout: RosterLayout
  preview: string
  hidden?: boolean
  serverConnected: boolean
  subtitle: string | null
  reorder?: BotReorderProps
  onSelect(): void
  onQuickChat?(): void
  onEdit(): void
  onInfo(): void
  onDelete(): void
}) {
  const state = useSteadyAssistantState()
  const pending = selectAgentPending(state, agent.id)
  const appearance = useResolvedAppearance(agent.id, agent.name)
  const badgeCount = useUnreadBadgeCount(agent.id, agent.unread)
  const working = useBotWorking(agent.id)
  const summary = useBotRunningSummary(agent)
  const startedAt = useBotRunningStart(agent.id)
  const now = useNow(working, 1000)
  const elapsed = working ? elapsedLabel(startedAt, now) : null
  const action = botPresence(agent, working, summary)
  const actionText = action && elapsed ? `${action} ${elapsed}` : action
  const rail = layout === 'rail'
  const selectedColor = rail && selected ? avatarColor(appearance.colorSlot).body : undefined
  const line = subtitle ?? preview
  const hover = rail
    ? railTooltip(appearance.displayName, agent, working, subtitle, summary, elapsed)
    : working && actionText
      ? line
        ? `${line} · ${actionText}`
        : actionText
      : (actionText ?? (line || agent.title || appearance.displayName))

  return (
    <BotMenu
      agent={agent}
      pinned={false}
      hidden={hidden}
      serverConnected={serverConnected}
      onQuickChat={onQuickChat}
      onEdit={onEdit}
      onInfo={onInfo}
      onDelete={onDelete}
    >
      <Hint
        label={
          !rail &&
          appearance.displayName.includes(' / ') &&
          !hover?.includes(appearance.displayName)
            ? [appearance.displayName, hover].filter(Boolean).join(' · ')
            : hover
        }
        side="right"
        railExtension={rail ? { selectedColor } : undefined}
      >
        <button
          type="button"
          className={rail ? 'bot-rail-item' : 'bot-row'}
          draggable={reorder ? true : undefined}
          data-bot-section={reorder?.section}
          data-bot-id={reorder?.agentId}
          aria-pressed={selected}
          aria-label={botLabel(appearance.displayName, agent, working, summary, elapsed)}
          style={
            selectedColor ? ({ '--rail-bot-color': selectedColor } as CSSProperties) : undefined
          }
          aria-keyshortcuts={reorder ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
          data-pending={pending || undefined}
          data-dragging={reorder?.dragging || undefined}
          data-drop-target={reorder?.dropPosition}
          onClick={onSelect}
          onDragStart={reorder?.onDragStart}
          onDragOver={reorder?.onDragOver}
          onDragLeave={reorder?.onDragLeave}
          onDrop={reorder?.onDrop}
          onDragEnd={reorder?.onDragEnd}
          onKeyDown={reorder?.onKeyDown}
        >
          <span className={rail ? 'bot-rail-avatar' : 'bot-row-avatar'}>
            <AgentAvatar id={agent.id} name={agent.name} size="md" variant="character" />
            <BotStatusMark agent={agent} />
            <CountBadge count={badgeCount} quiet={hidden} />
          </span>
          {!rail && (
            <span className="bot-row-text">
              <span className="bot-row-head">
                <span className="bot-row-name">
                  <CompactTitle title={appearance.displayName} />
                </span>
                {working && elapsed && (
                  <span className="row-activity-time" aria-hidden="true">
                    {elapsed}
                  </span>
                )}
              </span>
              <span className="bot-row-preview">{line}</span>
            </span>
          )}
        </button>
      </Hint>
    </BotMenu>
  )
}

function connectAppsLabel(t: ReturnType<typeof useT>, attention: number): string {
  return attention > 0
    ? t('sidebar.connectAppsAttention', { count: attention })
    : t('sidebar.connectApps')
}

function UserChip({
  layout,
  accountName,
  deviceName,
  onOpenSettings,
  onConnectApps,
  attention,
}: {
  layout: RosterLayout
  accountName: string | null
  deviceName: string | null
  onOpenSettings(section: SettingsSection): void
  onConnectApps(): void
  attention: number
}) {
  const t = useT()
  const container = usePortalContainer()
  const { platform } = useAssistant()
  const compact = layout === 'rail'
  const [initial] = accountName ?? ''
  return (
    <div className="user-chip-row">
      <DropdownMenu.Root>
        <DropdownMenu.Trigger className="user-chip" aria-label={t('sidebar.accountMenu')}>
          <span className="avatar" data-size="sm" data-glyph="initial" data-variant="user">
            {initial?.toLocaleUpperCase() ?? t('sidebar.youInitial')}
          </span>
          {!compact && <span className="user-chip-name">{accountName ?? t('sidebar.you')}</span>}
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal container={container}>
          <DropdownMenu.Content
            className="menu sidebar-account-menu"
            side="top"
            align="start"
            sideOffset={6}
            aria-label={t('sidebar.account')}
          >
            <div className="sidebar-account-menu-head">
              <span className="sidebar-account-menu-name">{accountName ?? t('sidebar.you')}</span>
              {deviceName && (
                <span className="sidebar-account-menu-device">
                  {t('sidebar.person.onDevice', { device: deviceName })}
                </span>
              )}
            </div>
            <DropdownMenu.Item
              className="menu-item"
              aria-keyshortcuts={platform === 'darwin' ? 'Meta+,' : 'Control+,'}
              onSelect={() => onOpenSettings('general')}
            >
              <Icon name="settings" size={12} />
              <span className="menu-item-title">{t('sidebar.settings')}</span>
              <kbd className="sidebar-account-menu-shortcut" aria-hidden="true">
                {shortcutLabel(platform, ',')}
              </kbd>
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      {!compact && (
        <>
          <IconButton
            label={connectAppsLabel(t, attention)}
            icon="apps"
            hintSide="top"
            data-attention={attention > 0 ? 'true' : undefined}
            onClick={onConnectApps}
          />
          <SidebarUpdateButton hintSide="top" />
        </>
      )}
    </div>
  )
}

export function Sidebar({
  collapsed,
  onOpenSettings,
  onOpenBotInfo,
  onOpenQuickChat,
  onNewBot,
  onDesignBots,
  width,
  widthMin,
  widthMax,
  onWidthChange,
  onWidthReset,
  onCollapseToRail,
  onResizeDragChange,
}: Props) {
  const t = useT()
  const { store } = useAssistant()
  const designFeature = useServerFeature('designer.recommend')
  const state = useSteadyAssistantState()
  const agents = useMemo(() => selectAgents(state), [state])
  const presence = useCallPresence()
  const callActive = presence.active
  const callKey = presence.sessionKey
  const callAgentIdValue = callAgentId(callKey)
  const callAgent = callAgentIdValue
    ? agents.find((agent) => agent.id === callAgentIdValue)
    : undefined
  const callAppearance = useResolvedAppearance(callAgentIdValue ?? '', callAgent?.name ?? '')
  const callName = callAppearance.displayName || callAgent?.name || ''
  const agentIds = useMemo(() => agents.map((agent) => agent.id), [agents])
  const jobSubtitles = useJobSubtitles(agentIds)
  const sessions = state.index.sessions
  const view = state.view
  const rosterCached = state.index.rosterCached === true
  const serverConnected = state.index.server?.kind === 'connected' && !rosterCached
  const layout = rosterLayout(width, collapsed)
  const rail = layout === 'rail'
  const [demoName] = useState(() => demoAccountName(window.location.search))
  const person = usePersonName()
  const localName = useLocalAccountName()
  const deviceName = selfDeviceName(useServerDevices())
  const approvalSnapshot = useApprovals()
  const approvalCount = approvalSnapshot?.pending.length ?? 0
  const accountName =
    demoName ??
    personDisplayName({
      personName: person.kind === 'ready' ? person.name : undefined,
      localName,
    })
  const pinnedIds = useSyncExternalStore(subscribePinnedBots, loadPinnedBots, loadPinnedBots)
  const hiddenIds = useSyncExternalStore(subscribeHiddenBots, loadHiddenBots, loadHiddenBots)
  const botOrder = useSyncExternalStore(subscribeBotOrder, loadBotOrder, loadBotOrder)
  const groups = useSyncExternalStore(subscribeBotTeams, loadBotTeams, loadBotTeams)
  const callGroup =
    callKey === null ? undefined : groups.find((group) => group.sessionKey === callKey)
  const callTeamName = callGroup?.name ?? ''
  const teamOrder = useSyncExternalStore(subscribeTeamOrder, loadTeamOrder, loadTeamOrder)
  const pendingGroups = useSyncExternalStore(
    subscribeBotTeams,
    loadPendingBotTeams,
    loadPendingBotTeams,
  )
  const orderedGroups = useMemo(() => orderTeams(groups, teamOrder), [groups, teamOrder])
  const pinnedSet = useMemo(() => new Set(pinnedIds), [pinnedIds])
  const hiddenSet = useMemo(() => new Set(hiddenIds), [hiddenIds])
  const pinned = useMemo(() => {
    const byId = new Map(agents.map((agent) => [agent.id, agent]))
    return pinnedIds.flatMap((id) => {
      const agent = byId.get(id)
      return agent ? [agent] : []
    })
  }, [agents, pinnedIds])
  const unpinned = useMemo(
    () =>
      orderBots(
        agents.filter((agent) => !pinnedSet.has(agent.id) && !hiddenSet.has(agent.id)),
        botOrder,
      ),
    [agents, pinnedSet, hiddenSet, botOrder],
  )
  const hidden = useMemo(() => {
    const byId = new Map(agents.map((agent) => [agent.id, agent]))
    return hiddenIds.flatMap((id) => {
      if (pinnedSet.has(id)) return []
      const agent = byId.get(id)
      return agent ? [agent] : []
    })
  }, [agents, hiddenIds, pinnedSet])
  const [editing, setEditing] = useState<Agent | null>(null)
  const [deleting, setDeleting] = useState<Agent | null>(null)
  const [creatingGroup, setCreatingGroup] = useState<{
    memberIds: readonly string[]
    leaderId: string | null
  } | null>(null)
  const [createdOpen, setCreatedOpen] = useState(true)
  const [groupsOpen, setGroupsOpen] = useState(true)
  const [hiddenOpen, setHiddenOpen] = useState(false)
  const [firstSection, setFirstSection] = useState<SidebarSection>(() => {
    try {
      return window.localStorage.getItem(SIDEBAR_FIRST_SECTION_KEY) === 'created'
        ? 'created'
        : 'groups'
    } catch {
      return 'groups'
    }
  })
  const [managingGroup, setManagingGroup] = useState<{
    group: BotTeam
    mode: 'edit' | 'delete'
  } | null>(null)
  const [connectRequest, setConnectRequest] = useState<{
    invite?: string
    target?: ConnectAppsTarget | null
  } | null>(null)
  const ConnectAppsDialog = useDialogModule(connectRequest, loadConnectApps)
  const serverConnectors = useServerConnectorsApi()
  const connectorsSnapshot = useServerConnectors(serverConnectors)
  const attention =
    connectorsSnapshot.state === 'ready' || connectorsSnapshot.state === 'offline'
      ? attentionCount(connectorsSnapshot.connectors ?? [])
      : 0

  useEffect(() => bindConnectAppsNav((target) => setConnectRequest({ target })), [])

  useEffect(() => bindNewTeamNav(() => setCreatingGroup({ memberIds: [], leaderId: null })), [])

  useEffect(() => {
    const menu = window.classify?.appMenu
    if (!menu) return
    let live = true
    const take = () => {
      void menu.takeInvite().then((gateway) => {
        if (!live || gateway === null) return
        setConnectRequest({ invite: gateway })
      })
    }
    take()
    const stop = menu.onInvite(take)
    return () => {
      live = false
      stop()
    }
  }, [])
  const dragRef = useRef<DragPayload | null>(null)
  const teamDragRef = useRef<string | null>(null)
  const [dragging, setDragging] = useState<DragPayload | null>(null)
  const [draggingTeam, setDraggingTeam] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<BotDropTarget | null>(null)
  const [teamDropTarget, setTeamDropTarget] = useState<TeamDropTarget | null>(null)
  const [hiddenHeaderTarget, setHiddenHeaderTarget] = useState<BotDropPosition | null>(null)
  const [moveAnnouncement, setMoveAnnouncement] = useState('')
  const hiddenOpenTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const sectionDragRef = useRef<SidebarSection | null>(null)
  const [sectionDropTarget, setSectionDropTarget] = useState<SidebarSection | null>(null)
  const sidebarNavRef = useRef<HTMLElement | null>(null)
  const dragPointerRef = useRef<{ x: number; y: number } | null>(null)
  const autoScrollFrameRef = useRef<number | null>(null)
  const scrolledSinceEventRef = useRef(false)

  const stopAutoScroll = () => {
    const frame = autoScrollFrameRef.current
    autoScrollFrameRef.current = null
    if (frame !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(frame)
    }
  }

  useEffect(
    () => () => {
      if (autoScrollFrameRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(autoScrollFrameRef.current)
      }
      autoScrollFrameRef.current = null
    },
    [],
  )

  const clearSectionDrag = () => {
    sectionDragRef.current = null
    setSectionDropTarget(null)
  }

  const sectionHeaderDragProps = (section: SidebarSection) => ({
    draggable: true,
    onDragStart: (event: DragEvent<HTMLDivElement>) => {
      sectionDragRef.current = section
      dragPointerRef.current = null
      scrolledSinceEventRef.current = false
      stopAutoScroll()
      setSectionDropTarget(null)
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData(SIDEBAR_SECTION_DRAG_MIME, section)
      }
    },
    onDragEnd: clearSectionDrag,
  })

  const sectionDropProps = (section: SidebarSection) => ({
    'data-drop-target':
      sectionDropTarget === section ? (section === firstSection ? 'before' : 'after') : undefined,
    onDragOver: (event: DragEvent<HTMLDivElement>) => {
      if (!sectionDragRef.current || sectionDragRef.current === section) return
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
      setSectionDropTarget(section)
    },
    onDragLeave: (event: DragEvent<HTMLDivElement>) => {
      if (
        event.relatedTarget instanceof Node &&
        event.currentTarget.contains(event.relatedTarget)
      ) {
        return
      }
      setSectionDropTarget((target) => (target === section ? null : target))
    },
    onDrop: (event: DragEvent<HTMLDivElement>) => {
      const source = sectionDragRef.current
      if (!source || source === section) return
      event.preventDefault()
      clearSectionDrag()
      const nextFirst = firstSection === source ? section : source
      setFirstSection(nextFirst)
      try {
        window.localStorage.setItem(SIDEBAR_FIRST_SECTION_KEY, nextFirst)
      } catch {} // oxlint-disable-line no-empty
    },
  })

  const clearHiddenOpenTimer = () => {
    if (hiddenOpenTimer.current === null) return
    clearTimeout(hiddenOpenTimer.current)
    hiddenOpenTimer.current = null
  }

  const clearDrag = () => {
    dragRef.current = null
    teamDragRef.current = null
    dragPointerRef.current = null
    scrolledSinceEventRef.current = false
    stopAutoScroll()
    setDragging(null)
    setDraggingTeam(null)
    setDropTarget(null)
    setTeamDropTarget(null)
    setHiddenHeaderTarget(null)
    clearHiddenOpenTimer()
  }

  const sectionVisibleIds = (section: BotSection): string[] => {
    if (section === 'pinned') return pinned.map((agent) => agent.id)
    if (section === 'hidden') return hidden.map((agent) => agent.id)
    return unpinned.map((agent) => agent.id)
  }

  const sectionStoredIds = (section: BotSection): string[] => {
    if (section === 'pinned') return pinnedIds
    if (section === 'hidden') return hiddenIds
    return botOrder
  }

  const saveSectionIds = (section: BotSection, ids: string[]) => {
    if (section === 'pinned') savePinnedBots(ids)
    else if (section === 'hidden') saveHiddenBots(ids)
    else saveBotOrder(ids)
  }

  const reorderSection = (
    section: BotSection,
    fromId: string,
    toId: string,
    position: BotDropPosition,
  ) => {
    const visible = sectionVisibleIds(section)
    const next = reorderIds(visible, fromId, toId, position)
    if (next.every((id, index) => id === visible[index])) return
    saveSectionIds(section, mergeReorderedIds(next, sectionStoredIds(section)))
  }

  const moveSectionBy = (section: BotSection, agentId: string, delta: -1 | 1): boolean => {
    const visible = sectionVisibleIds(section)
    const next = moveIdBy(visible, agentId, delta)
    if (next.every((id, index) => id === visible[index])) return false
    saveSectionIds(section, mergeReorderedIds(next, sectionStoredIds(section)))
    return true
  }

  const moveAcross = (
    active: DragPayload,
    targetSection: BotSection,
    targetId: string | null,
    position: BotDropPosition,
  ) => {
    if (!crossSectionAllowed(active.section, targetSection)) return
    const id = active.agentId
    if (active.section !== 'unpinned') {
      const sourceVisible = sectionVisibleIds(active.section).filter(
        (candidate) => candidate !== id,
      )
      const sourceStored = sectionStoredIds(active.section).filter((candidate) => candidate !== id)
      saveSectionIds(active.section, mergeReorderedIds(sourceVisible, sourceStored))
    }
    const targetVisible = sectionVisibleIds(targetSection).filter((candidate) => candidate !== id)
    const targetStored = sectionStoredIds(targetSection).filter((candidate) => candidate !== id)
    let nextVisible: string[]
    if (targetId === null) {
      nextVisible = [...targetVisible, id]
    } else {
      const index = targetVisible.indexOf(targetId)
      const at = index < 0 ? targetVisible.length : index + (position === 'after' ? 1 : 0)
      nextVisible = [...targetVisible.slice(0, at), id, ...targetVisible.slice(at)]
    }
    saveSectionIds(targetSection, mergeReorderedIds(nextVisible, targetStored))
  }

  const teamMemberAddition = (group: BotTeam, agentId: string): string[] | null => {
    if (group.memberIds.includes(agentId)) return null
    return normalizeTeamMembers(group.coordinatorId, [...group.memberIds, agentId])
  }

  const applyBotRowDragOver = (
    active: DragPayload,
    section: BotSection,
    agentId: string,
    zone: RowDropZone,
  ): boolean => {
    const sameSection = active.section === section
    if (!sameSection && !crossSectionAllowed(active.section, section) && zone !== 'add')
      return false
    setHiddenHeaderTarget(null)
    setTeamDropTarget(null)
    clearHiddenOpenTimer()
    if (sameSection && active.agentId === agentId) {
      setDropTarget(null)
      return true
    }
    setDropTarget((current) =>
      current?.section === section && current.agentId === agentId && current.position === zone
        ? current
        : { section, agentId, position: zone },
    )
    return true
  }

  const applyBotTeamDragOver = (active: DragPayload, group: BotTeam): boolean => {
    if (!teamMemberAddition(group, active.agentId)) return false
    setDropTarget(null)
    setHiddenHeaderTarget(null)
    clearHiddenOpenTimer()
    setTeamDropTarget((current) =>
      current?.teamId === group.id && current.position === 'add'
        ? current
        : { teamId: group.id, position: 'add' },
    )
    return true
  }

  const applyBotHiddenHeaderDragOver = (active: DragPayload): boolean => {
    if (!crossSectionAllowed(active.section, 'hidden')) return false
    if (hidden.length > 0 && hiddenOpen) return false
    setDropTarget(null)
    setTeamDropTarget(null)
    setHiddenHeaderTarget('after')
    if (!hiddenOpen && hidden.length > 0 && hiddenOpenTimer.current === null) {
      hiddenOpenTimer.current = setTimeout(() => {
        hiddenOpenTimer.current = null
        setHiddenOpen(true)
      }, 600)
    }
    return true
  }

  const clearDropTargets = () => {
    setDropTarget(null)
    setTeamDropTarget(null)
    setHiddenHeaderTarget(null)
    clearHiddenOpenTimer()
  }

  const resolveDropTargetAt = (clientX: number, clientY: number): DropTargetAtPointer | null => {
    const nav = sidebarNavRef.current
    if (!nav) return null
    let row: HTMLElement | null = null
    if (typeof document.elementFromPoint === 'function') {
      const hit = document.elementFromPoint(clientX, clientY)
      const candidate =
        hit && typeof hit.closest === 'function'
          ? hit.closest<HTMLElement>(DROP_ROW_SELECTOR)
          : null
      if (candidate && nav.contains(candidate)) row = candidate
    }
    if (!row) {
      for (const candidate of nav.querySelectorAll<HTMLElement>(DROP_ROW_SELECTOR)) {
        const rect = candidate.getBoundingClientRect()
        if (
          clientX >= rect.left &&
          clientX <= rect.right &&
          clientY >= rect.top &&
          clientY <= rect.bottom
        ) {
          row = candidate
          break
        }
      }
    }
    if (!row) return null
    if (row.hasAttribute('data-hidden-drop')) return { kind: 'hidden-header' }
    const teamId = row.dataset.teamId
    if (teamId) return { kind: 'team', teamId }
    const rawSection = row.dataset.botSection
    const agentId = row.dataset.botId
    if (!agentId) return null
    if (rawSection !== 'pinned' && rawSection !== 'unpinned' && rawSection !== 'hidden') return null
    return {
      kind: 'bot',
      section: rawSection,
      agentId,
      zone: botDropZoneForRect(rawSection, layout, row.getBoundingClientRect(), clientX, clientY),
    }
  }

  const applyDropTargetAtPointer = (active: DragPayload, target: DropTargetAtPointer | null) => {
    if (!target) {
      clearDropTargets()
      return
    }
    if (target.kind === 'hidden-header') {
      if (!applyBotHiddenHeaderDragOver(active)) clearDropTargets()
      return
    }
    if (target.kind === 'team') {
      const group = orderedGroups.find((candidate) => candidate.id === target.teamId)
      if (!group || !applyBotTeamDragOver(active, group)) clearDropTargets()
      return
    }
    if (!applyBotRowDragOver(active, target.section, target.agentId, target.zone)) {
      clearDropTargets()
    }
  }

  const dropBotOnTarget = (
    active: DragPayload,
    target: DropTargetAtPointer,
    preventDefault: () => void,
  ) => {
    if (target.kind === 'hidden-header') {
      if (!crossSectionAllowed(active.section, 'hidden')) return
      preventDefault()
      moveAcross(active, 'hidden', null, 'after')
      return
    }
    if (target.kind === 'team') {
      const group = orderedGroups.find((candidate) => candidate.id === target.teamId)
      if (!group) return
      const memberIds = teamMemberAddition(group, active.agentId)
      if (!memberIds) return
      preventDefault()
      void updateTeamOptimistic(store, group.id, { name: group.name, memberIds })
      return
    }
    const { section, agentId, zone } = target
    if (active.agentId === agentId) return
    if (zone === 'add') {
      preventDefault()
      setCreatingGroup({ memberIds: [active.agentId, agentId], leaderId: agentId })
      return
    }
    if (active.section === section) {
      preventDefault()
      reorderSection(section, active.agentId, agentId, zone)
      return
    }
    if (!crossSectionAllowed(active.section, section)) return
    preventDefault()
    moveAcross(active, section, agentId, zone)
  }

  const tickAutoScroll = () => {
    autoScrollFrameRef.current = null
    const nav = sidebarNavRef.current
    const active = dragRef.current
    const pointer = dragPointerRef.current
    if (!nav || !active || !pointer) return
    const maxScroll = nav.scrollHeight - nav.clientHeight
    if (maxScroll <= 0) return
    const speed = sidebarScrollVelocity(pointer.y, nav.getBoundingClientRect())
    if (speed === 0) return
    const next = Math.min(maxScroll, Math.max(0, nav.scrollTop + speed))
    if (next === nav.scrollTop) return
    nav.scrollTop = next
    scrolledSinceEventRef.current = true
    applyDropTargetAtPointer(active, resolveDropTargetAt(pointer.x, pointer.y))
    if ((speed < 0 && next <= 0) || (speed > 0 && next >= maxScroll)) return
    if (typeof requestAnimationFrame !== 'function') return
    autoScrollFrameRef.current = requestAnimationFrame(tickAutoScroll)
  }

  const updateAutoScroll = () => {
    const nav = sidebarNavRef.current
    const active = dragRef.current
    const pointer = dragPointerRef.current
    if (!nav || !active || !pointer) {
      stopAutoScroll()
      return
    }
    const maxScroll = nav.scrollHeight - nav.clientHeight
    if (maxScroll <= 0) {
      stopAutoScroll()
      return
    }
    const speed = sidebarScrollVelocity(pointer.y, nav.getBoundingClientRect())
    if (
      speed === 0 ||
      (speed < 0 && nav.scrollTop <= 0) ||
      (speed > 0 && nav.scrollTop >= maxScroll)
    ) {
      stopAutoScroll()
      return
    }
    if (autoScrollFrameRef.current !== null) return
    if (typeof requestAnimationFrame !== 'function') return
    autoScrollFrameRef.current = requestAnimationFrame(tickAutoScroll)
  }

  const reorderPropsFor = (section: BotSection, agentId: string): BotReorderProps => ({
    section,
    agentId,
    dragging: dragging?.section === section && dragging.agentId === agentId,
    dropPosition:
      dropTarget?.section === section && dropTarget.agentId === agentId
        ? dropTarget.position
        : undefined,
    onDragStart: (event) => {
      const payload: DragPayload = { section, agentId }
      dragRef.current = payload
      teamDragRef.current = null
      dragPointerRef.current = null
      scrolledSinceEventRef.current = false
      stopAutoScroll()
      setDragging(payload)
      setDraggingTeam(null)
      setDropTarget(null)
      setTeamDropTarget(null)
      setHiddenHeaderTarget(null)
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'copyMove'
        event.dataTransfer.setData(BOT_DRAG_MIME, JSON.stringify(payload))
        event.dataTransfer.setData('text/plain', agentId)
      }
    },
    onDragOver: (event) => {
      const active = dragRef.current ?? parseDragPayload(event.dataTransfer)
      if (!active) return
      const zone = botDropZone(event, section, layout)
      if (!applyBotRowDragOver(active, section, agentId, zone)) return
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = zone === 'add' ? 'copy' : 'move'
    },
    onDragLeave: (event) => {
      const related = event.relatedTarget as Node | null
      if (related && event.currentTarget.contains(related)) return
      setDropTarget((current) =>
        current?.section === section && current.agentId === agentId ? null : current,
      )
    },
    onDrop: (event) => {
      const active = dragRef.current ?? parseDragPayload(event.dataTransfer)
      const stale =
        active && scrolledSinceEventRef.current
          ? resolveDropTargetAt(event.clientX, event.clientY)
          : null
      const target: DropTargetAtPointer = stale ?? {
        kind: 'bot',
        section,
        agentId,
        zone: botDropZone(event, section, layout),
      }
      clearDrag()
      if (!active) return
      dropBotOnTarget(active, target, () => event.preventDefault())
    },
    onDragEnd: clearDrag,
    onKeyDown: (event) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      const horizontal = section === 'pinned' && layout !== 'rail'
      let delta: -1 | 1 | null = null
      if (event.key === 'ArrowUp' || (horizontal && event.key === 'ArrowLeft')) delta = -1
      else if (event.key === 'ArrowDown' || (horizontal && event.key === 'ArrowRight')) delta = 1
      if (delta === null) return
      event.preventDefault()
      const target = event.currentTarget
      if (moveSectionBy(section, agentId, delta)) {
        queueMicrotask(() => {
          if (target.isConnected && document.activeElement !== target) target.focus()
        })
      }
    },
  })

  const reorderTeam = (fromId: string, toId: string, position: BotDropPosition) => {
    const visible = orderedGroups.map((group) => group.id)
    const next = reorderIds(visible, fromId, toId, position)
    if (next.every((id, index) => id === visible[index])) return
    saveTeamOrder(next)
  }

  const moveTeamBy = (teamId: string, delta: -1 | 1) => {
    const visible = orderedGroups.map((group) => group.id)
    const next = moveIdBy(visible, teamId, delta)
    if (next.every((id, index) => id === visible[index])) return null
    saveTeamOrder(next)
    return { position: next.indexOf(teamId) + 1, count: next.length }
  }

  const teamDragPropsFor = (group: BotTeam): TeamRowDragProps => ({
    dragging: draggingTeam === group.id,
    dropPosition: teamDropTarget?.teamId === group.id ? teamDropTarget.position : undefined,
    onDragStart: (event) => {
      teamDragRef.current = group.id
      dragRef.current = null
      dragPointerRef.current = null
      scrolledSinceEventRef.current = false
      stopAutoScroll()
      setDraggingTeam(group.id)
      setDragging(null)
      setTeamDropTarget(null)
      setDropTarget(null)
      setHiddenHeaderTarget(null)
      clearHiddenOpenTimer()
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData(TEAM_DRAG_MIME, group.id)
        event.dataTransfer.setData('text/plain', group.id)
      }
    },
    onDragOver: (event) => {
      const activeBot = dragRef.current ?? parseDragPayload(event.dataTransfer)
      if (activeBot) {
        if (!applyBotTeamDragOver(activeBot, group)) return
        event.preventDefault()
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
        return
      }
      const activeTeam = teamDragRef.current ?? parseTeamDrag(event.dataTransfer)
      if (!activeTeam) return
      if (activeTeam === group.id) {
        setTeamDropTarget((current) => (current?.teamId === group.id ? null : current))
        return
      }
      const position = teamDropPosition(event)
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
      setDropTarget(null)
      setHiddenHeaderTarget(null)
      clearHiddenOpenTimer()
      setTeamDropTarget((current) =>
        current?.teamId === group.id && current.position === position
          ? current
          : { teamId: group.id, position },
      )
    },
    onDragLeave: (event) => {
      const related = event.relatedTarget as Node | null
      if (related && event.currentTarget.contains(related)) return
      setTeamDropTarget((current) => (current?.teamId === group.id ? null : current))
    },
    onDrop: (event) => {
      const activeBot = dragRef.current ?? parseDragPayload(event.dataTransfer)
      const activeTeam = teamDragRef.current ?? parseTeamDrag(event.dataTransfer)
      if (activeBot) {
        const stale = scrolledSinceEventRef.current
          ? resolveDropTargetAt(event.clientX, event.clientY)
          : null
        clearDrag()
        dropBotOnTarget(activeBot, stale ?? { kind: 'team', teamId: group.id }, () =>
          event.preventDefault(),
        )
        return
      }
      const position = teamDropPosition(event)
      clearDrag()
      if (!activeTeam || activeTeam === group.id) return
      event.preventDefault()
      reorderTeam(activeTeam, group.id, position)
    },
    onDragEnd: clearDrag,
    onKeyDown: (event) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      const delta = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : null
      if (delta === null) return
      event.preventDefault()
      const target = event.currentTarget
      const moved = moveTeamBy(group.id, delta)
      if (!moved) return
      setMoveAnnouncement(
        t('sidebar.moved', { name: group.name, position: moved.position, count: moved.count }),
      )
      queueMicrotask(() => {
        if (target.isConnected && document.activeElement !== target) target.focus()
      })
    },
  })

  const hiddenHeaderDropProps = {
    onDragOver: (event: DragEvent<HTMLDivElement>) => {
      const active = dragRef.current ?? parseDragPayload(event.dataTransfer)
      if (!active || !applyBotHiddenHeaderDragOver(active)) return
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
    },
    onDragLeave: (event: DragEvent<HTMLDivElement>) => {
      if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))
        return
      setHiddenHeaderTarget((current) => (current === 'after' ? null : current))
      clearHiddenOpenTimer()
    },
    onDrop: (event: DragEvent<HTMLDivElement>) => {
      const active = dragRef.current ?? parseDragPayload(event.dataTransfer)
      const stale =
        active && scrolledSinceEventRef.current
          ? resolveDropTargetAt(event.clientX, event.clientY)
          : null
      clearDrag()
      if (!active) return
      if (stale) {
        dropBotOnTarget(active, stale, () => event.preventDefault())
        return
      }
      if (!crossSectionAllowed(active.section, 'hidden')) return
      event.preventDefault()
      moveAcross(active, 'hidden', null, 'after')
    },
  }

  const selectAgent = (agentId: string) => {
    store.dispatch({ type: 'select-agent', agentId })
    revealChatPane()
  }
  const appearance = useAppearance()
  const resolvedTheme = resolveTheme(appearance.theme)
  const sidebarBg = sidebarSurfaceColor(resolvedTheme)
  const unpinnedList = (
    <ul
      className={layout === 'rail' ? 'bot-rail-stack' : 'bot-list'}
      aria-label={t('sidebar.bots')}
    >
      {unpinned.map((agent) => (
        <li key={agent.id}>
          <UnpinnedRow
            agent={agent}
            selected={view?.kind === 'agent' && view.agentId === agent.id}
            layout={layout}
            preview={mainPreview(sessions, agent.id)}
            serverConnected={serverConnected}
            subtitle={jobSubtitles.get(agent.id) ?? null}
            reorder={reorderPropsFor('unpinned', agent.id)}
            onSelect={() => selectAgent(agent.id)}
            onQuickChat={onOpenQuickChat ? () => onOpenQuickChat(agent.id) : undefined}
            onEdit={() => setEditing(agent)}
            onInfo={() => onOpenBotInfo?.(agent.id)}
            onDelete={() => setDeleting(agent)}
          />
        </li>
      ))}
    </ul>
  )

  const createdSection = (unpinned.length > 0 || (!rail && onNewBot)) && (
    <Collapsible.Root
      key="created"
      className={rail ? undefined : 'created-bots sidebar-category'}
      open={rail || createdOpen}
      onOpenChange={setCreatedOpen}
      {...(rail ? {} : sectionDropProps('created'))}
    >
      {!rail && (
        <div className="sidebar-section-header" {...sectionHeaderDragProps('created')}>
          <Collapsible.Trigger className="sidebar-section-toggle" disabled={unpinned.length === 0}>
            {t('sidebar.createdBots')}
            {unpinned.length > 0 && <Icon name="chevronRight" size={12} />}
          </Collapsible.Trigger>
          {onNewBot && (
            <IconButton
              className="icon-button sidebar-section-action"
              label={t('sidebar.addBot')}
              icon="compose"
              size="sm"
              hintSide="right"
              onClick={onNewBot}
            />
          )}
          {onDesignBots && designFeature.kind !== 'missing' && (
            <IconButton
              className="icon-button sidebar-section-action"
              label={t('sidebar.designBots')}
              icon="plus"
              size="sm"
              hintSide="right"
              onClick={onDesignBots}
            />
          )}
        </div>
      )}
      {!rail && onDesignBots && designFeature.kind === 'missing' && (
        <div className="sidebar-section-header">
          <UpdateNeeded missing={designFeature.missing} />
        </div>
      )}
      {unpinned.length > 0 && <Collapsible.Content asChild>{unpinnedList}</Collapsible.Content>}
    </Collapsible.Root>
  )
  const hiddenSection = (hidden.length > 0 || dragging !== null) && (
    <Collapsible.Root
      key="hidden"
      className={rail ? undefined : 'hidden-bots sidebar-category'}
      role={rail ? undefined : 'group'}
      aria-label={rail ? undefined : t('sidebar.hiddenBotsLabel')}
      open={rail || hiddenOpen}
      onOpenChange={setHiddenOpen}
      data-drop-target={hiddenHeaderTarget ?? undefined}
    >
      {!rail && (
        <div className="sidebar-section-header" data-hidden-drop="true" {...hiddenHeaderDropProps}>
          <Hint label={t('sidebar.hiddenBotsHint')} side="right">
            <Collapsible.Trigger className="sidebar-section-toggle">
              {t('sidebar.hiddenBots', { count: hidden.length })}
              <Icon name="chevronRight" size={12} />
            </Collapsible.Trigger>
          </Hint>
        </div>
      )}
      <Collapsible.Content asChild>
        <ul
          className={rail ? 'bot-rail-stack' : 'bot-list'}
          aria-label={rail ? t('sidebar.hiddenBotsLabel') : t('sidebar.hiddenBotsList')}
        >
          {hidden.map((agent) => (
            <li key={agent.id}>
              <UnpinnedRow
                agent={agent}
                selected={view?.kind === 'agent' && view.agentId === agent.id}
                layout={layout}
                preview={mainPreview(sessions, agent.id)}
                hidden
                serverConnected={serverConnected}
                subtitle={jobSubtitles.get(agent.id) ?? null}
                reorder={reorderPropsFor('hidden', agent.id)}
                onSelect={() => selectAgent(agent.id)}
                onQuickChat={onOpenQuickChat ? () => onOpenQuickChat(agent.id) : undefined}
                onEdit={() => setEditing(agent)}
                onInfo={() => onOpenBotInfo?.(agent.id)}
                onDelete={() => setDeleting(agent)}
              />
            </li>
          ))}
        </ul>
      </Collapsible.Content>
    </Collapsible.Root>
  )
  const groupsSection = (!rail || orderedGroups.length > 0) && (
    <Collapsible.Root
      key="groups"
      className={rail ? undefined : 'teams-section sidebar-category'}
      role={rail ? undefined : 'group'}
      aria-label={rail ? undefined : t('sidebar.teams')}
      open={rail || groupsOpen}
      onOpenChange={setGroupsOpen}
      {...(rail ? {} : sectionDropProps('groups'))}
    >
      {!rail && (
        <div className="sidebar-section-header" {...sectionHeaderDragProps('groups')}>
          <Collapsible.Trigger
            className="sidebar-section-toggle"
            disabled={orderedGroups.length === 0}
          >
            {t('sidebar.teams')}
            {orderedGroups.length > 0 && <Icon name="chevronRight" size={12} />}
          </Collapsible.Trigger>
          <IconButton
            className="icon-button sidebar-section-action"
            label={t('sidebar.newTeam')}
            icon="plus"
            size="sm"
            hintSide="right"
            onClick={() => setCreatingGroup({ memberIds: [], leaderId: null })}
          />
        </div>
      )}
      {orderedGroups.length > 0 && (
        <Collapsible.Content asChild>
          <ul className={rail ? 'bot-rail-stack' : 'team-list'} aria-label={t('sidebar.teams')}>
            {orderedGroups.map((group) => (
              <li key={group.id}>
                <GroupRow
                  group={group}
                  agents={agents}
                  pending={pendingGroups.has(group.id)}
                  selected={view?.kind === 'group' && view.groupId === group.id}
                  unread={teamUnread(sessions, group.sessionKey, view?.session?.key ?? null)}
                  layout={layout}
                  drag={teamDragPropsFor(group)}
                  onSelect={() => {
                    store.dispatch({
                      type: 'select-group',
                      groupId: group.id,
                      coordinatorId: group.coordinatorId,
                      sessionKey: group.sessionKey,
                    })
                    revealChatPane()
                  }}
                  onEdit={() => setManagingGroup({ group, mode: 'edit' })}
                  onDelete={() => setManagingGroup({ group, mode: 'delete' })}
                />
              </li>
            ))}
          </ul>
        </Collapsible.Content>
      )}
    </Collapsible.Root>
  )

  return (
    <aside
      id="assistant-sidebar"
      className="sidebar"
      data-roster-layout={layout}
      data-roster-cached={rosterCached ? 'true' : undefined}
      data-theme={resolvedTheme}
      data-material={appearance.material}
      style={
        appearance.material === 'solid' && layout !== 'rail'
          ? { backgroundColor: sidebarBg }
          : undefined
      }
      aria-label={t('sidebar.botRoster')}
    >
      <nav
        className="sidebar-scroll"
        aria-label={t('sidebar.bots')}
        ref={sidebarNavRef}
        onDragOver={(event) => {
          if (!dragRef.current) return
          dragPointerRef.current = { x: event.clientX, y: event.clientY }
          scrolledSinceEventRef.current = false
          updateAutoScroll()
        }}
        onDragLeave={(event) => {
          if (!dragRef.current) return
          const related = event.relatedTarget as Node | null
          if (related && event.currentTarget.contains(related)) return
          dragPointerRef.current = null
          stopAutoScroll()
        }}
      >
        <div className="sidebar-home">
          <Hint label={t('home.title')} side="right">
            <button
              type="button"
              className={rail ? 'team-row team-row-rail home-row' : 'team-row home-row'}
              aria-pressed={view?.kind === 'home'}
              aria-label={
                approvalCount > 0
                  ? `${t('home.title')}, ${t('approvals.pendingCount', { count: approvalCount })}`
                  : t('home.title')
              }
              onClick={() => store.dispatch({ type: 'select-home' })}
            >
              <Icon name="home" size={16} />
              {!rail && <span className="home-row-label">{t('home.title')}</span>}
              {approvalCount > 0 && (
                <span className="count-badge home-approval-badge" aria-hidden="true">
                  {approvalCount}
                </span>
              )}
            </button>
          </Hint>
        </div>
        {callActive && (
          <CallIndicator
            rail={rail}
            botName={callName}
            teamName={callTeamName || undefined}
            onReturn={() => {
              if (callKey !== null && parseTeamSessionKey(callKey) !== null) {
                const group =
                  callGroup ?? loadBotTeams().find((candidate) => candidate.sessionKey === callKey)
                if (!group) return
                store.dispatch({
                  type: 'select-group',
                  groupId: group.id,
                  coordinatorId: group.coordinatorId,
                  sessionKey: group.sessionKey,
                })
                revealChatPane()
                return
              }
              if (callAgentIdValue) selectAgent(callAgentIdValue)
            }}
          />
        )}
        {rosterCached && (
          <div
            className="sidebar-cached-note"
            role="status"
            data-roster-cached="true"
            aria-label={t('sidebar.rosterReconnecting')}
          >
            <Icon name="refresh" size={12} />
            {!rail && <span>{t('sidebar.rosterReconnecting')}</span>}
          </div>
        )}
        {pinned.length > 0 && (
          <div
            className={layout === 'rail' ? 'bot-rail-stack' : 'pinned-bot-grid'}
            data-full={
              layout !== 'rail' && pinned.length % (layout === 'wide' ? 3 : 2) === 0
                ? 'true'
                : undefined
            }
            role="group"
            aria-label={t('sidebar.pinnedBots')}
          >
            {pinned.map((agent) => (
              <PinnedRow
                key={agent.id}
                agent={agent}
                selected={view?.kind === 'agent' && view.agentId === agent.id}
                layout={layout}
                serverConnected={serverConnected}
                subtitle={jobSubtitles.get(agent.id) ?? null}
                reorder={reorderPropsFor('pinned', agent.id)}
                onSelect={() => selectAgent(agent.id)}
                onQuickChat={onOpenQuickChat ? () => onOpenQuickChat(agent.id) : undefined}
                onEdit={() => setEditing(agent)}
                onInfo={() => onOpenBotInfo?.(agent.id)}
                onDelete={() => setDeleting(agent)}
              />
            ))}
          </div>
        )}

        {rail
          ? [
              pinned.length > 0 && (unpinned.length > 0 || groups.length > 0) && (
                <div key="after-pins" className="bot-rail-divider" role="separator" />
              ),
              ...(firstSection === 'groups'
                ? [
                    groupsSection,
                    groups.length > 0 && unpinned.length > 0 && (
                      <div key="between-sections" className="bot-rail-divider" role="separator" />
                    ),
                    createdSection,
                  ]
                : [
                    createdSection,
                    groups.length > 0 && unpinned.length > 0 && (
                      <div key="between-sections" className="bot-rail-divider" role="separator" />
                    ),
                    groupsSection,
                  ]),
            ]
          : firstSection === 'groups'
            ? [groupsSection, createdSection, hiddenSection]
            : [createdSection, groupsSection, hiddenSection]}
      </nav>
      <span className="sr-only" aria-live="polite" aria-atomic="true">
        {moveAnnouncement}
      </span>

      <div className="sidebar-bottom">
        {layout === 'rail' ? (
          <div className="sidebar-rail-actions">
            <IconButton
              label={t('sidebar.newTeam')}
              icon="plus"
              hintSide="right"
              onClick={() => setCreatingGroup({ memberIds: [], leaderId: null })}
            />
            <IconButton
              label={connectAppsLabel(t, attention)}
              icon="apps"
              hintSide="right"
              data-attention={attention > 0 ? 'true' : undefined}
              onClick={() => setConnectRequest({})}
            />
            <SidebarUpdateButton hintSide="right" />
            <UserChip
              layout={layout}
              accountName={accountName}
              deviceName={deviceName}
              onOpenSettings={onOpenSettings}
              onConnectApps={() => setConnectRequest({})}
              attention={attention}
            />
          </div>
        ) : (
          <UserChip
            layout={layout}
            accountName={accountName}
            deviceName={deviceName}
            onOpenSettings={onOpenSettings}
            onConnectApps={() => setConnectRequest({})}
            attention={attention}
          />
        )}
      </div>
      {connectRequest &&
        ConnectAppsDialog &&
        createElement(ConnectAppsDialog, {
          ...connectRequest,
          api: serverConnectors,
          open: true,
          onOpenChange: (open) => {
            if (!open) setConnectRequest(null)
          },
        })}
      {editing && (
        <Suspense fallback={null}>
          <EditBotDialog key={editing.id} agent={editing} onClose={() => setEditing(null)} />
        </Suspense>
      )}
      {deleting && (
        <DeleteBotDialog key={deleting.id} agent={deleting} onClose={() => setDeleting(null)} />
      )}
      {creatingGroup && (
        <NewTeamDialog
          agents={agents}
          initialMemberIds={creatingGroup.memberIds}
          initialLeaderId={creatingGroup.leaderId}
          onClose={() => setCreatingGroup(null)}
        />
      )}
      {managingGroup && (
        <ManageTeamDialog
          key={`${managingGroup.group.id}:${managingGroup.mode}`}
          group={managingGroup.group}
          agents={agents}
          mode={managingGroup.mode}
          onClose={() => setManagingGroup(null)}
          onChanged={() => undefined}
          onDeleted={() => {
            const current = store.getState().view
            if (current?.kind === 'group' && current.groupId === managingGroup.group.id) {
              const fallback = agents.find((agent) => agent.isDefault) ?? agents[0]
              if (fallback) store.dispatch({ type: 'select-agent', agentId: fallback.id })
            }
          }}
        />
      )}
      {layout !== 'rail' && (
        <PanelResizeHandle
          label={t('sidebar.resizeSidebar')}
          edge="end"
          value={width}
          min={widthMin}
          max={widthMax}
          direction={1}
          onChange={onWidthChange}
          onReset={onWidthReset}
          onDragChange={onResizeDragChange}
          onCollapse={onCollapseToRail}
        />
      )}
    </aside>
  )
}
