// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TokenUsage } from '@chaeyn/classify-protocol'
import type { ClassifyServerApi } from '../../shared/connection'
import { UiProvider } from '../assistant/ui'
import type { TokenLoad, TokenSource } from './tokenFixture'
import { TokenUsageSection } from './TokenUsage'
import { periodSince } from './tokens'

const NOW = new Date(2026, 2, 10, 15, 30).getTime()
const now = () => NOW

const USAGE: TokenUsage = {
  since: periodSince(NOW, 1),
  until: new Date(NOW).toISOString(),
  rows: [
    {
      bot: 'bot-a',
      botName: 'Ada',
      model: 'model-a',
      kind: 'chat',
      calls: 3,
      input: 20_000,
      output: 900,
      cacheRead: 18_000,
      cacheWrite: 500,
      cacheInput: 20_000,
      costUsd: null,
    },
    {
      bot: 'bot-a',
      botName: 'Ada',
      model: 'model-b',
      kind: 'routine',
      calls: 1,
      input: 4_000,
      output: 100,
      cacheRead: null,
      cacheWrite: null,
      cacheInput: 0,
      costUsd: null,
    },
    {
      bot: 'bot-b',
      botName: 'Bea',
      model: 'model-a',
      kind: 'chat',
      calls: 2,
      input: 6_000,
      output: 300,
      cacheRead: 3_000,
      cacheWrite: 0,
      cacheInput: 6_000,
      costUsd: null,
    },
    {
      bot: 'bot-a',
      botName: 'Ada',
      model: 'model-c',
      kind: 'compaction',
      calls: 1,
      input: 2_500,
      output: 200,
      cacheRead: null,
      cacheWrite: null,
      cacheInput: 0,
      costUsd: null,
    },
    {
      bot: 'bot-b',
      botName: 'Bea',
      model: 'model-c',
      kind: 'routing',
      calls: 4,
      input: 1_000,
      output: 80,
      cacheRead: 0,
      cacheWrite: 0,
      cacheInput: 1_000,
      costUsd: null,
    },
  ],
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  delete (window as { classify?: unknown }).classify
})

function sourceOf(load: TokenLoad = { kind: 'ok', usage: USAGE }) {
  const read = vi.fn<TokenSource['read']>(async () => load)
  return { read }
}

function renderTokens(source: TokenSource) {
  return render(
    <UiProvider container={document.body}>
      <TokenUsageSection source={source} now={now} />
    </UiProvider>,
  )
}

function rowsOf(table: HTMLElement): string[][] {
  return within(table)
    .getAllByRole('row')
    .slice(1)
    .map((row) => [...row.querySelectorAll('th, td')].map((cell) => cell.textContent ?? ''))
}

function serveConnection(features: readonly string[]) {
  const classifyServer: Partial<ClassifyServerApi> = {
    get: async () => ({
      reach: { kind: 'address', url: 'http://test-box.example.com:8787' },
      status: { kind: 'connected', features },
    }),
    onChange: () => () => undefined,
  }
  Object.defineProperty(window, 'classify', {
    value: { connection: { classifyServer } },
    configurable: true,
    writable: true,
  })
}

