// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Message, Run } from '../../shared/assistant'
import { setCurrentLanguage } from '../../shared/i18n'
import { AssistantContext, type AssistantEnvironment } from './context'
import type { OlderStatus } from './olderHistory'
import type { AssistantState, AssistantStore } from './store'
import { Thread, type ThreadItem } from './Thread'
import { UiProvider } from './ui'
import { CHAT_FIND_ACTIVE_PREFIX, CHAT_FIND_MATCH_PREFIX } from './chatFindHighlight'

const NOW = Date.UTC(2026, 10, 17, 12, 0, 0)

type ScrollBox = HTMLElement & {
  _scrollTop: number
  _scrollHeight: number
  _clientHeight: number
}

type FakeHighlight = { ranges: Range[] }

function stubEnvironment(platform = 'linux'): AssistantEnvironment {
  const state = {
    index: {
      agents: [],
      sessions: [],
      server: { kind: 'connected' },
      routines: [],
    },
  } as unknown as AssistantState
  const store = {
    getState: () => state,
    subscribe: () => () => undefined,
  } as unknown as AssistantStore
  return { store, platform } as AssistantEnvironment
}

function message(id: string, role: Message['role'], text: string): Message {
  return {
    id,
    role,
    text,
    timestamp: NOW,
    attachments: [],
    error: false,
    tool: null,
  }
}

function bubble(id: string, role: Message['role'], text: string): ThreadItem {
  return {
    kind: 'bubble',
    key: id,
    message: message(id, role, text),
    delivery: { state: 'delivered' },
  }
}

function streaming(draft: string, runId = 'run-1'): ThreadItem {
  const run: Run = {
    runId,
    sessionKey: 'agent:test:main',
    agentId: 'test',
    state: 'running',
    startedAt: NOW,
    endedAt: null,
    progress: null,
    draft,
    error: null,
    steps: [],
  }
  return { kind: 'streaming-run', key: `run-${runId}`, run }
}

type TreeOptions = {
  items: ThreadItem[]
  platform?: string
  older?: OlderStatus
  onLoadOlder?: () => void
  conversationKey?: string
  threadKey?: string
  otherPane?: ReactNode
  showComposer?: boolean
}

function tree({
  items,
  platform = 'linux',
  older,
  onLoadOlder,
  conversationKey,
  threadKey,
  otherPane,
  showComposer = true,
}: TreeOptions) {
  return (
    <AssistantContext.Provider value={stubEnvironment(platform)}>
      <UiProvider container={null}>
        <div className="workspace-pane" data-kind="chat" data-focused>
          <div className="conversation">
            <div className="conversation-main">
              <Thread
                key={threadKey}
                items={items}
                label="Conversation"
                chatFind
                conversationKey={conversationKey}
                older={older}
                onLoadOlder={onLoadOlder}
              />
              {showComposer && (
                <div className="composer-dock">
                  <div className="composer">
                    <textarea aria-label="Message" className="composer-input" />
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
        {otherPane}
      </UiProvider>
    </AssistantContext.Provider>
  )
}

function renderThread(options: TreeOptions) {
  return render(tree(options))
}

function scrollerBox(): ScrollBox {
  const scroller = document.querySelector('.thread-scroll')
  if (!(scroller instanceof HTMLElement)) throw new Error('missing thread-scroll')
  return scroller as ScrollBox
}

function findInput(): HTMLInputElement {
  return screen.getByRole<HTMLInputElement>('searchbox', { name: 'Find in chat' })
}

function openFind(target: Document | Element | Node | Window = document.body, platform = 'linux') {
  fireEvent.keyDown(target, {
    key: 'f',
    code: 'KeyF',
    metaKey: platform === 'darwin',
    ctrlKey: platform !== 'darwin',
  })
}

function nextButton(): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>('button', { name: 'Next match' })
}

function previousButton(): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>('button', { name: 'Previous match' })
}

