import { describe, expect, it } from 'vitest'
import type { UsageAgentView, UsageListView } from '../../shared/usage'
import { composerUsage } from './composerUsage'

const AT = '2026-03-10T09:00:00.000Z'

function row(change: Partial<UsageAgentView>): UsageAgentView {
  return {
    agent: 'claude',
    device: 'Test box',
    plan: 'Max',
    unknown: null,
    checkedAt: AT,
    limits: [
      { name: 'All models', usedPercent: 42, resetsAt: AT, window: 300 },
      { name: 'All models', usedPercent: 18, resetsAt: AT, window: 10_080 },
    ],
    ...change,
  }
}

function list(...agents: UsageAgentView[]): UsageListView {
  return { agents, checkedAt: AT }
}

describe('composerUsage', () => {
  it('shows the higher of the five-hour and weekly windows of the matching agent', () => {
    expect(composerUsage(list(row({})), 'claude', undefined)).toMatchObject({
      used: 42,
      tone: 'normal',
      windows: [
        { name: null, span: 'fiveHour', usedPercent: 42 },
        { name: null, span: 'week', usedPercent: 18 },
      ],
    })
    const codex = row({
      agent: 'codex',
      limits: [{ name: 'Codex', usedPercent: 51, resetsAt: null, window: 10_080 }],
    })
    expect(composerUsage(list(codex), 'chatgpt', undefined)?.used).toBe(51)
  })

  it('warns from 80 percent and turns to danger from 95 percent', () => {
    const at = (used: number) =>
      composerUsage(
        list(
          row({ limits: [{ name: 'All models', usedPercent: used, resetsAt: null, window: 300 }] }),
        ),
        'claude',
        undefined,
      )?.tone
    expect([at(79.9), at(80), at(94.9), at(95)]).toEqual(['normal', 'warning', 'warning', 'danger'])
  })

  it('is hidden for API-key models, without a reading, and for an agent that cannot report', () => {
    expect(composerUsage(list(row({})), 'anthropic', undefined)).toBeNull()
    expect(composerUsage(list(row({})), undefined, undefined)).toBeNull()
    expect(composerUsage(null, 'claude', undefined)).toBeNull()
    expect(
      composerUsage(list(row({ limits: [], refreshing: true })), 'claude', undefined),
    ).toBeNull()
    expect(
      composerUsage(list(row({ unknown: 'Not signed in', limits: [] })), 'claude', undefined),
    ).toBeNull()
    expect(composerUsage(list(), 'claude', undefined)).toBeNull()
  })

  it('prefers the seat signed in to the model account, then an online seat', () => {
    const away = row({ device: 'Mac', offline: true, account: 'other@example.com' })
    const home = row({
      device: 'Home',
      account: 'home@example.com',
      limits: [{ name: 'All models', usedPercent: 7, resetsAt: null, window: 300 }],
    })
    const lab = row({
      device: 'Lab',
      account: 'Lab@Example.com',
      limits: [{ name: 'All models', usedPercent: 64, resetsAt: null, window: 300 }],
    })
    expect(composerUsage(list(away, home, lab), 'claude', 'lab@example.com')?.used).toBe(64)
    expect(composerUsage(list(away, home, lab), 'claude', 'Team key')?.used).toBe(7)
  })

  it('names each window when the seat has more than one limit name', () => {
    const anti = row({
      agent: 'antigravity',
      limits: [
        { name: 'Gemini', usedPercent: 13, resetsAt: null, window: 300 },
        { name: 'Claude and GPT', usedPercent: 3, resetsAt: null, window: 10_080 },
      ],
    })
    expect(
      composerUsage(list(anti), 'antigravity', undefined)?.windows.map((window) => window.name),
    ).toEqual(['Gemini', 'Claude and GPT'])
  })

  it('shows the Antigravity Gemini window first and keeps the other families as detail', () => {
    const anti = row({
      agent: 'antigravity',
      limits: [
        { name: 'Claude and GPT', usedPercent: 96, resetsAt: null, window: 300 },
        { name: 'Gemini', usedPercent: 13, resetsAt: null, window: 300 },
        { name: 'Claude and GPT', usedPercent: 70, resetsAt: null, window: 10_080 },
        { name: 'Gemini', usedPercent: 22, resetsAt: null, window: 10_080 },
      ],
    })
    expect(composerUsage(list(anti), 'antigravity', undefined)).toEqual({
      used: 22,
      tone: 'normal',
      windows: [
        { name: 'Gemini', span: 'fiveHour', usedPercent: 13, resetsAt: null },
        { name: 'Gemini', span: 'week', usedPercent: 22, resetsAt: null },
        { name: 'Claude and GPT', span: 'fiveHour', usedPercent: 96, resetsAt: null },
        { name: 'Claude and GPT', span: 'week', usedPercent: 70, resetsAt: null },
      ],
      checkedAt: AT,
      refreshing: false,
    })
  })

  it('keeps Claude and Codex bots on their own windows', () => {
    const claude = row({})
    const codex = row({
      agent: 'codex',
      limits: [
        { name: 'Codex', usedPercent: 51, resetsAt: null, window: 10_080 },
        { name: 'Codex', usedPercent: 93, resetsAt: null, window: 300 },
      ],
    })
    const anti = row({
      agent: 'antigravity',
      limits: [{ name: 'Gemini', usedPercent: 13, resetsAt: null, window: 300 }],
    })
    expect(composerUsage(list(anti, claude, codex), 'claude', undefined)?.used).toBe(42)
    expect(composerUsage(list(anti, claude, codex), 'chatgpt', undefined)?.used).toBe(93)
    expect(composerUsage(list(anti, claude, codex), 'antigravity', undefined)?.used).toBe(13)
  })

  it('picks the Antigravity account ring by label or identity', () => {
    const first = row({
      agent: 'antigravity',
      name: 'Antigravity',
      account: 'first@example.com',
      limits: [{ name: 'Gemini', usedPercent: 25, resetsAt: null, window: 300 }],
    })
    const second = row({
      agent: 'antigravity',
      name: 'Antigravity 2',
      account: 'second@example.com',
      limits: [{ name: 'Gemini', usedPercent: 62, resetsAt: null, window: 300 }],
    })
    expect(composerUsage(list(first, second), 'antigravity', 'Antigravity 2')?.used).toBe(62)
    expect(composerUsage(list(first, second), 'antigravity', 'Antigravity')?.used).toBe(25)
    const renamed = row({
      ...second,
      name: 'Antigravity',
    })
    expect(
      composerUsage(list(first, renamed), 'antigravity', 'Antigravity', 'second@example.com')?.used,
    ).toBe(62)
  })
})
