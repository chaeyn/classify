// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReplySuggestion, SuggestionEvent } from '@chaeyn/maru-protocol'
import type { TeamMemberName } from '../../shared/teamRouting'
import { Composer, type ComposerIntent } from './Composer'
import { recordSuggestionTabUse } from './composerSuggestion'
import { UiProvider } from './ui'

const suggestion = (overrides: Partial<ReplySuggestion> = {}): ReplySuggestion => ({
  id: 'sug-1',
  after: 12,
  text: 'Ship the beta',
  cuts: [13],
  kind: 'instruction',
  ...overrides,
})

function renderComposer({
  suggestion: next = suggestion(),
  placeholder = 'Message Research',
  running = false,
  intent = null,
  onEditLast,
  mentionMembers,
  showSuggestion = true,
}: {
  suggestion?: ReplySuggestion | null | undefined
  placeholder?: string
  running?: boolean
  intent?: ComposerIntent | null
  onEditLast?: () => void
  mentionMembers?: readonly TeamMemberName[]
  showSuggestion?: boolean
} = {}) {
  const onSend = vi.fn()
  const onAbort = vi.fn()
  const onCancelIntent = vi.fn()
  const onMark = vi.fn<(event: SuggestionEvent, suggestion: ReplySuggestion) => void>()
  const view = render(
    <Composer
      placeholder={placeholder}
      running={running}
      disabled={false}
      intent={intent}
      onSend={onSend}
      onAbort={onAbort}
      onCancelIntent={onCancelIntent}
      onEditLast={onEditLast}
      mentionMembers={mentionMembers}
      suggestion={showSuggestion ? next : null}
      onSuggestionMark={onMark}
    />,
    { wrapper: ({ children }) => <UiProvider container={null}>{children}</UiProvider> },
  )
  const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: placeholder })
  return { input, onSend, onAbort, onMark, onCancelIntent, view }
}

function typeInto(input: HTMLTextAreaElement, value: string, cursor = value.length) {
  fireEvent.change(input, { target: { value } })
  input.setSelectionRange(cursor, cursor)
  fireEvent.select(input)
}

function ghostRest(): string | null {
  return document.querySelector('.composer-ghost-rest')?.textContent ?? null
}

function keycap(): Element | null {
  return document.querySelector('.composer-ghost-keycap')
}

beforeEach(() => {
  window.localStorage.clear()
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  cleanup()
  window.localStorage.clear()
  vi.restoreAllMocks()
})