function installHighlightStub(): Map<string, FakeHighlight> {
  const registry = new Map<string, FakeHighlight>()
  class FakeHighlight {
    readonly ranges: Range[]
    constructor(...ranges: Range[]) {
      this.ranges = ranges
    }
  }
  const original = (globalThis as { CSS?: Record<string, unknown> }).CSS
  const fakeCss = Object.create(original ?? null) as Record<string, unknown>
  fakeCss.highlights = registry
  if (typeof fakeCss.escape !== 'function') {
    fakeCss.escape = (value: string) => value.replace(/["\\]/g, '\\$&')
  }
  vi.stubGlobal('CSS', fakeCss)
  vi.stubGlobal('Highlight', FakeHighlight)
  return registry
}

function activeHighlight(registry: Map<string, FakeHighlight>): FakeHighlight | undefined {
  return [...registry.entries()].find(([name]) => name.startsWith(CHAT_FIND_ACTIVE_PREFIX))?.[1]
}

function matchHighlight(registry: Map<string, FakeHighlight>): FakeHighlight | undefined {
  return [...registry.entries()].find(([name]) => name.startsWith(CHAT_FIND_MATCH_PREFIX))?.[1]
}

function rangeMessageIds(highlight: FakeHighlight | undefined): string[] {
  if (!highlight) return []
  return highlight.ranges.map((range) => {
    const node = range.startContainer
    const element = node instanceof Element ? node : node.parentElement
    return element?.closest<HTMLElement>('[data-message-id]')?.dataset.messageId ?? ''
  })
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  Element.prototype.scrollTo = vi.fn(function scrollTo(
    this: HTMLElement,
    options?: ScrollToOptions | number,
  ) {
    const top = typeof options === 'number' ? options : options?.top
    if (typeof top === 'number') this.scrollTop = top
  })
  let frameTime = 0
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frameTime += 16
    callback(frameTime)
    return 0
  })
  Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
    configurable: true,
    get(this: ScrollBox) {
      return this._scrollTop ?? 0
    },
    set(this: ScrollBox, value: number) {
      this._scrollTop = value
    },
  })
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
    configurable: true,
    get(this: ScrollBox) {
      return this._scrollHeight ?? 2000
    },
  })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get(this: ScrollBox) {
      return this._clientHeight ?? 400
    },
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  setCurrentLanguage('en', ['en-US'])
})

