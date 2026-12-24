// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { Message } from '../../shared/assistant'
import { BriefingCard } from './BriefingCard'
import type { BriefingRun } from './briefingFeed'
import { formatTime } from './timeline'
import { UiProvider } from './ui'
import { setCurrentLanguage } from '../../shared/i18n'

afterEach(() => cleanup())

const output: Message = {
  id: 'a1',
  role: 'assistant',
  text: 'Two meetings today.',
  timestamp: new Date(2026, 10, 17, 8, 16).getTime(),
  attachments: [],
  error: false,
  tool: null,
}

const run: BriefingRun = {
  id: 'a1',
  at: output.timestamp,
  routineName: 'Morning briefing',
  output,
}

describe('BriefingCard', () => {
  it('shows time, routine name, and body, collapses, and has no Ask about this', async () => {
    render(
      <UiProvider container={document.body}>
        <BriefingCard run={run} />
      </UiProvider>,
    )

    expect(screen.getByText('Morning briefing')).toBeTruthy()
    expect(screen.getByText(formatTime(run.at))).toBeTruthy()
    expect(await screen.findByText('Two meetings today.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Ask about this' })).toBeNull()

    const toggle = screen.getByRole('button', { name: 'Collapse Morning briefing' })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(toggle)
    expect(screen.queryByText('Two meetings today.')).toBeNull()
    expect(
      screen.getByRole('button', { name: 'Expand Morning briefing' }).getAttribute('aria-expanded'),
    ).toBe('false')
  })
})

const step = (id: string, title: string, status: 'done' | 'error' = 'done') => ({
  id,
  tool: 'mail.search',
  title,
  status,
  startedAt: output.timestamp - 60_000,
  endedAt: output.timestamp - 30_000,
  input: null,
  output: title,
})

describe('BriefingCard for a Classify Server routine run', () => {
  it('shows the steps the run took above its output', async () => {
    render(
      <UiProvider container={document.body}>
        <BriefingCard
          run={{ ...run, steps: [step('s1', 'Read 4 new mails'), step('s2', 'Read today')] }}
        />
      </UiProvider>,
    )

    expect(await screen.findByText('Two meetings today.')).toBeTruthy()
    const trace = screen.getByRole('button', { name: /Worked for/ })
    fireEvent.click(trace)
    expect(screen.getByText('Read 4 new mails')).toBeTruthy()
    expect(screen.getByText('Read today')).toBeTruthy()
    expect(screen.queryByText('Failed')).toBeNull()
  })

  it('shows the error card with its reason and failed step', () => {
    render(
      <UiProvider container={document.body}>
        <BriefingCard
          run={{
            ...run,
            output: { ...output, text: 'Every model in the chain failed.' },
            steps: [step('s1', 'Mail search', 'error')],
            error: true,
          }}
        />
      </UiProvider>,
    )

    const card = screen.getByRole('article')
    expect(card.getAttribute('data-state')).toBe('error')
    expect(card.getAttribute('aria-label')).toContain('Morning briefing failed')
    expect(screen.getByText('Failed')).toBeTruthy()
    expect(screen.getByText('Every model in the chain failed.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Failed after 30s' }))
    expect(screen.getByText('Mail search')).toBeTruthy()
  })
})

describe('BriefingCard in Korean', () => {
  afterEach(() => setCurrentLanguage('en'))

  it('renders Korean labels and a Korean failed badge', () => {
    setCurrentLanguage('ko', ['ko-KR'])
    render(
      <UiProvider container={document.body}>
        <BriefingCard run={{ ...run, error: true }} />
      </UiProvider>,
    )
    expect(screen.getByRole('button', { name: 'Morning briefing 접기' })).toBeTruthy()
    expect(screen.getByText('실패')).toBeTruthy()
  })
})
