// @vitest-environment jsdom
import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Markdown } from './Markdown'

function headers(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('th'), (cell) => cell.textContent ?? '')
}

function rows(container: HTMLElement): string[][] {
  return Array.from(container.querySelectorAll('tbody tr'), (row) =>
    Array.from(row.querySelectorAll('td'), (cell) => cell.textContent ?? ''),
  )
}

describe('pipe tables without a delimiter row in a chat reply', () => {
  it('renders outer-pipe rows as a real table', () => {
    const { container } = render(
      <Markdown
        text={'| 대상 | major | ok |\n| alpha | one | yes |\n| beta | two | no |'}
        breaks
      />,
    )
    expect(headers(container)).toEqual(['대상', 'major', 'ok'])
    expect(rows(container)).toEqual([
      ['alpha', 'one', 'yes'],
      ['beta', 'two', 'no'],
    ])
  })

  it('renders rows without outer pipes and with inline cell formatting', () => {
    const { container } = render(
      <Markdown text={'Model | F1 | Note\nY5 | 0.883 | **best**\nBase | 0.812 | `plain`'} breaks />,
    )
    expect(headers(container)).toEqual(['Model', 'F1', 'Note'])
    expect(rows(container)).toEqual([
      ['Y5', '0.883', 'best'],
      ['Base', '0.812', 'plain'],
    ])
    expect(Array.from(container.querySelectorAll('td strong'), (node) => node.textContent)).toEqual(
      ['best'],
    )
    expect(container.querySelector('td code')?.textContent).toBe('plain')
  })

  it('separates a table from adjacent prose lines', () => {
    const { container } = render(<Markdown text={'Results:\nModel | F1\nY5 | 0.9\nDone.'} breaks />)
    expect(headers(container)).toEqual(['Model', 'F1'])
    expect(rows(container)).toEqual([['Y5', '0.9']])
    const paragraphs = Array.from(container.querySelectorAll('p'), (node) => node.textContent)
    expect(paragraphs).toEqual(['Results:', 'Done.'])
  })

  it('keeps fenced code, escaped pipes, and prose with one pipe untouched', () => {
    const fenced = '```text\n| a | b |\n| 1 | 2 |\n```'
    const escaped = '| a \\| b | c |\n| 1 | 2 |'
    const prose = 'Use the pipe | to split fields.'
    const { container } = render(<Markdown text={`${prose}\n\n${fenced}\n\n${escaped}`} breaks />)
    expect(container.querySelector('table')).toBeNull()
    expect(container.querySelector('pre code')?.textContent).toBe('| a | b |\n| 1 | 2 |\n')
    expect(container.textContent).toContain('Use the pipe | to split fields.')
    expect(container.textContent).toContain('| a | b | c |')
    expect(container.textContent).toContain('| 1 | 2 |')
  })

  it('leaves a valid GFM table unchanged', () => {
    const { container } = render(
      <Markdown text={'| Shop | Price |\n| --- | --- |\n| North | 41,000 |'} breaks />,
    )
    expect(headers(container)).toEqual(['Shop', 'Price'])
    expect(rows(container)).toEqual([['North', '41,000']])
    expect(container.querySelectorAll('tr')).toHaveLength(2)
    expect(container.textContent).not.toContain('---')
  })
})
