import * as Dialog from '@radix-ui/react-dialog'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import {
  isHistoricalClassifyChat,
  type Agent,
  type MessageSearchHit,
  type Session,
} from '../../shared/assistant'
import { normalizeAddress } from '../../shared/browser-address'
import { parseSessionKey, runName, type SessionKey } from '../../shared/runs'
import { botAppearanceStore, useResolvedAppearance } from './botAppearance'
import { AgentAvatar } from './Avatar'
import {
  AGENT_SHORTCUT_COUNT,
  botShortcutLabel,
  useAssistant,
  useAssistantState,
  usePortalContainer,
} from './context'
import { Icon, type IconName } from './icons'
import {
  focusPaneById,
  listPaletteActions,
  movePaneByDirection,
  openUrlFromPalette,
  recentPaletteActionIds,
  rememberPaletteAction,
  type PaletteAction,
  type PaletteActionContext,
  type PaletteNestedKind,
} from './paletteActions'
import { selectAgents, selectAgentSessions, type AssistantState } from './store'
import type { SettingsSection } from './Sidebar'
import type { ListedArtifact } from '../../shared/artifactList'
import {
  documentTabTitle,
  listDocuments,
  listPaletteDocuments,
  useDocumentsRevision,
} from '../artifacts/catalog'
import { artifactChoices, type ArtifactChoice } from '../artifacts/combinedList'
import { openDocumentTab } from '../artifacts/commands'
import { openListedArtifact } from '../artifacts/openArtifact'
import { useArtifactListSupport, useArtifactPaletteItems } from '../artifacts/useArtifactList'
import { locationLabel } from '../runs/format'
import { useRuns } from '../runs/useRuns'
import { openSessionInPane, getWorkspaceState } from '../workspace/workspaceStore'
import { listPanes, type PaneNode } from '../workspace/splitTree'
import { paneAccessibleName, paneTabTitle } from '../workspace/paneLabel'
import { useArtifactTabNames } from '../workspace/useArtifactTabNames'
import { artifactTabNamesVersion } from '../workspace/artifactTabNames'
import { useWorkerPaneTitles } from '../workspace/workerPaneTitles'
import { paneShortcutLabels } from '../workspace/workspaceKeys'
import { t, useT } from '../i18n'
import { messageSearchInput, parseMessageQuery, snippetParts } from './messageSearch'

const MAX_SESSIONS_IDLE = 5
const MAX_SESSIONS_MATCHED = 8
const MAX_RECENT_ACTIONS = 5
const SEARCH_DEBOUNCE_MS = 150

type PaletteItem =
  | { kind: 'agent'; id: string; agent: Agent; preview: string; shortcut: string | null }
  | { kind: 'session'; id: string; session: Session; agent: Agent | undefined }
  | { kind: 'message'; id: string; hit: MessageSearchHit; agent: Agent | undefined }
  | {
      kind: 'action'
      id: string
      title: string
      icon: IconName
      detail?: string
      shortcut: string | null
      disabled: boolean
      action: PaletteAction
    }
  | {
      kind: 'pane'
      id: string
      pane: PaneNode
      title: string
      detail: string
      icon: IconName
    }
  | {
      kind: 'run-session'
      id: string
      sessionKey: SessionKey
      title: string
      detail: string
      icon: IconName
    }
  | {
      kind: 'move'
      id: string
      title: string
      direction: 'left' | 'right' | 'up' | 'down'
      shortcut: string | null
      icon: IconName
    }
  | {
      kind: 'open-url'
      id: string
      title: string
      url: string
      icon: IconName
    }
  | {
      kind: 'document'
      id: string
      documentId: string
      title: string
      icon: IconName
    }
  | {
      kind: 'artifact'
      id: string
      title: string
      detail: string
      icon: IconName
      choice: ArtifactChoice
      files: readonly ListedArtifact[]
    }
  | {
      kind: 'subagent'
      id: string
      sessionKey: string
      title: string
      detail: string
      icon: IconName
    }

type Section = { label: string; items: PaletteItem[] }

type Mode = { kind: 'root' } | { kind: 'nested'; nested: PaletteNestedKind; title: string }

function matches(query: string, ...fields: string[]): boolean {
  return !query || fields.some((field) => field.toLowerCase().includes(query))
}

