import { useEffect, useState } from 'react'
import type { PaneNode } from '../../shared/workspace-layout'
import { useBotAppearanceSync, useBotAccent } from '../assistant/botAppearance'
import { useAssistant, useAssistantState } from '../assistant/context'
import { selectCurrentAgent } from '../assistant/store'
import { PaneBody, PaneWindowProvider } from './PaneBodies'
import { focusPaneContent } from './focusPaneContent'
import { matchPaneKey, paneAriaKeyshortcuts, isShortcutBlockedTarget } from './workspaceKeys'
import { requestDockBack } from './workspaceStore'
import { useT, type MessageKey } from '../i18n'
import './workspace.css'

function BindPopoutChat({ pane }: { pane: PaneNode }) {
  const { store } = useAssistant()
  useEffect(() => {
    if (pane.kind === 'chat' && pane.ref) {
      store.dispatch({ type: 'select-session', sessionKey: pane.ref })
    }
  }, [pane, store])
  return null
}

export function PopoutWindow({
  windowId,
  onOpenConnection,
}: {
  windowId: string
  onOpenConnection(): void
}) {
  const t = useT()
  const [pane, setPane] = useState<PaneNode | null>(null)
  const [error, setError] = useState<MessageKey | null>(null)
  const assistantState = useAssistantState()
  const agent = assistantState.view?.kind === 'agent' ? selectCurrentAgent(assistantState) : null
  useBotAppearanceSync(pane?.kind === 'chat')
  useBotAccent(pane?.kind === 'chat' ? agent : null)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const api = window.classify?.workspaceLayout
      if (!api) {
        setError('workspace.popout.unavailable')
        return
      }
      const { document: layout } = await api.get()
      if (cancelled) return
      const entry = layout.poppedOut.find((item) => item.id === windowId)
      if (!entry) {
        setError('workspace.popout.gone')
        return
      }
      setPane(entry.pane)
      window.document.title = entry.pane.ref ?? entry.pane.kind
      requestAnimationFrame(() => focusPaneContent(entry.pane.id, entry.pane.kind))
    })()
    return () => {
      cancelled = true
    }
  }, [windowId])

  useEffect(() => {
    const platform = window.classify?.platform ?? 'linux'
    const dock = () => requestDockBack(windowId)
    const onKeyDown = (event: KeyboardEvent) => {
      if (isShortcutBlockedTarget(event.target)) return
      const action = matchPaneKey(event, platform)
      if (!action) return
      if (action.type === 'close' || action.type === 'pop-out') {
        event.preventDefault()
        event.stopPropagation()
        dock()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    const stopMenu = window.classify?.appMenu?.onAction((action) => {
      if (action === 'close-tab') dock()
    })
    const stopBrowser = window.classify?.browser?.onAppShortcut((shortcut) => {
      if (shortcut === 'close-pane' || shortcut === 'pop-out') dock()
    })
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      stopMenu?.()
      stopBrowser?.()
    }
  }, [windowId])

  if (error) {
    return (
      <div className="workspace workspace-popout" role="alert">
        <p className="rail-empty">{t(error)}</p>
      </div>
    )
  }

  if (!pane) {
    return <div className="workspace workspace-popout" aria-busy="true" />
  }

  return (
    <PaneWindowProvider windowId={windowId}>
      <BindPopoutChat pane={pane} />
      <div
        className="workspace workspace-popout"
        role="group"
        aria-label={t('workspace.popout.label')}
        aria-keyshortcuts={paneAriaKeyshortcuts(window.classify?.platform ?? 'linux')}
        data-pane-count={1}
      >
        <div className="workspace-slot" data-pane-id={pane.id} data-focused>
          <PaneBody pane={pane} focused maximized={false} onOpenConnection={onOpenConnection} />
        </div>
      </div>
    </PaneWindowProvider>
  )
}
