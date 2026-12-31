// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createRef, useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CommentRef, Message } from '../../shared/assistant'
import { setCurrentLanguage } from '../../shared/i18n'
import { Composer, type ComposerHandle, type ComposerIntent } from './Composer'
import { composerComments } from './composerComments'
import { CommentSelectionPopover } from './CommentSelectionPopover'
import { applyCommentQuoteHighlight, chooseQuoteRange } from './commentQuoteHighlight'
import { quoteFromSelection } from './commentSelection'
import { AssistantContext, type AssistantEnvironment } from './context'
import type { AssistantState, AssistantStore } from './store'
import { Thread, type ThreadItem } from './Thread'
import { UiProvider } from './ui'

const NOW = Date.UTC(2026, 10, 17, 12, 0, 0)

function requireElement<T extends Element>(element: T | null | undefined): T {
  if (!element) throw new Error('missing element')
  return element
}

function at<T>(items: ArrayLike<T>, index: number): T {
  const item = items[index]
  if (item === undefined) throw new Error('missing item')
  return item
}
function requireNode<T extends Node>(node: T | null | undefined): T {
  if (!node) throw new Error('missing node')
  return node
}

function message(
  id: string,
  role: Message['role'],
  text: string,
  extra: Partial<Message> = {},
): Message {
  return {
    id,
    role,
    text,
    timestamp: NOW,
    attachments: [],
    error: false,
    tool: null,
    ...extra,
  }
}

function bubbleItem(messageValue: Message): ThreadItem {
  return {
    kind: 'bubble',
    key: messageValue.id,
    message: messageValue,
    delivery: { state: 'delivered' },
  }
}

type Box = {
  top: number
  bottom: number
  left: number
  right: number
  width: number
  height: number
  x: number
  y: number
}

function boxOf(top: number, left: number, width: number, height: number): Box {
  return {
    top,
    left,
    width,
    height,
    bottom: top + height,
    right: left + width,
    x: left,
    y: top,
  }
}

function selectRange(
  startNode: Node,
  startOffset: number,
  endNode: Node,
  endOffset: number,
  box = boxOf(100, 400, 100, 20),
) {
  const range = document.createRange()
  range.setStart(startNode, startOffset)
  range.setEnd(endNode, endOffset)
  Object.defineProperty(range, 'getBoundingClientRect', { value: () => box })
  Object.defineProperty(range, 'getClientRects', { value: () => [box] })
  const selection = window.getSelection()
  if (!selection) throw new Error('no selection')
  selection.removeAllRanges()
  selection.addRange(range)
  return range
}

function selectionHarness({
  count = 0,
  enabled = true,
  html = '<article data-message-id="m1"><div class="bubble"><p>alpha beta alpha</p></div></article>',
  sender = 'Chief',
  onAdd = vi.fn<(comment: CommentRef) => void>(),
}: {
  count?: number
  enabled?: boolean
  html?: string
  sender?: string | null
  onAdd?: ReturnType<typeof vi.fn<(comment: CommentRef) => void>>
} = {}) {
  function Harness() {
    const rootRef = useRef<HTMLDivElement>(null)
    return (
      <UiProvider container={null}>
        <div ref={rootRef} dangerouslySetInnerHTML={{ __html: html }} />
        <CommentSelectionPopover
          rootRef={rootRef}
          enabled={enabled}
          commentCount={() => count}
          resolveSender={() => sender}
          onAdd={onAdd}
        />
      </UiProvider>
    )
  }
  const view = render(<Harness />)
  return { ...view, onAdd }
}

function openPopover(
  bubble: Element,
  node: Node,
  start: number,
  end: number,
  box = boxOf(100, 400, 100, 20),
) {
  selectRange(node, start, node, end, box)
  fireEvent.mouseUp(bubble)
  fireEvent.click(requireElement(document.querySelector('.comment-trigger')))
}

function textOf(root: ParentNode, selector: string): Text {
  const element = root.querySelector(selector)
  const text = element?.firstChild
  if (!text || text.nodeType !== Node.TEXT_NODE) throw new Error(`no text in ${selector}`)
  return text as Text
}

