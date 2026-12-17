import { useEffect } from 'react'
import type { AppMenuAction } from '../../shared/app-menu'
import { useAssistant } from '../assistant/context'
import { findPane } from './splitTree'
import { focusPaneContent, cycleWorkspaceRegion } from './focusPaneContent'
import {
  isShortcutBlockedTarget,
  matchPaneKey,
  paneActionFromBrowserShortcut,
  paneAriaKeyshortcuts,
  type PaneKeyAction,
} from './workspaceKeys'
import { applyZoom, matchZoomKey, pointerPaneId, restoreWindowZoom } from './zoom'
import {
  closeTabOrPane,
  cycleTab,
  focusNeighborPane,
  getWorkspaceState,
  moveFocusedPane,
  openNewTab,
  requestPopOut,
  selectTab,
  splitFocusedPane,
  toggleMaximizeFocused,
} from './workspaceStore'
import { reopenClosedTab } from './reopenClosedTab'

function focusAfterAction(paneId: string | null): void {
  if (!paneId) return
  const pane = findPane(getWorkspaceState().tree, paneId)
  if (!pane) return
  requestAnimationFrame(() => focusPaneContent(pane.id, pane.kind))
}

let lastActionKey = ''
let lastActionAt = 0

function resetPaneActionDedupe(): void {
  lastActionKey = ''
  lastActionAt = 0
}

function runPaneAction(action: PaneKeyAction): void {
  const key = JSON.stringify(action)
  const now = Date.now()
  if (key === lastActionKey && now - lastActionAt < 50) return
  lastActionKey = key
  lastActionAt = now

  switch (action.type) {
    case 'split': {
      focusAfterAction(splitFocusedPane(action.direction))
      return
    }
    case 'new-tab': {
      focusAfterAction(openNewTab())
      return
    }
    case 'select-tab': {
      focusAfterAction(selectTab(action.position))
      return
    }
    case 'cycle-tab': {
      focusAfterAction(cycleTab(action.delta))
      return
    }
    case 'focus': {
      focusAfterAction(focusNeighborPane(action.direction))
      return
    }
    case 'move': {
      focusAfterAction(moveFocusedPane(action.direction))
      return
    }
    case 'maximize': {
      toggleMaximizeFocused()
      focusAfterAction(getWorkspaceState().focusedPaneId)
      return
    }
    case 'pop-out': {
      const state = getWorkspaceState()
      const pane = findPane(state.tree, state.focusedPaneId)
      if (!pane) return
      requestPopOut(pane.id, pane.ref ?? pane.kind)
      focusAfterAction(getWorkspaceState().focusedPaneId)
      return
    }
    case 'close': {
      const state = getWorkspaceState()
      const pane = findPane(state.tree, state.focusedPaneId)
      if (!pane) return
      closeTabOrPane(pane.id)
      if (pane.kind === 'terminal' && pane.ref && findPane(getWorkspaceState().tree, pane.id)) {
        return
      }
      focusAfterAction(getWorkspaceState().focusedPaneId)
      return
    }
    case 'reopen-closed-tab': {
      void reopenClosedTab().then((paneId) => focusAfterAction(paneId))
      return
    }
    case 'cycle-region': {
      cycleWorkspaceRegion()
    }
  }
}

function actionFromAppMenu(action: AppMenuAction): PaneKeyAction | null {
  if (action === 'new-tab') return { type: 'new-tab' }
  if (action === 'reopen-closed-tab') return { type: 'reopen-closed-tab' }
  if (action === 'close-tab') return { type: 'close' }
  if (action === 'next-tab') return { type: 'cycle-tab', delta: 1 }
  if (action === 'previous-tab') return { type: 'cycle-tab', delta: -1 }
  return null
}

export function useWorkspaceKeyboard(): string {
  const { platform } = useAssistant()

  useEffect(() => {
    resetPaneActionDedupe()
    restoreWindowZoom()
    let lastPointerPane: string | null = null
    const onPointerDown = (event: Event) => {
      lastPointerPane = pointerPaneId(event.target)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      const zoom = matchZoomKey(event, platform)
      if (zoom && applyZoom(zoom, document.activeElement, lastPointerPane)) {
        event.preventDefault()
        event.stopPropagation()
        return
      }
      if (isShortcutBlockedTarget(event.target)) return
      const action = matchPaneKey(event, platform)
      if (!action) return
      event.preventDefault()
      event.stopPropagation()
      runPaneAction(action)
    }

    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown)
    const stopBrowser = window.maru?.browser?.onAppShortcut((shortcut) => {
      const action = paneActionFromBrowserShortcut(shortcut)
      if (action) runPaneAction(action)
    })
    const stopMenu = window.maru?.appMenu?.onAction((menuAction) => {
      const action = actionFromAppMenu(menuAction)
      if (action) runPaneAction(action)
    })

    return () => {
      lastPointerPane = null
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown)
      stopBrowser?.()
      stopMenu?.()
    }
  }, [platform])

  return paneAriaKeyshortcuts(platform)
}
