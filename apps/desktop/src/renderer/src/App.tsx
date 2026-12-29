import { useEffect, useState } from 'react'
import { AssistantContext, type AssistantEnvironment } from '../assistant/context'
import { AssistantApp } from '../assistant/AssistantPanel'
import type { ResolvedEnvironment } from '../assistant/environment'
import { windowLastChatStore } from '../assistant/lastChat'
import { createAssistantStore } from '../assistant/store'
import { UiProvider } from '../assistant/ui'
import { bootDocuments } from '../artifacts/boot'
import { bootNotes } from '../notes/client'
import { PopoutWindow } from '../workspace/PopoutWindow'
import { readPaneWindowId } from '../workspace/paneWindowId'
import '../assistant/fonts.css'
import '../assistant/tokens.css'
import '../assistant/panel.css'
import '../assistant/motion.css'

bootDocuments()
bootNotes()

function PopoutApp({ environment }: { environment: ResolvedEnvironment }) {
  const windowId = readPaneWindowId()
  const [root, setRoot] = useState<HTMLDivElement | null>(null)
  const [assistantEnv] = useState<AssistantEnvironment>(() => ({
    store: createAssistantStore(environment.api),
    platform: environment.platform,
    versions: environment.versions,
    hasApprovals: environment.hasApprovals,
    connection: environment.connection,
    memory: environment.memory,
    workers: environment.workers,
    subscriptions: environment.subscriptions,
    serverSettings: environment.serverSettings,
    taskModels: environment.taskModels,
    serverConnectors: environment.serverConnectors,
    workspaceLayout: environment.workspaceLayout,
  }))

  useEffect(() => assistantEnv.store.start(), [assistantEnv.store])

  if (!windowId) return null
  return (
    <AssistantContext.Provider value={assistantEnv}>
      <UiProvider container={root}>
        <div ref={setRoot} className="assistant" data-platform={environment.platform} data-popout>
          <PopoutWindow windowId={windowId} onOpenConnection={() => undefined} />
        </div>
      </UiProvider>
    </AssistantContext.Provider>
  )
}

export function App({ environment }: { environment: ResolvedEnvironment }) {
  const paneWindowId = readPaneWindowId()
  if (paneWindowId) {
    return <PopoutApp environment={environment} />
  }

  return <MainApp environment={environment} />
}

function MainApp({ environment }: { environment: ResolvedEnvironment }) {
  const [lastChat] = useState(windowLastChatStore)
  const {
    api,
    platform,
    versions,
    hasApprovals,
    connection,
    memory,
    workers,
    subscriptions,
    serverSettings,
    taskModels,
    serverConnectors,
    workspaceLayout,
  } = environment
  return (
    <AssistantApp
      api={api}
      platform={platform}
      versions={versions}
      hasApprovals={hasApprovals}
      connection={connection}
      memory={memory}
      workers={workers}
      subscriptions={subscriptions}
      serverSettings={serverSettings}
      taskModels={taskModels}
      serverConnectors={serverConnectors}
      workspaceLayout={workspaceLayout}
      lastChat={lastChat}
    />
  )
}
