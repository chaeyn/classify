// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { TeamAvatarTile } from './AvatarStack'

const people = [
  { id: 'chief', name: 'Chief' },
  { id: 'research', name: 'Research' },
  { id: 'writing', name: 'Writing' },
  { id: 'study', name: 'Study' },
  { id: 'design', name: 'Design' },
  { id: 'office', name: 'Office' },
]

const cells = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>('.team-avatar-cell')].map((cell) => cell.dataset.cell)

const avatars = (container: HTMLElement) => [...container.querySelectorAll('.avatar')]

afterEach(cleanup)

describe('TeamAvatarTile', () => {
  it.each([
    [1, ['single'], 1, null],
    [2, ['middle-left', 'middle-right'], 2, null],
    [3, ['top-center', 'bottom-left', 'bottom-right'], 3, null],
    [4, ['top-left', 'top-right', 'bottom-left', 'bottom-right'], 4, null],
    [5, ['top-left', 'top-right', 'bottom-left', 'more'], 3, '+2'],
    [6, ['top-left', 'top-right', 'bottom-left', 'more'], 3, '+3'],
  ])('composes %i members into %j', (count, expectedCells, expectedAvatars, overflow) => {
    const { container } = render(<TeamAvatarTile members={people.slice(0, count)} />)
    const tile = container.querySelector<HTMLElement>('.team-avatar-tile')
    expect(tile?.dataset.count).toBe(String(count))
    expect(tile?.getAttribute('aria-hidden')).toBe('true')
    expect(cells(container)).toEqual(expectedCells)
    expect(avatars(container)).toHaveLength(expectedAvatars)
    expect(container.querySelector('.team-avatar-more')?.textContent ?? null).toBe(overflow)
  })

  it('puts a two-member team on one row', () => {
    const { container } = render(<TeamAvatarTile members={people.slice(0, 2)} />)
    const tileCells = [...container.querySelectorAll<HTMLElement>('.team-avatar-cell')]
    expect(tileCells).toHaveLength(2)
    expect(tileCells.map((cell) => cell.dataset.cell)).toEqual(['middle-left', 'middle-right'])
    expect(avatars(container)).toHaveLength(2)
  })

  it('uses a single larger avatar for a one-member team', () => {
    const { container } = render(<TeamAvatarTile members={people.slice(0, 1)} />)
    expect(avatars(container)[0]?.getAttribute('data-size')).toBe('md')
  })

  it('sizes every clustered avatar for overlap and keeps the leader first', () => {
    const { container } = render(<TeamAvatarTile members={people.slice(0, 3)} />)
    expect(avatars(container).map((avatar) => avatar.getAttribute('data-size'))).toEqual([
      'sm',
      'sm',
      'sm',
    ])
    expect(cells(container)[0]).toBe('top-center')
  })

  it('puts the overflow count beside three overlapping avatars', () => {
    const { container } = render(<TeamAvatarTile members={people} />)
    expect(cells(container)).toEqual(['top-left', 'top-right', 'bottom-left', 'more'])
    expect(avatars(container)).toHaveLength(3)
    expect(container.querySelector('.team-avatar-more')?.textContent).toBe('+3')
  })

  it('keeps the idle tile free of a mark and status', () => {
    const { container } = render(<TeamAvatarTile members={people} />)
    const tile = container.querySelector<HTMLElement>('.team-avatar-tile')
    expect(tile?.dataset.status).toBeUndefined()
    expect(container.querySelector('.team-status-mark')).toBeNull()
    expect(container.querySelector('.team-avatar-mark')).toBeNull()
  })

  it.each([
    [1, ['top-left', 'bottom-left'], 1],
    [2, ['top-left', 'top-right', 'bottom-left'], 2],
    [3, ['top-left', 'top-right', 'bottom-right', 'bottom-left'], 3],
    [4, ['top-left', 'top-right', 'bottom-right', 'bottom-left'], 3],
    [6, ['top-left', 'top-right', 'bottom-right', 'bottom-left'], 3],
  ])('puts the mark in the bottom-left cell for %i active members', (count, expected, faces) => {
    const { container } = render(
      <TeamAvatarTile members={people.slice(0, count)} status="working" statusLabel="Working" />,
    )
    const tile = container.querySelector<HTMLElement>('.team-avatar-tile')
    expect(tile?.dataset.status).toBe('working')
    expect(cells(container)).toEqual(expected)
    expect(avatars(container)).toHaveLength(faces)
    expect(avatars(container).every((avatar) => avatar.getAttribute('data-size') === 'sm')).toBe(
      true,
    )
    expect(container.querySelector('.team-avatar-more')).toBeNull()
    const markCell = container.querySelector<HTMLElement>('.team-avatar-mark')
    expect(markCell?.dataset.cell).toBe('bottom-left')
    const mark = markCell?.querySelector('.team-status-mark')
    expect(mark?.getAttribute('data-status')).toBe('working')
    expect(mark?.getAttribute('aria-label')).toBe('Working')
  })
})