describe('comment selection popover', () => {
  afterEach(() => {
    cleanup()
    window.getSelection()?.removeAllRanges()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('leaves native selection intact until the corner action is pressed', () => {
    selectionHarness()
    const text = textOf(document, '.bubble p')
    selectRange(text, 0, text, 5)
    fireEvent.mouseUp(requireElement(document.querySelector('.bubble')))
    const trigger = screen.getByRole('button', { name: 'Comment on selected text' })
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(window.getSelection()?.toString()).toBe('alpha')
    expect(document.activeElement).not.toBe(trigger)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(trigger.isConnected).toBe(false)
  })

  it('opens below the selection and saves an empty comment as quote-only', async () => {
    const { onAdd } = selectionHarness()
    const bubble = requireElement(document.querySelector('.bubble'))
    const text = textOf(document, '.bubble p')
    openPopover(bubble, text, 0, 5)
    const dialog = await screen.findByRole('dialog', { name: 'Comment on selected text' })
    expect(dialog.getAttribute('data-placement')).toBe('below')
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Comment' })
    await waitFor(() => expect(document.activeElement).toBe(input))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(onAdd).toHaveBeenCalledWith({
      source: 'm1',
      quote: 'alpha',
      occurrence: 0,
      sender: 'Chief',
    })
    expect(onAdd.mock.calls.at(0)?.[0]).not.toHaveProperty('comment')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('places the popover above when there is no room below and clamps it inside the viewport', async () => {
    const originalWidth = window.innerWidth
    const originalHeight = window.innerHeight
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 400 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 500 })
    selectionHarness()
    const bubble = requireElement(document.querySelector('.bubble'))
    const text = textOf(document, '.bubble p')
    openPopover(bubble, text, 0, 5, boxOf(450, 380, 20, 10))
    const dialog = await screen.findByRole('dialog')
    await waitFor(() => {
      expect(dialog.getAttribute('data-placement')).toBe('above')
      expect((dialog as HTMLElement).style.top).toBe('396px')
      expect((dialog as HTMLElement).style.left).toBe('94px')
    })
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalHeight })
  })

  it('saves on Enter, ignores an IME Enter, and trims the comment', async () => {
    const { onAdd } = selectionHarness()
    const bubble = requireElement(document.querySelector('.bubble'))
    const text = textOf(document, '.bubble p')
    openPopover(bubble, text, 11, 16)
    const input = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Comment' })
    fireEvent.change(input, { target: { value: '  move it  ' } })
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
    expect(onAdd).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onAdd).toHaveBeenCalledWith({
      source: 'm1',
      quote: 'alpha',
      occurrence: 1,
      sender: 'Chief',
      comment: 'move it',
    })
  })

  it('closes on Escape or an outside click without adding, and leaves copy alone', async () => {
    const { onAdd } = selectionHarness()
    const bubble = requireElement(document.querySelector('.bubble'))
    const text = textOf(document, '.bubble p')
    openPopover(bubble, text, 0, 5)
    const input = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Comment' })
    fireEvent.change(input, { target: { value: 'draft' } })
    expect(fireEvent.keyDown(input, { key: 'c', ctrlKey: true })).toBe(true)
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(onAdd).not.toHaveBeenCalled()

    openPopover(bubble, text, 0, 5)
    await screen.findByRole('dialog')
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(onAdd).not.toHaveBeenCalled()
  })

  it('ignores cross-bubble selections and selections inside buttons or attachments', async () => {
    const { onAdd } = selectionHarness({
      html: [
        '<article data-message-id="m1"><div class="bubble"><p>first bubble</p>',
        '<button class="mention-chip">Ada</button>',
        '<div class="attachment-list"><span class="attachment-card">report.pdf</span></div>',
        '</div></article>',
        '<article data-message-id="m2"><div class="bubble"><p>second bubble</p></div></article>',
      ].join(''),
    })
    const bubbles = document.querySelectorAll('.bubble')
    const first = textOf(at(bubbles, 0), 'p')
    const second = textOf(at(bubbles, 1), 'p')
    selectRange(first, 0, second, 6)
    fireEvent.mouseUp(at(bubbles, 0))
    expect(screen.queryByRole('dialog')).toBeNull()

    const buttonText = textOf(at(bubbles, 0), 'button')
    selectRange(buttonText, 0, buttonText, 3)
    fireEvent.mouseUp(at(bubbles, 0))
    expect(screen.queryByRole('dialog')).toBeNull()

    const attachmentText = textOf(at(bubbles, 0), '.attachment-card')
    selectRange(attachmentText, 0, attachmentText, 6)
    fireEvent.mouseUp(at(bubbles, 0))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(onAdd).not.toHaveBeenCalled()
  })

  it('disables Save with a hint for a selection longer than 1000 characters and caps the input', async () => {
    selectionHarness({
      html: `<article data-message-id="m1"><div class="bubble"><p>${'a'.repeat(1001)}</p></div></article>`,
    })
    const bubble = requireElement(document.querySelector('.bubble'))
    const text = textOf(document, '.bubble p')
    openPopover(bubble, text, 0, 1001)
    const input = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Comment' })
    const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Save' })
    expect(save.disabled).toBe(true)
    expect(screen.getByRole('status').textContent).toBe(
      'Select a shorter part (up to 1000 characters).',
    )
    expect(input.maxLength).toBe(1000)
    fireEvent.change(input, { target: { value: 'b'.repeat(1001) } })
    expect(input.value).toHaveLength(1000)
  })

  it('disables Save with a limit hint when 20 comments are attached', async () => {
    selectionHarness({ count: 20 })
    const bubble = requireElement(document.querySelector('.bubble'))
    const text = textOf(document, '.bubble p')
    openPopover(bubble, text, 0, 5)
    const save = await screen.findByRole<HTMLButtonElement>('button', { name: 'Save' })
    expect(save.disabled).toBe(true)
    expect(screen.getByRole('status').textContent).toBe('You can attach up to 20 comments.')
  })

  it('keeps the selection quote intact across inline markdown nodes', async () => {
    const { onAdd } = selectionHarness({
      html: '<article data-message-id="m1"><div class="bubble"><div class="markdown"><p><strong>bold</strong> and <code>code</code></p></div></div></article>',
    })
    const bubble = requireElement(document.querySelector('.bubble'))
    const strong = textOf(bubble, 'strong')
    const code = textOf(bubble, 'code')
    selectRange(strong, 0, code, 4)
    fireEvent.mouseUp(bubble)
    fireEvent.click(requireElement(document.querySelector('.comment-trigger')))
    await screen.findByRole('dialog')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(onAdd).toHaveBeenCalledWith({
      source: 'm1',
      quote: 'bold and code',
      occurrence: 0,
      sender: 'Chief',
    })
  })

  it('uses Korean copy for the popover, hints, and chips', async () => {
    setCurrentLanguage('ko')
    selectionHarness({ count: 20 })
    const bubble = requireElement(document.querySelector('.bubble'))
    const text = textOf(document, '.bubble p')
    openPopover(bubble, text, 0, 5)
    await screen.findByRole('dialog', { name: '선택한 텍스트에 댓글 달기' })
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: '댓글' }).placeholder).toBe(
      '댓글 추가',
    )
    expect(screen.getByRole('button', { name: '저장' })).toBeTruthy()
    expect(screen.getByRole('status').textContent).toBe('댓글은 최대 20개까지 붙일 수 있어요.')
    setCurrentLanguage('en')
  })
})