describe('Chat find window and older history', () => {
  it('searches the last 100 messages and finds older matches only after Search older messages', async () => {
    const onLoadOlder = vi.fn()
    function Harness() {
      const [state, setState] = useState(() => ({
        older: 'more' as OlderStatus,
        items: Array.from({ length: 100 }, (_, index) => {
          const id = index + 20
          return bubble(
            `m${String(id)}`,
            index % 2 === 0 ? 'user' : 'assistant',
            `Message ${String(id)}`,
          )
        }),
      }))
      return tree({
        items: state.items,
        older: state.older,
        onLoadOlder: () => {
          onLoadOlder()
          setState((current) => ({
            older: 'start',
            items: [
              ...Array.from({ length: 20 }, (_, index) =>
                bubble(
                  `m${String(index)}`,
                  index % 2 === 0 ? 'user' : 'assistant',
                  index === 5 ? 'ancientphrase lives here' : `Message ${String(index)}`,
                ),
              ),
              ...current.items,
            ],
          }))
        },
      })
    }

    render(<Harness />)
    openFind()
    const input = await screen.findByRole<HTMLInputElement>('searchbox', { name: 'Find in chat' })
    fireEvent.change(input, { target: { value: 'ancientphrase' } })

    expect(screen.getByText('Last 100 messages')).toBeTruthy()
    expect(screen.getByText('No matches')).toBeTruthy()
    expect(onLoadOlder).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Search older messages' }))

    await waitFor(() => expect(screen.getByText('1 match')).toBeTruthy())
    expect(onLoadOlder).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(input)
    expect(screen.queryByRole('button', { name: 'Search older messages' })).toBeNull()
  })

  it('finds a term in the latest 100 without loading older history', () => {
    const onLoadOlder = vi.fn()
    const items = Array.from({ length: 120 }, (_, index) =>
      bubble(
        `m${String(index)}`,
        index % 2 === 0 ? 'user' : 'assistant',
        index === 105 ? 'recentphrase target' : `Message ${String(index)}`,
      ),
    )
    renderThread({ items, older: 'more', onLoadOlder })
    openFind()
    const input = findInput()
    fireEvent.change(input, { target: { value: 'recentphrase' } })

    expect(screen.getByText('1 match')).toBeTruthy()
    expect(onLoadOlder).not.toHaveBeenCalled()
  })

  it('never loads older history just because find scrolls near the top', () => {
    const onLoadOlder = vi.fn()
    const items = Array.from({ length: 10 }, (_, index) =>
      bubble(`m${String(index)}`, 'user', `Message ${String(index)}`),
    )
    renderThread({ items, older: 'more', onLoadOlder })
    openFind()
    const input = findInput()
    fireEvent.change(input, { target: { value: 'message' } })
    const box = scrollerBox()
    box._scrollTop = 0
    fireEvent.scroll(box)

    expect(onLoadOlder).not.toHaveBeenCalled()
  })

  it('says there are no matches in the conversation at the history start', () => {
    renderThread({
      items: [bubble('m1', 'user', 'Only one message')],
      older: 'start',
    })
    openFind()
    fireEvent.change(findInput(), { target: { value: 'missing' } })
    expect(screen.getByText('No matches in the conversation')).toBeTruthy()
  })
})

describe('Chat find ordering and status', () => {
  const items = [
    bubble('m1', 'user', 'alpha one'),
    bubble('m2', 'assistant', 'alpha two and alpha three'),
    bubble('m3', 'user', 'alpha four'),
  ]

  it('starts on the newest match and moves with Enter, Shift+Enter, and the buttons with wrapping', () => {
    renderThread({ items })
    openFind()
    const input = findInput()
    fireEvent.change(input, { target: { value: 'alpha' } })

    const status = screen.getByText('1 of 4')
    expect(status.getAttribute('aria-live')).toBe('polite')

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByText('2 of 4')).toBeTruthy()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByText('3 of 4')).toBeTruthy()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByText('4 of 4')).toBeTruthy()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByText('1 of 4')).toBeTruthy()

    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    expect(screen.getByText('4 of 4')).toBeTruthy()
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    expect(screen.getByText('3 of 4')).toBeTruthy()

    fireEvent.click(nextButton())
    expect(screen.getByText('4 of 4')).toBeTruthy()
    fireEvent.click(nextButton())
    expect(screen.getByText('1 of 4')).toBeTruthy()
    fireEvent.click(previousButton())
    expect(screen.getByText('4 of 4')).toBeTruthy()
  })

  it('shows 1 match and clears the status and query on an empty query', () => {
    renderThread({ items })
    openFind()
    const input = findInput()
    fireEvent.change(input, { target: { value: 'four' } })
    expect(screen.getByText('1 match')).toBeTruthy()

    fireEvent.change(input, { target: { value: '' } })
    expect(screen.queryByText(/match/i)).toBeNull()
    expect(screen.queryByText(/of \d/)).toBeNull()
    expect(input.value).toBe('')
  })

  it('shows Korean find labels and status', () => {
    setCurrentLanguage('ko', ['ko-KR'])
    renderThread({ items })
    openFind()
    const input = screen.getByRole<HTMLInputElement>('searchbox', { name: '채팅에서 찾기' })
    fireEvent.change(input, { target: { value: 'alpha' } })
    expect(screen.getByText('1/4')).toBeTruthy()
    expect(screen.getByRole('button', { name: '이전 결과' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '다음 결과' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '찾기 닫기' })).toBeTruthy()
  })
})