describe('TokenUsageSection', () => {
  it('tells how many check-ins and routine runs were skipped without a model call', async () => {
    const usage: TokenUsage = {
      ...USAGE,
      skipped: [
        { bot: 'bot-a', botName: 'Ada', kind: 'check-in', calls: 12 },
        { bot: 'bot-b', botName: 'Bea', kind: 'check-in', calls: 3 },
        { bot: 'bot-a', botName: 'Ada', kind: 'routine', calls: 4 },
      ],
    }
    renderTokens(sourceOf({ kind: 'ok', usage }))
    const note = await screen.findByTestId('usage-skipped')
    expect(note.textContent).toBe('Skipped with no model call: 15 check-ins, 4 routine runs')
  })

  it('shows no skipped line when the server reports none or is older', async () => {
    renderTokens(sourceOf())
    await screen.findByRole('table', { name: /chat calls/i })
    expect(screen.queryByTestId('usage-skipped')).toBeNull()
  })

  it('reads today, sums the period, and lists chat calls by bot apart from background calls', async () => {
    const source = sourceOf()
    renderTokens(source)
    const chat = await screen.findByRole('table', { name: 'Chat calls' })
    expect(source.read).toHaveBeenCalledWith(periodSince(NOW, 1))

    const summary = screen.getByLabelText('Total for the period')
    expect(summary.textContent).toContain('In33.5K')
    expect(summary.textContent).toContain('Out1.6K')
    expect(summary.textContent).toContain('Cache read21K')
    expect(summary.textContent).toContain('Cache hit78%')

    expect(rowsOf(chat)).toEqual([
      ['Ada', '4', '24K', '1K', '18K', '500', '90%'],
      ['Bea', '2', '6K', '300', '3K', '0', '50%'],
    ])
    const background = screen.getByRole('table', { name: 'Background calls' })
    expect(rowsOf(background)).toEqual([
      ['Ada', '1', '2.5K', '200', '—', '—', '—'],
      ['Bea', '4', '1K', '80', '0', '0', '0%'],
    ])
    expect(within(background).getAllByLabelText('Not reported')).toHaveLength(3)
    expect(screen.queryByRole('columnheader', { name: 'Cost' })).toBeNull()
  })

  it('shows the same calls by kind and by model', async () => {
    renderTokens(sourceOf())
    await screen.findByRole('table', { name: 'Chat calls' })
    fireEvent.click(screen.getByRole('radio', { name: 'By kind' }))
    expect(rowsOf(screen.getByRole('table', { name: 'Chat calls' })).map((row) => row[0])).toEqual([
      'Chat',
      'Routines',
    ])
    expect(
      rowsOf(screen.getByRole('table', { name: 'Background calls' })).map((row) => row[0]),
    ).toEqual(['Compaction', 'Routing'])
    fireEvent.click(screen.getByRole('radio', { name: 'By model' }))
    const chat = screen.getByRole('table', { name: 'Chat calls' })
    expect(within(chat).getByRole('columnheader', { name: 'Model' })).toBeTruthy()
    expect(rowsOf(chat).map((row) => row.slice(0, 3))).toEqual([
      ['model-a', '5', '26K'],
      ['model-b', '1', '4K'],
    ])
  })

  it('shows model turns and tokens per team post', async () => {
    const usage: TokenUsage = {
      ...USAGE,
      posts: [
        {
          post: 'post-1',
          conversation: 'team-1',
          text: '@Ada ship it',
          turns: 2,
          calls: 3,
          input: 12_000,
          output: 400,
          cacheRead: 10_000,
          cacheWrite: 0,
          cacheInput: 12_000,
          costUsd: null,
        },
      ],
    }
    renderTokens(sourceOf({ kind: 'ok', usage }))
    const posts = await screen.findByRole('table', { name: 'Team posts' })
    expect(rowsOf(posts)).toEqual([['@Ada ship it', '2', '3', '12K', '400', '10K', '0', '83%']])
  })

  it('hides the team post table when the server sends none', async () => {
    renderTokens(sourceOf())
    await screen.findByRole('table', { name: 'Chat calls' })
    expect(screen.queryByRole('table', { name: 'Team posts' })).toBeNull()
  })

  it('reads again from the start of the period that is picked', async () => {
    const source = sourceOf()
    renderTokens(source)
    await screen.findByRole('table', { name: 'Chat calls' })
    fireEvent.click(screen.getByRole('radio', { name: '30 days' }))
    await waitFor(() => expect(source.read).toHaveBeenLastCalledWith(periodSince(NOW, 30)))
    expect(periodSince(NOW, 30)).toBe(new Date(2026, 1, 9).toISOString())
  })

  it('shows the cost column when a call reported one', async () => {
    const usage = {
      ...USAGE,
      rows: USAGE.rows
        .slice(0, 1)
        .map((row) => ({ ...row, kind: 'worker' as const, costUsd: 1.25 })),
    }
    renderTokens(sourceOf({ kind: 'ok', usage }))
    const chat = await screen.findByRole('table', { name: 'Chat calls' })
    expect(within(chat).getByRole('columnheader', { name: 'Cost' })).toBeTruthy()
    expect(rowsOf(chat)[0]?.at(-1)).toBe('$1.25')
    expect(screen.getByLabelText('Total for the period').textContent).toContain('Cost$1.25')
  })

  it('exports the period as CSV', async () => {
    const blobs: Blob[] = []
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      blobs.push(blob as Blob)
      return 'blob:usage'
    })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
    const names: string[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      names.push(this.download)
    })
    renderTokens(sourceOf())
    await screen.findByRole('table', { name: 'Chat calls' })
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }))
    expect(names).toEqual(['classify-usage-2026-03-10-1d.csv'])
    expect(blobs[0]?.type).toBe('text/csv;charset=utf-8')
    const blob = blobs[0]
    if (!blob) throw new Error('no CSV was saved')
    const lines = (await blob.text()).split('\r\n')
    expect(lines[0]).toBe(
      'since,until,bot_id,bot_name,model,kind,background,calls,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,cache_hit_rate,cost_usd',
    )
    expect(lines).toContain(
      `${USAGE.since},${USAGE.until},bot-a,Ada,model-c,compaction,yes,1,2500,200,,,,`,
    )
  })

  it('says when the period has no calls and keeps export off', async () => {
    renderTokens(sourceOf({ kind: 'ok', usage: { ...USAGE, rows: [] } }))
    expect(await screen.findByText('No model calls in this period.')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Export CSV' }) as HTMLButtonElement).disabled).toBe(
      true,
    )
  })

  it('shows a failed read in the section', async () => {
    renderTokens(sourceOf({ kind: 'failed', reason: 'Classify Server is not connected' }))
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Couldn’t read token usage: Classify Server is not connected',
    )
  })

  it('shows UpdateNeeded on a server without usage.tokens and does not ask it', async () => {
    serveConnection(['hello', 'usage.list'])
    const source = sourceOf()
    renderTokens(source)
    const section = await screen.findByRole('region', { name: 'Tokens' })
    await waitFor(() =>
      expect(within(section).getByRole('status').textContent).toContain(
        'This needs a newer Classify Server.',
      ),
    )
    expect(within(section).queryByRole('radio', { name: 'Today' })).toBeNull()
    expect(source.read).not.toHaveBeenCalled()
  })

  it('asks a server that lists usage.tokens', async () => {
    serveConnection(['hello', 'usage.list', 'usage.tokens'])
    const source = sourceOf()
    renderTokens(source)
    await screen.findByRole('table', { name: 'Chat calls' })
    expect(source.read).toHaveBeenCalledTimes(1)
  })
})
