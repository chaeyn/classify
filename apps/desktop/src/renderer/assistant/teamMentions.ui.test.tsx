// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Agent, AssistantApi, AssistantIndex, Message } from '../../shared/assistant'
import { setCurrentLanguage } from '../../shared/i18n'
import { avatarColor } from '../../shared/bot-appearance'
import { parseTeamMentions, routeTeamPost, type TeamMemberName } from '../../shared/teamRouting'
import { botAppearanceStore } from './botAppearance'
import { composerComments } from './composerComments'
import { composerDrafts } from './composerDrafts'
import { Composer, type ComposerIntent } from './Composer'
import { Conversation } from './Conversation'
import { AssistantContext, type AssistantEnvironment } from './context'
import { resetBotTeamsCache } from './teams'
import { seedGroup } from './teamFixture.test-util'
import { createAssistantStore, type AssistantState, type AssistantStore } from './store'
import { Thread, type ThreadItem } from './Thread'
import { UiProvider } from './ui'

const MEMBERS: TeamMemberName[] = [
  { id: 'chief', name: 'Chief of Staff', displayName: 'Chief of Staff' },
  { id: 'research', name: 'Research', displayName: 'Scout' },
  { id: 'writer', name: 'Writer', displayName: 'Copy Desk' },
]

const GROUP = {
  id: 'launch',
  sessionKey: 'agent:chief:group-launch',
  memberIds: MEMBERS.map((member) => member.id),
}

const TEAMS: TeamMemberName[] = [
  { id: 'team-launch', name: 'Launch Crew', displayName: 'Launch Crew' },
]

const PICKER_TEAMS: TeamMemberName[] = [
  ...TEAMS,
  { id: 'team-desk', name: 'Research desk', displayName: 'Research desk' },
  { id: 'team-plan', name: '기획 팀', displayName: '기획 팀' },
]

function typeInto(input: HTMLTextAreaElement, value: string, cursor = value.length) {
  fireEvent.change(input, { target: { value } })
  input.setSelectionRange(cursor, cursor)
  fireEvent.select(input)
}