describe('Composer reply suggestion', () => {
  it('shows the ghost text in the mirror layer and describes it to assistive tech', async () => {
    const { input } = renderComposer()
    await waitFor(() => expect(ghostRest()).toBe('Ship the beta'))
    expect(input.placeholder).toBe('')
    expect(input.classList.contains('is-mention-colored')).toBe(false)
    const describedBy = input.getAttribute('aria-describedby')
    expect(describedBy).toBeTruthy()
    const description = document.getElementById(describedBy ?? '')
    expect(description?.className).toBe('sr-only')
    expect(description?.textContent).toBe('Suggested reply: Ship the beta. Press Tab to insert.')
    expect(input.closest('form')?.querySelector('[aria-live]')).toBeNull()
    expect(keycap()).toBeTruthy()
  })

  it('does not show the ghost text without a suggestion', () => {
    const { input } = renderComposer({ showSuggestion: false })
    expect(ghostRest()).toBeNull()
    expect(input.placeholder).toBe('Message Research')
    expect(input.getAttribute('aria-describedby')).toBeNull()
  })

  it('fills the fitted text on Tab without sending and puts the caret at the end', async () => {
    const { input, onSend, onMark } = renderComposer()
    await waitFor(() => expect(ghostRest()).toBe('Ship the beta'))

    fireEvent.keyDown(input, { key: 'Tab' })

    expect(input.value).toBe('Ship the beta')
    expect(input.selectionStart).toBe(13)
    expect(input.selectionEnd).toBe(13)
    expect(onSend).not.toHaveBeenCalled()
    expect(ghostRest()).toBeNull()
    expect(onMark).toHaveBeenCalledWith('used', expect.objectContaining({ id: 'sug-1' }))
  })

  it('keeps today’s Tab when the caret is not at the end or a range is selected', async () => {
    const { input, onMark } = renderComposer()
    await waitFor(() => expect(ghostRest()).toBe('Ship the beta'))
    typeInto(input, 'Sh')
    expect(ghostRest()).toBe('ip the beta')

    input.setSelectionRange(1, 1)
    fireEvent.select(input)
    expect(ghostRest()).toBeNull()
    const middle = fireEvent.keyDown(input, { key: 'Tab' })
    expect(middle).toBe(true)
    expect(input.value).toBe('Sh')
    expect(onMark).not.toHaveBeenCalledWith('used', expect.anything())

    input.setSelectionRange(0, 2)
    fireEvent.select(input)
    fireEvent.keyDown(input, { key: 'Tab' })
    expect(input.value).toBe('Sh')
    expect(onMark).not.toHaveBeenCalledWith('used', expect.anything())
  })

  it('lets the mention picker take Tab and Esc before the ghost text', async () => {
    const members: TeamMemberName[] = [{ id: 'chief', name: 'Chief', displayName: 'Chief' }]
    const ghost = suggestion({
      id: 'sug-mention',
      text: 'hi @Chief please review',
      cuts: [23],
    })
    const { input, onMark } = renderComposer({ suggestion: ghost, mentionMembers: members })
    await waitFor(() => expect(ghostRest()).toBe('hi @Chief please review'))
    typeInto(input, '@C')
    expect(screen.getByRole('listbox', { name: 'Mention a team member' })).toBeTruthy()

    fireEvent.keyDown(input, { key: 'Tab' })
    expect(input.value).toBe('@Chief ')
    expect(onMark).not.toHaveBeenCalledWith('used', expect.anything())

    typeInto(input, 'hi @C')
    expect(screen.getByRole('listbox', { name: 'Mention a team member' })).toBeTruthy()
    expect(ghostRest()).toBe('hief please review')
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByRole('listbox', { name: 'Mention a team member' })).toBeNull()
    expect(onMark).not.toHaveBeenCalledWith('dismissed', expect.anything())
    expect(ghostRest()).toBe('hief please review')

    fireEvent.keyDown(input, { key: 'Escape' })
    expect(ghostRest()).toBeNull()
    expect(onMark).toHaveBeenCalledWith('dismissed', expect.objectContaining({ id: 'sug-mention' }))
  })

  it('hides on Esc before cancelling a reply and before stopping a running turn', async () => {
    const reply: ComposerIntent = { kind: 'reply', id: 'm1', sender: 'Chief', quote: 'Hello' }
    const first = renderComposer({ intent: reply })
    await waitFor(() => expect(ghostRest()).toBe('Ship the beta'))
    fireEvent.keyDown(first.input, { key: 'Escape' })
    expect(ghostRest()).toBeNull()
    expect(first.onCancelIntent).not.toHaveBeenCalled()
    fireEvent.keyDown(first.input, { key: 'Escape' })
    expect(first.onCancelIntent).toHaveBeenCalledOnce()
    first.view.unmount()

    const second = renderComposer({ running: true })
    await waitFor(() => expect(ghostRest()).toBe('Ship the beta'))
    fireEvent.keyDown(second.input, { key: 'Escape' })
    expect(ghostRest()).toBeNull()
    expect(second.onAbort).not.toHaveBeenCalled()
    fireEvent.keyDown(second.input, { key: 'Escape' })
    expect(second.onAbort).toHaveBeenCalledOnce()
  })

  it('sends only the typed text on Enter, and an empty draft sends nothing', async () => {
    const { input, onSend, onMark } = renderComposer()
    await waitFor(() => expect(ghostRest()).toBe('Ship the beta'))
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend).not.toHaveBeenCalled()
    expect(ghostRest()).toBe('Ship the beta')

    typeInto(input, 'Ship')
    expect(ghostRest()).toBe(' the beta')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledExactlyOnceWith('Ship', [])
    expect(onMark).not.toHaveBeenCalledWith('used', expect.anything())
  })

  it('keeps the rest while typing a prefix, hides on a mismatch, and returns on a prefix', async () => {
    const { input } = renderComposer()
    await waitFor(() => expect(ghostRest()).toBe('Ship the beta'))
    typeInto(input, 'Ship the')
    expect(ghostRest()).toBe(' beta')
    typeInto(input, 'Ship X')
    expect(ghostRest()).toBeNull()
    expect(input.placeholder).toBe('Message Research')
    typeInto(input, 'Ship the')
    expect(ghostRest()).toBe(' beta')
  })

  it('compares Latin prefixes case-insensitively and inserts the suggestion’s remainder', async () => {
    const { input } = renderComposer()
    await waitFor(() => expect(ghostRest()).toBe('Ship the beta'))
    typeInto(input, 'ship')
    expect(ghostRest()).toBe(' the beta')
    fireEvent.keyDown(input, { key: 'Tab' })
    expect(input.value).toBe('ship the beta')
  })

  it('hides the ghost text while an IME composes and ignores composing keys', async () => {
    const korean = suggestion({ id: 'sug-ko', text: '베타 올려', cuts: [5], kind: 'go' })
    const { input, onMark, onSend } = renderComposer({ suggestion: korean })
    await waitFor(() => expect(ghostRest()).toBe('베타 올려'))

    fireEvent.compositionStart(input, { data: '베' })
    expect(ghostRest()).toBeNull()
    typeInto(input, '베')
    expect(ghostRest()).toBeNull()
    fireEvent.keyDown(input, { key: 'Tab', isComposing: true })
    expect(input.value).toBe('베')
    expect(onMark).not.toHaveBeenCalledWith('used', expect.anything())
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
    expect(onSend).not.toHaveBeenCalled()
    fireEvent.compositionEnd(input, { data: '베' })
    expect(ghostRest()).toBe('타 올려')

    fireEvent.compositionStart(input, { data: '타' })
    typeInto(input, '베타 올려다')
    fireEvent.compositionEnd(input, { data: '다' })
    expect(ghostRest()).toBeNull()
    typeInto(input, '베타')
    expect(ghostRest()).toBe(' 올려')
  })

  it('hides the ghost text until the caret returns to the end', async () => {
    const { input } = renderComposer()
    await waitFor(() => expect(ghostRest()).toBe('Ship the beta'))
    typeInto(input, 'Ship')
    expect(ghostRest()).toBe(' the beta')
    input.setSelectionRange(2, 2)
    fireEvent.select(input)
    expect(ghostRest()).toBeNull()
    input.setSelectionRange(4, 4)
    fireEvent.select(input)
    expect(ghostRest()).toBe(' the beta')
  })

  it('hides the ghost text when Up starts editing the last message', async () => {
    const onEditLast = vi.fn()
    const { input } = renderComposer({ onEditLast })
    await waitFor(() => expect(ghostRest()).toBe('Ship the beta'))
    fireEvent.keyDown(input, { key: 'ArrowUp' })
    expect(onEditLast).toHaveBeenCalledOnce()
    expect(ghostRest()).toBeNull()
  })

  it('sends each mark once for one suggestion', async () => {
    const { input, onMark } = renderComposer()
    await waitFor(() => expect(onMark).toHaveBeenCalledWith('shown', expect.anything()))
    expect(onMark.mock.calls.filter(([event]) => event === 'shown')).toHaveLength(1)
    typeInto(input, 'Ship')
    typeInto(input, 'X')
    typeInto(input, 'Ship')
    expect(onMark.mock.calls.filter(([event]) => event === 'shown')).toHaveLength(1)
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onMark.mock.calls.filter(([event]) => event === 'dismissed')).toHaveLength(1)
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onMark.mock.calls.filter(([event]) => event === 'dismissed')).toHaveLength(1)
  })

  it('hides the keycap after five uses on this device', async () => {
    for (let use = 1; use <= 5; use += 1) {
      const view = renderComposer({ suggestion: suggestion({ id: `sug-${String(use)}` }) })
      await waitFor(() => expect(ghostRest()).toBe('Ship the beta'))
      expect(keycap()).toBeTruthy()
      fireEvent.keyDown(view.input, { key: 'Tab' })
      view.view.unmount()
    }
    expect(window.localStorage.length).toBeGreaterThan(0)
    const last = renderComposer({ suggestion: suggestion({ id: 'sug-6' }) })
    await waitFor(() => expect(ghostRest()).toBe('Ship the beta'))
    expect(keycap()).toBeNull()
    last.view.unmount()
  })

  it('shows the keycap when storage cannot be read', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    const { input } = renderComposer()
    await waitFor(() => expect(ghostRest()).toBe('Ship the beta'))
    expect(keycap()).toBeTruthy()
    expect(input.placeholder).toBe('')
  })

  it('records a use in storage on Tab', async () => {
    const { input } = renderComposer()
    await waitFor(() => expect(ghostRest()).toBe('Ship the beta'))
    fireEvent.keyDown(input, { key: 'Tab' })
    const stored = window.localStorage.getItem('maru.replySuggestionTabUses')
    expect(stored).toBe('1')
    expect(recordSuggestionTabUse()).toBe(2)
    await act(async () => undefined)
  })
})
