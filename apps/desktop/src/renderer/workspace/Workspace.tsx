import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { useAssistant, useSteadyAssistantState } from '../assistant/context'
import { mainSessionKey } from '../../shared/assistant'
import { openSessionKey, selectAgents } from '../assistant/store'
import { PANE_SHOWN_EVENT } from '../assistant/stickToBottom'
import { paneKeepsGuest } from '../../shared/artifact-ref'
import { guestWebContentsId } from '../browser/guestRegistry'
import { PaneBody } from './PaneBodies'
import { PaneSplitHandle } from './PaneSplitHandle'
import {
  findPane,
  isPane,
  isTabs,
  listPanes,
  listTabGroups,
  type LayoutNode,
  type PaneNode,
  type TabsNode,
} from './splitTree'
import { tabElementId, tabPanelId } from './paneLabel'
import { TabDragLayer } from './TabDragLayer'
import { useT } from '../i18n'
import { TabStrip } from './TabStrip'
import { cancelTabDrag, useTabDrag } from './tabDrag'
import { focusPaneContent } from './focusPaneContent'
import { useWorkspaceKeyboard } from './useWorkspaceKeyboard'
import { sessionOpened } from '../runs/useRuns'
import { workspaceFits, sideAreaOf, type WorkspaceSize } from './workspaceFit'
import {
  bindChatPane,
  dismissWorkspaceLoadNotice,
  evenWorkspaceSplit,
  focusPane,
  getWorkspaceState,
  nudgeWorkspaceSplit,
  openSessionInPane,
  openUrlInPane,
  replaceChatPaneRef,
  resizeWorkspaceSplit,
  restoredChatSessionKey,
  useWorkspaceState,
} from './workspaceStore'
import './workspace.css'

type PaneHosts = {
  get(paneId: string): HTMLElement
  prune(liveIds: ReadonlySet<string>): void
}

function createPaneHosts(): PaneHosts {
  const hosts = new Map<string, HTMLElement>()
  return {
    get(paneId) {
      let host = hosts.get(paneId)
      if (!host) {
        host = document.createElement('div')
        host.className = 'workspace-slot-host'
        host.addEventListener('pointerdown', () => focusPane(paneId))
        hosts.set(paneId, host)
      }
      return host
    },
    prune(liveIds) {
      for (const [paneId, host] of hosts) {
        if (liveIds.has(paneId)) continue
        host.remove()
        hosts.delete(paneId)
      }
    },
  }
}

function PaneSlot({
  pane,
  hosts,
  focusedPaneId,
  maximizedPaneId,
  tab,
}: {
  pane: PaneNode
  hosts: PaneHosts
  focusedPaneId: string
  maximizedPaneId: string | null
  tab?: { readonly active: boolean }
}): ReactNode {
  const slot = useRef<HTMLDivElement>(null)
  const maximized = maximizedPaneId === pane.id
  const concealed = Boolean(maximizedPaneId) && !maximized

  useLayoutEffect(() => {
    const element = slot.current
    if (!element) return
    const host = hosts.get(pane.id)
    const reattached =
      (host.parentElement !== null && host.parentElement !== element) ||
      (host.parentElement === null && host.childElementCount > 0)
    if (host.parentElement !== element) element.appendChild(host)
    if (reattached) host.dispatchEvent(new CustomEvent(PANE_SHOWN_EVENT))
    return () => {
      if (host.parentElement === element) element.removeChild(host)
    }
  }, [hosts, pane.id])

  return (
    <div
      ref={slot}
      className="workspace-slot"
      data-pane-id={pane.id}
      data-focused={pane.id === focusedPaneId || undefined}
      data-maximized={maximized || undefined}
      data-concealed={concealed || undefined}
      data-tab-hidden={(tab && !tab.active) || undefined}
      role={tab ? 'tabpanel' : undefined}
      id={tab ? tabPanelId(pane.id) : undefined}
      aria-labelledby={tab ? tabElementId(pane.id) : undefined}
    />
  )
}

