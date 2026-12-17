import { useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import type { Agent } from '../../shared/assistant'
import { documentShortcutLabel, quickChatShortcutLabel } from '../appShortcuts'
import { searchDocuments } from '../artifacts/commands'
import { useResolvedAppearance } from './botAppearance'
import { AgentAvatar } from './Avatar'
import { AvatarStack } from './AvatarStack'
import { BotComputerStatus } from './BotComputer'
import { ConversationMenu } from './ConversationMenu'
import { shortcutLabel, useAssistant, useSteadyAssistantState } from './context'
import { getBotTeam, loadBotTeams, subscribeBotTeams } from './teams'
import { selectCurrentAgent, type SteadyAssistantState } from './store'
import { resolveTheme, useAppearance } from './settings'
import { GlassButton, IconButton } from './ui'
import { useT } from '../i18n'
import { isSplit } from '../workspace/splitTree'
import { focusedChatPane, useWorkspaceState } from '../workspace/workspaceStore'

function ContextChip({
  state,
  agent,
  railOpen,
  onToggleRail,
  teamRailOpen,
  onToggleTeamRail,
}: {
  state: SteadyAssistantState
  agent: Agent | null
  railOpen: boolean
  onToggleRail?: () => void
  teamRailOpen: boolean
  onToggleTeamRail?: () => void
}) {
  const t = useT()
  const appearance = useResolvedAppearance(agent?.id ?? '', agent?.name ?? '')
  useSyncExternalStore(subscribeBotTeams, loadBotTeams, loadBotTeams)
  const view = state.view
  if (!view) return null

  if (view.kind === 'group') {
    const group = getBotTeam(view.groupId)
    const name = group?.name ?? t('sidebar.titlebar.team')
    const members = (group?.memberIds ?? (agent ? [agent.id] : [])).map((id) => ({
      id,
      name: state.index.agents.find((candidate) => candidate.id === id)?.name ?? id,
    }))
    const body = (
      <>
        <AvatarStack members={members} size="xs" max={4} />
        <span className="context-chip-name">{name}</span>
      </>
    )
    if (onToggleTeamRail) {
      return (
        <GlassButton
          className="context-chip"
          data-team=""
          aria-label={t('sidebar.titlebar.teamLabel', { name })}
          aria-controls="team-info-rail"
          aria-pressed={teamRailOpen}
          onClick={onToggleTeamRail}
        >
          {body}
        </GlassButton>
      )
    }
    return (
      <div
        className="context-chip"
        data-team=""
        aria-label={t('sidebar.titlebar.teamLabel', { name })}
      >
        {body}
      </div>
    )
  }

  const agentName = agent ? appearance.displayName : t('sidebar.titlebar.bot')
  const subtitle = agent?.activity ?? null
  const body = (
    <>
      {agent && (
        <span className="bot-avatar-frame">
          <AgentAvatar id={agent.id} name={agent.name} size="xs" />
        </span>
      )}
      <span className="context-chip-name">{agentName}</span>
      {subtitle && (
        <>
          <span className="context-chip-sep" aria-hidden="true">
            ·
          </span>
          <span className="context-chip-session">{subtitle}</span>
        </>
      )}
    </>
  )

  if (agent && onToggleRail && view.kind === 'agent') {
    return (
      <GlassButton
        className="context-chip"
        aria-label={agentName}
        aria-controls="bot-info-rail"
        aria-pressed={railOpen}
        onClick={onToggleRail}
      >
        {body}
      </GlassButton>
    )
  }

  return (
    <div className="context-chip" data-static="true" aria-label={agentName}>
      {body}
    </div>
  )
}

type Props = {
  collapsed: boolean
  onToggleCollapsed(): void
  onSearch(): void
  onNewBot?(): void
  botRailOpen?: boolean
  onToggleBotRail?(): void
  teamRailOpen?: boolean
  onToggleTeamRail?(): void
  quickChatOpen?: boolean
  onToggleQuickChat?(): void
}

export function TitleBar({
  collapsed,
  onToggleCollapsed,
  onSearch,
  onNewBot,
  botRailOpen = false,
  onToggleBotRail,
  teamRailOpen = false,
  onToggleTeamRail,
  quickChatOpen = false,
  onToggleQuickChat,
}: Props) {
  const t = useT()
  const { platform } = useAssistant()
  const state = useSteadyAssistantState()
  const workspace = useWorkspaceState()
  const titlebar = useRef<HTMLElement>(null)
  const chatPaneId = focusedChatPane(
    workspace.tree,
    workspace.maximizedPaneId ?? workspace.focusedPaneId,
  )?.id

  useLayoutEffect(() => {
    if (collapsed || workspace.sidePaneCollapsed || !isSplit(workspace.tree)) return
    const bar = titlebar.current
    const area = bar?.closest('.assistant')?.querySelector(':scope > .assistant-body > .workspace')
    const chat = chatPaneId
      ? area?.querySelector(`.workspace-slot[data-pane-id="${CSS.escape(chatPaneId)}"]`)
      : null
    if (!bar || !area || !chat || typeof ResizeObserver !== 'function') return

    const updateCenter = () => {
      const frame = area.getBoundingClientRect()
      const pane = chat.getBoundingClientRect()
      if (frame.width === 0 || pane.width === 0 || getComputedStyle(chat).visibility === 'hidden') {
        bar.style.removeProperty('--titlebar-chat-center-ratio')
        return
      }
      const center = (pane.left + pane.width / 2 - frame.left) / frame.width
      bar.style.setProperty('--titlebar-chat-center-ratio', center.toFixed(4))
    }
    const observer = new ResizeObserver(updateCenter)
    observer.observe(area)
    observer.observe(chat)
    updateCenter()
    return () => {
      observer.disconnect()
      bar.style.removeProperty('--titlebar-chat-center-ratio')
    }
  }, [
    chatPaneId,
    collapsed,
    workspace.sidePaneCollapsed,
    workspace.tree,
    workspace.focusedPaneId,
    workspace.maximizedPaneId,
  ])

  const agent = useMemo(() => selectCurrentAgent(state), [state])
  const isTeamChat = state.view?.kind === 'group'
  const searchLabel = t('sidebar.titlebar.search', { shortcut: shortcutLabel(platform, 'K') })
  const documentsShortcut = documentShortcutLabel('search-documents', platform)
  const documentsLabel = `${t('sidebar.palette.searchDocuments')} (${documentsShortcut})`
  const quickChatLabel = t('chat.quick.buttonLabel', {
    shortcut: quickChatShortcutLabel(platform),
  })
  const appearance = useAppearance()
  const resolvedTheme = resolveTheme(appearance.theme)

  return (
    <header
      ref={titlebar}
      className="titlebar"
      data-team-chat={isTeamChat ? '' : undefined}
      data-theme={resolvedTheme}
      data-material={appearance.material}
      aria-label={t('sidebar.titlebar.toolbar')}
    >
      <div className="titlebar-section titlebar-start">
        <IconButton
          label={collapsed ? t('sidebar.expandSidebar') : t('sidebar.collapseSidebar')}
          icon="sidebar"
          iconSize={14}
          aria-controls="assistant-sidebar"
          aria-expanded={!collapsed}
          onClick={onToggleCollapsed}
        />
        <IconButton label={searchLabel} icon="search" iconSize={14} onClick={onSearch} />
        {onNewBot && (
          <IconButton
            className="icon-button titlebar-new-bot"
            label={t('sidebar.newBot')}
            icon="plus"
            iconSize={14}
            onClick={onNewBot}
          />
        )}
      </div>
      <div
        className="titlebar-workspace"
        data-avatar-gaze-agent={state.view?.kind === 'agent' ? state.view.agentId : undefined}
      >
        <div className="titlebar-section titlebar-center">
          <ContextChip
            state={state}
            agent={agent}
            railOpen={botRailOpen}
            onToggleRail={onToggleBotRail}
            teamRailOpen={teamRailOpen}
            onToggleTeamRail={onToggleTeamRail}
          />
        </div>
        {isTeamChat && (
          <span className="titlebar-team-label">{t('sidebar.titlebar.teamChat')}</span>
        )}
        <div className="titlebar-section titlebar-end">
          {agent && state.view?.kind === 'agent' && <BotComputerStatus agent={agent} />}
          {agent && state.view?.kind === 'agent' && onToggleQuickChat && (
            <IconButton
              className="icon-button titlebar-quick-chat"
              label={quickChatLabel}
              icon="bolt"
              iconSize={14}
              aria-controls="quick-chat-pane"
              aria-pressed={quickChatOpen}
              onClick={onToggleQuickChat}
            />
          )}
          <ConversationMenu />
          <IconButton
            label={documentsLabel}
            icon="fileText"
            iconSize={14}
            onClick={searchDocuments}
          />
        </div>
      </div>
    </header>
  )
}
