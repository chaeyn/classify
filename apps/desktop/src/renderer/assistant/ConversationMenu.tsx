import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { useState } from 'react'
import { ChatArtifactsMenu } from '../artifacts/ChatArtifactsMenu'
import { useArtifactListSupport } from '../artifacts/useArtifactList'
import { ChatLibraryMenu } from './ChatLibraryMenu'
import { useAssistant, useSteadyAssistantState, usePortalContainer } from './context'
import { conversationMarkdown, exportConversationFile } from './conversationExport'
import { selectTranscript } from './store'
import { IconButton } from './ui'
import { useServerFeature } from '../update/useServerFeature'
import { useT } from '../i18n'

export function ConversationMenu() {
  const t = useT()
  const { store } = useAssistant()
  const state = useSteadyAssistantState()
  const container = usePortalContainer()
  const support = useArtifactListSupport()
  const feature = useServerFeature('conversation.suggestReply')
  const sessionKey = state.view?.session?.kind === 'existing' ? state.view.session.key : null
  const session =
    sessionKey === null
      ? null
      : (state.index.sessions.find((candidate) => candidate.key === sessionKey) ?? null)
  const suggestionOff = session?.replySuggest === false
  const [library, setLibrary] = useState(false)
  const [artifacts, setArtifacts] = useState(false)

  function onExport(): void {
    const transcript = selectTranscript(store.getState())
    const messages = transcript?.status === 'ready' ? transcript.messages : []
    void exportConversationFile('conversation', conversationMarkdown(messages))
  }

  function onToggleReplySuggest(): void {
    if (sessionKey === null || session === null) return
    void store
      .patchSession(sessionKey, { replySuggest: suggestionOff ? null : false })
      .catch(() => undefined)
  }

  return (
    <>
      <DropdownMenu.Root modal={false}>
        <DropdownMenu.Trigger asChild>
          <IconButton label={t('chat.menu.label')} icon="more" />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal container={container}>
          <DropdownMenu.Content className="menu" side="bottom" align="end" sideOffset={6}>
            <DropdownMenu.Item className="menu-item" onSelect={onExport}>
              {t('chat.menu.export')}
            </DropdownMenu.Item>
            <DropdownMenu.Item className="menu-item" onSelect={() => setLibrary(true)}>
              {t('chat.menu.library')}
            </DropdownMenu.Item>
            {support === 'yes' && sessionKey ? (
              <DropdownMenu.Item className="menu-item" onSelect={() => setArtifacts(true)}>
                {t('chat.menu.artifacts')}
              </DropdownMenu.Item>
            ) : null}
            {feature.kind !== 'missing' && sessionKey !== null && session !== null ? (
              <DropdownMenu.Item className="menu-item" onSelect={onToggleReplySuggest}>
                {t(suggestionOff ? 'chat.menu.replySuggestOn' : 'chat.menu.replySuggestOff')}
              </DropdownMenu.Item>
            ) : null}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <ChatLibraryMenu open={library} onOpenChange={setLibrary} trigger={false} />
      <ChatArtifactsMenu
        sessionKey={sessionKey}
        open={artifacts}
        onOpenChange={setArtifacts}
        trigger={false}
      />
    </>
  )
}
