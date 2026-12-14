// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { ExchangeRow } from './ExchangeRow'
import type { RunStep } from '../../shared/assistant'
import type { ExchangeItem, ExchangeWork } from './exchangeFold'
import { formatTime } from './timeline'

afterEach(() => cleanup())

const item: ExchangeItem = {
  kind: 'exchange',
  key: 'exchange-ex-1',
  at: new Date(2026, 10, 17, 15, 2).getTime(),
  label: 'Research ↔ Writing',
  parties: [
    { id: 'research', name: 'Research' },
    { id: 'writing', name: 'Writing' },
  ],
  lines: [
    {
      id: 'e1',
      sender: 'Research',
      text: 'Can you check the draft length?',
      timestamp: new Date(2026, 10, 17, 15, 2).getTime(),
      work: [],
    },
    {
      id: 'a1',
      sender: 'Writing',
      text: 'The draft is four pages.',
      timestamp: new Date(2026, 10, 17, 15, 3).getTime(),
      work: [],
    },
  ],
}

const step: RunStep = {
  id: 'step-1',
  tool: 'read',
  title: 'Read draft.md',
  status: 'done',
  startedAt: new Date(2026, 10, 17, 15, 2, 10).getTime(),
  endedAt: new Date(2026, 10, 17, 15, 2, 12).getTime(),
  input: '{"path":"draft.md"}',
  output: 'four pages',
}

const work: ExchangeWork = {
  key: 'work-run-1',
  work: {
    state: 'done',
    startedAt: step.startedAt,
    endedAt: step.endedAt ?? null,
    steps: [step],
    subagents: [],
  },
}

const withWork: ExchangeItem = {
  ...item,
  lines: item.lines.map((line) => (line.id === 'a1' ? { ...line, work: [work] } : line)),
}

describe('ExchangeRow', () => {
  it('stays closed, then shows each message with its sender and time', () => {
    render(<ExchangeRow item={item} />)

    const toggle = screen.getByRole('button', { name: item.label })
    expect(toggle.textContent).not.toMatch(/Messages from|·/)
    expect(toggle.querySelectorAll('.avatar')).toHaveLength(2)
    expect(
      [...toggle.querySelectorAll('.exchange-row-name')].map((node) => node.textContent),
    ).toEqual(['Research', 'Writing'])
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelector('.exchange-row')?.getAttribute('data-state')).toBe('closed')
    expect(screen.queryByText('Can you check the draft length?')).toBeNull()

    fireEvent.click(toggle)

    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(document.querySelector('.exchange-row')?.getAttribute('data-state')).toBe('open')
    const lines = [...document.querySelectorAll('.exchange-row-line')].map(
      (line) => line.textContent,
    )
    expect(lines).toEqual([
      `Research${formatTime(item.lines[0]?.timestamp ?? 0)}Can you check the draft length?`,
      `Writing${formatTime(item.lines[1]?.timestamp ?? 0)}The draft is four pages.`,
    ])
  })

  it('keeps the work of each turn inside the row, right before its line', () => {
    render(<ExchangeRow item={withWork} />)
    expect(document.querySelector('.exchange-row')?.getAttribute('data-state')).toBe('closed')
    expect(document.querySelector('.work')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: item.label }))
    const order = [...document.querySelectorAll('.exchange-row-list > li')].map(
      (node) => node.className,
    )
    expect(order).toEqual(['exchange-row-line', 'exchange-row-work', 'exchange-row-line'])
    expect(document.querySelectorAll('.exchange-row-work .work')).toHaveLength(1)
  })
})