function paneTitle(pane: PaneNode, agents: readonly Agent[]): string {
  if (pane.kind === 'chat') {
    if (!pane.ref) return t('sidebar.palette.chatPane')
    const sessionAgent = agents.find((agent) => pane.ref?.includes(`:${agent.id}:`))
    return sessionAgent
      ? botAppearanceStore.resolve(sessionAgent.id, sessionAgent.name).displayName
      : t('sidebar.palette.chatPane')
  }
  if (pane.kind === 'terminal')
    return pane.ref
      ? (parseSessionKey(pane.ref)?.id ?? t('sidebar.palette.terminalPane'))
      : t('sidebar.palette.terminalPane')
  if (pane.kind === 'run') {
    const id = pane.ref ? parseSessionKey(pane.ref)?.id : null
    return id ? runName(id) : t('sidebar.palette.runPane')
  }
  if (pane.kind === 'browser') return pane.ref ?? t('sidebar.palette.browserPane')
  if (pane.kind === 'artifact') return paneTabTitle(pane)
  return t('sidebar.palette.newPane')
}

function paneIcon(pane: PaneNode): IconName {
  switch (pane.kind) {
    case 'chat':
      return 'chat'
    case 'terminal':
    case 'run':
      return 'terminal'
    case 'browser':
      return 'globe'
    case 'artifact':
      return pane.ref === 'list' ? 'folder' : 'fileText'
    default:
      return 'plus'
  }
}

function artifactChoiceIcon(kind: ArtifactChoice['kind']): IconName {
  return kind === 'document' ? 'fileText' : 'file'
}

function actionItem(
  action: PaletteAction,
  platform: string,
  ctx: PaletteActionContext,
): PaletteItem {
  return {
    kind: 'action',
    id: `action:${action.id}`,
    title: action.title,
    icon: action.icon,
    shortcut: action.shortcut?.(platform) ?? null,
    disabled: action.disabled?.(ctx) ?? false,
    action,
  }
}