describe('Chat find shortcut scoping', () => {
  it('opens from the composer on macOS, selects the query on Cmd+F again, and Esc restores focus', async () => {
    renderThread({ items: [bubble('m1', 'user', 'alpha text')], platform: 'darwin' })
    const composer = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' })
    composer.focus()
    openFind(composer, 'darwin')

    const input = await screen.findByRole<HTMLInputElement>('searchbox', { name: 'Find in chat' })
    expect(document.activeElement).toBe(input)

    fireEvent.change(input, { target: { value: 'alpha' } })
    input.setSelectionRange(0, 0)
    openFind(input, 'darwin')
    expect(document.activeElement).toBe(input)
    expect(input.selectionStart).toBe(0)
    expect(input.selectionEnd).toBe(5)

    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(document.activeElement).toBe(composer)
  })

  it('opens with Ctrl+F on non-mac platforms', () => {
    renderThread({ items: [bubble('m1', 'user', 'alpha text')], platform: 'linux' })
    const composer = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' })
    composer.focus()
    openFind(composer, 'linux')
    expect(screen.getByRole('searchbox', { name: 'Find in chat' })).toBeTruthy()
  })

  it('does not hijack Ctrl+F from PDF, terminal, or document panes', () => {
    renderThread({
      items: [bubble('m1', 'user', 'alpha text')],
      otherPane: (
        <>
          <div className="workspace-pane" data-kind="document">
            <input aria-label="PDF find" />
          </div>
          <div className="workspace-pane" data-kind="terminal">
            <textarea aria-label="Terminal input" />
          </div>
        </>
      ),
    })
    const pdf = screen.getByLabelText('PDF find')
    pdf.focus()
    openFind(pdf)
    expect(screen.queryByRole('searchbox')).toBeNull()

    const terminal = screen.getByLabelText('Terminal input')
    terminal.focus()
    openFind(terminal)
    expect(screen.queryByRole('searchbox')).toBeNull()
  })

  it('ignores an open dialog and IME composition', () => {
    renderThread({ items: [bubble('m1', 'user', 'alpha text')] })
    const composer = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' })
    composer.focus()

    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    document.body.append(dialog)
    openFind(composer)
    expect(screen.queryByRole('searchbox')).toBeNull()
    dialog.remove()

    fireEvent.keyDown(composer, { key: 'Process', code: 'KeyF', ctrlKey: true })
    expect(screen.queryByRole('searchbox')).toBeNull()

    openFind(composer)
    expect(screen.getByRole('searchbox')).toBeTruthy()
  })
})

