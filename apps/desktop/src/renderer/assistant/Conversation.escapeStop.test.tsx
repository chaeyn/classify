// @vitest-environment jsdom
import * as Dialog from '@radix-ui/react-dialog'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  Agent,
  AssistantApi,
  AssistantIndex,
  AssistantPush,
  Message,
  Run,
  Session,
} from '../../shared/assistant'
import type { WorkspaceLayoutApi, WorkspaceLayoutDocument } from '../../shared/workspace-layout'
import { setCurrentLanguage } from '../../shared/i18n'
import { Conversation } from './Conversation'
import { QuickChatPane } from './QuickChatPane'
import { AssistantContext } from './context'
import { createFakeQuickApi, setQuickApi } from './quickClient'
import { createAssistantStore, selectStopping } from './store'
import { UiProvider } from './ui'
import { PopoutWindow } from '../workspace/PopoutWindow'

const MAIN_KEY = 'agent:chief:main'

function bot(id: string, name: string): Agent {
  return {
    id,
    name,
    emoji: null,
    title: null,
    isDefault: id === 'chief',
    status: 'working',
    unread: 0,
    activity: null,
  }
}

function mainSession(agentId: string): Session {
  return {
    key: `agent:${agentId}:main`,
    agentId,
    title: 'Main',
    preview: '',
    updatedAt: 1,
    unread: false,
    unreadCount: 0,
    readThrough: null,
    running: true,
    briefing: false,
  }
}

function runningTurn(runId = 'run-1', sessionKey = MAIN_KEY): Run {
  return {
    runId,
    sessionKey,
    agentId: 'chief',
    state: 'running',
    startedAt: 1_000,
    endedAt: null,
    draft: 'Working on it…',
    progress: null,
    steps: [],
    error: null,
  }
}

function userMessage(id: string, text: string): Message {
  return {
    id,
    role: 'user',
    text,
    timestamp: 900,
    attachments: [],
    error: false,
    tool: null,
  }
}

function createHarness(options?: { run?: Run | null; messages?: Message[] }) {
  const index: AssistantIndex = {
    agents: [bot('chief', 'Chief')],
    sessions: [mainSession('chief')],
    routines: [],
    serverPaired: true,
    server: { kind: 'connected' },
  }
  const initialRun = options?.run === undefined ? runningTurn() : options.run
  const initialMessages = options?.messages ?? [userMessage('m1', 'Check the build')]
  const listeners = new Set<(event: AssistantPush) => void>()
  const abort = vi.fn(async () => undefined)
  const send = vi.fn(async () => ({ ok: true as const, runId: 'run-2' }))
  const api: AssistantApi = {
    snapshot: vi.fn(async () => ({
      index,
      runs: initialRun ? [initialRun] : [],
      subagents: [],
    })),
    openSession: vi.fn(async () => initialMessages),
    readSession: vi.fn(async () => ({ messages: initialMessages, hasMore: false })),
    send,
    abort,
    controls: vi.fn(() => new Promise<never>(() => undefined)),
    patchSession: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
    react: vi.fn(async () => ({ ok: true as const, reactions: [] })),
    listReactions: vi.fn(async () => ({})),
    setRoutineEnabled: vi.fn(async () => ({ ok: true as const })),
    updateRoutineSchedule: vi.fn(async () => ({ ok: true as const })),
    runRoutine: vi.fn(async () => ({ ok: true as const })),
    openRoutineSession: vi.fn(async () => ({ ok: false as const, error: 'none' })),
    deleteAgent: vi.fn(async () => ({ ok: true as const })),
    subscribe: vi.fn((listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }),
  }
  const store = createAssistantStore(api)
  const stop = store.start()
  const push = (event: AssistantPush) => {
    for (const listener of listeners) listener(event)
  }
  return { api, store, abort, send, push, stop }
}

afterEach(() => {
  cleanup()
  setQuickApi(null)
  setCurrentLanguage('en')
  vi.restoreAllMocks()
  Reflect.deleteProperty(window, 'classify')
})

