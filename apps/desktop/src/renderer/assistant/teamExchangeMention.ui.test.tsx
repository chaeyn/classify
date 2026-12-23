// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Agent, Message } from '../../shared/assistant'
import { avatarColor } from '../../shared/bot-appearance'
import type { TeamMemberName } from '../../shared/teamRouting'
import { botAppearanceStore } from './botAppearance'
import { AssistantContext, type AssistantEnvironment } from './context'
import type { AssistantStore } from './store'
import { Thread, type ThreadItem } from './Thread'
import { UiProvider } from './ui'

const MEMBERS: TeamMemberName[] = [
  { id: 'chief', name: 'Chief of Staff', displayName: 'Chief of Staff' },
  { id: 'research', name: 'Research', displayName: 'Scout' },
  { id: 'writer', name: 'Writer', displayName: 'Copy Desk' },
]

const AGENTS: Agent[] = MEMBERS.map((member, index) => ({
  id: member.id,
  name: member.name,
  emoji: null,
  title: null,
  isDefault: index === 0,
  status: 'idle',
  unread: 0,
  activity: null,
}))

const PAIR = ['research', 'writer'] as const

function stubThreadEnvironment(): AssistantEnvironment {
  const state = {
    index: {
      agents: AGENTS,
      sessions: [],
      server: { kind: 'connected' },
      routines: [],
    },
  }
  const store = {
    getState: () => state,
    subscribe: () => () => undefined,
  } as unknown as AssistantStore
  return { store } as AssistantEnvironment
}

function makeMessage(id: string, text: string, extra: Partial<Message> = {}): Message {
  return {
    id,
    role: 'assistant',
    text,
    timestamp: Date.UTC(2026, 11, 20, 9, 0, 0),
    attachments: [],
    error: false,
    tool: null,
    ...extra,
  }
}

function exchangeBubble(
  id: string,
  speakerAgentId: string,
  text: string,
  extra: Partial<Message> = {},
): ThreadItem {
  return {
    kind: 'bubble',
    key: id,
    message: makeMessage(id, text, {
      exchange: { id: 'ex-1', bots: [...PAIR] },
      ...extra,
    }),
    delivery: { state: 'delivered' },
    speakerAgentId,
  }
}

function renderThread(items: ThreadItem[], props: Partial<Parameters<typeof Thread>[0]> = {}) {
  const onOpenMention = vi.fn()
  const view = render(
    <AssistantContext.Provider value={stubThreadEnvironment()}>
      <UiProvider container={null}>
        <Thread
          items={items}
          label="Conversation"
          teamThread
          mentionMembers={MEMBERS}
          onOpenMention={onOpenMention}
          {...props}
        />
      </UiProvider>
    </AssistantContext.Provider>,
  )
  return { container: view.container, onOpenMention }
}

