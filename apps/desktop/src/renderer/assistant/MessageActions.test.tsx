// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssistantApi, AssistantIndex, Message, ReactResult } from '../../shared/assistant'
import { AssistantApp } from './AssistantPanel'

const MAIN = 'agent:chief:main'
const now = Date.now()

const index: AssistantIndex = {
  server: { kind: 'connected' },
  agents: [
    {
      id: 'chief',
      name: 'Chief',
      emoji: null,
      title: null,
      isDefault: true,
      status: 'idle',
      unread: 0,
      activity: null,
    },
  ],
  sessions: [
    {
      key: MAIN,
      agentId: 'chief',
      title: 'Plans',
      preview: '',
      updatedAt: now,
      unread: false,
      unreadCount: 0,
      readThrough: null,
      running: false,
      briefing: false,
    },
  ],
  routines: [],
}

const message = (
  id: string,
  role: Message['role'],
  text: string,
  minutesAgo: number,
  extra: Partial<Message> = {},
): Message => ({
  id,
  role,
  text,
  timestamp: now - minutesAgo * 60_000,
  attachments: [],
  error: false,
  tool: null,
  ...extra,
})

const history = [
  message('m1', 'user', 'Plan my week', 30),
  message('m2', 'assistant', 'Here is **the plan** for the week.', 29),
  message('m3', 'user', 'Thanks, block it', 20, {
    replyTo: { id: 'm2', text: 'Here is **the plan** for the week.', sender: 'Chief' },
  }),
  message('m4', 'assistant', 'Done. Blocked **Tuesday**.', 19),
]

const longHistory = Array.from({ length: 30 }, (_, index) =>
  message(
    `h${String(index + 1)}`,
    index % 2 === 0 ? 'user' : 'assistant',
    `${index % 2 === 0 ? 'Question' : 'Answer'} ${String(index + 1)}`,
    40 - index,
    index === 1 ? { replyTo: { id: 'h1', text: 'Question 1', sender: 'You' } } : {},
  ),
)

let clipboard: string[] = []

const writeClipboardText = vi.hoisted(() =>
  vi.fn(async (text: string) => {
    clipboard.push(text)
  }),
)

vi.mock('../clipboard', () => ({
  writeClipboardText,
}))