function renderCommentsComposer({
  draftKey = 'chat:a',
  commentsEnabled = true,
  intent = null,
  onRevealComment = vi.fn<(comment: CommentRef) => void>(),
}: {
  draftKey?: string
  commentsEnabled?: boolean
  intent?: ComposerIntent | null
  onRevealComment?: ReturnType<typeof vi.fn<(comment: CommentRef) => void>>
} = {}) {
  const handle = createRef<ComposerHandle>()
  const onSend = vi.fn()
  const onCancelIntent = vi.fn()
  const tree = (props: {
    draftKey?: string
    intent?: ComposerIntent | null
    commentsEnabled?: boolean
  }) => (
    <UiProvider container={null}>
      <Composer
        ref={handle}
        placeholder="Message Chief"
        running={false}
        disabled={false}
        onSend={onSend}
        onAbort={vi.fn()}
        draftKey={props.draftKey ?? draftKey}
        commentsEnabled={props.commentsEnabled ?? commentsEnabled}
        onRevealComment={onRevealComment}
        intent={props.intent ?? intent}
        onCancelIntent={onCancelIntent}
      />
    </UiProvider>
  )
  const view = render(tree({ draftKey, intent, commentsEnabled }))
  const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Chief' })
  return {
    ...view,
    handle,
    onSend,
    onRevealComment,
    onCancelIntent,
    input,
    rerenderWith: (props: {
      draftKey?: string
      intent?: ComposerIntent | null
      commentsEnabled?: boolean
    }) => view.rerender(tree(props)),
  }
}

function addComment(handle: React.RefObject<ComposerHandle | null>, comment: CommentRef) {
  act(() => {
    handle.current?.addComment(comment)
  })
}

