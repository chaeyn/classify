// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UsageListView } from '../../shared/usage'
import { ComposerUsageRing } from './ComposerUsageRing'
import { bindSettingsNav } from './settingsNav'
import { UiProvider } from './ui'

const NOW = Date.parse('2026-03-10T09:00:00.000Z')

function usage(fiveHour: number): UsageListView {
  return {
    checkedAt: '2026-03-10T08:57:00.000Z',
    agents: [
      {
        agent: 'claude',
        device: 'Test box',
        plan: 'Max',
        unknown: null,
        checkedAt: '2026-03-10T08:57:00.000Z',
        limits: [
          {
            name: 'All models',
            usedPercent: fiveHour,
            resetsAt: '2026-03-10T14:30:00.000Z',
            window: 300,
          },
          {
            name: 'All models',
            usedPercent: 18,
            resetsAt: '2026-12-04T10:00:00.000Z',
            window: 10_080,
          },
        ],
      },
    ],
  }
}

function mixedUsage(): UsageListView {
  const at = '2026-03-10T08:57:00.000Z'
  return {
    checkedAt: at,
    agents: [
      {
        agent: 'antigravity',
        device: 'Test box',
        plan: null,
        unknown: null,
        checkedAt: at,
        limits: [
          { name: 'Claude and GPT', usedPercent: 96, resetsAt: null, window: 300 },
          { name: 'Gemini', usedPercent: 13, resetsAt: '2026-03-10T14:30:00.000Z', window: 300 },
          { name: 'Claude and GPT', usedPercent: 70, resetsAt: null, window: 10_080 },
          {
            name: 'Gemini',
            usedPercent: 22,
            resetsAt: '2026-12-04T10:00:00.000Z',
            window: 10_080,
          },
        ],
      },
      {
        agent: 'claude',
        device: 'Test box',
        plan: 'Max',
        unknown: null,
        checkedAt: at,
        limits: [
          {
            name: 'All models',
            usedPercent: 42,
            resetsAt: '2026-03-10T14:30:00.000Z',
            window: 300,
          },
          {
            name: 'All models',
            usedPercent: 18,
            resetsAt: '2026-12-04T10:00:00.000Z',
            window: 10_080,
          },
        ],
      },
      {
        agent: 'codex',
        device: 'Test box',
        plan: 'Pro',
        unknown: null,
        checkedAt: at,
        limits: [
          {
            name: 'Codex',
            usedPercent: 51,
            resetsAt: '2026-03-10T14:30:00.000Z',
            window: 300,
          },
          {
            name: 'Codex',
            usedPercent: 7,
            resetsAt: '2026-12-04T10:00:00.000Z',
            window: 10_080,
          },
        ],
      },
    ],
  }
}

let initial: UsageListView
let push: ((list: UsageListView) => void) | null = null

beforeEach(() => {
  initial = usage(42)
  const bridge = {
    usage: {
      list: vi.fn(async () => ({ ok: true as const, list: initial })),
      onList: (listener: (list: UsageListView) => void) => {
        push = listener
        return () => {
          push = null
        }
      },
    },
  }
  Object.defineProperty(window, 'classify', { configurable: true, value: bridge })
})

afterEach(() => {
  cleanup()
  Reflect.deleteProperty(window, 'classify')
  push = null
})

function renderRing(provider: string, account?: string, identity?: string) {
  return render(
    <UiProvider container={document.body}>
      <ComposerUsageRing
        provider={provider}
        account={account}
        identity={identity}
        now={() => NOW}
      />
    </UiProvider>,
  )
}

