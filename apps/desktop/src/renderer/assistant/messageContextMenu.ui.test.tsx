// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Message } from '../../shared/assistant'
import { AssistantContext, type AssistantEnvironment } from './context'
import { Bubble } from './MessageBubble'
import type { AssistantStore } from './store'
import {
  EMPTY_ARTIFACT_VERSIONS,
  LoadedContext,
  ThreadContext,
  type ThreadServices,
} from './thread-context'
import { UiProvider } from './ui'

afterEach(cleanup)

const QUOTED: Message['replyTo'] = { id: 'earlier', text: 'Earlier note', sender: 'Ada' }

function reply(): Message {
  return {
    id: 'reply-1',
    role: 'assistant',
    text: 'A **bold** answer',
    timestamp: Date.parse('2026-12-06T10:00:00.000Z'),
    attachments: [],
    error: false,
    tool: null,
    replyTo: QUOTED,
  }
}

function renderBubble(jumpTo = vi.fn(), speakerAgentId?: string, persistentActions = false) {
  const store = {
    getState: () => ({ index: { agents: [] } }),
    subscribe: () => () => undefined,
  } as unknown as AssistantStore
  const services: ThreadServices = {
    actions: null,
    compactDirectActions: false,
    mentionMembers: [],
    mentionTeams: [],
    artifactVersions: EMPTY_ARTIFACT_VERSIONS,
    jumpTo,
    announce: () => undefined,
  }
  render(
    <AssistantContext.Provider value={{ store } as AssistantEnvironment}>
      <UiProvider container={null}>
        <ThreadContext.Provider value={services}>
          <LoadedContext.Provider value={() => true}>
            <Bubble
              message={reply()}
              delivery={{ state: 'delivered' }}
              active
              speakerAgentId={speakerAgentId}
              persistentActions={persistentActions}
              onActivate={() => undefined}
            />
          </LoadedContext.Provider>
        </ThreadContext.Provider>
      </UiProvider>
    </AssistantContext.Provider>,
  )
  return { jumpTo }
}

function renderOldDelivery(
  delivery: { state: 'failed'; error: string } | { state: 'unconfirmed'; error: string },
) {
  const store = {
    getState: () => ({ index: { agents: [] } }),
    subscribe: () => () => undefined,
  } as unknown as AssistantStore
  const services: ThreadServices = {
    actions: null,
    compactDirectActions: false,
    mentionMembers: [],
    mentionTeams: [],
    artifactVersions: EMPTY_ARTIFACT_VERSIONS,
    jumpTo: () => undefined,
    announce: () => undefined,
  }
  render(
    <AssistantContext.Provider value={{ store } as AssistantEnvironment}>
      <UiProvider container={null}>
        <ThreadContext.Provider value={services}>
          <Bubble
            message={reply()}
            delivery={delivery}
            active={false}
            recent={false}
            onActivate={() => undefined}
          />
        </ThreadContext.Provider>
      </UiProvider>
    </AssistantContext.Provider>,
  )
}

describe('message actions without a More button', () => {
  it('shows failed and unconfirmed notes on an old row before any interaction', () => {
    renderOldDelivery({ state: 'failed', error: 'Offline' })
    expect(screen.getByText('Not sent: Offline')).toBeTruthy()
    cleanup()
    renderOldDelivery({ state: 'unconfirmed', error: 'Offline' })
    expect(screen.getByText('Connection lost. Checking whether it was sent…')).toBeTruthy()
  })
  it('has no More button in the hover toolbar', () => {
    renderBubble()
    const toolbar = screen.getByRole('toolbar', { name: 'Message actions' })
    expect(within(toolbar).queryByRole('button', { name: 'More actions' })).toBeNull()
    expect(within(toolbar).getByRole('button', { name: /^Copy/ })).toBeTruthy()
  })

  it('keeps copy as plain text and jump to quote in the message context menu', async () => {
    const { jumpTo } = renderBubble()
    const article = document.querySelector('article')
    if (!article) throw new Error('missing message')
    fireEvent.contextMenu(article, { clientX: 20, clientY: 20 })
    const menu = await screen.findByRole('menu')
    expect(within(menu).getByRole('menuitem', { name: /Copy as Markdown/ })).toBeTruthy()
    expect(within(menu).getByRole('menuitem', { name: /Copy as plain text/ })).toBeTruthy()
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Jump to quoted message/ }))
    expect(jumpTo).toHaveBeenCalledWith('earlier')
  })
})

function stubWidths(thread: number, bubble: number, row: number) {
  const offset = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.classList.contains('message-actions') ? row : bubble
  })
  const client = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(thread)
  return () => {
    offset.mockRestore()
    client.mockRestore()
  }
}

describe('team member message action row placement', () => {
  it('sits beside a narrow bubble and in the corner of a bubble that fills the thread', () => {
    const restore = stubWidths(600, 200, 120)
    renderBubble(vi.fn(), 'ada')
    expect(document.querySelector('article')?.getAttribute('data-actions-aside')).toBe('')
    cleanup()
    restore()

    const wide = stubWidths(600, 560, 120)
    renderBubble(vi.fn(), 'ada')
    expect(document.querySelector('article')?.getAttribute('data-actions-aside')).toBe('corner')
    wide()
  })

  it("keeps the last answer's pinned actions in the row under the bubble", () => {
    for (const bubble of [200, 560]) {
      const restore = stubWidths(600, bubble, 120)
      renderBubble(vi.fn(), 'ada', true)
      expect(document.querySelector('article')?.hasAttribute('data-actions-aside')).toBe(false)
      cleanup()
      restore()
    }
  })
})