describe('composer comment chips', () => {
  afterEach(() => {
    cleanup()
    composerComments.reset()
    setCurrentLanguage('en')
    vi.restoreAllMocks()
  })

  it('shows chips, updates a duplicate selection, and enforces the 20 chip limit', async () => {
    const { handle } = renderCommentsComposer()
    const first: CommentRef = {
      source: 'm1',
      quote: 'Draft the project proposal',
      comment: 'Move this',
      occurrence: 0,
      sender: 'Chief',
    }
    addComment(handle, first)
    expect(screen.getByRole('group', { name: 'Comments to send' })).toBeTruthy()
    expect(screen.getByText('Draft the project proposal')).toBeTruthy()
    expect(screen.getByText('Move this')).toBeTruthy()
    addComment(handle, {
      source: 'm1',
      quote: 'Replies only, no new threads',
      occurrence: 0,
      sender: 'Chief',
    })
    expect(screen.getByText('Quote only')).toBeTruthy()
    addComment(handle, {
      source: 'm1',
      quote: 'Draft the project proposal',
      comment: 'Updated',
      occurrence: 0,
      sender: 'Chief',
    })
    expect(screen.getAllByRole('button', { name: /Edit comment on/ })).toHaveLength(2)
    expect(screen.getByText('Updated')).toBeTruthy()
    expect(screen.queryByText('Move this')).toBeNull()

    for (let index = 0; index < 25; index += 1) {
      addComment(handle, {
        source: `m${String(index + 10)}`,
        quote: `selection ${String(index)}`,
        comment: `note ${String(index)}`,
        occurrence: 0,
        sender: 'Chief',
      })
    }
    expect(screen.getAllByRole('button', { name: /Edit comment on/ })).toHaveLength(20)
    expect(handle.current?.commentCount()).toBe(20)
  })

  it('edits inline with Enter, IME guard, Cancel, and quote-only saves', async () => {
    const { handle } = renderCommentsComposer()
    addComment(handle, {
      source: 'm1',
      quote: 'Draft the project proposal',
      comment: 'Move this',
      occurrence: 0,
      sender: 'Chief',
    })
    fireEvent.click(
      screen.getByRole('button', { name: 'Edit comment on Draft the project proposal' }),
    )
    const input = screen.getByRole<HTMLInputElement>('textbox', {
      name: 'Edit comment on Draft the project proposal',
    })
    expect(input.value).toBe('Move this')
    await waitFor(() => expect(document.activeElement).toBe(input))
    fireEvent.change(input, { target: { value: 'Updated' } })
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
    expect(screen.queryByDisplayValue('Updated')).toBeTruthy()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByText('Updated')).toBeTruthy()

    fireEvent.click(
      screen.getByRole('button', { name: 'Edit comment on Draft the project proposal' }),
    )
    const second = screen.getByRole<HTMLInputElement>('textbox', {
      name: 'Edit comment on Draft the project proposal',
    })
    fireEvent.change(second, { target: { value: 'Cancelled' } })
    fireEvent.keyDown(second, { key: 'Escape' })
    expect(
      screen.queryByRole('textbox', { name: 'Edit comment on Draft the project proposal' }),
    ).toBeNull()
    expect(screen.getByText('Updated')).toBeTruthy()

    fireEvent.click(
      screen.getByRole('button', { name: 'Edit comment on Draft the project proposal' }),
    )
    const third = screen.getByRole<HTMLInputElement>('textbox', {
      name: 'Edit comment on Draft the project proposal',
    })
    fireEvent.change(third, { target: { value: '   ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(screen.getByText('Quote only')).toBeTruthy()
  })

  it('reveals and removes a chip', () => {
    const { handle, onRevealComment } = renderCommentsComposer()
    const comment: CommentRef = {
      source: 'm1',
      quote: 'Draft the project proposal',
      comment: 'Move this',
      occurrence: 0,
      sender: 'Chief',
    }
    addComment(handle, comment)
    fireEvent.click(screen.getByRole('button', { name: 'Show source message' }))
    expect(onRevealComment).toHaveBeenCalledWith(comment)
    fireEvent.click(screen.getByRole('button', { name: 'Remove comment' }))
    expect(screen.queryByRole('group', { name: 'Comments to send' })).toBeNull()
    expect(handle.current?.commentCount()).toBe(0)
  })

  it('persists chips per draft and restores them after switching conversations', async () => {
    const first = renderCommentsComposer({ draftKey: 'chat:a' })
    addComment(first.handle, {
      source: 'm1',
      quote: 'Draft the project proposal',
      comment: 'Move this',
      occurrence: 0,
      sender: 'Chief',
    })
    await waitFor(() => expect(composerComments.get('chat:a')).toHaveLength(1))
    first.unmount()

    const second = renderCommentsComposer({ draftKey: 'chat:a' })
    expect(screen.getByText('Draft the project proposal')).toBeTruthy()
    second.rerenderWith({ draftKey: 'chat:b' })
    expect(screen.queryByRole('group', { name: 'Comments to send' })).toBeNull()
    second.rerenderWith({ draftKey: 'chat:a' })
    expect(screen.getByText('Draft the project proposal')).toBeTruthy()
  })

  it('allows sending with an empty body only when a chip has comment text and clears chips after send', async () => {
    const { handle, onSend, input } = renderCommentsComposer()
    addComment(handle, {
      source: 'm1',
      quote: 'Draft the project proposal',
      occurrence: 0,
      sender: 'Chief',
    })
    const send = screen.getByRole<HTMLButtonElement>('button', { name: 'Send' })
    expect(send.disabled).toBe(true)
    fireEvent.change(input, { target: { value: 'Question about this' } })
    expect(send.disabled).toBe(false)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledWith(
      'Question about this',
      [],
      [
        {
          source: 'm1',
          quote: 'Draft the project proposal',
          occurrence: 0,
          sender: 'Chief',
        },
      ],
    )
    expect(screen.queryByRole('group', { name: 'Comments to send' })).toBeNull()

    addComment(handle, {
      source: 'm1',
      quote: 'Replies only, no new threads',
      comment: 'Move this',
      occurrence: 0,
      sender: 'Chief',
    })
    const commentOnly = screen.getByRole<HTMLButtonElement>('button', { name: 'Send' })
    expect(commentOnly.disabled).toBe(false)
    fireEvent.click(commentOnly)
    expect(onSend).toHaveBeenLastCalledWith(
      '',
      [],
      [
        {
          source: 'm1',
          quote: 'Replies only, no new threads',
          comment: 'Move this',
          occurrence: 0,
          sender: 'Chief',
        },
      ],
    )
  })

  it('edits message comments in edit mode, clears with an empty array, and restores draft chips on cancel', async () => {
    const draft = renderCommentsComposer()
    addComment(draft.handle, {
      source: 'm1',
      quote: 'draft quote',
      comment: 'draft note',
      occurrence: 0,
      sender: 'Chief',
    })
    draft.rerenderWith({
      intent: {
        kind: 'edit',
        id: 'm2',
        text: 'Old text',
        comments: [
          {
            source: 'm3',
            quote: 'Existing quote',
            comment: 'Existing note',
            occurrence: 0,
            sender: 'Chief',
          },
        ],
      },
    })
    expect(screen.getByText('Existing quote')).toBeTruthy()
    expect(screen.queryByText('draft quote')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Edit comment on Existing quote' }))
    const editor = screen.getByRole<HTMLInputElement>('textbox', {
      name: 'Edit comment on Existing quote',
    })
    fireEvent.change(editor, { target: { value: 'Changed note' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(screen.getByText('Changed note')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Send edited message' }))
    expect(draft.onSend).toHaveBeenCalledWith(
      'Old text',
      [],
      [
        {
          source: 'm3',
          quote: 'Existing quote',
          comment: 'Changed note',
          occurrence: 0,
          sender: 'Chief',
        },
      ],
    )
    expect(screen.getByText('draft quote')).toBeTruthy()

    draft.rerenderWith({ intent: null })
    fireEvent.click(screen.getByRole('button', { name: 'Remove comment' }))
    draft.rerenderWith({
      intent: {
        kind: 'edit',
        id: 'm2',
        text: 'Old text',
        comments: [
          {
            source: 'm3',
            quote: 'Existing quote',
            comment: 'Existing note',
            occurrence: 0,
            sender: 'Chief',
          },
        ],
      },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Remove comment' }))
    fireEvent.click(screen.getByRole('button', { name: 'Send edited message' }))
    expect(draft.onSend).toHaveBeenLastCalledWith('Old text', [], [])
  })

  it('hides chips and sends no comments when the server lacks the feature', async () => {
    const { handle, onSend, input } = renderCommentsComposer({ commentsEnabled: false })
    addComment(handle, {
      source: 'm1',
      quote: 'Draft the project proposal',
      comment: 'Move this',
      occurrence: 0,
      sender: 'Chief',
    })
    expect(screen.queryByRole('group', { name: 'Comments to send' })).toBeNull()
    fireEvent.change(input, { target: { value: 'Hello' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledWith('Hello', [])
  })

  it('uses Korean copy for composer chips', () => {
    setCurrentLanguage('ko')
    const { handle } = renderCommentsComposer()
    addComment(handle, {
      source: 'm1',
      quote: 'Draft the project proposal',
      occurrence: 0,
      sender: 'Chief',
    })
    expect(screen.getByRole('group', { name: '보낼 댓글' })).toBeTruthy()
    expect(screen.getByText('인용만')).toBeTruthy()
    expect(screen.getByRole('button', { name: '원문 메시지 보기' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '댓글 삭제' })).toBeTruthy()
  })
})

describe('comment quote highlight', () => {
  afterEach(() => {
    cleanup()
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  function stubHighlights() {
    const registry = new Map<string, unknown>()
    class FakeHighlight {
      readonly ranges: Range[]
      constructor(...ranges: Range[]) {
        this.ranges = ranges
      }
    }
    vi.stubGlobal('CSS', { highlights: registry, escape: (value: string) => value })
    vi.stubGlobal('Highlight', FakeHighlight)
    return registry
  }

  function sourceElement(html: string): HTMLElement {
    const article = document.createElement('article')
    article.dataset.messageId = 'src'
    article.dataset.role = 'assistant'
    article.innerHTML = `<div class="bubble">${html}</div>`
    document.body.append(article)
    return article
  }

  it('picks the requested exact occurrence, falls back to the first, then case-insensitive, and spans nodes', () => {
    const element = sourceElement(
      '<div class="markdown"><p>alpha beta alpha alpha <strong>bold phrase</strong> and <code>code</code></p></div>',
    )
    const third = chooseQuoteRange(element, 'alpha', 2)
    expect(third?.toString()).toBe('alpha')
    expect(third?.startOffset).toBe(17)
    const outOfRange = chooseQuoteRange(element, 'alpha', 9)
    expect(outOfRange?.startOffset).toBe(0)
    const folded = chooseQuoteRange(element, 'BETA', 0)
    expect(folded?.toString()).toBe('beta')
    const multi = chooseQuoteRange(element, 'bold phrase and code', 0)
    expect(multi?.toString()).toBe('bold phrase and code')
    expect(chooseQuoteRange(element, 'not there', 0)).toBeNull()
  })

  it('registers a separate highlight name and never replaces chat find highlights', () => {
    const registry = stubHighlights()
    const findHighlight = { ranges: [] }
    registry.set('chat-find-match-1', findHighlight)
    const element = sourceElement('<div class="markdown"><p>the target sentence</p></div>')
    const cleanup = applyCommentQuoteHighlight({
      owner: '7',
      doc: document,
      element,
      quote: 'target sentence',
      occurrence: 0,
    })
    expect(cleanup).not.toBeNull()
    expect(registry.has('chat-find-match-1')).toBe(true)
    expect(registry.has('chat-comment-quote-7')).toBe(true)
    const highlight = registry.get('chat-comment-quote-7') as { ranges: Range[] }
    expect(highlight.ranges[0]?.toString()).toBe('target sentence')
    cleanup?.()
    expect(registry.has('chat-comment-quote-7')).toBe(false)
    expect(registry.has('chat-find-match-1')).toBe(true)
    const style = document.querySelector('style[data-classify-chat-find]')
    expect(style?.textContent ?? '').not.toContain('chat-comment-quote-7')
  })

  it('returns null when the highlight API is unavailable or no range matches', () => {
    const element = sourceElement('<p>some text</p>')
    vi.stubGlobal('CSS', undefined)
    expect(
      applyCommentQuoteHighlight({
        owner: '1',
        doc: document,
        element,
        quote: 'text',
        occurrence: 0,
      }),
    ).toBeNull()
    stubHighlights()
    expect(
      applyCommentQuoteHighlight({
        owner: '1',
        doc: document,
        element,
        quote: 'missing',
        occurrence: 0,
      }),
    ).toBeNull()
  })
})

function stubEnvironment(): AssistantEnvironment {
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
  return { store } as AssistantEnvironment
}

function renderThread(items: ThreadItem[], extra: Record<string, unknown> = {}) {
  const environment = stubEnvironment()
  const tree = (next: ThreadItem[], more: Record<string, unknown> = extra) => (
    <AssistantContext.Provider value={environment}>
      <UiProvider container={null}>
        <Thread items={next} label="Conversation" older="hidden" {...more} />
      </UiProvider>
    </AssistantContext.Provider>
  )
  const view = render(tree(items))
  return {
    ...view,
    rerenderItems: (next: ThreadItem[], more?: Record<string, unknown>) =>
      view.rerender(tree(next, more)),
  }
}

describe('sent bubble comment chips and jump highlight', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn()
    window.getSelection()?.removeAllRanges()
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  function stubHighlights() {
    const registry = new Map<string, unknown>()
    class FakeHighlight {
      readonly ranges: Range[]
      constructor(...ranges: Range[]) {
        this.ranges = ranges
      }
    }
    vi.stubGlobal('CSS', { highlights: registry, escape: (value: string) => value })
    vi.stubGlobal('Highlight', FakeHighlight)
    return registry
  }

  function commentKey(registry: Map<string, unknown>): string | undefined {
    return [...registry.keys()].find((key) => key.startsWith('chat-comment-quote-'))
  }

  function sentItems(
    comments: CommentRef[],
    sourceText = 'The weekly report goes out at 09:00, then at 09:30.',
  ) {
    return [
      bubbleItem(message('src', 'user', sourceText)),
      bubbleItem(message('sent', 'user', 'Can we change this?', { comments })),
    ]
  }

  it('jumps to a loaded source, flashes it, and highlights the quoted span without touching chat find', async () => {
    const registry = stubHighlights()
    registry.set('chat-find-match-1', { ranges: [] })
    renderThread(
      sentItems([
        {
          source: 'src',
          quote: 'goes out at 09:00',
          comment: 'Move to 10:00?',
          occurrence: 0,
          sender: 'You',
        },
      ]),
    )
    const chip = screen.getByRole('button', { name: /Jump to quoted message from/ })
    fireEvent.click(chip)
    expect(
      document.querySelector('.message[data-message-id="src"]')?.getAttribute('data-flash'),
    ).toBe('true')
    await waitFor(() => expect(commentKey(registry)).toBeDefined())
    const key = commentKey(registry)
    if (!key) throw new Error('no comment highlight')
    const highlight = registry.get(key) as { ranges: Range[] }
    expect(highlight.ranges[0]?.toString()).toBe('goes out at 09:00')
    expect(registry.has('chat-find-match-1')).toBe(true)
  })

  it('disables a chip whose source is not loaded', () => {
    const registry = stubHighlights()
    renderThread(
      sentItems([
        {
          source: 'missing',
          quote: 'goes out at 09:00',
          occurrence: 0,
          sender: 'You',
        },
      ]),
    )
    const chip = screen.getByRole<HTMLButtonElement>('button', {
      name: /Quoted message from You/,
    })
    expect(chip.disabled).toBe(true)
    fireEvent.click(chip)
    expect(registry.size).toBe(0)
  })

  it('replaces the highlight on the next jump and clears it on unmount and timeout', async () => {
    const registry = stubHighlights()
    renderThread(
      sentItems([
        {
          source: 'src',
          quote: 'goes out at 09:00',
          occurrence: 0,
          sender: 'You',
        },
        {
          source: 'src',
          quote: 'then at 09:30',
          occurrence: 0,
          sender: 'You',
        },
      ]),
    )
    const chips = screen.getAllByRole('button', { name: /Jump to quoted message from/ })
    fireEvent.click(at(chips, 0))
    await waitFor(() => expect(commentKey(registry)).toBeDefined())
    fireEvent.click(at(chips, 1))
    await waitFor(() => {
      const keys = [...registry.keys()].filter((key) => key.startsWith('chat-comment-quote-'))
      expect(keys).toHaveLength(1)
      const highlight = registry.get(at(keys, 0)) as { ranges: Range[] }
      expect(highlight.ranges[0]?.toString()).toBe('then at 09:30')
    })
    cleanup()
    expect(commentKey(registry)).toBeUndefined()
  })

  it('clears the highlight after two seconds and falls back to flash when the API or range is missing', async () => {
    const registry = stubHighlights()
    const view = renderThread(
      sentItems([
        {
          source: 'src',
          quote: 'goes out at 09:00',
          occurrence: 0,
          sender: 'You',
        },
      ]),
    )
    const chip = screen.getByRole('button', { name: /Jump to quoted message from/ })
    vi.useFakeTimers()
    fireEvent.click(chip)
    act(() => {
      vi.advanceTimersByTime(0)
    })
    expect(commentKey(registry)).toBeDefined()
    act(() => {
      vi.advanceTimersByTime(2000)
    })
    expect(commentKey(registry)).toBeUndefined()
    vi.useRealTimers()
    view.unmount()

    vi.stubGlobal('CSS', { escape: (value: string) => value })
    vi.stubGlobal('Highlight', undefined)
    renderThread(
      sentItems([
        {
          source: 'src',
          quote: 'goes out at 09:00',
          occurrence: 0,
          sender: 'You',
        },
      ]),
    )
    fireEvent.click(screen.getByRole('button', { name: /Jump to quoted message from/ }))
    expect(
      document.querySelector('.message[data-message-id="src"]')?.getAttribute('data-flash'),
    ).toBe('true')
    cleanup()

    stubHighlights()
    const other = renderThread(
      sentItems([
        {
          source: 'src',
          quote: 'not in the source text',
          occurrence: 0,
          sender: 'You',
        },
      ]),
    )
    fireEvent.click(screen.getByRole('button', { name: /Jump to quoted message from/ }))
    expect(
      document.querySelector('.message[data-message-id="src"]')?.getAttribute('data-flash'),
    ).toBe('true')
    await waitFor(() => expect(registry.size).toBe(0))
    other.unmount()
  })

  it('jumps to a merged team seat reply source and shows its sender', async () => {
    const registry = stubHighlights()
    renderThread(
      [
        bubbleItem(
          message('seat-reply', 'assistant', 'Both themes clear the contrast bar.', {
            senderName: 'Research',
            senderId: 'research',
            senderKind: 'bot',
          }),
        ),
        bubbleItem(
          message('team-post', 'user', 'Which number?', {
            comments: [
              {
                source: 'seat-reply',
                quote: 'clear the contrast bar',
                comment: 'Which check?',
                occurrence: 0,
                sender: 'Research',
              },
            ],
          }),
        ),
      ],
      { teamThread: true },
    )
    const chip = screen.getByRole('button', { name: /Jump to quoted message from Research/ })
    expect(screen.getByText('Research')).toBeTruthy()
    expect(screen.getByText('clear the contrast bar')).toBeTruthy()
    expect(screen.getByText('Which check?')).toBeTruthy()
    fireEvent.click(chip)
    await waitFor(() => expect(commentKey(registry)).toBeDefined())
    expect(
      document.querySelector('.message[data-message-id="seat-reply"]')?.getAttribute('data-flash'),
    ).toBe('true')
  })

  it('opens the selection popover inside the thread and adds a comment with the source sender', async () => {
    const onAddComment = vi.fn()
    renderThread([bubbleItem(message('m1', 'user', 'Move the weekly report please.'))], {
      commentsEnabled: true,
      onAddComment,
      commentCount: () => 0,
    })
    const bubble = requireElement(document.querySelector('.bubble'))
    const text = textOf(bubble, 'p')
    openPopover(bubble, text, 9, 22)
    const input = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Comment' })
    fireEvent.change(input, { target: { value: 'To Friday' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onAddComment).toHaveBeenCalledWith({
      source: 'm1',
      quote: 'weekly report',
      comment: 'To Friday',
      occurrence: 0,
      sender: 'You',
    })
  })
})

describe('quoteFromSelection', () => {
  it('uses the walker text collection across line breaks and still rejects excluded button text', () => {
    const bubble = document.createElement('div')
    bubble.className = 'bubble'
    bubble.innerHTML = '<p>first<br>second</p><button>Ada</button>'
    document.body.append(bubble)
    const p = requireElement(bubble.querySelector('p'))
    const first = requireNode(p.firstChild)
    const second = requireNode(p.lastChild)
    const acrossLines = document.createRange()
    acrossLines.setStart(first, 0)
    acrossLines.setEnd(second, 6)
    expect(quoteFromSelection(bubble, acrossLines, 'first\nsecond')).toEqual({
      quote: 'firstsecond',
      occurrence: 0,
    })
    const buttonText = requireNode(bubble.querySelector('button')?.firstChild)
    const excluded = document.createRange()
    excluded.setStart(first, 0)
    excluded.setEnd(buttonText, 3)
    expect(quoteFromSelection(bubble, excluded, 'firstAda')).toBeNull()
    bubble.remove()
  })

  it('counts earlier exact occurrences in the same text collection', () => {
    const bubble = document.createElement('div')
    bubble.className = 'bubble'
    bubble.innerHTML = '<p>repeat this repeat this</p>'
    document.body.append(bubble)
    const text = textOf(bubble, 'p')
    const range = document.createRange()
    range.setStart(text, 12)
    range.setEnd(text, 23)
    expect(quoteFromSelection(bubble, range, 'repeat this')).toEqual({
      quote: 'repeat this',
      occurrence: 1,
    })
    bubble.remove()
  })
})