function TabGroupView({
  group,
  hosts,
  focusedPaneId,
  maximizedPaneId,
}: {
  group: TabsNode
  hosts: PaneHosts
  focusedPaneId: string
  maximizedPaneId: string | null
}): ReactNode {
  const focused = group.tabs.some((tab) => tab.id === focusedPaneId)
  const maximized = group.tabs.some((tab) => tab.id === maximizedPaneId)
  return (
    <div
      className="workspace-tabs"
      data-tabs-id={group.id}
      data-focused={focused || undefined}
      data-maximized={maximized || undefined}
    >
      <TabStrip group={group} focused={focused} />
      <div className="workspace-tabs-body">
        {group.tabs.map((tab) => (
          <PaneSlot
            key={tab.id}
            pane={tab}
            hosts={hosts}
            focusedPaneId={focusedPaneId}
            maximizedPaneId={maximizedPaneId}
            tab={{ active: tab.id === group.activeId }}
          />
        ))}
      </div>
    </div>
  )
}

function SplitView({
  node,
  hosts,
  focusedPaneId,
  maximizedPaneId,
  onDragChange,
}: {
  node: LayoutNode
  hosts: PaneHosts
  focusedPaneId: string
  maximizedPaneId: string | null
  onDragChange: (dragging: boolean) => void
}): ReactNode {
  const t = useT()
  if (isPane(node)) {
    return (
      <PaneSlot
        pane={node}
        hosts={hosts}
        focusedPaneId={focusedPaneId}
        maximizedPaneId={maximizedPaneId}
      />
    )
  }
  if (isTabs(node)) {
    return (
      <TabGroupView
        group={node}
        hosts={hosts}
        focusedPaneId={focusedPaneId}
        maximizedPaneId={maximizedPaneId}
      />
    )
  }

  const orientation = node.direction === 'row' ? 'vertical' : 'horizontal'
  const sizes = node.children.map((_, index) => {
    const size = node.sizes[index]
    return typeof size === 'number' && Number.isFinite(size) && size > 0 ? size : 1
  })
  const total = sizes.reduce((sum, size) => sum + size, 0)
  const template = sizes
    .flatMap((size, index) =>
      index < sizes.length - 1 ? [`${size / total}fr`, '0px'] : [`${size / total}fr`],
    )
    .join(' ')
  const hasChat = node.children.some((child) =>
    listPanes(child).some((pane) => pane.kind === 'chat'),
  )

  const items: ReactNode[] = []
  node.children.forEach((child, index) => {
    const childChat = isPane(child) && child.kind === 'chat'
    const childHasChat = listPanes(child).some((pane) => pane.kind === 'chat')
    items.push(
      <div
        key={child.id}
        className="workspace-split-child"
        data-chat={childChat || undefined}
        data-side={!childHasChat || undefined}
      >
        <SplitView
          node={child}
          hosts={hosts}
          focusedPaneId={focusedPaneId}
          maximizedPaneId={maximizedPaneId}
          onDragChange={onDragChange}
        />
      </div>,
    )
    if (index < node.children.length - 1) {
      items.push(
        <PaneSplitHandle
          key={`${node.id}-gutter-${index}`}
          orientation={orientation}
          label={
            orientation === 'vertical'
              ? t('workspace.split.horizontal')
              : t('workspace.split.vertical')
          }
          index={index}
          sizes={node.sizes}
          onResize={(sizes) => resizeWorkspaceSplit(node.id, sizes)}
          onNudge={(delta) => nudgeWorkspaceSplit(node.id, index, delta)}
          onReset={() => evenWorkspaceSplit(node.id)}
          onDragChange={onDragChange}
        />,
      )
    }
  })

  return (
    <div
      className="workspace-split"
      data-direction={node.direction}
      data-has-chat={hasChat || undefined}
      style={{ '--split-template': template } as CSSProperties}
    >
      {items}
    </div>
  )
}

function focusAfter(paneId: string | null): void {
  if (!paneId) return
  const pane = findPane(getWorkspaceState().tree, paneId)
  if (!pane) return
  requestAnimationFrame(() => focusPaneContent(pane.id, pane.kind))
}

