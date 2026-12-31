// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MentionPicker } from './MentionPicker'

const UUID = 'f4b979ba-4c21-4b6e-8a10-111111111111'
const panelCss = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'panel.css'), 'utf8')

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

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  cleanup()
})

describe('MentionPicker', () => {
  it('shows only the name for every bot, with no slug or UUID handle', () => {
    render(
      <MentionPicker
        id="mentions"
        target="agent"
        activeIndex={0}
        options={[
          { id: UUID, name: 'Field Notes', displayName: 'Field Notes' },
          { id: 'brief', name: 'Morning brief', displayName: 'Morning brief' },
          { id: 'dgsw', name: 'Dgsw', displayName: 'Dgsw' },
        ]}
        onHover={() => undefined}
        onSelect={() => undefined}
      />,
    )
    const options = screen.getAllByRole('option')
    expect(options.map((option) => option.textContent)).toEqual([
      'Field Notes',
      'Morning brief',
      'Dgsw',
    ])
    expect(document.body.textContent).not.toContain(UUID)
    expect(document.body.textContent).not.toContain('@brief')
    expect(document.body.textContent).not.toContain('@dgsw')
    expect(document.querySelector('.mention-option-id')).toBeNull()
  })

  it('selects the bot unchanged when a row is clicked', () => {
    const onSelect = vi.fn()
    const member = { id: 'brief', name: 'Morning brief', displayName: 'Morning brief' }
    render(
      <MentionPicker
        id="mentions"
        target="agent"
        activeIndex={0}
        options={[member]}
        onHover={() => undefined}
        onSelect={onSelect}
      />,
    )
    screen.getByRole('option').click()
    expect(onSelect).toHaveBeenCalledWith(member)
  })

  it('shows a # mark and only names for teams without members, with no id or handle', () => {
    render(
      <MentionPicker
        id="teams"
        target="team"
        activeIndex={0}
        options={[
          { id: 'launch', name: 'Launch Crew', displayName: 'Launch Crew' },
          { id: UUID, name: 'Research desk', displayName: 'Research desk', members: [] },
        ]}
        onHover={() => undefined}
        onSelect={() => undefined}
      />,
    )
    const listbox = screen.getByRole('listbox', { name: 'Mention a team' })
    expect(listbox.id).toBe('teams')
    const options = screen.getAllByRole('option')
    expect(
      options.map((option) => option.querySelector('.mention-option-name')?.textContent),
    ).toEqual(['Launch Crew', 'Research desk'])
    expect(
      options.map((option) => option.querySelector('.mention-option-mark')?.textContent),
    ).toEqual(['#', '#'])
    expect(document.body.textContent).not.toContain(UUID)
    expect(document.body.textContent).not.toContain('@')
    expect(document.querySelector('.mention-option-id')).toBeNull()
  })

  it('renders the sidebar-style team avatar tile when team members are provided', () => {
    const members = [
      { id: 'chief', name: 'Chief' },
      { id: 'research', name: 'Research' },
      { id: 'writer', name: 'Writer' },
    ]
    render(
      <MentionPicker
        id="teams"
        target="team"
        activeIndex={0}
        options={[
          { id: 'launch', name: 'Launch Crew', displayName: 'Launch Crew', members },
          { id: 'empty', name: 'Empty Team', displayName: 'Empty Team', members: [] },
        ]}
        onHover={() => undefined}
        onSelect={() => undefined}
      />,
    )
    const options = screen.getAllByRole('option')
    const tile = options[0]?.querySelector('.team-avatar-tile')
    expect(tile?.getAttribute('data-count')).toBe('3')
    expect(tile?.querySelectorAll('.avatar')).toHaveLength(3)
    expect(options[0]?.querySelector('.mention-option-mark')).toBeNull()
    expect(options[1]?.querySelector('.team-avatar-tile')).toBeNull()
    expect(options[1]?.querySelector('.mention-option-mark')?.textContent).toBe('#')
  })

  it('keeps team rows on one line and styles the # mark with tokens', () => {
    render(
      <MentionPicker
        id="teams"
        target="team"
        activeIndex={0}
        options={[{ id: 'launch', name: 'Launch Crew', displayName: 'Launch Crew' }]}
        onHover={() => undefined}
        onSelect={() => undefined}
      />,
    )
    const mark = cssBlock(panelCss, '.mention-option-mark')
    expect(mark).toContain('--size-avatar-sm')
    expect(mark).toContain('--accent-text')
    expect(mark).toContain('--radius-full')
  })

  it('sizes compact team avatar tiles for the picker row with matching ring colours', () => {
    const option = cssBlock(panelCss, '.mention-option')
    expect(option).toContain('--team-avatar-ring: var(--bg-elevated)')
    const selected = cssBlock(
      panelCss,
      ".mention-option[aria-selected='true'], .mention-option[data-highlighted]",
    )
    expect(selected).toContain('--team-avatar-ring: var(--bg-hover)')
    const tile = cssBlock(panelCss, '.mention-option .team-avatar-tile')
    expect(tile).toContain('--size-avatar-tile: var(--size-avatar-sm)')
    expect(tile).toContain('--team-avatar-size: var(--size-avatar-xs)')
    const single = cssBlock(panelCss, ".mention-option .team-avatar-cell[data-cell='single']")
    expect(single).toContain('width: var(--size-avatar-sm)')
    expect(single).toContain('height: var(--size-avatar-sm)')
    expect(cssBlock(panelCss, '.team-avatar-tile')).toContain('flex-shrink: 0')
  })

  it('keeps each row on one line and ellipsizes the name', () => {
    const picker = cssBlock(panelCss, '.mention-picker')
    const option = cssBlock(panelCss, '.mention-option')
    const name = cssBlock(panelCss, '.mention-option-name')
    expect(picker).toContain('overflow-x: hidden')
    expect(option).toContain('flex-wrap: nowrap')
    expect(option).toContain('overflow: hidden')
    expect(name).toContain('text-overflow: ellipsis')
    expect(name).toContain('white-space: nowrap')
  })
})