describe('ComposerUsageRing', () => {
  it('shows the higher window, lists each window on hover, and opens Usage on click', async () => {
    const opened: string[] = []
    const unbind = bindSettingsNav((section) => opened.push(section))
    renderRing('claude')
    const ring = await screen.findByRole('button', { name: 'Usage 42%. Open usage settings' })
    expect(ring.getAttribute('data-tone')).toBe('normal')
    fireEvent.focus(ring)
    const tip = await screen.findAllByText(/^5h 42%, resets \d{2}:\d{2}$/)
    expect(tip.length).toBeGreaterThan(0)
    expect(screen.getAllByText('Week 18%, resets Dec 4').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Read 3 min ago').length).toBeGreaterThan(0)
    fireEvent.click(ring)
    expect(opened).toEqual(['usage'])
    unbind()
  })

  it('follows pushed readings, and disappears when the agent signs out', async () => {
    renderRing('claude')
    await screen.findByRole('button', { name: /^Usage 42%/ })
    act(() => push?.(usage(96)))
    expect(screen.getByRole('button', { name: /^Usage 96%/ }).getAttribute('data-tone')).toBe(
      'danger',
    )
    act(() => push?.({ checkedAt: '2026-03-10T09:00:00.000Z', agents: [] }))
    expect(screen.queryByRole('button', { name: /^Usage/ })).toBeNull()
  })

  it('stays hidden for an API-key model', async () => {
    renderRing('anthropic')
    await act(async () => undefined)
    expect(screen.queryByRole('button', { name: /^Usage/ })).toBeNull()
  })

  it('shows the Gemini window first for an Antigravity conversation', async () => {
    initial = mixedUsage()
    renderRing('antigravity')
    const ring = await screen.findByRole('button', { name: 'Usage 22%. Open usage settings' })
    expect(ring.getAttribute('data-tone')).toBe('normal')
    fireEvent.focus(ring)
    await screen.findByText(/^Gemini 5h 13%, resets \d{2}:\d{2}$/)
    const lines = [...document.querySelectorAll('.composer-usage-line')].map(
      (line) => line.textContent,
    )
    expect(lines.slice(0, 2)).toEqual([
      expect.stringMatching(/^Gemini 5h 13%, resets \d{2}:\d{2}$/),
      'Gemini Week 22%, resets Dec 4',
    ])
    expect(lines.slice(2)).toEqual(['Claude and GPT 5h 96%', 'Claude and GPT Week 70%'])
  })

  it('shows the ring for the selected Antigravity account', async () => {
    const at = '2026-03-10T08:57:00.000Z'
    initial = {
      checkedAt: at,
      agents: [
        {
          agent: 'antigravity',
          device: 'Test box',
          name: 'Antigravity',
          account: 'first@example.com',
          plan: null,
          unknown: null,
          checkedAt: at,
          limits: [
            { name: 'Gemini', usedPercent: 25, resetsAt: '2026-03-10T14:30:00.000Z', window: 300 },
          ],
        },
        {
          agent: 'antigravity',
          device: 'Test box',
          name: 'Antigravity 2',
          account: 'second@example.com',
          plan: null,
          unknown: null,
          checkedAt: at,
          limits: [
            { name: 'Gemini', usedPercent: 62, resetsAt: '2026-03-10T14:30:00.000Z', window: 300 },
          ],
        },
      ],
    }
    renderRing('antigravity', 'Antigravity 2', 'second@example.com')
    const ring = await screen.findByRole('button', { name: 'Usage 62%. Open usage settings' })
    fireEvent.focus(ring)
    await screen.findByText(/^5h 62%, resets \d{2}:\d{2}$/)
  })

  it('keeps Claude and Codex bots on their own windows', async () => {
    initial = mixedUsage()
    const first = renderRing('claude')
    const claude = await screen.findByRole('button', { name: 'Usage 42%. Open usage settings' })
    expect(claude.getAttribute('data-tone')).toBe('normal')
    fireEvent.focus(claude)
    await screen.findByText(/^5h 42%, resets \d{2}:\d{2}$/)
    expect(
      [...document.querySelectorAll('.composer-usage-line')].map((line) => line.textContent),
    ).toEqual([expect.stringMatching(/^5h 42%, resets \d{2}:\d{2}$/), 'Week 18%, resets Dec 4'])
    first.unmount()
    renderRing('codex')
    const codex = await screen.findByRole('button', { name: 'Usage 51%. Open usage settings' })
    expect(codex.getAttribute('data-tone')).toBe('normal')
    fireEvent.focus(codex)
    await screen.findByText(/^5h 51%, resets \d{2}:\d{2}$/)
    expect(
      [...document.querySelectorAll('.composer-usage-line')].map((line) => line.textContent),
    ).toEqual([expect.stringMatching(/^5h 51%, resets \d{2}:\d{2}$/), 'Week 7%, resets Dec 4'])
  })
})