export function Workspace({
  onOpenConnection,
  onNewBot,
  onOpenAccount,
  overlaySecondary = false,
}: {
  onOpenConnection(): void
  onNewBot?(): void
  onOpenAccount?(): void
  overlaySecondary?: boolean
}) {
  const t = useT()
  const workspace = useWorkspaceState()
  const assistant = useSteadyAssistantState()
  const { store } = useAssistant()
  const [resizing, setResizing] = useState(false)
  const tabDrag = useTabDrag()
  const dragging = resizing || tabDrag !== null
  const openKey = openSessionKey(assistant)
  const panes = useMemo(() => listPanes(workspace.tree), [workspace.tree])
  const chatPane = useMemo(() => panes.find((pane) => pane.kind === 'chat') ?? null, [panes])
  const sideCollapsed = workspace.sidePaneCollapsed && chatPane !== null
  const sideArea = useMemo(() => sideAreaOf(workspace.tree), [workspace.tree])
  const overlayMode = overlaySecondary && sideArea !== null && !sideCollapsed
  const overlayOpen =
    overlayMode &&
    sideArea !== null &&
    listPanes(sideArea.secondary).some((pane) => pane.id === workspace.focusedPaneId)
  const layoutNode: LayoutNode =
    sideCollapsed || overlayMode ? (chatPane ?? workspace.tree) : workspace.tree
  const visiblePanes = useMemo(() => {
    if ((sideCollapsed || (overlayMode && !overlayOpen)) && chatPane) return [chatPane]
    return panes
  }, [sideCollapsed, overlayMode, overlayOpen, chatPane, panes])
  const hiddenTabIds = useMemo(
    () =>
      new Set(
        listTabGroups(workspace.tree).flatMap((group) =>
          group.tabs.filter((tab) => tab.id !== group.activeId).map((tab) => tab.id),
        ),
      ),
    [workspace.tree],
  )
  const chatRestoreDone = useRef(false)
  const keyshortcuts = useWorkspaceKeyboard()
  const [hosts] = useState(createPaneHosts)
  const root = useRef<HTMLDivElement>(null)
  const lastSize = useRef<WorkspaceSize>({ width: 0, height: 0 })
  const [fits, setFits] = useState(true)

  useLayoutEffect(() => {
    const element = root.current
    if (!element || typeof ResizeObserver !== 'function') return

    setFits(workspaceFits(layoutNode, lastSize.current))
    const observer = new ResizeObserver((entries) => {
      const box = entries.at(-1)?.contentRect
      if (!box) return
      lastSize.current = box
      setFits(workspaceFits(layoutNode, box))
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [layoutNode])

  const tooSmall = !sideCollapsed && !overlayMode && !workspace.maximizedPaneId && !fits

  useEffect(() => cancelTabDrag, [])

  useEffect(() => {
    hosts.prune(new Set(panes.map((pane) => pane.id)))
  }, [hosts, panes])

  useEffect(() => {
    const onMeasurePanes = (event: Event) => {
      const lean = (event as CustomEvent<{ lean?: boolean }>).detail?.lean !== false
      void import('../runs/terminal/measurePanes').then((mod) => mod.runMeasurePanesFixture(lean))
    }
    window.addEventListener('classify:measure-memory-panes', onMeasurePanes)
    return () => window.removeEventListener('classify:measure-memory-panes', onMeasurePanes)
  }, [])

  useEffect(() => {
    if (!workspace.hydrated) return

    if (!chatRestoreDone.current && assistant.index.server?.kind !== 'connecting') {
      chatRestoreDone.current = true
      const restored = restoredChatSessionKey(workspace.tree)
      if (restored) {
        const known = assistant.index.sessions.some((session) => session.key === restored)
        if (known) {
          store.dispatch({ type: 'select-session', sessionKey: restored })
          return
        }
        const agentId = /^agent:([^:]+):/.exec(restored)?.[1]
        const agent =
          selectAgents(assistant).find((candidate) => candidate.id === agentId) ??
          selectAgents(assistant)[0]
        const chatPane = panes.find((pane) => pane.kind === 'chat' && pane.ref === restored)
        if (agent) {
          const main = mainSessionKey(agent.id)
          if (chatPane) replaceChatPaneRef(chatPane.id, main)
          store.dispatch({ type: 'select-agent', agentId: agent.id })
        }
        return
      }
    }

    if (chatRestoreDone.current) bindChatPane(openKey)
  }, [workspace.hydrated, workspace.tree, assistant, panes, store, openKey])

  useEffect(() => {
    const api = window.classify?.browser
    if (!api?.onOpenUrl) return
    return api.onOpenUrl((event) => {
      const from = listPanes(getWorkspaceState().tree).find(
        (pane) => paneKeepsGuest(pane) && guestWebContentsId(pane.id) === event.guestWebContentsId,
      )
      openUrlInPane(event.url, from ? { fromPaneId: from.id } : undefined)
      focusAfter(getWorkspaceState().focusedPaneId)
    })
  }, [])

  useEffect(() => {
    const api = window.classify?.runs
    if (!api?.onRequestedTerminal) return
    return api.onRequestedTerminal((key) => {
      sessionOpened(key)
      openSessionInPane(key)
      focusAfter(getWorkspaceState().focusedPaneId)
    })
  }, [])

  const activeMaximizedPaneId = sideCollapsed ? null : workspace.maximizedPaneId

  return (
    <div
      ref={root}
      className="workspace"
      role="group"
      aria-label={t('workspace.label')}
      aria-keyshortcuts={keyshortcuts}
      tabIndex={-1}
      data-pane-count={visiblePanes.length}
      data-side-collapsed={sideCollapsed || undefined}
      data-resizing={resizing || undefined}
      data-tab-dragging={tabDrag ? tabDrag.source.kind : undefined}
      data-maximized={activeMaximizedPaneId || undefined}
      data-too-small={tooSmall || undefined}
      data-secondary-overlay={overlayOpen || undefined}
    >
      {workspace.loadNotice && (
        <div className="workspace-layout-notice" role="status">
          <span>{workspace.loadNotice}</span>
          <button
            type="button"
            className="link-button"
            onClick={() => dismissWorkspaceLoadNotice()}
          >
            {t('workspace.dismiss')}
          </button>
        </div>
      )}
      <SplitView
        node={layoutNode}
        hosts={hosts}
        focusedPaneId={workspace.focusedPaneId}
        maximizedPaneId={activeMaximizedPaneId}
        onDragChange={setResizing}
      />
      {overlayOpen && sideArea ? (
        <div className="workspace-secondary-overlay">
          <button
            type="button"
            className="workspace-secondary-scrim"
            aria-label={t('workspace.secondary.scrim')}
            onClick={() => {
              focusPane(sideArea.chat.id)
              focusAfter(sideArea.chat.id)
            }}
          />
          <div className="workspace-secondary-sheet">
            <SplitView
              node={sideArea.secondary}
              hosts={hosts}
              focusedPaneId={workspace.focusedPaneId}
              maximizedPaneId={activeMaximizedPaneId}
              onDragChange={setResizing}
            />
          </div>
        </div>
      ) : null}
      {visiblePanes.map((pane) => {
        const maximized = activeMaximizedPaneId === pane.id
        return createPortal(
          <PaneBody
            pane={pane}
            focused={pane.id === workspace.focusedPaneId}
            maximized={maximized}
            concealed={
              (Boolean(activeMaximizedPaneId) && !maximized) ||
              hiddenTabIds.has(pane.id) ||
              (tooSmall && pane.id !== workspace.focusedPaneId)
            }
            pointerPassthrough={dragging}
            onOpenConnection={onOpenConnection}
            onNewBot={onNewBot}
            onOpenAccount={onOpenAccount}
          />,
          hosts.get(pane.id),
          pane.id,
        )
      })}
      <TabDragLayer />
    </div>
  )
}