function buildRootSections(
  state: AssistantState,
  rawQuery: string,
  platform: string,
  ctx: PaletteActionContext,
  documentsRevision: number,
  messageHits: readonly MessageSearchHit[],
): Section[] {
  const trimmed = rawQuery.trim()
  const actionsOnly = trimmed.startsWith('>')
  const query = (actionsOnly ? trimmed.slice(1) : trimmed).trim().toLowerCase()
  const idle = !query && !actionsOnly

  const agents = selectAgents(state)
  const byId = new Map(agents.map((agent) => [agent.id, agent]))

  const agentItems: PaletteItem[] = actionsOnly
    ? []
    : agents
        .map((agent, index) => ({
          kind: 'agent' as const,
          id: `agent:${agent.id}`,
          agent,
          preview: selectAgentSessions(state, agent.id)[0]?.preview ?? '',
          shortcut: index < AGENT_SHORTCUT_COUNT ? botShortcutLabel(platform, index + 1) : null,
        }))
        .filter((item) => {
          const name = botAppearanceStore.resolve(item.agent.id, item.agent.name).displayName
          return matches(query, name, item.agent.name, item.preview)
        })

  const sessionItems: PaletteItem[] =
    actionsOnly || idle
      ? []
      : [...state.index.sessions]
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .filter((session) => {
            if (isHistoricalClassifyChat(session.key)) return false
            if (!session.briefing && !session.key.endsWith(':main')) return false
            const agent = byId.get(session.agentId)
            const name = agent
              ? botAppearanceStore.resolve(agent.id, agent.name).displayName
              : session.agentId
            return matches(query, session.title, session.preview, name)
          })
          .slice(0, query ? MAX_SESSIONS_MATCHED : MAX_SESSIONS_IDLE)
          .map((session) => ({
            kind: 'session' as const,
            id: `session:${session.key}`,
            session,
            agent: byId.get(session.agentId),
          }))

  const messageItems: PaletteItem[] = actionsOnly
    ? []
    : messageHits.map((hit) => ({
        kind: 'message' as const,
        id: `message:${hit.id}`,
        hit,
        agent: byId.get(hit.agentId),
      }))

  const allActions = listPaletteActions().filter((action) => {
    if (action.disabled?.(ctx)) return false
    return matches(query, action.title, ...(action.keywords ?? []))
  })

  let workspaceActions = allActions.filter((action) => action.group === 'workspace')
  if (idle) {
    const recent = recentPaletteActionIds()
    const byIdAction = new Map(workspaceActions.map((action) => [action.id, action]))
    const recentActions = recent
      .map((id) => byIdAction.get(id))
      .filter((action): action is PaletteAction => Boolean(action))
      .slice(0, MAX_RECENT_ACTIONS)
    workspaceActions =
      recentActions.length > 0 ? recentActions : workspaceActions.slice(0, MAX_RECENT_ACTIONS)
  }

  const openActions = idle ? [] : allActions.filter((action) => action.group === 'open')
  const settingsActions = idle ? [] : allActions.filter((action) => action.group === 'settings')

  const documentItems: PaletteItem[] =
    actionsOnly || !query || documentsRevision < 0
      ? []
      : listPaletteDocuments()
          .filter((document) => matches(query, document.title, document.id))
          .slice(0, 8)
          .map((document) => ({
            kind: 'document' as const,
            id: `document:${document.id}`,
            documentId: document.id,
            title: document.title,
            icon: 'fileText' as const,
          }))

  const subagentItems: PaletteItem[] =
    actionsOnly || !query
      ? []
      : Object.values(state.subagents)
          .filter((subagent) => matches(query, subagent.label, subagent.activity ?? '', 'subagent'))
          .slice(0, 8)
          .map((subagent) => ({
            kind: 'subagent' as const,
            id: `subagent:${subagent.sessionKey}`,
            sessionKey: subagent.sessionKey,
            title: subagent.label,
            detail: t('sidebar.palette.subagent'),
            icon: 'subagents' as const,
          }))

  const urlItems: PaletteItem[] = []
  if (!actionsOnly && query && !idle && /:\/\/|\.|localhost|127\.0\.0\.1|\[::1\]/i.test(trimmed)) {
    const normalized = normalizeAddress(trimmed)
    if (normalized.kind !== 'refuse') {
      urlItems.push({
        kind: 'open-url',
        id: `open-url:${normalized.url}`,
        title: t('sidebar.palette.openUrlIn', { url: normalized.url }),
        url: normalized.url,
        icon: 'globe',
      })
    }
  }

  return [
    { label: t('sidebar.palette.section.bots'), items: agentItems },
    { label: t('sidebar.palette.section.chats'), items: sessionItems },
    { label: t('sidebar.palette.section.messages'), items: messageItems },
    { label: t('sidebar.palette.section.documents'), items: documentItems },
    {
      label: t('sidebar.palette.section.workspace'),
      items: workspaceActions.map((action) => actionItem(action, platform, ctx)),
    },
    {
      label: t('sidebar.palette.section.open'),
      items: [
        ...openActions.map((action) => actionItem(action, platform, ctx)),
        ...subagentItems,
        ...urlItems,
      ],
    },
    {
      label: t('sidebar.palette.section.settings'),
      items: settingsActions.map((action) => actionItem(action, platform, ctx)),
    },
  ].filter((section) => section.items.length > 0)
}

