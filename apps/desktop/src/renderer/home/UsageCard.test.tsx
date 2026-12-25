// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TokenUsage } from '@chaeyn/classify-protocol'
import { setCurrentLanguage } from '../../shared/i18n'
import type { TokenUsageBucket, UsageApi } from '../../shared/usage'
import { periodSince } from '../usage/tokens'
import { UsageCard } from './UsageCard'

const NOW = new Date(2026, 11, 25, 15, 30).getTime()

const BASE_USAGE: TokenUsage = {
  since: periodSince(NOW, 1),
  until: new Date(NOW).toISOString(),
  rows: [
    {
      bot: 'pm',
      botName: 'Classify PM',
      model: 'model-a',
      kind: 'chat',
      calls: 2,
      input: 1000,
      output: 500,
      cacheRead: 600,
      cacheWrite: 100,
      cacheInput: 1000,
      costUsd: 1.5,
    },
    {
      bot: null,
      botName: null,
      model: 'model-a',
      kind: 'worker',
      calls: 1,
      input: 200,
      output: 100,
      cacheRead: null,
      cacheWrite: null,
      cacheInput: 0,
      costUsd: 2.5,
    },
  ],
}

const BUCKETS: TokenUsageBucket[] = Array.from({ length: 6 }, (_, index) => ({
  from: new Date(2026, 11, 25, index * 4).toISOString(),
  to: new Date(2026, 11, 25, (index + 1) * 4).toISOString(),
  input: index === 0 ? 1000 : 100,
  output: 50,
  cacheInput: 0,
  cacheRead: 0,
  cacheWrite: 0,
  costUsd: index === 0 ? 3 : 0.2,
}))

function usage(buckets: boolean): TokenUsage & { buckets?: TokenUsageBucket[] } {
  return buckets ? { ...BASE_USAGE, buckets: BUCKETS } : BASE_USAGE
}

function sourceOf(load: TokenUsage = usage(true)) {
  const tokens = vi.fn<UsageApi['tokens']>(async () => ({ ok: true as const, usage: load }))
  return {
    source: {
      list: vi.fn(),
      onList: vi.fn(() => () => undefined),
      tokens,
    } satisfies UsageApi,
    tokens,
  }
}

async function renderCard(options: { buckets?: boolean } = {}) {
  const { source, tokens } = sourceOf(usage(options.buckets ?? true))
  const onOpenDetails = vi.fn()
  const result = render(<UsageCard source={source} now={() => NOW} onOpenDetails={onOpenDetails} />)
  await waitFor(() => expect(tokens).toHaveBeenCalled())
  await act(() => Promise.resolve())
  return { ...result, source, tokens, onOpenDetails }
}

beforeEach(() => setCurrentLanguage('en', ['en-US']))
afterEach(() => {
  cleanup()
  setCurrentLanguage('en', ['en-US'])
})

describe('UsageCard', () => {
  it('shows cost, tokens, breakdown, split, and top sources', async () => {
    const { container } = await renderCard()
    expect(container.querySelector('.home-usage-cost')?.textContent).toBe('$4.00')
    expect(screen.getByText('1.8K tokens')).toBeTruthy()
    expect(screen.getByText('input 1.2K (cache 700), output 600')).toBeTruthy()
    expect(screen.getByText('Bots')).toBeTruthy()
    expect(screen.getAllByText('Worker').length).toBeGreaterThan(0)
    expect(container.querySelectorAll('.home-usage-bar')).toHaveLength(6)
    expect(screen.getByText('Classify PM')).toBeTruthy()

    const firstBar = container.querySelectorAll<HTMLElement>('.home-usage-bar')[0]
    fireEvent.mouseEnter(firstBar as HTMLElement)
    expect(screen.getByRole('tooltip').textContent).toContain('1.1K tokens, $3.00')
    fireEvent.mouseLeave(firstBar as HTMLElement)
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('switches metric and period and reads tokens again', async () => {
    const { container, tokens } = await renderCard()
    fireEvent.click(screen.getByRole('radio', { name: 'input' }))
    await waitFor(() => expect(screen.getByText('1.2K tokens')).toBeTruthy())
    fireEvent.click(screen.getByRole('radio', { name: 'output' }))
    await waitFor(() => expect(screen.getByText('600 tokens')).toBeTruthy())
    expect(container.querySelector('.home-usage-cost')?.textContent).toBe('$4.00')

    fireEvent.click(screen.getByRole('radio', { name: '7d' }))
    await waitFor(() => expect(tokens).toHaveBeenCalledTimes(2))
    expect(tokens.mock.calls[1]?.[0]).toBe(periodSince(NOW, 7))
  })

  it('omits the chart when the server sends no buckets', async () => {
    const { container } = await renderCard({ buckets: false })
    expect(container.querySelectorAll('.home-usage-bar')).toHaveLength(0)
    expect(container.querySelector('.home-usage-chart')).toBeNull()
    expect(container.querySelector('.home-usage-cost')?.textContent).toBe('$4.00')
  })

  it('opens the full usage view', async () => {
    const { onOpenDetails } = await renderCard()
    fireEvent.click(screen.getByRole('button', { name: 'Details' }))
    expect(onOpenDetails).toHaveBeenCalledTimes(1)
  })

  it('renders nothing when the server has no usage source', () => {
    const { container } = render(
      <UsageCard source={null} now={() => NOW} onOpenDetails={() => {}} />,
    )
    expect(container.firstChild).toBeNull()
  })
})
