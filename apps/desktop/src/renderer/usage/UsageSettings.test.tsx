// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ClassifyServerApi } from '../../shared/connection'
import type { WebSearchApi } from '../../shared/websearch'
import { UiProvider } from '../assistant/ui'
import { previewUsage, seatsPreview, unknownPreview, type UsageLoad } from './fixture'
import { UsageSettings, type UsageSource } from './UsageSettings'

const NOW = Date.parse('2026-03-10T09:00:00.000Z')
const LATER = Date.parse('2026-03-12T09:00:00.000Z')

function renderUsage(source: UsageSource, onManageAccounts?: () => void) {
  return render(
    <UiProvider container={document.body}>
      <UsageSettings source={source} now={() => NOW} onManageAccounts={onManageAccounts} />
    </UiProvider>,
  )
}

function order(): string[] {
  return [...document.querySelectorAll('[data-agent]')].map(
    (node) => node.getAttribute('data-agent') ?? '',
  )
}

afterEach(() => {
  cleanup()
  delete (window as { classify?: unknown }).classify
})

function serveWebSearch(features: readonly string[]) {
  const get = vi.fn<WebSearchApi['get']>(async () => ({
    ok: true,
    value: {
      providers: [
        { provider: 'tavily', ready: true, month: 950, today: 40, free: 1_000, dailyCap: null },
        { provider: 'google', ready: true, month: 20, today: 2, free: 5_000, dailyCap: 1_500 },
        { provider: 'searxng', ready: true, month: 7, today: 1, free: null, dailyCap: null },
      ],
    },
  }))
  const classifyServer: Partial<ClassifyServerApi> = {
    get: async () => ({
      reach: { kind: 'address', url: 'http://test-box.example.com:8787' },
      status: { kind: 'connected', features },
    }),
    onChange: () => () => undefined,
  }
  Object.defineProperty(window, 'classify', {
    value: { connection: { classifyServer }, websearch: { get } },
    configurable: true,
    writable: true,
  })
  return get
}