function buildNestedSections(
  nested: PaletteNestedKind,
  rawQuery: string,
  platform: string,
  agents: readonly Agent[],
  listing: ReturnType<typeof useRuns>['listing'],
  artifactNames: number,
): Section[] {
  const query = rawQuery.trim().toLowerCase()
  const labels = paneShortcutLabels(platform)

  if (artifactNames < 0) return []

  if (nested === 'focus-pane') {
    const panes = listPanes(getWorkspaceState().tree)
    const items: PaletteItem[] = panes
      .map((pane) => {
        const title = paneTitle(pane, agents)
        const detail = paneAccessibleName(pane.kind, title)
        return {
          kind: 'pane' as const,
          id: `pane:${pane.id}`,
          pane,
          title,
          detail,
          icon: paneIcon(pane),
        }
      })
      .filter((item) => matches(query, item.title, item.detail, item.pane.kind))
    return [{ label: t('sidebar.palette.section.panes'), items }].filter(
      (section) => section.items.length > 0,
    )
  }

  if (nested === 'move-pane') {
    const moves: PaletteItem[] = (
      [
        { direction: 'left' as const, title: t('sidebar.palette.moveLeft'), shortcut: null },
        { direction: 'right' as const, title: t('sidebar.palette.moveRight'), shortcut: null },
        { direction: 'up' as const, title: t('sidebar.moveUp'), shortcut: null },
        { direction: 'down' as const, title: t('sidebar.moveDown'), shortcut: null },
      ] as const
    )
      .map((move) => ({
        kind: 'move' as const,
        id: `move:${move.direction}`,
        title: move.title,
        direction: move.direction,
        shortcut: labels.move,
        icon: 'grip' as const,
      }))
      .filter((item) => matches(query, item.title, 'move', 'pane'))
    return [{ label: t('sidebar.palette.section.move'), items: moves }].filter(
      (section) => section.items.length > 0,
    )
  }

  if (nested === 'open-session') {
    const terminals = listing?.terminals ?? []
    const runs = listing?.runs ?? []
    const locations = listing?.locations
    const items: PaletteItem[] = [
      ...terminals.map((terminal) => ({
        kind: 'run-session' as const,
        id: `term:${terminal.key}`,
        sessionKey: terminal.key,
        title: terminal.name,
        detail: [locationLabel(locations, terminal.location), terminal.cwd]
          .filter(Boolean)
          .join(' · '),
        icon: 'terminal' as const,
      })),
      ...runs.map((run) => ({
        kind: 'run-session' as const,
        id: `run:${run.key}`,
        sessionKey: run.key,
        title: run.name,
        detail: [locationLabel(locations, run.location), run.state, run.lastLine]
          .filter(Boolean)
          .join(' · '),
        icon: 'bolt' as const,
      })),
    ].filter((item) => matches(query, item.title, item.detail))
    return [{ label: t('sidebar.palette.section.runs'), items }].filter(
      (section) => section.items.length > 0,
    )
  }

  if (nested === 'open-url') {
    const trimmed = rawQuery.trim()
    if (!trimmed) return []
    const normalized = normalizeAddress(trimmed)
    if (normalized.kind === 'refuse') return []
    return [
      {
        label: t('sidebar.palette.section.openUrl'),
        items: [
          {
            kind: 'open-url',
            id: `open-url:${normalized.url}`,
            title: t('sidebar.palette.openUrlIn', { url: normalized.url }),
            url: normalized.url,
            icon: 'globe',
          },
        ],
      },
    ]
  }

  return []
}

function AgentPaletteTitle({ agent }: { agent: Agent }) {
  const appearance = useResolvedAppearance(agent.id, agent.name)
  return <>{appearance.displayName}</>
}

function Row({ item }: { item: PaletteItem }) {
  switch (item.kind) {
    case 'agent':
      return (
        <>
          <AgentAvatar id={item.agent.id} name={item.agent.name} size="md" />
          <span className="palette-row-text">
            <span className="palette-row-title">
              <AgentPaletteTitle agent={item.agent} />
            </span>
            {item.preview && <span className="palette-row-detail">{item.preview}</span>}
          </span>
          {item.shortcut && <kbd className="kbd">{item.shortcut}</kbd>}
        </>
      )
    case 'session':
      return (
        <>
          <AgentAvatar
            id={item.session.agentId}
            name={item.agent?.name ?? item.session.agentId}
            size="md"
          />
          <span className="palette-row-text">
            <span className="palette-row-title">{item.session.title}</span>
            <span className="palette-row-detail">{item.session.preview}</span>
          </span>
          {item.agent && item.agent.name !== item.session.title && (
            <span className="palette-row-hint">
              <AgentPaletteTitle agent={item.agent} />
            </span>
          )}
        </>
      )
    case 'message':
      return (
        <>
          <AgentAvatar
            id={item.hit.agentId}
            name={item.agent?.name ?? item.hit.agentId}
            size="md"
          />
          <span className="palette-row-text">
            <span className="palette-row-title">
              {item.agent ? <AgentPaletteTitle agent={item.agent} /> : item.hit.agentId}
              {' · '}
              {new Date(item.hit.timestamp).toLocaleDateString()}
            </span>
            <span className="palette-row-detail">
              {snippetParts(item.hit.snippet).map((part, index) =>
                part.marked ? (
                  <mark key={index} className="palette-hit">
                    {part.text}
                  </mark>
                ) : (
                  part.text
                ),
              )}
            </span>
          </span>
        </>
      )
    case 'action':
    case 'pane':
    case 'run-session':
    case 'move':
    case 'open-url':
    case 'artifact':
    case 'document':
    case 'subagent':
      return (
        <>
          <span className="palette-row-icon">
            <Icon name={item.icon} size={18} />
          </span>
          <span className="palette-row-text">
            <span className="palette-row-title">{item.title}</span>
            {'detail' in item && item.detail ? (
              <span className="palette-row-detail">{item.detail}</span>
            ) : null}
          </span>
          {'shortcut' in item && item.shortcut ? <kbd className="kbd">{item.shortcut}</kbd> : null}
        </>
      )
  }
}

