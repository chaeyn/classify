import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { useEffect, useMemo, useState, type DragEvent, type KeyboardEvent } from 'react'
import { Icon } from '../assistant/icons'
import { IconButton } from '../assistant/ui'
import { useRuns } from '../runs/useRuns'
import { useArtifactTabNames } from './useArtifactTabNames'
import { CompactTitle } from '../assistant/CompactTitle'
import { SubagentDot } from '../assistant/Subagents'
import { useWorkerPaneTitles, workerTabDotKey } from './workerPaneTitles'
import { focusPaneContent } from './focusPaneContent'
import { tabStripSlotRef } from './paneChrome'
import { useDocumentsRevision } from '../artifacts/catalog'
import { KIND_ICON, paneTabTitle, tabElementId, tabPanelId } from './paneLabel'
import { findPane, type TabsNode } from './splitTree'
import {
  commitTabDrop,
  consumeDragClick,
  endPopoutDrag,
  POPOUT_DRAG_TYPE,
  startTabDrag,
  trackPopoutDragOver,
  useTabDrag,
} from './tabDrag'
import {
  closeTabOrPane,
  detachTab,
  focusPane,
  getWorkspaceState,
  moveTab,
  openNewTab,
} from './workspaceStore'
import { useT } from '../i18n'

function focusContent(paneId: string | null): void {
  if (!paneId) return
  const pane = findPane(getWorkspaceState().tree, paneId)
  if (!pane) return
  requestAnimationFrame(() => focusPaneContent(pane.id, pane.kind))
}

function focusTabButton(paneId: string | undefined): void {
  if (!paneId) return
  requestAnimationFrame(() => document.getElementById(tabElementId(paneId))?.focus())
}