function renderGroupComposer(
  mentionMembers?: readonly TeamMemberName[],
  mentionTeams?: readonly TeamMemberName[],
) {
  const onSend = vi.fn()
  const onCancelIntent = vi.fn()
  render(
    <Composer
      placeholder="Message Launch"
      running={false}
      disabled={false}
      mentionMembers={mentionMembers}
      mentionTeams={mentionTeams}
      onSend={onSend}
      onAbort={vi.fn()}
      onCancelIntent={onCancelIntent}
    />,
    { wrapper: ({ children }) => <UiProvider container={null}>{children}</UiProvider> },
  )
  const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Launch' })
  return { input, onSend, onCancelIntent }
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(async () => {
  cleanup()
  window.localStorage.clear()
  composerComments.reset()
  composerDrafts.reset()
  resetBotTeamsCache()
  setCurrentLanguage('en', [])
  vi.restoreAllMocks()
  await botAppearanceStore.set('research', null)
  await botAppearanceStore.set('writer', null)
})

describe('Composer @mention picker', () => {
  it('opens on @, filters prefix-then-substring, tracks aria-activedescendant, and keeps focus', () => {
    const { input } = renderGroupComposer(MEMBERS)
    input.focus()
    typeInto(input, '@')

    const listbox = screen.getByRole('listbox', { name: 'Mention a team member' })
    const options = within(listbox).getAllByRole('option')
    expect(options.map((option) => option.textContent)).toEqual([
      'Chief of Staff',
      'Scout',
      'Copy Desk',
    ])
    expect(input.getAttribute('aria-controls')).toBe(listbox.id)
    expect(input.getAttribute('aria-activedescendant')).toBe(options[0]?.id)
    expect(options[0]?.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(input)

    typeInto(input, '@s')
    const filtered = within(listbox).getAllByRole('option')
    expect(filtered[0]?.textContent).toContain('Scout')
    expect(input.getAttribute('aria-activedescendant')).toBe(filtered[0]?.id)

    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(input.getAttribute('aria-activedescendant')).toBe(filtered[1]?.id)
    expect(filtered[1]?.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(input)

    fireEvent.keyDown(input, { key: 'ArrowUp' })
    expect(input.getAttribute('aria-activedescendant')).toBe(filtered[0]?.id)
  })

  it('picks on Enter or Tab without sending and inserts a routing-valid token plus space', () => {
    const { input, onSend } = renderGroupComposer(MEMBERS)
    input.focus()

    typeInto(input, '@')
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(onSend).not.toHaveBeenCalled()
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(input.value).toBe('@Scout ')
    expect(document.activeElement).toBe(input)

    typeInto(input, `${input.value}and @wri`)
    const listbox = screen.getByRole('listbox')
    expect(within(listbox).getAllByRole('option')).toHaveLength(1)
    fireEvent.keyDown(input, { key: 'Tab' })

    expect(screen.queryByRole('listbox')).toBeNull()
    expect(input.value).toBe('@Scout and @Copy Desk ')
    expect(document.activeElement).toBe(input)

    const finalText = `${input.value}compare notes`
    expect(parseTeamMentions(finalText, MEMBERS).map((mention) => mention.agentId)).toEqual([
      'research',
      'writer',
    ])
    expect(routeTeamPost(GROUP, MEMBERS, finalText)).toEqual({
      kind: 'direct',
      targets: [
        { agentId: 'research', sessionKey: 'agent:research:main' },
        { agentId: 'writer', sessionKey: 'agent:writer:main' },
      ],
    })
  })

  it('picks on mouse click without stealing focus from the composer', () => {
    const { input } = renderGroupComposer(MEMBERS)
    input.focus()
    typeInto(input, 'Hey @')

    const option = screen.getByRole('option', { name: /Copy Desk/ })
    const mouseDown = fireEvent.mouseDown(option)
    expect(mouseDown).toBe(false)
    fireEvent.click(option)

    expect(input.value).toBe('Hey @Copy Desk ')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(document.activeElement).toBe(input)
  })

  it('closes on Escape and stays closed for that @ until a new @ is typed', () => {
    const { input } = renderGroupComposer(MEMBERS)
    input.focus()
    typeInto(input, '@sc')
    expect(screen.getByRole('listbox')).toBeTruthy()

    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(input.getAttribute('aria-activedescendant')).toBeNull()
    expect(document.activeElement).toBe(input)

    typeInto(input, '@sco')
    expect(screen.queryByRole('listbox')).toBeNull()

    typeInto(input, '@sco @')
    expect(screen.getByRole('listbox')).toBeTruthy()
  })

  it('colors a completed member mention and leaves an unknown @word plain', async () => {
    await botAppearanceStore.set('research', { colorSlot: 2 })
    const { input } = renderGroupComposer(MEMBERS)
    input.focus()
    typeInto(input, '@Scout check this')
    const mark = document.querySelector<HTMLElement>('.composer-highlight .mention-ink')
    expect(mark?.textContent).toBe('@Scout')
    expect(mark?.style.getPropertyValue('--mention-color')).toBe(avatarColor(2).body)
    expect(document.activeElement).toBe(input)

    typeInto(input, '@nobody')
    expect(document.querySelector('.composer-highlight .mention-ink')).toBeNull()
    expect(input.value).toBe('@nobody')
  })

  it('keeps the mention highlight layer mounted across typing, mentions, and IME composition', () => {
    const { input } = renderGroupComposer(MEMBERS)
    input.focus()

    const highlight = document.querySelector<HTMLElement>('.composer-highlight')
    expect(highlight).toBeTruthy()
    expect(input.classList.contains('is-mention-colored')).toBe(true)

    for (const draft of ['h', 'he', 'hel', 'hell', 'hello', 'hello @Scout ']) {
      typeInto(input, draft)
      expect(document.querySelector('.composer-highlight')).toBe(highlight)
      expect(input.classList.contains('is-mention-colored')).toBe(true)
    }
    expect(highlight?.querySelector('.mention-ink')?.textContent).toBe('@Scout')

    fireEvent.compositionStart(input, { data: 'ㅇ' })
    typeInto(input, 'hello @Scout 안')
    expect(document.querySelector('.composer-highlight')).toBe(highlight)
    expect(input.classList.contains('is-mention-colored')).toBe(true)
    expect(highlight?.textContent).toBe('hello @Scout 안')

    fireEvent.compositionEnd(input, { data: '안' })
    typeInto(input, 'hello @Scout 안녕하세요')
    expect(document.querySelector('.composer-highlight')).toBe(highlight)
    expect(input.classList.contains('is-mention-colored')).toBe(true)
    expect(highlight?.textContent).toBe('hello @Scout 안녕하세요')
    expect(highlight?.querySelector('.mention-ink')?.textContent).toBe('@Scout')
  })

  it('never opens or mounts the mention highlight in 1:1 chats when mentionMembers is omitted', () => {
    const { input } = renderGroupComposer(undefined)
    expect(document.querySelector('.composer-highlight')).toBeNull()
    expect(input.classList.contains('is-mention-colored')).toBe(false)

    for (const draft of ['h', 'hello', 'hello @Scout ', 'hello @Scout 안녕하세요']) {
      typeInto(input, draft)
      expect(document.querySelector('.composer-highlight')).toBeNull()
      expect(input.classList.contains('is-mention-colored')).toBe(false)
    }
    typeInto(input, '@')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(input.getAttribute('aria-haspopup')).toBeNull()
  })
})

describe('Composer #team picker', () => {
  const teamNames = (listbox: HTMLElement) =>
    within(listbox)
      .getAllByRole('option')
      .map((option) => option.querySelector('.mention-option-name')?.textContent)

  it('opens on #, lists teams, filters, and tracks aria-activedescendant', () => {
    const { input } = renderGroupComposer(MEMBERS, PICKER_TEAMS)
    input.focus()
    typeInto(input, '#')

    const listbox = screen.getByRole('listbox', { name: 'Mention a team' })
    expect(teamNames(listbox)).toEqual(['Launch Crew', 'Research desk', '기획 팀'])
    expect(input.getAttribute('aria-controls')).toBe(listbox.id)
    const options = within(listbox).getAllByRole('option')
    expect(input.getAttribute('aria-activedescendant')).toBe(options[0]?.id)
    expect(options[0]?.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(input)

    typeInto(input, '#res')
    expect(teamNames(listbox)).toEqual(['Research desk'])
    expect(input.getAttribute('aria-activedescendant')).toBe(
      within(listbox).getAllByRole('option')[0]?.id,
    )

    typeInto(input, '#')
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    const second = within(listbox).getAllByRole('option')[1]
    expect(second?.textContent).toContain('Research desk')
    expect(input.getAttribute('aria-activedescendant')).toBe(second?.id)
    expect(second?.getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(input, { key: 'ArrowUp' })
    expect(input.getAttribute('aria-activedescendant')).toBe(options[0]?.id)
  })

  it('picks a team on Enter or Tab, inserts the token and space, and does not send', () => {
    const { input, onSend } = renderGroupComposer(MEMBERS, PICKER_TEAMS)
    input.focus()

    typeInto(input, '#')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend).not.toHaveBeenCalled()
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(input.value).toBe('#Launch Crew ')
    expect(document.activeElement).toBe(input)

    typeInto(input, `${input.value}and #기`)
    expect(screen.getByRole('listbox', { name: 'Mention a team' })).toBeTruthy()
    fireEvent.keyDown(input, { key: 'Tab' })
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(input.value).toBe('#Launch Crew and #기획 팀 ')
    expect(onSend).not.toHaveBeenCalled()
  })

  it('picks a team on mouse click without stealing focus', () => {
    const { input } = renderGroupComposer(MEMBERS, PICKER_TEAMS)
    input.focus()
    typeInto(input, 'Hey #desk')

    const option = screen.getByRole('option', { name: /Research desk/ })
    expect(fireEvent.mouseDown(option)).toBe(false)
    fireEvent.click(option)

    expect(input.value).toBe('Hey #Research desk ')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(document.activeElement).toBe(input)
  })

  it('closes on Escape and stays closed for that # until a new # is typed', () => {
    const { input } = renderGroupComposer(MEMBERS, PICKER_TEAMS)
    input.focus()
    typeInto(input, '#La')
    expect(screen.getByRole('listbox')).toBeTruthy()

    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(input.getAttribute('aria-activedescendant')).toBeNull()
    expect(document.activeElement).toBe(input)

    typeInto(input, '#Lau')
    expect(screen.queryByRole('listbox')).toBeNull()

    typeInto(input, '#Lau #R')
    expect(screen.getByRole('listbox', { name: 'Mention a team' })).toBeTruthy()
  })

  it('switches between @ members and # teams as the nearest marker', () => {
    const { input } = renderGroupComposer(MEMBERS, PICKER_TEAMS)
    input.focus()
    typeInto(input, '@s')
    expect(screen.getByRole('listbox', { name: 'Mention a team member' })).toBeTruthy()
    typeInto(input, '@s #La')
    expect(screen.getByRole('listbox', { name: 'Mention a team' })).toBeTruthy()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(input.value).toBe('@s #Launch Crew ')
  })

  it('highlights a picked team token and keeps the highlight layer through Korean IME composition', () => {
    const { input, onSend } = renderGroupComposer(MEMBERS, PICKER_TEAMS)
    input.focus()
    const highlight = document.querySelector<HTMLElement>('.composer-highlight')
    expect(highlight).toBeTruthy()
    expect(input.classList.contains('is-mention-colored')).toBe(true)

    typeInto(input, '#')
    fireEvent.compositionStart(input, { data: '기' })
    typeInto(input, '#기')
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(onSend).not.toHaveBeenCalled()
    expect(input.value).toBe('#기')
    expect(screen.getByRole('listbox', { name: 'Mention a team' })).toBeTruthy()

    fireEvent.compositionEnd(input, { data: '기' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(input.value).toBe('#기획 팀 ')
    expect(document.querySelector('.composer-highlight')).toBe(highlight)
    const mark = document.querySelector<HTMLElement>('.composer-highlight .mention-ink')
    expect(mark?.textContent).toBe('#기획 팀')
    expect(mark?.style.getPropertyValue('--mention-color')).toBe('')
    expect(input.classList.contains('is-mention-colored')).toBe(true)

    typeInto(input, '#기획 팀 확인해줘')
    expect(document.querySelector('.composer-highlight')).toBe(highlight)
    expect(document.querySelector('.composer-highlight')?.textContent).toBe('#기획 팀 확인해줘')
    expect(highlight?.querySelector('.mention-ink')?.textContent).toBe('#기획 팀')
  })

  it('renders the sidebar-style team avatar tile for team options with members', () => {
    const withMembers = [
      {
        id: 'team-launch',
        name: 'Launch Crew',
        displayName: 'Launch Crew',
        members: MEMBERS.map(({ id, name }) => ({ id, name })),
      },
      { id: 'team-desk', name: 'Research desk', displayName: 'Research desk' },
    ]
    const { input } = renderGroupComposer(MEMBERS, withMembers)
    input.focus()
    typeInto(input, '#')

    const options = screen.getAllByRole('option')
    const tile = options[0]?.querySelector('.team-avatar-tile')
    expect(tile?.getAttribute('data-count')).toBe('3')
    expect(tile?.querySelectorAll('.avatar')).toHaveLength(3)
    expect(options[0]?.querySelector('.mention-option-mark')).toBeNull()
    expect(options[1]?.querySelector('.team-avatar-tile')).toBeNull()
    expect(options[1]?.querySelector('.mention-option-mark')?.textContent).toBe('#')
  })

  it('does not open a team picker without mentionTeams and keeps @ working', () => {
    const { input } = renderGroupComposer(MEMBERS)
    input.focus()
    typeInto(input, '#')
    expect(screen.queryByRole('listbox')).toBeNull()
    typeInto(input, '@')
    expect(screen.getByRole('listbox', { name: 'Mention a team member' })).toBeTruthy()
  })
})

function stubThreadEnvironment(): AssistantEnvironment {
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

function makeMessage(id: string, role: Message['role'], text: string): Message {
  return {
    id,
    role,
    text,
    timestamp: Date.UTC(2026, 10, 17, 12, 0, 0),
    attachments: [],
    error: false,
    tool: null,
  }
}

const panelCss = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'panel.css'), 'utf8')
const notesCss = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '../notes/notes.css'),
  'utf8',
)

function cssBlock(css: string, selector: string): string {
  const squashed = css.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\s+/g, ' ')
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`(?:^|[}])\\s*${escaped}\\s*\\{`).exec(squashed)
  if (!match || match.index === undefined) throw new Error(`missing selector ${selector}`)
  const start = match.index + match[0].length
  const end = squashed.indexOf('}', start)
  if (end < 0) throw new Error(`unclosed block for ${selector}`)
  return squashed.slice(start, end)
}

describe('Composer mention deletion', () => {
  const ROSTER: TeamMemberName[] = [
    ...MEMBERS,
    { id: 'pm', name: 'Classify PM', displayName: 'Classify PM' },
    { id: 'planner', name: '기획 담당', displayName: '기획 담당' },
  ]

  function renderEditComposer(text: string) {
    const composer = (intent: ComposerIntent | null) => (
      <Composer
        placeholder="Edit message"
        running={false}
        disabled={false}
        mentionMembers={ROSTER}
        intent={intent}
        onSend={vi.fn()}
        onAbort={vi.fn()}
      />
    )
    const { rerender } = render(composer(null), {
      wrapper: ({ children }) => <UiProvider container={null}>{children}</UiProvider>,
    })
    rerender(composer({ kind: 'edit', id: 'm1', text }))
    const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Edit message' })
    expect(input.value).toBe(text)
    return input
  }

  function pickPm(input: HTMLTextAreaElement, before = '') {
    typeInto(input, `${before}@Classify`)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(input.value).toBe(`${before}@Classify PM `)
  }

  it('removes a picked mention and its space with one Backspace', () => {
    const { input } = renderGroupComposer(ROSTER)
    input.focus()
    pickPm(input)

    const stays = fireEvent.keyDown(input, { key: 'Backspace' })
    expect(stays).toBe(false)
    expect(input.value).toBe('')
    expect(document.querySelector('.composer-highlight .mention-ink')).toBeNull()
  })

  it('removes the whole mention on Backspace inside it and on Delete before it', () => {
    const { input } = renderGroupComposer(ROSTER)
    input.focus()
    typeInto(input, 'hi @Classify PM there')
    input.setSelectionRange(6, 6)
    fireEvent.keyDown(input, { key: 'Backspace' })
    expect(input.value).toBe('hi there')
    expect(input.selectionStart).toBe(3)

    typeInto(input, 'hi @Classify PM there', 3)
    fireEvent.keyDown(input, { key: 'Delete' })
    expect(input.value).toBe('hi there')
  })

  it('leaves Backspace before and Delete after a mention to the browser', () => {
    const { input } = renderGroupComposer(ROSTER)
    input.focus()
    typeInto(input, 'hi @Classify PM there', 3)
    expect(fireEvent.keyDown(input, { key: 'Backspace' })).toBe(true)
    typeInto(input, 'hi @Classify PM there', 15)
    expect(fireEvent.keyDown(input, { key: 'Delete' })).toBe(true)
    expect(input.value).toBe('hi @Classify PM there')
  })

  it('removes the whole mention when a selection covers part of it', () => {
    const { input } = renderGroupComposer(ROSTER)
    input.focus()
    typeInto(input, 'hi @Classify PM there')
    input.setSelectionRange(1, 6)
    fireEvent.keyDown(input, { key: 'Backspace' })
    expect(input.value).toBe('h there')
  })

  it('ignores Backspace while an IME is composing', () => {
    const { input } = renderGroupComposer(ROSTER)
    input.focus()
    pickPm(input)
    expect(fireEvent.keyDown(input, { key: 'Backspace', isComposing: true })).toBe(true)
    expect(input.value).toBe('@Classify PM ')
  })

  it('removes a Hangul bot name as one unit', () => {
    const { input } = renderGroupComposer(ROSTER)
    input.focus()
    typeInto(input, '안녕 @기획 담당 반가워', 9)
    expect(input.selectionStart).toBe(9)
    fireEvent.keyDown(input, { key: 'Backspace' })
    expect(input.value).toBe('안녕 반가워')
  })

  it('moves the caret over a mention with arrow keys and out of it on click', () => {
    const { input } = renderGroupComposer(ROSTER)
    input.focus()
    typeInto(input, 'hi @Classify PM there', 15)
    fireEvent.keyDown(input, { key: 'ArrowLeft' })
    expect(input.selectionStart).toBe(3)
    fireEvent.keyDown(input, { key: 'ArrowRight' })
    expect(input.selectionStart).toBe(15)

    input.setSelectionRange(5, 5)
    fireEvent.click(input)
    expect(input.selectionStart).toBe(3)
  })

  describe('word keys', () => {
    afterEach(() => {
      vi.unstubAllGlobals()
    })

    it('moves, selects, and deletes a mention as one word with Option on macOS', () => {
      vi.stubGlobal('classify', { platform: 'darwin' })
      const { input } = renderGroupComposer(ROSTER)
      input.focus()
      typeInto(input, 'hi @Classify PM there', 16)
      expect(fireEvent.keyDown(input, { key: 'ArrowLeft', altKey: true })).toBe(false)
      expect(input.selectionStart).toBe(3)
      fireEvent.keyDown(input, { key: 'ArrowRight', altKey: true })
      expect(input.selectionStart).toBe(15)

      input.setSelectionRange(2, 2)
      fireEvent.keyDown(input, { key: 'ArrowRight', altKey: true, shiftKey: true })
      expect([input.selectionStart, input.selectionEnd]).toEqual([2, 15])

      input.setSelectionRange(21, 21)
      expect(fireEvent.keyDown(input, { key: 'ArrowLeft', altKey: true })).toBe(true)
      expect(fireEvent.keyDown(input, { key: 'Backspace', altKey: true })).toBe(true)
      expect(input.value).toBe('hi @Classify PM there')

      input.setSelectionRange(16, 16)
      fireEvent.keyDown(input, { key: 'Backspace', altKey: true })
      expect(input.value).toBe('hi there')

      typeInto(input, 'hi @Classify PM there', 3)
      fireEvent.keyDown(input, { key: 'Delete', altKey: true })
      expect(input.value).toBe('hi there')
    })

    it('widens a selection to whole mentions for Cmd+Backspace', () => {
      vi.stubGlobal('classify', { platform: 'darwin' })
      const { input } = renderGroupComposer(ROSTER)
      input.focus()
      typeInto(input, 'hi @Classify PM there')
      input.setSelectionRange(6, 18)
      fireEvent.keyDown(input, { key: 'Backspace', metaKey: true })
      expect(input.value).toBe('hi ere')
    })

    it('uses Ctrl as the word key off macOS and leaves Option alone there', () => {
      vi.stubGlobal('classify', { platform: 'linux' })
      const { input } = renderGroupComposer(ROSTER)
      input.focus()
      typeInto(input, 'hi @Classify PM there', 15)
      expect(fireEvent.keyDown(input, { key: 'Backspace', altKey: true })).toBe(true)
      fireEvent.keyDown(input, { key: 'Backspace', ctrlKey: true })
      expect(input.value).toBe('hi there')
    })

    it('ignores word keys while an IME is composing', () => {
      vi.stubGlobal('classify', { platform: 'darwin' })
      const { input } = renderGroupComposer(ROSTER)
      input.focus()
      typeInto(input, 'hi @Classify PM', 15)
      expect(fireEvent.keyDown(input, { key: 'Backspace', altKey: true, isComposing: true })).toBe(
        true,
      )
      expect(input.value).toBe('hi @Classify PM')
    })
  })

  it('removes a #team mention and its space with one Backspace', () => {
    const { input } = renderGroupComposer(ROSTER, PICKER_TEAMS)
    input.focus()
    typeInto(input, 'hi #Launch Crew there')
    input.setSelectionRange(10, 10)
    fireEvent.keyDown(input, { key: 'Backspace' })
    expect(input.value).toBe('hi there')
  })

  it('removes the whole mention in the edit-message composer', () => {
    const input = renderEditComposer('@Classify PM fix this')
    input.setSelectionRange(9, 9)
    fireEvent.keyDown(input, { key: 'Backspace' })
    expect(input.value).toBe('fix this')
  })
})

describe('UUID mention insertion', () => {
  it('shows only names without UUID or slug handles and inserts @Field Notes', () => {
    const uuid = 'f4b979ba-4c21-4b6e-8a10-111111111111'
    const roster: TeamMemberName[] = [
      ...MEMBERS,
      { id: uuid, name: 'Field Notes', displayName: 'Field Notes' },
      { id: 'brief', name: 'Morning brief', displayName: 'Morning brief' },
    ]
    const { input } = renderGroupComposer(roster)
    input.focus()
    typeInto(input, '@')

    const listbox = screen.getByRole('listbox', { name: 'Mention a team member' })
    const text = listbox.textContent ?? ''
    expect(text).toContain('Field Notes')
    expect(text).toContain('Morning brief')
    expect(text).not.toContain('@brief')
    expect(text).not.toContain(uuid)
    expect(listbox.querySelector('.mention-option-id')).toBeNull()

    fireEvent.click(screen.getByRole('option', { name: /Field Notes/ }))
    expect(input.value).toBe('@Field Notes ')
    expect(input.value).not.toContain(uuid)
  })
})

function renderThread(
  items: ThreadItem[],
  props: Partial<Parameters<typeof Thread>[0]> = { mentionMembers: MEMBERS },
) {
  return render(
    <AssistantContext.Provider value={stubThreadEnvironment()}>
      <UiProvider container={null}>
        <Thread items={items} label="Conversation" {...props} />
      </UiProvider>
    </AssistantContext.Provider>,
  )
}

function bubble(key: string, role: Message['role'], text: string): ThreadItem {
  return {
    kind: 'bubble',
    key,
    message: makeMessage(key, role, text),
    delivery: { state: 'delivered' },
  }
}

describe('Sent message mentions', () => {
  it('marks known mentions in user and assistant bubbles with the avatar-coloured chip', async () => {
    await botAppearanceStore.set('research', { colorSlot: 1 })
    await botAppearanceStore.set('writer', { colorSlot: 5 })
    const { container } = renderThread([
      bubble('m1', 'user', '@Scout and @Copy Desk check @nobody and ops@writer.example.com'),
      bubble(
        'm2',
        'assistant',
        'Handing to @Scout (not `@Copy Desk` or @ghost).\n\n> @chief quoted',
      ),
    ])

    const userBubble = container.querySelector('[data-message-id="m1"] .bubble')
    if (!userBubble) throw new Error('expected user bubble')
    const userMentions = Array.from(userBubble.querySelectorAll<HTMLElement>('.mention-chip'))
    expect(
      userMentions.map((mention) => [mention.textContent, mention.getAttribute('data-agent-id')]),
    ).toEqual([
      ['@Scout', 'research'],
      ['@Copy Desk', 'writer'],
    ])
    expect(userMentions[0]?.style.getPropertyValue('--mention-color')).toBe(avatarColor(1).body)
    expect(userMentions[1]?.style.getPropertyValue('--mention-color')).toBe(avatarColor(5).body)
    expect(userBubble.textContent).toBe(
      '@Scout and @Copy Desk check @nobody and ops@writer.example.com',
    )
    expect((userBubble as HTMLElement).getAttribute('style')).toBeNull()
    expect(userBubble.className).toBe('bubble')
    const userText = userBubble.querySelector('p.plain-text')
    expect(userText?.getAttribute('style')).toBeNull()
    expect(userText?.className).toBe('plain-text')
    for (const mention of userMentions) {
      expect(mention.children).toHaveLength(0)
      expect(mention.parentElement).toBe(userText)
    }

    await waitFor(() =>
      expect(container.querySelector('[data-message-id="m2"] .markdown')).toBeTruthy(),
    )
    const assistantBubble = container.querySelector('[data-message-id="m2"] .bubble')
    if (!assistantBubble) throw new Error('expected assistant bubble')
    const assistantChips = Array.from(
      assistantBubble.querySelectorAll<HTMLElement>('.mention-chip'),
    )
    expect(assistantChips.map((chip) => chip.textContent)).toEqual(['@Scout'])
    expect(assistantChips[0]?.style.getPropertyValue('--mention-color')).toBe(avatarColor(1).body)
    expect(assistantBubble.querySelector('code')?.textContent).toBe('@Copy Desk')
    expect(assistantBubble.querySelector('blockquote .mention-chip')).toBeNull()
    expect((assistantBubble as HTMLElement).getAttribute('style')).toBeNull()
    expect(assistantBubble.className).toBe('bubble')
  })

  it('keeps Korean text after a mention and names with spaces', async () => {
    const { container } = renderThread([
      bubble('m1', 'user', '@Scout 얘 잘 작동하고 있는지 봐줘'),
      bubble('m2', 'assistant', '@Copy Desk 확인했어요. **@Scout 님**께 넘길게요.'),
    ])
    const userBubble = container.querySelector('[data-message-id="m1"] .bubble')
    if (!userBubble) throw new Error('expected user bubble')
    expect(
      Array.from(userBubble.querySelectorAll('.mention-chip')).map((chip) => chip.textContent),
    ).toEqual(['@Scout'])
    expect(userBubble.textContent).toBe('@Scout 얘 잘 작동하고 있는지 봐줘')

    await waitFor(() =>
      expect(container.querySelector('[data-message-id="m2"] .markdown')).toBeTruthy(),
    )
    const assistantBubble = container.querySelector('[data-message-id="m2"] .bubble')
    if (!assistantBubble) throw new Error('expected assistant bubble')
    expect(
      Array.from(assistantBubble.querySelectorAll('.mention-chip')).map((chip) => [
        chip.textContent,
        chip.getAttribute('data-agent-id'),
      ]),
    ).toEqual([
      ['@Copy Desk', 'writer'],
      ['@Scout', 'research'],
    ])
    expect(assistantBubble.querySelector('strong .mention-chip')?.textContent).toBe('@Scout')
  })

  it('opens the mentioned bot or team on click, and the chip is a button so Enter works', async () => {
    const onOpenMention = vi.fn()
    const { container } = renderThread(
      [
        bubble('m1', 'user', '@Scout 이거 봐줘, @Launch Crew 도'),
        bubble('m2', 'assistant', 'Asking @Copy Desk now.'),
      ],
      { mentionMembers: MEMBERS, mentionTeams: TEAMS, onOpenMention },
    )

    const scout = screen.getByRole('button', { name: '@Scout' })
    expect(scout.tagName).toBe('BUTTON')
    expect(scout.getAttribute('type')).toBe('button')
    expect(scout.className).toBe('mention-chip')
    fireEvent.click(scout)
    expect(onOpenMention).toHaveBeenLastCalledWith({ kind: 'agent', id: 'research' })

    const team = screen.getByRole('button', { name: '@Launch Crew' })
    expect(team.getAttribute('data-team-id')).toBe('team-launch')
    expect(team.style.getPropertyValue('--mention-color')).toBe('')
    fireEvent.click(team)
    expect(onOpenMention).toHaveBeenLastCalledWith({ kind: 'team', id: 'team-launch' })

    await waitFor(() =>
      expect(container.querySelector('[data-message-id="m2"] .markdown')).toBeTruthy(),
    )
    fireEvent.click(screen.getByRole('button', { name: '@Copy Desk' }))
    expect(onOpenMention).toHaveBeenLastCalledWith({ kind: 'agent', id: 'writer' })
    expect(onOpenMention).toHaveBeenCalledTimes(3)
  })

  it('renders #team mentions as team chips and opens the team on click', () => {
    const onOpenMention = vi.fn()
    const { container } = renderThread([bubble('m1', 'user', '#Launch Crew 회의, #2207, @Scout')], {
      mentionMembers: MEMBERS,
      mentionTeams: TEAMS,
      onOpenMention,
    })
    const team = screen.getByRole('button', { name: '#Launch Crew' })
    expect(team.getAttribute('data-team-id')).toBe('team-launch')
    expect(team.className).toBe('mention-chip')
    const sent = container.querySelector('[data-message-id="m1"] .bubble')
    expect(sent?.textContent).toBe('#Launch Crew 회의, #2207, @Scout')
    expect(screen.queryByRole('button', { name: '#2207' })).toBeNull()
    fireEvent.click(team)
    expect(onOpenMention).toHaveBeenLastCalledWith({ kind: 'team', id: 'team-launch' })
  })

  it('marks mentions without making them buttons when nothing can open them', () => {
    const { container } = renderThread([bubble('m1', 'user', '@Scout hi')])
    const chip = container.querySelector('.mention-chip')
    expect(chip?.tagName).toBe('SPAN')
    expect(screen.queryByRole('button', { name: '@Scout' })).toBeNull()
  })

  it('does not render mention marks without mentionable bots or teams', () => {
    const { container } = renderThread([bubble('m1', 'user', '@Scout hello')], {})
    expect(container.querySelectorAll('.mention-chip')).toHaveLength(0)
  })

  it('styles only the mention token in sent messages, like the composer ink', () => {
    const chipRule = cssBlock(panelCss, '.mention-chip')
    expect(chipRule).toContain('background: transparent')
    expect(chipRule).toContain('box-shadow: none')
    expect(chipRule).toContain('padding: 0')
    expect(chipRule).toContain('color: var(--mention-color, var(--accent-text))')
    expect(chipRule).toContain('font: inherit')
    expect(chipRule).toContain('border: 0')
    expect(chipRule).toContain('white-space: nowrap')
    expect(cssBlock(panelCss, 'button.mention-chip')).toContain('cursor: pointer')
    expect(
      cssBlock(panelCss, 'button.mention-chip:hover, button.mention-chip:focus-visible'),
    ).not.toContain('background')

    const userRule = cssBlock(panelCss, ".message[data-role='user'] .bubble .mention-chip")
    expect(userRule).toContain('var(--text-on-primary)')
    expect(userRule).not.toContain('background')
    expect(userRule).not.toContain('box-shadow')
    expect(panelCss).not.toMatch(/\.bubble[^{}]*:has\([^)]*mention/)

    const forcedColors = [
      ...panelCss.matchAll(/@media\s*\(forced-colors:\s*active\)\s*\{([\s\S]*?)\n\}/g),
    ].find((block) => block[1]?.includes('.mention-chip'))
    expect(forcedColors?.[1]).toContain('.mention-chip')
    expect(forcedColors?.[1]).toContain('Highlight')
    expect(forcedColors?.[1]).toContain('color: LinkText')
    expect(panelCss).not.toContain('.mention-sent')

    const composerRule = cssBlock(panelCss, '.mention-ink')
    expect(composerRule).toContain('color: var(--mention-color, var(--accent-text))')

    const contrastOverride = [
      ...panelCss.matchAll(/@media\s*\(forced-colors:\s*none\)\s*\{([\s\S]*?)\n\}/g),
    ].find((block) => block[1]?.includes('.mention-chip'))
    expect(contrastOverride?.[1]).toContain('.mention-chip')
    expect(contrastOverride?.[1]).toContain(".message[data-role='user'] .bubble .mention-chip")
    expect(contrastOverride?.[1]).toContain('.mention-ink')
    expect(contrastOverride?.[1]).toContain(
      'color: oklch(from var(--mention-color, var(--accent-text)) var(--mention-lightness) c h)',
    )
    expect(cssBlock(panelCss, ":root[data-theme='light']")).toContain('--mention-lightness: 0.5')
    expect(panelCss).toContain('--mention-lightness: 0.8')
    expect(cssBlock(notesCss, '.md-note-link')).toContain(
      'color: var(--chat-link-text, var(--accent-text))',
    )
  })
})

describe('Conversation group vs 1:1 mention wiring', () => {
  const agents: Agent[] = [
    {
      id: 'chief',
      name: 'Chief of Staff',
      emoji: null,
      title: null,
      isDefault: true,
      status: 'idle',
      unread: 0,
      activity: null,
    },
    {
      id: 'research',
      name: 'Research',
      emoji: null,
      title: null,
      isDefault: false,
      status: 'idle',
      unread: 0,
      activity: null,
    },
    {
      id: 'writer',
      name: 'Writer',
      emoji: null,
      title: null,
      isDefault: false,
      status: 'idle',
      unread: 0,
      activity: null,
    },
  ]

  function makeIndex(): AssistantIndex {
    return {
      server: { kind: 'connected' },
      agents,
      sessions: [
        {
          key: 'agent:chief:main',
          agentId: 'chief',
          title: 'Main',
          preview: '',
          updatedAt: 1,
          unread: false,
          unreadCount: 0,
          readThrough: null,
          running: false,
          briefing: false,
        },
        {
          key: 'agent:chief:group-launch',
          agentId: 'chief',
          title: 'Launch',
          preview: '',
          updatedAt: 2,
          unread: false,
          unreadCount: 0,
          readThrough: null,
          running: false,
          briefing: false,
        },
      ],
      routines: [],
    }
  }

  function stubApi(index: AssistantIndex): AssistantApi {
    return {
      snapshot: vi.fn(async () => ({ index, runs: [], subagents: [] })),
      openSession: vi.fn(async () => []),
      readSession: vi.fn(async () => ({ messages: [], hasMore: false })),
      send: vi.fn(async () => ({ ok: true as const, runId: 'r1' })),
      abort: vi.fn(async () => undefined),
      controls: vi.fn(() => new Promise<never>(() => undefined)),
      patchSession: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
      react: vi.fn(async () => ({ ok: true as const, reactions: [] })),
      listReactions: vi.fn(async () => ({})),
      setRoutineEnabled: vi.fn(async () => ({ ok: true as const })),
      updateRoutineSchedule: vi.fn(async () => ({ ok: true as const })),
      runRoutine: vi.fn(async () => ({ ok: true as const })),
      openRoutineSession: vi.fn(async () => ({ ok: false as const, error: 'none' })),
      deleteAgent: vi.fn(async () => ({ ok: true as const })),
      subscribe: vi.fn(() => () => undefined),
    }
  }

  function renderConversation(store: AssistantStore) {
    return render(
      <AssistantContext.Provider
        value={{
          store,
          platform: 'linux',
          versions: null,
          hasApprovals: false,
          connection: null,
          memory: null,
          workers: null,
          workspaceLayout: null,
        }}
      >
        <UiProvider container={null}>
          <Conversation onOpenConnection={vi.fn()} />
        </UiProvider>
      </AssistantContext.Provider>,
    )
  }

  it('offers the other bots in a direct chat and every member in a group chat', async () => {
    const group = seedGroup({
      name: 'Launch',
      coordinatorId: 'chief',
      memberIds: ['chief', 'research', 'writer'],
    })
    if (!group) throw new Error('expected created group')
    const api = stubApi(makeIndex())
    const store = createAssistantStore(api)
    store.start()
    await vi.waitFor(() => expect(store.getState().view?.session?.key).toBe('agent:chief:main'))

    render(
      <AssistantContext.Provider
        value={{
          store,
          platform: 'linux',
          versions: null,
          hasApprovals: false,
          connection: null,
          memory: null,
          workers: null,
          workspaceLayout: null,
        }}
      >
        <UiProvider container={null}>
          <Conversation onOpenConnection={vi.fn()} />
        </UiProvider>
      </AssistantContext.Provider>,
    )

    const oneToOneInput = screen.getByRole<HTMLTextAreaElement>('textbox')
    expect(oneToOneInput.placeholder).toBe('Message Chief of Staff')
    typeInto(oneToOneInput, '@')
    const directList = screen.getByRole('listbox', { name: 'Mention a team member' })
    const directOptions = within(directList).getAllByRole('option')
    expect(directOptions).toHaveLength(2)
    expect(directOptions.map((option) => option.textContent)).toEqual(['Research', 'Writer'])

    store.dispatch({
      type: 'select-group',
      groupId: group.id,
      coordinatorId: group.coordinatorId,
      sessionKey: group.sessionKey,
    })
    await vi.waitFor(() => expect(store.getState().view?.kind).toBe('group'))

    const groupInput = screen.getByRole<HTMLTextAreaElement>('textbox')
    expect(groupInput.placeholder).toBe('Message team')
    typeInto(groupInput, '@')
    const listbox = screen.getByRole('listbox', { name: 'Mention a team member' })
    expect(within(listbox).getAllByRole('option')).toHaveLength(3)
  })

  it('opens a mentioned bot or team from a sent message and leaves a removed bot plain', async () => {
    const group = seedGroup({
      name: 'Launch',
      coordinatorId: 'chief',
      memberIds: ['chief', 'research', 'writer', 'gone'],
    })
    if (!group) throw new Error('expected created group')
    const api = stubApi(makeIndex())
    api.openSession = vi.fn(async (key: string | null) =>
      key === group.sessionKey
        ? [makeMessage('g1', 'user', '@Research 얘 잘 작동하고 있는지 봐줘, @gone 도 @Launch 에서')]
        : key === 'agent:chief:main'
          ? [makeMessage('d1', 'assistant', 'Posted in @Launch for you.')]
          : [],
    )
    const store = createAssistantStore(api)
    store.start()
    await vi.waitFor(() => expect(store.getState().view?.session?.key).toBe('agent:chief:main'))
    store.dispatch({
      type: 'select-group',
      groupId: group.id,
      coordinatorId: group.coordinatorId,
      sessionKey: group.sessionKey,
    })

    const { container } = render(
      <AssistantContext.Provider
        value={{
          store,
          platform: 'linux',
          versions: null,
          hasApprovals: false,
          connection: null,
          memory: null,
          workers: null,
          workspaceLayout: null,
        }}
      >
        <UiProvider container={null}>
          <Conversation onOpenConnection={vi.fn()} />
        </UiProvider>
      </AssistantContext.Provider>,
    )

    const research = await screen.findByRole('button', { name: '@Research' })
    const sent = container.querySelector('[data-message-id="g1"] .bubble')
    expect(sent?.textContent).toBe('@Research 얘 잘 작동하고 있는지 봐줘, @gone 도 @Launch 에서')
    expect(
      Array.from(sent?.querySelectorAll('.mention-chip') ?? []).map((chip) => chip.textContent),
    ).toEqual(['@Research', '@Launch'])
    expect(screen.queryByRole('button', { name: '@gone' })).toBeNull()

    fireEvent.click(research)
    await vi.waitFor(() =>
      expect(store.getState().view).toMatchObject({ kind: 'agent', agentId: 'research' }),
    )

    store.dispatch({ type: 'select-agent', agentId: 'chief' })
    fireEvent.click(await screen.findByRole('button', { name: '@Launch' }))
    await vi.waitFor(() =>
      expect(store.getState().view).toMatchObject({ kind: 'group', groupId: group.id }),
    )
  })

  it('keeps a #team mention from a 1:1 chat in the current conversation', async () => {
    const group = seedGroup({
      name: 'Launch',
      coordinatorId: 'chief',
      memberIds: ['chief', 'research', 'writer'],
    })
    if (!group) throw new Error('expected created group')
    const api = stubApi(makeIndex())
    const store = createAssistantStore(api)
    store.start()
    await vi.waitFor(() => expect(store.getState().view?.session?.key).toBe('agent:chief:main'))
    renderConversation(store)

    const input = screen.getByRole<HTMLTextAreaElement>('textbox')
    typeInto(input, '#')
    const listbox = screen.getByRole('listbox', { name: 'Mention a team' })
    const options = within(listbox).getAllByRole('option')
    expect(
      options.map((option) => option.querySelector('.mention-option-name')?.textContent),
    ).toEqual(['Launch'])
    const tile = options[0]?.querySelector('.team-avatar-tile')
    expect(tile?.getAttribute('data-count')).toBe('3')
    expect(tile?.querySelectorAll('.avatar')).toHaveLength(3)
    expect(options[0]?.querySelector('.mention-option-mark')).toBeNull()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(input.value).toBe('#Launch ')
    typeInto(input, '#Launch plan the launch')
    fireEvent.keyDown(input, { key: 'Enter' })

    await vi.waitFor(() => expect(api.send).toHaveBeenCalledTimes(1))
    expect(api.send).toHaveBeenCalledWith(
      expect.objectContaining({ sessionKey: 'agent:chief:main', text: '#Launch plan the launch' }),
    )
    expect(store.getState().view).toMatchObject({
      kind: 'agent',
      agentId: 'chief',
      session: { kind: 'existing', key: 'agent:chief:main' },
    })
  })

  it('keeps a #team mention from a team chat in the current conversation', async () => {
    const launch = seedGroup({
      name: 'Launch',
      coordinatorId: 'chief',
      memberIds: ['chief', 'research', 'writer'],
    })
    const desk = seedGroup({
      name: 'Desk',
      coordinatorId: 'chief',
      memberIds: ['chief', 'research', 'writer'],
    })
    if (!launch || !desk) throw new Error('expected created groups')
    const index = makeIndex()
    index.sessions = [
      ...index.sessions,
      {
        key: desk.sessionKey,
        agentId: 'chief',
        title: 'Desk',
        preview: '',
        updatedAt: 3,
        unread: false,
        unreadCount: 0,
        readThrough: null,
        running: false,
        briefing: false,
      },
    ]
    const api = stubApi(index)
    const store = createAssistantStore(api)
    store.start()
    await vi.waitFor(() => expect(store.getState().view?.session?.key).toBe('agent:chief:main'))
    store.dispatch({
      type: 'select-group',
      groupId: launch.id,
      coordinatorId: launch.coordinatorId,
      sessionKey: launch.sessionKey,
    })
    await vi.waitFor(() => expect(store.getState().view?.kind).toBe('group'))
    renderConversation(store)

    const input = screen.getByRole<HTMLTextAreaElement>('textbox')
    typeInto(input, '#Desk')
    expect(screen.getByRole('listbox', { name: 'Mention a team' })).toBeTruthy()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(input.value).toBe('#Desk ')
    typeInto(input, '#Desk check this')
    fireEvent.keyDown(input, { key: 'Enter' })

    await vi.waitFor(() => expect(api.send).toHaveBeenCalledTimes(1))
    expect(api.send).toHaveBeenCalledWith(
      expect.objectContaining({ sessionKey: launch.sessionKey, text: '#Desk check this' }),
    )
    expect(store.getState().view).toMatchObject({
      kind: 'group',
      groupId: launch.id,
      session: { kind: 'existing', key: launch.sessionKey },
    })
  })

  it('keeps a #team token in an edited message in the current chat', async () => {
    const group = seedGroup({
      name: 'Launch',
      coordinatorId: 'chief',
      memberIds: ['chief', 'research', 'writer'],
    })
    if (!group) throw new Error('expected created group')
    const api = stubApi(makeIndex())
    api.openSession = vi.fn(async (key: string | null) =>
      key === 'agent:chief:main' ? [makeMessage('u1', 'user', 'hello')] : [],
    )
    const store = createAssistantStore(api)
    store.start()
    await vi.waitFor(() => expect(store.getState().view?.session?.key).toBe('agent:chief:main'))
    renderConversation(store)
    await screen.findByText('hello')

    const input = screen.getByRole<HTMLTextAreaElement>('textbox')
    fireEvent.keyDown(input, { key: 'ArrowUp' })
    await vi.waitFor(() => expect(input.value).toBe('hello'))
    typeInto(input, '#Launch hello edited')
    fireEvent.keyDown(input, { key: 'Enter' })

    await vi.waitFor(() => expect(api.send).toHaveBeenCalledTimes(1))
    expect(api.send).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionKey: 'agent:chief:main',
        text: '#Launch hello edited',
        replaceId: 'u1',
      }),
    )
    expect(store.getState().view?.kind).toBe('agent')
  })

  it('keeps the reply link and comments when a #team mention is sent', async () => {
    const group = seedGroup({
      name: 'Launch',
      coordinatorId: 'chief',
      memberIds: ['chief', 'research', 'writer'],
    })
    if (!group) throw new Error('expected created group')
    composerComments.set('chat:agent:chief:main', [
      { source: 'm1', quote: 'hello', comment: 'note', occurrence: 0, sender: null },
    ])
    const api = stubApi(makeIndex())
    const store = createAssistantStore(api)
    store.start()
    await vi.waitFor(() => expect(store.getState().view?.session?.key).toBe('agent:chief:main'))
    store.dispatch({
      type: 'compose',
      intent: {
        kind: 'reply',
        sessionKey: 'agent:chief:main',
        reply: { id: 'a1', sender: 'Chief', text: 'hi' },
      },
    })
    renderConversation(store)

    const input = screen.getByRole<HTMLTextAreaElement>('textbox')
    typeInto(input, '#Launch reply text')
    fireEvent.keyDown(input, { key: 'Enter' })

    await vi.waitFor(() => expect(api.send).toHaveBeenCalledTimes(1))
    expect(api.send).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionKey: 'agent:chief:main',
        text: '#Launch reply text',
        replyToId: 'a1',
        comments: [{ source: 'm1', quote: 'hello', comment: 'note', occurrence: 0 }],
      }),
    )
    expect(store.getState().view).toMatchObject({ kind: 'agent', agentId: 'chief' })
  })

  it('uses the Korean team placeholder in a group chat', async () => {
    setCurrentLanguage('ko', ['ko-KR'])
    const group = seedGroup({
      name: 'Launch',
      coordinatorId: 'chief',
      memberIds: ['chief', 'research', 'writer'],
    })
    if (!group) throw new Error('expected created group')
    const api = stubApi(makeIndex())
    const store = createAssistantStore(api)
    store.start()
    await vi.waitFor(() => expect(store.getState().view?.session?.key).toBe('agent:chief:main'))
    store.dispatch({
      type: 'select-group',
      groupId: group.id,
      coordinatorId: group.coordinatorId,
      sessionKey: group.sessionKey,
    })
    renderConversation(store)
    await vi.waitFor(() => expect(store.getState().view?.kind).toBe('group'))
    expect(screen.getByRole<HTMLTextAreaElement>('textbox').placeholder).toBe('팀에 메시지 보내기')
  })
})