describe('Conversation Esc stops running turn', () => {
  it('stops a running turn from focus in the thread and prevents double-stop while stopping', async () => {
    const h = createHarness()
    await waitFor(() => expect(h.store.getState().view?.session?.key).toBe(MAIN_KEY))

    render(
      <AssistantContext.Provider
        value={{
          store: h.store,
          platform: 'linux',
          versions: null,
          hasApprovals: false,
          connection: null,
          memory: null,
          workers: null,
          workspaceLayout: null,
        }}
      >
        <UiProvider container={document.body}>
          <Conversation onOpenConnection={() => undefined} />
        </UiProvider>
      </AssistantContext.Provider>,
    )

    const stopButton = await screen.findByRole<HTMLButtonElement>('button', { name: 'Stop (Esc)' })
    expect(stopButton.disabled).toBe(false)

    const messageText = await screen.findByText('Check the build')
    const article = messageText.closest<HTMLElement>('[data-message-id]')
    if (!article) throw new Error('expected message article')
    article.focus()

    fireEvent.keyDown(article, { key: 'Escape' })
    await waitFor(() => expect(h.abort).toHaveBeenCalledTimes(1))
    expect(h.abort).toHaveBeenCalledWith(MAIN_KEY)
    expect(selectStopping(h.store.getState(), MAIN_KEY)).toBe(true)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Stopping…' }).disabled).toBe(true)

    fireEvent.keyDown(article, { key: 'Escape' })
    expect(h.abort).toHaveBeenCalledTimes(1)

    act(() => {
      h.push({ type: 'run', run: { ...runningTurn('run-1'), state: 'aborted', endedAt: 2_000 } })
    })
    await waitFor(() => expect(selectStopping(h.store.getState(), MAIN_KEY)).toBe(false))

    act(() => {
      h.push({ type: 'run', run: runningTurn('run-2') })
    })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Stop (Esc)' })).toBeTruthy())

    fireEvent.keyDown(article, { key: 'Escape' })
    await waitFor(() => expect(h.abort).toHaveBeenCalledTimes(2))
    h.stop()
  })

  it('closes an open dialog before stopping the running turn', async () => {
    const h = createHarness()
    await waitFor(() => expect(h.store.getState().view?.session?.key).toBe(MAIN_KEY))

    function HarnessWithDialog() {
      const [open, setOpen] = useState(true)
      return (
        <AssistantContext.Provider
          value={{
            store: h.store,
            platform: 'linux',
            versions: null,
            hasApprovals: false,
            connection: null,
            memory: null,
            workers: null,
            workspaceLayout: null,
          }}
        >
          <UiProvider container={document.body}>
            <Conversation onOpenConnection={() => undefined} />
            <Dialog.Root open={open} onOpenChange={setOpen}>
              <Dialog.Portal>
                <Dialog.Content aria-describedby={undefined}>
                  <Dialog.Title>Settings</Dialog.Title>
                </Dialog.Content>
              </Dialog.Portal>
            </Dialog.Root>
          </UiProvider>
        </AssistantContext.Provider>
      )
    }

    render(<HarnessWithDialog />)
    const dialog = await screen.findByRole('dialog')
    fireEvent.keyDown(dialog, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(h.abort).not.toHaveBeenCalled()

    const composer = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Chief' })
    composer.focus()
    fireEvent.keyDown(composer, { key: 'Escape' })
    await waitFor(() => expect(h.abort).toHaveBeenCalledTimes(1))
    h.stop()
  })

  it('closes Quick chat before stopping the main conversation turn', async () => {
    setQuickApi(createFakeQuickApi('empty'))
    const h = createHarness()
    await waitFor(() => expect(h.store.getState().view?.session?.key).toBe(MAIN_KEY))

    function HarnessWithQuickChat() {
      const [quickOpen, setQuickOpen] = useState(true)
      return (
        <AssistantContext.Provider
          value={{
            store: h.store,
            platform: 'linux',
            versions: null,
            hasApprovals: false,
            connection: null,
            memory: null,
            workers: null,
            workspaceLayout: null,
          }}
        >
          <UiProvider container={document.body}>
            <Conversation onOpenConnection={() => undefined} />
            {quickOpen && (
              <QuickChatPane agent={bot('chief', 'Chief')} onClose={() => setQuickOpen(false)} />
            )}
          </UiProvider>
        </AssistantContext.Provider>
      )
    }

    render(<HarnessWithQuickChat />)
    await screen.findByText('Ask Chief anything')
    const composer = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Chief' })
    composer.focus()

    fireEvent.keyDown(composer, { key: 'Escape' })
    await waitFor(() => expect(document.querySelector('#quick-chat-pane')).toBeNull())
    expect(h.abort).not.toHaveBeenCalled()

    fireEvent.keyDown(composer, { key: 'Escape' })
    await waitFor(() => expect(h.abort).toHaveBeenCalledTimes(1))
    h.stop()
  })

  it('cancels a reply intent from the thread before stopping the running turn', async () => {
    const h = createHarness()
    await waitFor(() => expect(h.store.getState().view?.session?.key).toBe(MAIN_KEY))
    h.store.dispatch({
      type: 'compose',
      intent: {
        kind: 'reply',
        sessionKey: MAIN_KEY,
        reply: { id: 'm1', sender: 'Chief', text: 'Check the build' },
      },
    })

    render(
      <AssistantContext.Provider
        value={{
          store: h.store,
          platform: 'linux',
          versions: null,
          hasApprovals: false,
          connection: null,
          memory: null,
          workers: null,
          workspaceLayout: null,
        }}
      >
        <UiProvider container={document.body}>
          <Conversation onOpenConnection={() => undefined} />
        </UiProvider>
      </AssistantContext.Provider>,
    )

    expect(await screen.findByRole('status', { name: 'Replying to Chief' })).toBeTruthy()
    const article = await waitFor(() => {
      const node = document.querySelector<HTMLElement>('[data-message-id="m1"]')
      if (!node) throw new Error('expected message article')
      return node
    })
    article.focus()

    fireEvent.keyDown(article, { key: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByRole('status', { name: 'Replying to Chief' })).toBeNull(),
    )
    expect(h.abort).not.toHaveBeenCalled()

    fireEvent.keyDown(article, { key: 'Escape' })
    await waitFor(() => expect(h.abort).toHaveBeenCalledTimes(1))
    h.stop()
  })

  it('passes Esc through in a terminal pane, another input, and concealed chat tabs', async () => {
    const h = createHarness()
    await waitFor(() => expect(h.store.getState().view?.session?.key).toBe(MAIN_KEY))
    const terminalKeyDown = vi.fn()

    const view = render(
      <AssistantContext.Provider
        value={{
          store: h.store,
          platform: 'linux',
          versions: null,
          hasApprovals: false,
          connection: null,
          memory: null,
          workers: null,
          workspaceLayout: null,
        }}
      >
        <UiProvider container={document.body}>
          <section className="workspace-pane" data-kind="chat">
            <Conversation onOpenConnection={() => undefined} visible />
          </section>
          <section className="workspace-pane" data-kind="terminal">
            <textarea
              className="runs-terminal-screen"
              aria-label="Terminal"
              onKeyDown={terminalKeyDown}
            />
          </section>
          <input aria-label="Sidebar filter" />
        </UiProvider>
      </AssistantContext.Provider>,
    )

    const terminal = document.querySelector<HTMLElement>('.runs-terminal-screen')
    if (!terminal) throw new Error('expected terminal screen')
    terminal.focus()
    const terminalEvent = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    })
    terminal.dispatchEvent(terminalEvent)
    expect(terminalKeyDown).toHaveBeenCalledTimes(1)
    expect(terminalEvent.defaultPrevented).toBe(false)
    expect(h.abort).not.toHaveBeenCalled()

    const outsideInput = screen.getByRole('textbox', { name: 'Sidebar filter' })
    outsideInput.focus()
    fireEvent.keyDown(outsideInput, { key: 'Escape' })
    expect(h.abort).not.toHaveBeenCalled()

    view.rerender(
      <AssistantContext.Provider
        value={{
          store: h.store,
          platform: 'linux',
          versions: null,
          hasApprovals: false,
          connection: null,
          memory: null,
          workers: null,
          workspaceLayout: null,
        }}
      >
        <UiProvider container={document.body}>
          <section className="workspace-pane" data-kind="chat">
            <Conversation onOpenConnection={() => undefined} visible={false} />
          </section>
        </UiProvider>
      </AssistantContext.Provider>,
    )
    const chatPane = document.querySelector<HTMLElement>('.workspace-pane[data-kind="chat"]')
    if (!chatPane) throw new Error('expected chat pane')
    chatPane.focus()
    fireEvent.keyDown(chatPane, { key: 'Escape' })
    expect(h.abort).not.toHaveBeenCalled()
    h.stop()
  })

  it('respects Esc-to-stop inside a popped-out conversation window', async () => {
    const h = createHarness()
    await waitFor(() => expect(h.store.getState().view?.session?.key).toBe(MAIN_KEY))

    const layout: WorkspaceLayoutDocument = {
      version: 6,
      tree: {
        type: 'pane',
        id: 'chat-main',
        kind: 'chat',
        ref: MAIN_KEY,
      },
      focusedPaneId: 'chat-main',
      maximizedPaneId: null,
      mainWindow: null,
      poppedOut: [
        {
          id: 'win-chat-1',
          pane: { type: 'pane', kind: 'chat', id: 'chat-pop-1', ref: MAIN_KEY },
          bounds: { x: 0, y: 0, width: 720, height: 640 },
          displayId: null,
        },
      ],
      paneZooms: {},
    }
    const workspaceLayout: WorkspaceLayoutApi = {
      get: async () => ({ document: layout, notice: null }),
      set: async () => layout,
    }
    Object.defineProperty(window, 'classify', {
      value: {
        platform: 'linux',
        workspaceLayout,
        runs: {
          list: async () => ({ locations: [], runs: [], terminals: [] }),
          onChanged: () => () => undefined,
        },
      },
      configurable: true,
      writable: true,
    })

    render(
      <AssistantContext.Provider
        value={{
          store: h.store,
          platform: 'linux',
          versions: null,
          hasApprovals: false,
          connection: null,
          memory: null,
          workers: null,
          workspaceLayout,
        }}
      >
        <UiProvider container={document.body}>
          <PopoutWindow windowId="win-chat-1" onOpenConnection={() => undefined} />
        </UiProvider>
      </AssistantContext.Provider>,
    )

    const composer = await screen.findByRole<HTMLTextAreaElement>('textbox', {
      name: 'Message Chief',
    })
    fireEvent.change(composer, { target: { value: 'Popout draft' } })
    fireEvent.keyDown(composer, { key: 'Escape', keyCode: 229 })
    expect(h.abort).not.toHaveBeenCalled()

    fireEvent.keyDown(composer, { key: 'Escape' })
    await waitFor(() => expect(h.abort).toHaveBeenCalledTimes(1))
    expect(h.abort).toHaveBeenCalledWith(MAIN_KEY)
    expect(composer.value).toBe('Popout draft')
    expect(h.send).not.toHaveBeenCalled()
    h.stop()
  })

  it('ignores Esc when focus is inside another pane beside the conversation', async () => {
    const h = createHarness()
    await waitFor(() => expect(h.store.getState().view?.session?.key).toBe(MAIN_KEY))

    render(
      <AssistantContext.Provider
        value={{
          store: h.store,
          platform: 'linux',
          versions: null,
          hasApprovals: false,
          connection: null,
          memory: null,
          workers: null,
          workspaceLayout: null,
        }}
      >
        <UiProvider container={document.body}>
          <>
            <Conversation onOpenConnection={() => undefined} />
            <aside className="worker-pane" data-kind="worker">
              <button type="button">Worker action</button>
            </aside>
          </>
        </UiProvider>
      </AssistantContext.Provider>,
    )

    const workerButton = await screen.findByRole('button', { name: 'Worker action' })
    workerButton.focus()
    fireEvent.keyDown(workerButton, { key: 'Escape' })
    expect(h.abort).not.toHaveBeenCalled()
    h.stop()
  })

  it('clears stopping if abort fails so pressing Esc again can retry', async () => {
    const h = createHarness()
    h.abort.mockRejectedValueOnce(new Error('network'))
    await waitFor(() => expect(h.store.getState().view?.session?.key).toBe(MAIN_KEY))

    await expect(h.store.abort(MAIN_KEY)).rejects.toThrow('network')
    expect(selectStopping(h.store.getState(), MAIN_KEY)).toBe(false)

    await h.store.abort(MAIN_KEY)
    expect(h.abort).toHaveBeenCalledTimes(2)
    expect(selectStopping(h.store.getState(), MAIN_KEY)).toBe(true)
    h.stop()
  })
})