function article(container: HTMLElement, id: string): HTMLElement {
  const found = container.querySelector<HTMLElement>(`[data-message-id="${id}"]`)
  if (!found) throw new Error(`expected message ${id}`)
  return found
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(async () => {
  cleanup()
  window.localStorage.clear()
  vi.restoreAllMocks()
  await botAppearanceStore.set('research', null)
  await botAppearanceStore.set('writer', null)
})

describe('team exchange recipient mention', () => {
  it('renders the recipient mention in both directions and opens that bot on click', async () => {
    await botAppearanceStore.set('research', { colorSlot: 1 })
    await botAppearanceStore.set('writer', { colorSlot: 5 })
    const { container, onOpenMention } = renderThread([
      exchangeBubble('m1', 'research', 'Please review the draft.'),
      exchangeBubble('m2', 'writer', 'Checked the draft already.'),
    ])

    await waitFor(() => expect(container.querySelectorAll('.bubble .markdown')).toHaveLength(2))

    const first = article(container, 'm1')
    const second = article(container, 'm2')
    const firstBubble = first.querySelector('.bubble')
    const secondBubble = second.querySelector('.bubble')
    if (!firstBubble || !secondBubble) throw new Error('expected bubbles')
    expect(firstBubble.firstElementChild?.className).toBe('message-addressee')
    expect(secondBubble.firstElementChild?.className).toBe('message-addressee')

    const firstChip = first.querySelector<HTMLElement>('.message-addressee .mention-chip')
    const secondChip = second.querySelector<HTMLElement>('.message-addressee .mention-chip')
    if (!firstChip || !secondChip) throw new Error('expected recipient mentions')
    expect(firstChip.tagName).toBe('BUTTON')
    expect(firstChip.className).toBe('mention-chip')
    expect(firstChip.textContent).toBe('@Copy Desk')
    expect(firstChip.getAttribute('data-agent-id')).toBe('writer')
    expect(firstChip.style.getPropertyValue('--mention-color')).toBe(avatarColor(5).body)
    expect(secondChip.textContent).toBe('@Scout')
    expect(secondChip.getAttribute('data-agent-id')).toBe('research')
    expect(secondChip.style.getPropertyValue('--mention-color')).toBe(avatarColor(1).body)

    fireEvent.click(firstChip)
    expect(onOpenMention).toHaveBeenLastCalledWith({ kind: 'agent', id: 'writer' })
    fireEvent.click(secondChip)
    expect(onOpenMention).toHaveBeenLastCalledWith({ kind: 'agent', id: 'research' })
    expect(onOpenMention).toHaveBeenCalledTimes(2)

    expect(first.querySelector('.markdown')?.textContent).toBe('Please review the draft.')
    expect(second.querySelector('.markdown')?.textContent).toBe('Checked the draft already.')
  })

  it('does not duplicate an existing recipient mention or a leading recipient name', async () => {
    const { container } = renderThread([
      exchangeBubble('m1', 'research', 'Please ask @Copy Desk to review.'),
      exchangeBubble('m2', 'research', 'Copy Desk, please review the draft.'),
    ])

    await waitFor(() =>
      expect(container.querySelector('[data-message-id="m1"] .markdown')).toBeTruthy(),
    )
    const first = article(container, 'm1')
    expect(first.querySelector('.message-addressee')).toBeNull()
    const chips = Array.from(first.querySelectorAll('.mention-chip'))
    expect(chips.map((chip) => chip.textContent)).toEqual(['@Copy Desk'])
    expect(first.querySelector('.markdown')?.textContent).toBe('Please ask @Copy Desk to review.')

    const second = article(container, 'm2')
    expect(second.querySelector('.message-addressee')).toBeNull()
    expect(second.querySelectorAll('.mention-chip')).toHaveLength(0)
    expect(second.querySelector('.bubble')?.textContent).toBe('Copy Desk, please review the draft.')
  })

  it('adds no synthetic mention to person posts, bot answers, handoffs, or non-team threads', async () => {
    const { container } = renderThread([
      {
        kind: 'bubble',
        key: 'person',
        message: makeMessage('person', 'Please check this.', { role: 'user' }),
        delivery: { state: 'delivered' },
      },
      exchangeBubble('answer', 'research', 'The draft is ready.', { exchange: undefined }),
      exchangeBubble('handoff', 'research', 'For the user', {
        role: 'user',
        senderId: 'research',
        senderIsOwner: false,
        senderKind: 'bot',
        handoffInbound: true,
      }),
    ])

    await waitFor(() =>
      expect(container.querySelector('[data-message-id="answer"] .markdown')).toBeTruthy(),
    )
    expect(container.querySelector('.message-addressee')).toBeNull()
    expect(container.querySelectorAll('.mention-chip')).toHaveLength(0)
    expect(article(container, 'person').textContent).toContain('Please check this.')
    expect(article(container, 'answer').textContent).toContain('The draft is ready.')
    expect(article(container, 'handoff').textContent).toContain('For the user')

    cleanup()
    const single = renderThread([exchangeBubble('direct', 'research', 'Please review.')], {
      teamThread: false,
    })
    await waitFor(() =>
      expect(single.container.querySelector('[data-message-id="direct"] .markdown')).toBeTruthy(),
    )
    expect(single.container.querySelector('.message-addressee')).toBeNull()
    expect(single.container.querySelectorAll('.mention-chip')).toHaveLength(0)
    expect(screen.getByText('Please review.')).toBeTruthy()
  })
})
