// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { avatarColor, mentionColor } from '../../shared/bot-appearance'
import type { TeamMemberName } from '../../shared/teamRouting'
import { botAppearanceStore } from './botAppearance'
import { mentionHighlights } from './composerHighlight'
import { Composer } from './Composer'
import { UiProvider } from './ui'

const MEMBERS: TeamMemberName[] = [
  { id: 'scout', name: 'Scout', displayName: 'Scout' },
  { id: 'research', name: 'Research', displayName: 'Research' },
]

const TEAMS: TeamMemberName[] = [{ id: 'launch', name: 'Launch Crew', displayName: 'Launch Crew' }]

type FakeHighlight = { ranges: Range[] }

class FakeHighlightStore extends Map<string, FakeHighlight> {}

let registry: FakeHighlightStore

beforeEach(() => {
  registry = new FakeHighlightStore()
  const base = globalThis.CSS as
    { escape?: (value: string) => string; supports?: (...args: string[]) => boolean } | undefined
  vi.stubGlobal('CSS', {
    escape: base?.escape?.bind(base),
    supports: base?.supports?.bind(base),
    highlights: registry,
  })
  vi.stubGlobal(
    'Highlight',
    class {
      ranges: Range[]
      constructor(...ranges: Range[]) {
        this.ranges = ranges
      }
    },
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  for (const style of document.querySelectorAll('style[data-classify-composer-highlights]')) {
    style.remove()
  }
})

function renderComposer(
  suggestion = null as null | {
    id: string
    after: number
    text: string
    cuts: number[]
    kind: 'instruction'
  },
) {
  const view = render(
    <Composer
      placeholder="Message team"
      running={false}
      disabled={false}
      mentionMembers={MEMBERS}
      mentionTeams={TEAMS}
      suggestion={suggestion}
      onSend={vi.fn()}
      onAbort={vi.fn()}
    />,
    { wrapper: ({ children }) => <UiProvider container={null}>{children}</UiProvider> },
  )
  const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message team' })
  return { ...view, input }
}

function rules(): string {
  return (
    document.querySelector<HTMLStyleElement>('style[data-classify-composer-highlights]')
      ?.textContent ?? ''
  )
}

function highlightTexts(): string[] {
  return [...registry.values()].flatMap((highlight) =>
    highlight.ranges.map((range) => range.toString()),
  )
}

describe('composer mention highlights', () => {
  it('groups mention ranges and colors', async () => {
    await botAppearanceStore.set('scout', { colorSlot: 2 })
    const highlights = mentionHighlights(
      '@Scout then @Research and #Launch Crew',
      MEMBERS,
      TEAMS,
      botAppearanceStore.getMap(),
    )
    expect(highlights).toEqual([
      { start: 0, end: 6, color: avatarColor(2).body },
      { start: 12, end: 21, color: mentionColor('research', 'Research', undefined) },
      { start: 26, end: 38, color: 'var(--accent-text)' },
    ])
    expect(mentionHighlights('plain text', MEMBERS, TEAMS, {})).toEqual([])
  })

  it('colors a mention without splitting the composer text node', async () => {
    await botAppearanceStore.set('scout', { colorSlot: 2 })
    const { input } = renderComposer()
    fireEvent.change(input, { target: { value: '@Scout hi @Scout' } })

    const highlight = document.querySelector<HTMLElement>('.composer-highlight')
    expect(highlight?.querySelector('.mention-ink')).toBeNull()
    expect(highlight?.textContent).toBe('@Scout hi @Scout')
    expect(highlight?.childNodes).toHaveLength(1)
    expect(highlight?.firstChild?.nodeType).toBe(Node.TEXT_NODE)
    expect(highlightTexts()).toEqual(['@Scout', '@Scout'])
    const [name] = [...registry.keys()]
    expect(name).toBeTruthy()
    expect(rules()).toContain(
      `::highlight(${name}) { color: oklch(from ${avatarColor(2).body} var(--mention-lightness) c h); }`,
    )
  })

  it('clears the highlight ranges when the mention is removed or the suggestion takes over', () => {
    const suggestion = {
      id: 'sug-1',
      after: 1,
      text: '@Scout hello',
      cuts: [12],
      kind: 'instruction' as const,
    }
    const { input, rerender } = renderComposer(suggestion)
    fireEvent.change(input, { target: { value: '@Scout' } })

    expect(registry.size).toBe(0)
    expect(rules()).toBe('')

    rerender(
      <Composer
        placeholder="Message team"
        running={false}
        disabled={false}
        mentionMembers={MEMBERS}
        mentionTeams={TEAMS}
        onSend={vi.fn()}
        onAbort={vi.fn()}
      />,
    )
    expect(highlightTexts()).toEqual(['@Scout'])

    fireEvent.change(input, { target: { value: 'no mention' } })
    expect(registry.size).toBe(0)
    expect(rules()).toBe('')
  })

  it('removes its highlight ranges and rules on unmount', () => {
    const { input, unmount } = renderComposer()
    fireEvent.change(input, { target: { value: '@Scout' } })
    expect(registry.size).toBe(1)
    expect(rules()).not.toBe('')

    unmount()
    expect(registry.size).toBe(0)
    expect(rules()).toBe('')
  })
})