describe('Chat find highlights', () => {
  it('registers active and other CSS highlights with token styles and switches the active one', () => {
    const registry = installHighlightStub()
    renderThread({
      items: [bubble('m1', 'assistant', 'alpha older'), bubble('m2', 'user', 'alpha newer')],
    })
    openFind()
    const input = findInput()
    fireEvent.change(input, { target: { value: 'alpha' } })

    expect(rangeMessageIds(activeHighlight(registry))).toEqual(['m2'])
    expect(rangeMessageIds(matchHighlight(registry))).toEqual(['m1'])
    const style = document.head.querySelector('style[data-classify-chat-find]')
    expect(style?.textContent).toContain('var(--chat-find-highlight-active-bg)')
    expect(style?.textContent).toContain('var(--chat-find-highlight-active-text)')
    expect(style?.textContent).toContain('var(--chat-find-highlight-bg)')

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(rangeMessageIds(activeHighlight(registry))).toEqual(['m1'])
    expect(rangeMessageIds(matchHighlight(registry))).toEqual(['m2'])
  })

  it('clears highlights on close and on an empty query', () => {
    const registry = installHighlightStub()
    renderThread({ items: [bubble('m1', 'user', 'alpha text')] })
    openFind()
    const input = findInput()
    fireEvent.change(input, { target: { value: 'alpha' } })
    expect(registry.size).toBeGreaterThan(0)

    fireEvent.change(input, { target: { value: '' } })
    expect(registry.size).toBe(0)

    fireEvent.change(input, { target: { value: 'alpha' } })
    expect(registry.size).toBeGreaterThan(0)
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(registry.size).toBe(0)
    expect(document.head.querySelector('style[data-classify-chat-find]')).toBeNull()
  })

  it('does not crash when CSS Custom Highlight API is unavailable', () => {
    vi.stubGlobal('CSS', {})
    vi.stubGlobal('Highlight', undefined)
    renderThread({ items: [bubble('m1', 'user', 'alpha text')] })
    openFind()
    const input = findInput()
    fireEvent.change(input, { target: { value: 'alpha' } })
    expect(() => fireEvent.keyDown(input, { key: 'Enter' })).not.toThrow()
    expect(() => fireEvent.keyDown(input, { key: 'Escape' })).not.toThrow()
    expect(screen.queryByRole('searchbox')).toBeNull()
  })

  it('clears and closes when the conversation switches', () => {
    const registry = installHighlightStub()
    const first = { items: [bubble('m1', 'user', 'alpha text')], threadKey: 'one' }
    const view = renderThread(first)
    openFind()
    fireEvent.change(findInput(), { target: { value: 'alpha' } })
    expect(registry.size).toBeGreaterThan(0)

    view.rerender(
      tree({
        items: [bubble('m2', 'user', 'other text')],
        threadKey: 'two',
        conversationKey: 'two',
      }),
    )
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(registry.size).toBe(0)
  })
})

describe('Chat find scrolling and progressive mounting', () => {
  it('mounts an unmounted match row without mounting the whole thread and scrolls it into view', async () => {
    const scrolled: string[] = []
    Element.prototype.scrollIntoView = vi.fn(function scrollIntoView(this: HTMLElement) {
      if (this.dataset.messageId) scrolled.push(this.dataset.messageId)
    })
    const items = Array.from({ length: 1000 }, (_, index) =>
      bubble(
        `m${String(index)}`,
        index % 2 === 0 ? 'user' : 'assistant',
        index === 920 ? 'deepmatch in older window' : `Message ${String(index)}`,
      ),
    )
    const { container } = renderThread({ items })
    expect(container.querySelector('[data-message-id="m920"]')).toBeNull()

    openFind()
    fireEvent.change(findInput(), { target: { value: 'deepmatch' } })

    await waitFor(() => expect(container.querySelector('[data-message-id="m920"]')).not.toBeNull())
    expect(scrolled).toContain('m920')
    expect(container.querySelectorAll('.message').length).toBeLessThan(200)
    expect(container.querySelector('[data-message-id="m0"]')).toBeNull()
  })

  it('pauses bottom-follow while finding and resumes it on close', () => {
    const items = [bubble('u1', 'user', 'needle in old message'), streaming('draft one')]
    const view = renderThread({ items })
    const box = scrollerBox()

    openFind()
    const input = findInput()
    fireEvent.change(input, { target: { value: 'needle' } })

    box._scrollTop = box.scrollHeight - box.clientHeight
    fireEvent.scroll(box)
    box._scrollHeight = 2600
    view.rerender(
      tree({
        items: [bubble('u1', 'user', 'needle in old message'), streaming('draft one two')],
      }),
    )
    expect(box.scrollTop).toBe(1600)

    fireEvent.keyDown(input, { key: 'Escape' })
    expect(box.scrollTop).toBe(2200)
    box._scrollHeight = 3000
    view.rerender(
      tree({
        items: [bubble('u1', 'user', 'needle in old message'), streaming('draft one two three')],
      }),
    )
    expect(box.scrollTop).toBe(2600)
  })
})