type Props = {
  onClose(): void
  onOpenSettings(section: SettingsSection): void
}

export function CommandPalette({ onClose, onOpenSettings }: Props) {
  const translate = useT()
  const { store, platform } = useAssistant()
  const documentsRevision = useDocumentsRevision()
  useArtifactTabNames()
  useWorkerPaneTitles()
  const artifactNames = artifactTabNamesVersion()
  const container = usePortalContainer()
  const state = useAssistantState()
  const { listing } = useRuns()
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [mode, setMode] = useState<Mode>({ kind: 'root' })
  const list = useRef<HTMLDivElement>(null)

  const ctx = useMemo<PaletteActionContext>(
    () => ({
      platform,
      store,
      openSettings: onOpenSettings,
      browserHistoryClear: window.classify?.browser?.historyClear
        ? () => window.classify.browser.historyClear()
        : null,
    }),
    [platform, store, onOpenSettings],
  )

  const agents = selectAgents(state)
  const artifactSupport = useArtifactListSupport()
  const listingArtifacts = mode.kind === 'nested' && mode.nested === 'open-artifact'
  const artifactRows = useArtifactPaletteItems(listingArtifacts)

  const messageKey =
    mode.kind !== 'root' || query.trim().startsWith('>')
      ? null
      : JSON.stringify(
          messageSearchInput(
            parseMessageQuery(query),
            agents,
            (agent) => botAppearanceStore.resolve(agent.id, agent.name).displayName,
          ),
        )
  const [found, setFound] = useState<{
    readonly key: string
    readonly hits: readonly MessageSearchHit[]
  } | null>(null)
  useEffect(() => {
    if (!messageKey || messageKey === 'null') return
    let stale = false
    const timer = window.setTimeout(() => {
      void store.searchMessages(JSON.parse(messageKey)).then((answer) => {
        if (!stale) setFound({ key: messageKey, hits: answer.ok ? answer.hits : [] })
      })
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      stale = true
      window.clearTimeout(timer)
    }
  }, [messageKey, store])
  const foundMessages = useMemo(
    () => (messageKey && found?.key === messageKey ? found.hits : []),
    [messageKey, found],
  )

  const sections = useMemo(() => {
    if (listingArtifacts) {
      if (artifactSupport !== 'yes' || artifactRows === null) return []
      const files = artifactRows
      const items = artifactChoices({
        files,
        documents: listDocuments(),
        query,
        titleOf: (document) => documentTabTitle(document.id),
      }).map((choice): PaletteItem => ({
        kind: 'artifact',
        icon: artifactChoiceIcon(choice.kind),
        id: choice.id,
        title: choice.title,
        detail: choice.detail,
        choice,
        files,
      }))
      return items.length > 0
        ? [{ label: translate('sidebar.palette.section.artifacts'), items }]
        : []
    }
    if (mode.kind === 'nested') {
      return buildNestedSections(mode.nested, query, platform, agents, listing, artifactNames)
    }
    return buildRootSections(state, query, platform, ctx, documentsRevision, foundMessages)
  }, [
    documentsRevision,
    foundMessages,
    artifactNames,
    listingArtifacts,
    artifactRows,
    artifactSupport,
    mode,
    query,
    platform,
    agents,
    listing,
    state,
    ctx,
    translate,
  ])

  const items = sections.flatMap((section) => section.items)
  const activeItem = items[Math.min(active, Math.max(0, items.length - 1))]

  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' })
  }, [activeItem?.id])

  const goNested = (nested: PaletteNestedKind, title: string) => {
    setMode({ kind: 'nested', nested, title })
    setQuery('')
    setActive(0)
  }

  const goRoot = () => {
    setMode({ kind: 'root' })
    setQuery('')
    setActive(0)
  }

  const run = (item: PaletteItem) => {
    if (item.kind === 'action' && item.disabled) return

    if (item.kind === 'action' && item.action.nested) {
      goNested(item.action.nested, item.action.title)
      return
    }

    onClose()

    switch (item.kind) {
      case 'agent':
        store.dispatch({ type: 'select-agent', agentId: item.agent.id })
        return
      case 'session':
        store.dispatch({ type: 'select-session', sessionKey: item.session.key })
        return
      case 'message':
        store.revealMessage(item.hit.sessionKey, item.hit.id)
        return
      case 'action':
        rememberPaletteAction(item.action.id)
        item.action.run?.(ctx)
        return
      case 'pane':
        focusPaneById(item.pane.id)
        return
      case 'run-session':
        openSessionInPane(item.sessionKey)
        return
      case 'move':
        movePaneByDirection(item.direction)
        return
      case 'open-url':
        openUrlFromPalette(item.url)
        return
      case 'document':
        openDocumentTab(item.documentId)
        return
      case 'artifact':
        if (item.choice.kind === 'document') openDocumentTab(item.choice.documentId)
        else openListedArtifact(item.choice.entry, item.files)
        return
      case 'subagent':
        store.dispatch({ type: 'select-subagent', sessionKey: item.sessionKey })
        return
    }
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!items.length) return
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive(
        (current) => (Math.min(current, items.length - 1) + step + items.length) % items.length,
      )
      return
    }
    if (event.key === 'Backspace' && query === '' && mode.kind === 'nested') {
      event.preventDefault()
      goRoot()
      return
    }
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault()
      if (activeItem) run(activeItem)
    }
  }

  const placeholder =
    mode.kind === 'nested'
      ? mode.nested === 'open-url'
        ? translate('sidebar.palette.typeUrl')
        : translate('sidebar.palette.filter', { title: mode.title.replace(/…$/, '') })
      : translate('sidebar.palette.searchPlaceholder')

  const ariaLabel = mode.kind === 'nested' ? mode.title : translate('sidebar.palette.searchLabel')

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal container={container}>
        <Dialog.Overlay className="scrim" data-align="top">
          <Dialog.Content className="palette" aria-describedby={undefined}>
            <Dialog.Title className="sr-only">{translate('sidebar.palette.title')}</Dialog.Title>
            <div className="palette-search">
              <Icon name="search" size={18} />
              <input
                className="palette-input"
                role="combobox"
                aria-expanded="true"
                aria-controls="palette-list"
                aria-activedescendant={activeItem ? `palette-${activeItem.id}` : undefined}
                aria-label={ariaLabel}
                placeholder={placeholder}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value)
                  setActive(0)
                }}
                onKeyDown={onKeyDown}
              />
              <kbd className="kbd">Esc</kbd>
            </div>
            <div className="palette-list" id="palette-list" role="listbox" ref={list}>
              {sections.length === 0 && (
                <p className="palette-empty">
                  {query
                    ? translate('sidebar.palette.noResults', { query })
                    : translate('sidebar.palette.nothing')}
                </p>
              )}
              {sections.map((section) => (
                <div key={section.label} role="group" aria-label={section.label}>
                  <div className="palette-section" aria-hidden="true">
                    {section.label}
                  </div>
                  {section.items.map((item) => {
                    const disabled = item.kind === 'action' && item.disabled
                    return (
                      // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/interactive-supports-focus
                      <div
                        key={item.id}
                        id={`palette-${item.id}`}
                        role="option"
                        aria-selected={item.id === activeItem?.id}
                        aria-disabled={disabled || undefined}
                        className="palette-row"
                        data-disabled={disabled ? 'true' : undefined}
                        onPointerMove={() => setActive(items.indexOf(item))}
                        onClick={() => run(item)}
                      >
                        <Row item={item} />
                      </div>
                    )
                  })}
                </div>
              ))}
            </div>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