export function TabStrip({ group, focused }: { group: TabsNode; focused: boolean }) {
  const t = useT()
  const [menuFor, setMenuFor] = useState<string | null>(null)
  const { listing } = useRuns()
  useArtifactTabNames()
  useWorkerPaneTitles()
  useDocumentsRevision()
  const drag = useTabDrag()
  const slotRef = useMemo(() => tabStripSlotRef(group.id), [group.id])

  useEffect(() => {
    const tab = document.getElementById(tabElementId(group.activeId))?.closest('.workspace-tab')
    const strip = tab?.parentElement
    if (!tab || !strip) return
    const reveal = () => tab.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    reveal()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(reveal)
    observer.observe(strip)
    observer.observe(tab)
    return () => observer.disconnect()
  }, [group.activeId, group.tabs.length])
  const draggingId = drag && drag.source.kind === 'tab' ? drag.source.paneId : null
  const dropping = drag?.target?.kind === 'strip' && drag.target.groupId === group.id

  function onDragOver(event: DragEvent<HTMLDivElement>): void {
    if (!event.dataTransfer.types.includes(POPOUT_DRAG_TYPE)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    trackPopoutDragOver(event.clientX, event.clientY)
  }

  function onDragLeave(event: DragEvent<HTMLDivElement>): void {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
    endPopoutDrag()
  }

  function onDrop(event: DragEvent<HTMLDivElement>): void {
    const windowId = event.dataTransfer.getData(POPOUT_DRAG_TYPE)
    endPopoutDrag()
    if (!windowId) return
    event.preventDefault()
    commitTabDrop(
      { kind: 'popout' },
      { kind: 'strip', groupId: group.id, index: group.tabs.length },
      windowId,
    )
  }

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number): void {
    const last = group.tabs.length - 1
    const move = event.altKey && event.shiftKey
    const target =
      event.key === 'ArrowRight'
        ? Math.min(last, index + 1)
        : event.key === 'ArrowLeft'
          ? Math.max(0, index - 1)
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? last
              : null
    if (target !== null) {
      event.preventDefault()
      const tab = group.tabs[index]
      if (move && tab) {
        moveTab(tab.id, target)
        focusTabButton(tab.id)
        return
      }
      const next = group.tabs[target]
      if (!next) return
      focusPane(next.id)
      focusTabButton(next.id)
      return
    }
    if (event.key === 'Delete') {
      event.preventDefault()
      const tab = group.tabs[index]
      if (tab) closeTabOrPane(tab.id)
    }
  }

  return (
    <div
      className="workspace-tab-strip"
      data-tabs-id={group.id}
      data-focused={focused || undefined}
      data-drop-target={dropping || undefined}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div className="workspace-tab-list" role="tablist" aria-label={t('workspace.tabs')}>
        {group.tabs.map((tab, index) => {
          const active = tab.id === group.activeId
          const title = paneTabTitle(tab, listing)
          const dotKey = tab.kind === 'worker' ? workerTabDotKey(tab.id) : undefined
          return (
            <div
              key={tab.id}
              className="workspace-tab"
              data-tab-id={tab.id}
              data-active={active || undefined}
              data-dragging={draggingId === tab.id || undefined}
            >
              <DropdownMenu.Root
                open={menuFor === tab.id}
                onOpenChange={(open) => setMenuFor(open ? tab.id : null)}
                modal={false}
              >
                <DropdownMenu.Trigger asChild>
                  <span className="workspace-tab-menu-anchor" aria-hidden />
                </DropdownMenu.Trigger>
                <button
                  type="button"
                  role="tab"
                  id={tabElementId(tab.id)}
                  className="workspace-tab-button"
                  data-tab-id={tab.id}
                  data-kind={tab.kind}
                  aria-selected={active}
                  aria-controls={tabPanelId(tab.id)}
                  tabIndex={active ? 0 : -1}
                  title={title}
                  onPointerDown={(event) =>
                    startTabDrag(event, {
                      kind: 'tab',
                      paneId: tab.id,
                      paneKind: tab.kind,
                      title,
                    })
                  }
                  onClick={() => {
                    if (consumeDragClick()) return
                    focusPane(tab.id)
                    focusContent(tab.id)
                  }}
                  onAuxClick={(event) => {
                    if (event.button !== 1) return
                    event.preventDefault()
                    closeTabOrPane(tab.id)
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault()
                    setMenuFor(tab.id)
                  }}
                  onKeyDown={(event) => onTabKeyDown(event, index)}
                >
                  {dotKey ? (
                    <SubagentDot sessionKey={dotKey} />
                  ) : (
                    <Icon name={KIND_ICON[tab.kind]} size={14} />
                  )}
                  <span className="workspace-tab-title">
                    {tab.kind === 'worker' ? <CompactTitle title={title} /> : title}
                  </span>
                </button>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content className="menu" side="bottom" align="start" sideOffset={4}>
                    <DropdownMenu.Item className="menu-item" onSelect={() => detachTab(tab.id)}>
                      {t('workspace.tab.moveToPane')}
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      className="menu-item"
                      onSelect={() => detachTab(tab.id, { kind: 'window', title })}
                    >
                      {t('workspace.tab.moveToWindow')}
                    </DropdownMenu.Item>
                    <DropdownMenu.Separator className="menu-separator" />
                    <DropdownMenu.Item
                      className="menu-item"
                      onSelect={() => closeTabOrPane(tab.id)}
                    >
                      {t('workspace.tab.close')}
                    </DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
              <button
                type="button"
                className="workspace-tab-close"
                aria-label={t('workspace.tab.closeNamed', { title })}
                tabIndex={-1}
                onClick={() => closeTabOrPane(tab.id)}
              >
                <Icon name="close" size={12} />
              </button>
            </div>
          )
        })}
      </div>
      <IconButton
        className="pane-header-button workspace-tab-new"
        label={t('workspace.newTab')}
        icon="plus"
        iconSize={14}
        size="sm"
        onClick={() => focusContent(openNewTab())}
      />
      <div className="workspace-tab-actions" ref={slotRef} />
    </div>
  )
}