describe('UsageSettings', () => {
  it('shows stored values at once, follows pushed readings, and marks a seat that is refreshing', async () => {
    let push: ((list: ReturnType<typeof previewUsage>) => void) | null = null
    const base = previewUsage(NOW)
    const reading = {
      ...base,
      agents: base.agents.map((agent) =>
        agent.agent === 'grok' ? { ...agent, limits: [], refreshing: true } : agent,
      ),
    }
    renderUsage({
      list: async () => ({ ok: true, list: reading }),
      watch: (listener) => {
        push = listener
        return () => {
          push = null
        }
      },
    })
    const grok = await screen.findByRole('button', { name: 'Grok Build usage' })
    expect(grok.textContent).toContain('Reading…')
    act(() =>
      push?.({
        ...base,
        agents: base.agents.map((agent) =>
          agent.agent === 'claude' ? { ...agent, refreshing: true } : agent,
        ),
      }),
    )
    expect(screen.getByRole('button', { name: 'Grok Build usage' }).textContent).not.toContain(
      'Reading…',
    )
    expect(screen.getByRole('button', { name: 'Claude usage' }).textContent).toContain(
      'Refreshing…',
    )
    expect(
      screen.getByRole('button', { name: 'Claude usage' }).querySelector('.usage-chip'),
    ).not.toBeNull()
  })

  it('shows detailed rows by used, with short labels and a warning at 90 percent', async () => {
    renderUsage({ list: async () => ({ ok: true, list: previewUsage(NOW) }) })
    expect((await screen.findByRole('region', { name: 'Usage' })).getAttribute('data-view')).toBe(
      'detailed',
    )
    expect(order()).toEqual(['claude', 'antigravity', 'grok', 'codex'])
    const claude = screen.getByRole('button', { name: 'Claude usage' })
    const claudeText = (claude.textContent ?? '').replaceAll('\u00a0', ' ')
    expect(claudeText).toContain('Claude · Team')
    expect(claude.querySelector('.usage-mark svg')).not.toBeNull()
    expect(claude.querySelector('.usage-mark')?.textContent?.trim()).toBe('')
    expect(within(claude).getByText('This device')).toBeTruthy()
    expect(claude.querySelector('.usage-inline .usage-chip')).not.toBeNull()
    expect(claudeText).toContain('Resets in 3h 22m')
    expect(within(claude).getByRole('meter', { name: '5h' }).getAttribute('aria-valuenow')).toBe(
      '42',
    )
    expect(within(claude).getByRole('meter', { name: 'Fable' }).getAttribute('data-warn')).toBe(
      'true',
    )
    expect(within(claude).getByRole('meter', { name: '5h' }).hasAttribute('data-warn')).toBe(false)
    const anti = screen.getByRole('button', { name: 'Antigravity usage' })
    expect(within(anti).getByRole('meter', { name: 'Gemini wk' })).toBeTruthy()
    expect(within(anti).getByRole('meter', { name: 'Claude/GPT 5h' })).toBeTruthy()
    const grok = screen.getByRole('button', { name: 'Grok Build usage' })
    expect(within(grok).getByRole('meter', { name: 'wk' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Codex usage' }).textContent).toContain(
      'Not installed',
    )
  })

  it('shows one line per agent in compact, using the most-used limit', async () => {
    renderUsage({ list: async () => ({ ok: true, list: previewUsage(NOW) }) })
    fireEvent.click(await screen.findByRole('radio', { name: 'Compact' }))
    expect(screen.getByRole('region', { name: 'Usage' }).getAttribute('data-view')).toBe('compact')
    const claude = screen.getByRole('button', { name: 'Claude usage' })
    expect(claude.textContent).toContain('Fable 96%')
    expect(within(claude).queryByRole('meter', { name: '5h' })).toBeNull()
    expect(within(claude).getByRole('meter', { name: 'Fable' })).toBeTruthy()
  })

  it('opens an agent and lists each limit with its reset', async () => {
    const onManageAccounts = vi.fn()
    renderUsage({ list: async () => ({ ok: true, list: previewUsage(NOW) }) }, onManageAccounts)
    fireEvent.click(await screen.findByRole('button', { name: 'Claude usage' }))
    expect(screen.getByRole('region', { name: 'Usage' }).getAttribute('data-view')).toBe('detail')
    expect(screen.getByRole('heading', { name: 'Claude' })).toBeTruthy()
    expect(screen.getByText('Updated just now')).toBeTruthy()
    expect(screen.getByText('5h · resets in 3h 22m')).toBeTruthy()
    expect(screen.getByText('Fable · resets in 6d 19h')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Team' })).toBeTruthy()
    expect(screen.getByText('This device')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Add another account…' }))
    expect(onManageAccounts).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: 'Back to all accounts' }))
    expect(screen.getByRole('heading', { name: 'Usage · all accounts' })).toBeTruthy()
  })

  it('shows why an agent cannot report, and sorts that agent last', async () => {
    renderUsage({ list: async () => ({ ok: true, list: unknownPreview(NOW) }) })
    const grok = await screen.findByRole('button', { name: 'Grok Build usage' })
    expect(grok.textContent).toContain('Grok Build reports no usage')
    expect(within(grok).queryByRole('meter')).toBeNull()
    expect(order().at(-1)).toBe('grok')
  })

  it('shows the word unknown when an agent has no phrase and no limits', async () => {
    const list = previewUsage(NOW)
    const agents = list.agents.map((agent) =>
      agent.agent === 'grok' ? { ...agent, limits: [], unknown: null } : agent,
    )
    renderUsage({ list: async () => ({ ok: true, list: { ...list, agents } }) })
    expect((await screen.findByRole('button', { name: 'Grok Build usage' })).textContent).toContain(
      'unknown',
    )
  })

  it('does not call a past reset now', async () => {
    const list = previewUsage(NOW)
    const agents = list.agents.map((agent) =>
      agent.agent === 'antigravity'
        ? {
            ...agent,
            limits: [
              {
                name: 'Gemini',
                usedPercent: 0,
                resetsAt: new Date(NOW - 60_000).toISOString(),
                window: null,
              },
            ],
          }
        : agent,
    )
    renderUsage({ list: async () => ({ ok: true, list: { ...list, agents } }) })
    const anti = await screen.findByRole('button', { name: 'Antigravity usage' })
    expect(anti.textContent ?? '').not.toMatch(/resets now/i)
  })

  it('shows one row per Models account with its devices, and marks a login that is not in Models', async () => {
    renderUsage({ list: async () => ({ ok: true, list: seatsPreview(NOW) }) })
    const group = await screen.findByRole('group', { name: 'Claude' })
    const rows = within(group)
      .getAllByRole('button')
      .filter((row) => row.classList.contains('usage-row'))
    expect(rows.map((row) => row.getAttribute('aria-label'))).toEqual([
      'Claude 2 usage on Home server',
      'home@example.com usage on Home server, GPU box, Mac',
      'me@example.com usage on Home server',
      'Claude usage on Mac',
    ])
    expect(rows[0]?.textContent).toContain('lab@example.com · Home server')
    expect(rows[1]?.textContent).toContain('Home server, GPU box, Mac')
    expect(rows[1]?.textContent).not.toContain('home@example.com ·')
    expect(rows[1]?.querySelector('.usage-mark svg')).toBeNull()
    const guest = rows[3] as HTMLElement
    expect(guest.textContent).toContain('Not in Models')
    expect(guest.textContent).toContain('Device offline · read 2h ago')
    expect(guest.textContent).not.toContain('Resets in')
    expect(within(group).queryByRole('button', { name: 'Add to Models' })).toBeNull()
    const codex = screen.getByRole('button', { name: 'Codex usage' })
    expect(codex.textContent).toContain('home@example.com · Home server, Mac')
  })

  it('lists two Antigravity accounts separately with their own identity and windows', async () => {
    renderUsage({ list: async () => ({ ok: true, list: seatsPreview(NOW) }) })
    const group = await screen.findByRole('group', { name: 'Antigravity' })
    const rows = within(group)
      .getAllByRole('button')
      .filter((row) => row.classList.contains('usage-row'))
    expect(rows.map((row) => row.getAttribute('aria-label'))).toEqual([
      'Antigravity 2 usage on This Mac',
      'Antigravity usage on This Mac',
    ])
    expect(rows[0]?.textContent).toContain('second@example.com · This Mac')
    expect(rows[1]?.textContent).toContain('first@example.com · This Mac')
    expect(
      within(rows[0] as HTMLElement)
        .getByRole('meter', { name: 'Gemini 5h' })
        .getAttribute('aria-valuenow'),
    ).toBe('62')
    expect(
      within(rows[1] as HTMLElement)
        .getByRole('meter', { name: 'Gemini 5h' })
        .getAttribute('aria-valuenow'),
    ).toBe('25')
    fireEvent.click(rows[0] as HTMLElement)
    const cards = screen.getAllByRole('article')
    expect(cards).toHaveLength(2)
    expect(
      within(cards[0] as HTMLElement).getByRole('heading', { name: 'Antigravity' }),
    ).toBeTruthy()
    expect(
      within(cards[1] as HTMLElement).getByRole('heading', { name: 'Antigravity 2' }),
    ).toBeTruthy()
    expect(within(cards[0] as HTMLElement).getByText(/first@example\.com/)).toBeTruthy()
    expect(within(cards[1] as HTMLElement).getByText(/second@example\.com/)).toBeTruthy()
  })

  it('opens an agent with one card per account', async () => {
    renderUsage({ list: async () => ({ ok: true, list: seatsPreview(NOW) }) })
    fireEvent.click(await screen.findByRole('button', { name: 'Claude usage on Mac' }))
    expect(screen.getAllByRole('article')).toHaveLength(4)
    expect(screen.getByRole('heading', { name: 'home@example.com' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Claude 2' })).toBeTruthy()
    expect(screen.getByText('Max · Home server, GPU box, Mac')).toBeTruthy()
    expect(screen.getByText('Device offline · read 2h ago')).toBeTruthy()
  })

  it('keeps a failed read on screen', async () => {
    const failed: UsageLoad = { ok: false, reason: "Couldn't read Grok usage: the CLI exited" }
    renderUsage({ list: async () => failed })
    expect((await screen.findByRole('alert')).textContent).toBe(failed.reason)
    expect(screen.getByRole('heading', { name: 'Usage · all accounts' })).toBeTruthy()
    expect(screen.queryByRole('meter')).toBeNull()
  })

  it('counts web searches per provider and warns near a free amount', async () => {
    serveWebSearch(['websearch.get'])
    renderUsage({ list: async () => ({ ok: true, list: previewUsage(NOW) }) })
    const block = await screen.findByRole('region', { name: 'Web search' })
    const tavily = within(block).getByRole('group', { name: 'Tavily' })
    expect(tavily.textContent).toContain('950 of 1,000 free searches this month')
    expect(tavily.textContent).toContain('Near the free amount: 95% used this month.')
    expect(within(tavily).getByRole('meter').getAttribute('aria-valuenow')).toBe('95')
    const google = within(block).getByRole('group', { name: 'Google' })
    expect(google.textContent).toContain('2 of 1,500 today')
    expect(google.textContent).not.toContain('Near the')
    expect(within(block).getByRole('group', { name: 'SearXNG' }).textContent).toContain(
      '7 searches this month',
    )
  })

  it('leaves web search out for a server without it and does not ask', async () => {
    const get = serveWebSearch(['hello', 'app.version', 'usage.list'])
    renderUsage({ list: async () => ({ ok: true, list: previewUsage(NOW) }) })
    await screen.findByRole('heading', { name: 'Usage · all accounts' })
    expect(screen.queryByRole('region', { name: 'Web search' })).toBeNull()
    expect(get).not.toHaveBeenCalled()
  })

  it('sorts by name', async () => {
    renderUsage({ list: async () => ({ ok: true, list: previewUsage(NOW) }) })
    fireEvent.click(await screen.findByRole('button', { name: 'Sort by Used' }))
    expect(order()).toEqual(['antigravity', 'claude', 'codex', 'grok'])
  })

  it('refreshes and records the new checked time', async () => {
    let checkedAt = new Date(NOW).toISOString()
    const list = vi.fn(async (refresh: boolean) => {
      if (refresh) checkedAt = new Date(LATER).toISOString()
      return { ok: true as const, list: { ...previewUsage(NOW), checkedAt } }
    })
    renderUsage({ list })
    const checked = await screen.findByText('Updated just now')
    fireEvent.click(screen.getByRole('button', { name: 'Refresh usage' }))
    await waitFor(() =>
      expect(checked.getAttribute('data-checked')).toBe(new Date(LATER).toISOString()),
    )
    expect(list).toHaveBeenCalledWith(true)
  })
})