beforeEach(async () => {
  clipboard = []
  writeClipboardText.mockReset()
  writeClipboardText.mockImplementation(async (text: string) => {
    clipboard.push(text)
  })
  const { resetToasts } = await import('./toasts')
  resetToasts()
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(cleanup)

function stubApi(
  react: (input: unknown) => Promise<ReactResult> = async () => ({
    ok: true,
    reactions: [{ emoji: '👍', count: 1 }],
  }),
  session: Message[] = history,
) {
  return {
    snapshot: vi.fn(async () => ({ index, runs: [], subagents: [] })),
    openSession: vi.fn(async () => session),
    readSession: vi.fn(async () => []),
    send: vi.fn(async () => ({ ok: true as const, runId: 'run-2' })),
    abort: vi.fn(async () => undefined),
    react: vi.fn(react),
    listReactions: vi.fn(async () => ({})),
    setRoutineEnabled: vi.fn(async () => ({ ok: true as const })),
    updateRoutineSchedule: vi.fn(async () => ({ ok: true as const })),
    runRoutine: vi.fn(async () => ({ ok: true as const })),
    deleteAgent: vi.fn(async () => ({ ok: false as const, error: 'unavailable' })),
    openRoutineSession: vi.fn(async () => ({ ok: false as const, error: 'No session yet' })),
    controls: vi.fn(() => new Promise<never>(() => undefined)),
    patchSession: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
    subscribe: vi.fn(() => () => undefined),
  } satisfies AssistantApi
}

async function renderPanel(api = stubApi(), firstText = 'Plan my week') {
  render(
    <AssistantApp
      api={api}
      platform="linux"
      versions={null}
      hasApprovals={false}
      connection={null}
    />,
  )
  const log = await screen.findByRole('log', { name: 'Conversation' })
  await within(log).findByText(firstText, { selector: '.plain-text' })
  const composer = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Chief' })
  return { api, log, composer }
}

function messageEl(log: HTMLElement, id: string): HTMLElement {
  const element = log.querySelector<HTMLElement>(`[data-message-id="${id}"]`)
  if (!element) throw new Error(`no message ${id}`)
  return element
}

describe('message actions', () => {
  it('replies with a chip in the composer and sends the server id', async () => {
    const { api, log, composer } = await renderPanel()
    const reply = within(messageEl(log, 'm2')).getByRole('button', { name: 'Reply (R)' })
    fireEvent.click(reply)

    expect(screen.getByRole('status', { name: 'Replying to Chief' })).toBeTruthy()
    expect(document.activeElement).toBe(composer)
    fireEvent.change(composer, { target: { value: 'Move Friday too' } })
    fireEvent.keyDown(composer, { key: 'Enter' })

    await vi.waitFor(() =>
      expect(api.send).toHaveBeenCalledWith({
        sessionKey: MAIN,
        clientKey: expect.any(String),
        text: 'Move Friday too',
        attachments: [],
        replyToId: 'm2',
      }),
    )
    expect(screen.queryByRole('status', { name: 'Replying to Chief' })).toBeNull()
  })

  it('cancels a reply with Escape and keeps focus in the textarea', async () => {
    const { log, composer } = await renderPanel()
    fireEvent.keyDown(messageEl(log, 'm2'), { key: 'r' })
    expect(screen.getByRole('status', { name: 'Replying to Chief' })).toBeTruthy()

    fireEvent.keyDown(composer, { key: 'Escape' })
    expect(screen.queryByRole('status', { name: 'Replying to Chief' })).toBeNull()
    expect(document.activeElement).toBe(composer)
  })

  it('cancels a reply with × and keeps focus in the textarea', async () => {
    const { log, composer } = await renderPanel()
    fireEvent.click(within(messageEl(log, 'm2')).getByRole('button', { name: 'Reply (R)' }))
    expect(document.activeElement).toBe(composer)

    fireEvent.click(screen.getByRole('button', { name: 'Cancel reply (Esc)' }))
    expect(screen.queryByRole('status', { name: 'Replying to Chief' })).toBeNull()
    expect(document.activeElement).toBe(composer)
  })

  it('shows a compact quote above a sent reply message', async () => {
    const { log } = await renderPanel()
    const quote = within(messageEl(log, 'm3')).getByRole('button', {
      name: 'Jump to quoted message from Chief: Here is the plan for the week.',
    })
    expect(quote.className).toContain('reply-quote')
    expect(within(quote).getByText('Chief')).toBeTruthy()
    expect(within(quote).getByText('Here is the plan for the week.')).toBeTruthy()
    const bubble = messageEl(log, 'm3').querySelector('.bubble')
    expect(bubble).toBeTruthy()
    expect(
      quote.compareDocumentPosition(bubble as Node) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('copies Markdown with C and plain text with Shift+C', async () => {
    const { log } = await renderPanel()
    const reply = messageEl(log, 'm2')
    await act(async () => {
      fireEvent.keyDown(reply, { key: 'c' })
      fireEvent.keyDown(reply, { key: 'C', shiftKey: true })
    })
    expect(writeClipboardText).toHaveBeenCalledTimes(2)
    expect(writeClipboardText.mock.calls).toEqual([
      ['Here is **the plan** for the week.'],
      ['Here is the plan for the week.'],
    ])
    expect(clipboard).toEqual([
      'Here is **the plan** for the week.',
      'Here is the plan for the week.',
    ])
    expect(screen.getByRole('status', { name: '' }).textContent).toBe('Copied as plain text')
  })

  it('copies markdown source from the Copy toolbar button', async () => {
    const { log } = await renderPanel()
    await act(async () => {
      fireEvent.click(within(messageEl(log, 'm2')).getByRole('button', { name: 'Copy (C)' }))
    })
    expect(writeClipboardText).toHaveBeenCalledWith('Here is **the plan** for the week.')
    expect(await within(messageEl(log, 'm2')).findByRole('button', { name: 'Copied' })).toBeTruthy()
  })

  it('toasts when the clipboard bridge rejects', async () => {
    writeClipboardText.mockRejectedValueOnce(new Error('denied'))
    const { listToasts } = await import('./toasts')
    const { log } = await renderPanel()
    await act(async () => {
      fireEvent.click(within(messageEl(log, 'm2')).getByRole('button', { name: 'Copy (C)' }))
    })
    await vi.waitFor(() =>
      expect(listToasts().map((toast) => toast.message)).toEqual(["Couldn't copy"]),
    )
    expect(within(messageEl(log, 'm2')).queryByRole('button', { name: 'Copied' })).toBeNull()
  })

  it('shows only the time then Copy beneath sent messages in a direct chat', async () => {
    const { log } = await renderPanel()
    const sent = messageEl(log, 'm3')
    const toolbar = within(sent).getByRole('toolbar', { name: 'Message actions' })
    const copy = within(toolbar).getByRole('button', { name: 'Copy (C)' })
    const time = sent.querySelector('time')
    expect(time?.dateTime).toBe(new Date(now - 20 * 60_000).toISOString())
    expect(time?.nextElementSibling).toBe(toolbar)
    expect(within(toolbar).getAllByRole('button')).toEqual([copy])
    await act(async () => {
      fireEvent.click(copy)
    })
    expect(writeClipboardText).toHaveBeenCalledWith('Thanks, block it')
  })

  it('offers Regenerate only on the last reply', async () => {
    const { log } = await renderPanel()
    const regenerate = (id: string) =>
      within(messageEl(log, id)).queryByRole('button', { name: 'Regenerate (G)' })
    expect(regenerate('m2')).toBeNull()
    expect(regenerate('m4')).toBeTruthy()
  })

  it('edits the last message in the composer and resends it in its place', async () => {
    const { api, log, composer } = await renderPanel()
    fireEvent.keyDown(messageEl(log, 'm1'), { key: 'e' })
    expect(composer.value).toBe('')
    fireEvent.keyDown(messageEl(log, 'm3'), { key: 'e' })

    expect(composer.value).toBe('Thanks, block it')
    fireEvent.change(composer, { target: { value: 'Thanks, block Tuesday' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send edited message' }))

    await vi.waitFor(() =>
      expect(api.send).toHaveBeenCalledWith({
        sessionKey: MAIN,
        text: 'Thanks, block Tuesday',
        attachments: [],
        replyToId: 'm2',
        replaceId: 'm3',
      }),
    )
    expect(log.querySelector('[data-message-id="m4"]')).toBeNull()
  })

  it('starts editing the last message with Up in an empty composer', async () => {
    const { composer } = await renderPanel()
    fireEvent.keyDown(composer, { key: 'ArrowUp' })
    expect(composer.value).toBe('Thanks, block it')
    expect(screen.getByText(/Editing your message/)).toBeTruthy()
  })

  it('regenerates the last reply by resending its question in place', async () => {
    const { api, log } = await renderPanel()
    fireEvent.keyDown(messageEl(log, 'm4'), { key: 'g' })

    await vi.waitFor(() =>
      expect(api.send).toHaveBeenCalledWith({
        sessionKey: MAIN,
        text: 'Thanks, block it',
        attachments: [],
        replyToId: 'm2',
        replaceId: 'm3',
      }),
    )
  })

  it('adds a reaction through Classify Server and removes it again', async () => {
    const api = stubApi()
    api.react
      .mockResolvedValueOnce({ ok: true, reactions: [{ emoji: '👍', count: 1 }] })
      .mockResolvedValueOnce({ ok: true, reactions: [] })
    const { log } = await renderPanel(api)
    fireEvent.keyDown(messageEl(log, 'm4'), { key: '+' })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Thumbs up' }))

    const chip = await within(messageEl(log, 'm4')).findByRole('button', {
      name: 'Thumbs up, 1. You reacted. Press to remove.',
    })
    expect(chip.getAttribute('aria-pressed')).toBe('true')
    expect(api.react).toHaveBeenCalledWith({
      sessionKey: MAIN,
      messageId: 'm4',
      emoji: '👍',
      remove: false,
    })

    fireEvent.click(chip)
    await vi.waitFor(() =>
      expect(api.react).toHaveBeenLastCalledWith({
        sessionKey: MAIN,
        messageId: 'm4',
        emoji: '👍',
        remove: true,
      }),
    )
    await vi.waitFor(() =>
      expect(within(messageEl(log, 'm4')).queryByRole('list', { name: 'Reactions' })).toBeNull(),
    )
  })

  it('keeps a reaction on this device and says so when the server refuses it', async () => {
    const api = stubApi(async () => ({ ok: false, error: 'identified reaction author required' }))
    const { log } = await renderPanel(api)
    fireEvent.keyDown(messageEl(log, 'm2'), { key: '+' })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Heart' }))

    expect(await within(messageEl(log, 'm2')).findByText('Only on this device')).toBeTruthy()
    const chip = within(messageEl(log, 'm2')).getByRole('button', { name: /^Heart, 1\./ })
    expect(chip.getAttribute('aria-label')).toContain('identified reaction author required')
  })

  it('opens reactions and restores focus with the sent-message keyboard shortcut', async () => {
    const { api, log } = await renderPanel()
    const sent = messageEl(log, 'm3')
    sent.focus()
    fireEvent.keyDown(sent, { key: '+' })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Thumbs up' }))

    expect(api.react).toHaveBeenCalledWith({
      sessionKey: MAIN,
      messageId: 'm3',
      emoji: '👍',
      remove: false,
    })
    await vi.waitFor(() => expect(document.activeElement).toBe(sent))
  })

  it('jumps to the quoted message from the quote and with J', async () => {
    const { log } = await renderPanel()
    fireEvent.click(
      within(messageEl(log, 'm3')).getByRole('button', {
        name: 'Jump to quoted message from Chief: Here is the plan for the week.',
      }),
    )
    expect(document.activeElement).toBe(messageEl(log, 'm2'))
    expect(messageEl(log, 'm2').dataset.flash).toBe('true')

    messageEl(log, 'm3').focus()
    fireEvent.keyDown(messageEl(log, 'm3'), { key: 'j' })
    expect(document.activeElement).toBe(messageEl(log, 'm2'))
  })

  it('moves between messages with arrow keys, Home, and End', async () => {
    const { log } = await renderPanel()
    const last = messageEl(log, 'm4')
    expect(last.tabIndex).toBe(0)
    expect(messageEl(log, 'm1').tabIndex).toBe(-1)

    last.focus()
    fireEvent.keyDown(last, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(messageEl(log, 'm3'))
    fireEvent.keyDown(messageEl(log, 'm3'), { key: 'Home' })
    expect(document.activeElement).toBe(messageEl(log, 'm1'))
    expect(messageEl(log, 'm1').tabIndex).toBe(0)
    fireEvent.keyDown(messageEl(log, 'm1'), { key: 'End' })
    expect(document.activeElement).toBe(last)
  })

  it('moves through the toolbar with arrow keys and back to the message with Escape', async () => {
    const { log } = await renderPanel()
    const reply = messageEl(log, 'm2')
    reply.focus()
    fireEvent.keyDown(reply, { key: 'Enter' })
    const toolbar = within(reply).getByRole('toolbar', { name: 'Message actions' })
    const buttons = within(toolbar).getAllByRole('button')
    expect(document.activeElement).toBe(buttons[0])
    expect(buttons.filter((button) => button.tabIndex === 0)).toHaveLength(1)

    const press = (key: string) => fireEvent.keyDown(document.activeElement ?? reply, { key })
    press('ArrowRight')
    expect(document.activeElement).toBe(buttons[1])
    press('ArrowLeft')
    press('ArrowLeft')
    expect(document.activeElement).toBe(buttons.at(-1))
    press('Escape')
    expect(document.activeElement).toBe(reply)
  })

  it('does not reveal an older toolbar when Shift changes the click focus heuristic', async () => {
    const { log, composer } = await renderPanel()
    const reply = messageEl(log, 'm2')
    const matches = vi.spyOn(reply, 'matches').mockReturnValue(false)

    fireEvent.pointerDown(reply)
    act(() => reply.focus())
    expect(reply.hasAttribute('data-toolbar-keyboard')).toBe(false)

    matches.mockReturnValue(true)
    fireEvent.keyDown(reply, { key: 'Shift' })
    expect(reply.hasAttribute('data-toolbar-keyboard')).toBe(false)

    act(() => composer.focus())
    act(() => reply.focus())
    expect(reply.hasAttribute('data-toolbar-keyboard')).toBe(true)
    act(() => composer.focus())
    expect(reply.hasAttribute('data-toolbar-keyboard')).toBe(false)
  })

  it('labels each message with its sender and full time for screen readers', async () => {
    const { log } = await renderPanel()
    const label = messageEl(log, 'm2').getAttribute('aria-label') ?? ''
    expect(label.startsWith('Chief, ')).toBe(true)
    expect(label).toMatch(/\d{4}/)
    expect(messageEl(log, 'm1').getAttribute('aria-label')?.startsWith('You, ')).toBe(true)
  })
})

describe('message actions on an old row', () => {
  const renderLong = () => renderPanel(stubApi(undefined, longHistory), 'Question 1')

  function toolbarActions(row: HTMLElement) {
    const toolbar = within(row).getByRole('toolbar', { name: 'Message actions' })
    expect(within(toolbar).getByRole('button', { name: 'Reply (R)' })).toBeTruthy()
    expect(within(toolbar).getByRole('button', { name: 'Copy (C)' })).toBeTruthy()
    expect(within(toolbar).getByRole('button', { name: 'Add reaction' })).toBeTruthy()
    return toolbar
  }

  it('mounts actions on the newest 24 rows and leaves older rows empty', async () => {
    const { log } = await renderLong()
    for (let index = 7; index <= 30; index += 1) {
      expect(
        within(messageEl(log, `h${String(index)}`)).getByRole('toolbar', {
          name: 'Message actions',
        }),
      ).toBeTruthy()
    }
    for (let index = 1; index <= 6; index += 1) {
      expect(within(messageEl(log, `h${String(index)}`)).queryByRole('toolbar')).toBeNull()
    }
  })

  it('mounts every action when the pointer enters an old row and keeps them after it leaves', async () => {
    const { log } = await renderLong()
    const row = messageEl(log, 'h2')
    expect(within(row).queryByRole('toolbar')).toBeNull()
    fireEvent.pointerEnter(row)
    const toolbar = toolbarActions(row)
    fireEvent.pointerLeave(row)
    expect(within(row).getByRole('toolbar')).toBe(toolbar)
    const reactButton = within(toolbar).getByRole('button', { name: 'Add reaction' })
    fireEvent.pointerDown(reactButton, { button: 0, pointerType: 'mouse' })
    fireEvent.click(reactButton)
    expect(await screen.findByRole('menuitem', { name: 'Thumbs up' })).toBeTruthy()
  })

  it('mounts every action when keyboard focus reaches an old row and moves into the toolbar', async () => {
    const { log } = await renderLong()
    const last = messageEl(log, 'h30')
    act(() => last.focus())
    fireEvent.keyDown(last, { key: 'Home' })
    expect(document.activeElement).toBe(messageEl(log, 'h1'))
    fireEvent.keyDown(messageEl(log, 'h1'), { key: 'ArrowDown' })
    const row = messageEl(log, 'h2')
    expect(document.activeElement).toBe(row)
    const toolbar = toolbarActions(row)
    fireEvent.keyDown(row, { key: 'Enter' })
    expect(document.activeElement).toBe(within(toolbar).getAllByRole('button')[0])
  })

  it('mounts the context menu and every menu action when an old row is right-clicked', async () => {
    const { log } = await renderLong()
    const row = messageEl(log, 'h2')
    expect(within(row).queryByRole('toolbar')).toBeNull()
    fireEvent.contextMenu(row, { clientX: 20, clientY: 20 })
    const menu = await screen.findByRole('menu')
    expect(within(menu).getByRole('menuitem', { name: /Copy as Markdown/ })).toBeTruthy()
    expect(within(menu).getByRole('menuitem', { name: /Copy as plain text/ })).toBeTruthy()
    expect(within(menu).getByRole('menuitem', { name: /Jump to quoted message/ })).toBeTruthy()
    toolbarActions(row)
  })

  it('mounts every action on an old row when it is touched', async () => {
    const { log } = await renderLong()
    const row = messageEl(log, 'h2')
    expect(within(row).queryByRole('toolbar')).toBeNull()
    fireEvent.touchStart(row)
    toolbarActions(row)
  })
})
