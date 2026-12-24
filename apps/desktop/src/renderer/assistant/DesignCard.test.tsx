// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AssistantApi,
  AssistantIndex,
  DesignCard,
  DesignOverrides,
  Message,
} from '../../shared/assistant'
import { setCurrentLanguage } from '../../shared/i18n'
import { AssistantApp } from './AssistantPanel'

const MAIN = 'agent:classify-designer:main'
const now = Date.now()

const index: AssistantIndex = {
  server: { kind: 'connected' },
  agents: [
    {
      id: 'classify-designer',
      name: 'Designer',
      emoji: null,
      title: null,
      isDefault: false,
      status: 'idle',
      unread: 0,
      activity: null,
      builtIn: 'designer',
    },
    {
      id: 'jarvis',
      name: 'Jarvis',
      emoji: null,
      title: null,
      isDefault: false,
      status: 'idle',
      unread: 0,
      activity: null,
    },
  ],
  sessions: [
    {
      key: MAIN,
      agentId: 'classify-designer',
      title: 'Designer',
      preview: '',
      updatedAt: now,
      unread: false,
      unreadCount: 0,
      readThrough: null,
      running: false,
      briefing: false,
    },
  ],
  routines: [],
}

const proposal = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  kind: 'new' as const,
  state: 'proposed' as const,
  name,
  template: 'coder',
  job: 'Fix bugs and ship code.',
  notDo: ['Sending mail without asking'],
  teamNames: [],
  projectKeys: [],
  reasons: [`${name} · 12 sessions`, `${name} · mostly bug fixes`, `${name} · CLAUDE.md`],
  skills: ['classify'],
  connectors: ['github'],
  routine: null,
  ...extra,
})

const design = (): DesignCard => ({
  origin: 'onboarding',
  packs: [],
  proposals: [
    proposal('p1', 'Coder', {
      routine: {
        name: 'Weekly triage',
        schedule: { kind: 'weekly', days: [1], times: [{ hour: 9, minute: 0 }], tz: 'UTC' },
      },
    }),
    proposal('p2', 'Writer', { template: 'writer', job: 'Write docs.', connectors: [] }),
  ],
})

const message = (extra: Partial<Message> = {}): Message => ({
  id: 'd1',
  role: 'assistant',
  text: 'Designer\n\nCoder — Fix bugs and ship code.\nBased on:\n- Coder · 12 sessions',
  timestamp: now - 60_000,
  attachments: [],
  error: false,
  tool: null,
  ...extra,
})

let history: Message[] = []

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  history = [message({ design: design() })]
})

afterEach(() => {
  cleanup()
  setCurrentLanguage('en')
})

function stubApi(overrides: Partial<AssistantApi> = {}) {
  return {
    snapshot: vi.fn(async () => ({ index, runs: [], subagents: [] })),
    openSession: vi.fn(async () => history),
    readSession: vi.fn(async () => []),
    send: vi.fn(async () => ({ ok: true as const, runId: 'run-2' })),
    abort: vi.fn(async () => undefined),
    react: vi.fn(async () => ({ ok: true as const, reactions: [] })),
    listReactions: vi.fn(async () => ({})),
    setRoutineEnabled: vi.fn(async () => ({ ok: true as const })),
    updateRoutineSchedule: vi.fn(async () => ({ ok: true as const })),
    runRoutine: vi.fn(async () => ({ ok: true as const })),
    deleteAgent: vi.fn(async () => ({ ok: false as const, error: 'unavailable' })),
    openRoutineSession: vi.fn(async () => ({ ok: false as const, error: 'No session yet' })),
    controls: vi.fn(() => new Promise<never>(() => undefined)),
    patchSession: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
    subscribe: vi.fn(() => () => undefined),
    ...overrides,
  } satisfies AssistantApi
}

async function renderCard(api = stubApi()) {
  render(
    <AssistantApp
      api={api}
      platform="linux"
      versions={null}
      hasApprovals={false}
      connection={null}
    />,
  )
  return screen.findByText('Coder')
}

function proposalNode(name: string): HTMLElement {
  const node = screen.getByText(name).closest('.design-proposal')
  if (!(node instanceof HTMLElement)) throw new Error(`no proposal ${name}`)
  return node
}

describe('DesignCard', () => {
  it('renders name, job, Not for, chips, routine, and three reasons', async () => {
    await renderCard()
    const coder = proposalNode('Coder')
    expect(within(coder).getByText('Fix bugs and ship code.')).toBeTruthy()
    expect(within(coder).getByText(/Sending mail without asking/)).toBeTruthy()
    expect(within(coder).getByText('github')).toBeTruthy()
    expect(within(coder).getByText('classify')).toBeTruthy()
    expect(within(coder).getByText(/Weekly/)).toBeTruthy()
    expect(within(coder).getByText(/· off/)).toBeTruthy()
    expect(within(coder).getByText('Based on')).toBeTruthy()
    const reasons = within(coder).getByText('Based on').parentElement
    expect(reasons).not.toBeNull()
    expect(within(reasons as HTMLElement).getAllByRole('listitem')).toHaveLength(3)
    expect(screen.getByText(/Coder — Fix bugs and ship code\./)).toBeTruthy()
  })

  it('creates one proposal once on a double click', async () => {
    const apply = vi.fn(async (input: { proposal?: string }) => ({
      ok: true as const,
      design: {
        ...design(),
        proposals: design().proposals.map((entry) =>
          entry.id === input.proposal ? { ...entry, state: 'created' as const } : entry,
        ),
      },
      errors: [],
    }))
    await renderCard(stubApi({ designerApply: apply }))
    const coder = proposalNode('Coder')
    const create = within(coder).getByRole('button', { name: 'Create' })
    fireEvent.click(create)
    fireEvent.click(create)
    expect(apply).toHaveBeenCalledTimes(1)
    expect(apply.mock.calls[0]?.[0]).toMatchObject({ proposal: 'p1', message: 'd1' })
    expect(await within(coder).findByText('Created')).toBeTruthy()
  })

  it('skips a proposal through dismiss', async () => {
    const dismiss = vi.fn(async (_input: { proposal?: string }) => ({
      ok: true as const,
      design: {
        ...design(),
        proposals: design().proposals.map((entry) =>
          entry.id === 'p2' ? { ...entry, state: 'skipped' as const } : entry,
        ),
      },
    }))
    await renderCard(stubApi({ designerDismiss: dismiss }))
    const writer = proposalNode('Writer')
    fireEvent.click(within(writer).getByRole('button', { name: 'Skip' }))
    expect(dismiss).toHaveBeenCalledTimes(1)
    expect(dismiss.mock.calls[0]?.[0]).toMatchObject({ proposal: 'p2', message: 'd1' })
    expect(await within(writer).findByText('Skipped')).toBeTruthy()
  })

  it('creates all open proposals from the footer', async () => {
    const apply = vi.fn(async (_input: { all?: boolean }) => ({
      ok: true as const,
      design: {
        ...design(),
        proposals: design().proposals.map((entry) => ({ ...entry, state: 'created' as const })),
      },
      errors: [],
    }))
    await renderCard(stubApi({ designerApply: apply }))
    fireEvent.click(screen.getByRole('button', { name: 'Create all' }))
    expect(apply).toHaveBeenCalledTimes(1)
    expect(apply.mock.calls[0]?.[0]).toMatchObject({ all: true, message: 'd1' })
    expect(await screen.findAllByText('Created')).toHaveLength(2)
  })

  it('shows the owning bot for a finding instead of No routine', async () => {
    const base = design()
    history = [
      message({
        design: {
          ...base,
          proposals: [
            ...base.proposals,
            proposal('f1', 'Daily check', {
              kind: 'finding',
              job: 'Turn off Daily check.',
              existingBotId: 'jarvis',
              routine: null,
            }),
          ],
        },
      }),
    ]
    await renderCard()
    const finding = proposalNode('Daily check')
    expect(within(finding).getByText('Bot: Jarvis')).toBeTruthy()
    expect(within(finding).queryByText('No routine')).toBeNull()
  })

  it('shows the owning bot in Korean for a finding', async () => {
    setCurrentLanguage('ko', ['ko-KR'])
    const base = design()
    history = [
      message({
        design: {
          ...base,
          proposals: [
            ...base.proposals,
            proposal('f1', 'Daily check', {
              kind: 'finding',
              job: 'Turn off Daily check.',
              existingBotId: 'jarvis',
              routine: null,
            }),
          ],
        },
      }),
    ]
    await renderCard()
    const finding = proposalNode('Daily check')
    expect(within(finding).getByText('봇: Jarvis')).toBeTruthy()
    expect(within(finding).queryByText('Routine 없음')).toBeNull()
  })

  it('keeps No routine for a finding whose bot is not in the index', async () => {
    const base = design()
    history = [
      message({
        design: {
          ...base,
          proposals: [
            ...base.proposals,
            proposal('f1', 'Daily check', {
              kind: 'finding',
              job: 'Turn off Daily check.',
              existingBotId: 'missing-bot',
              routine: null,
            }),
          ],
        },
      }),
    ]
    await renderCard()
    const finding = proposalNode('Daily check')
    expect(within(finding).getByText('No routine')).toBeTruthy()
  })

  it('edits first and applies overrides', async () => {
    const apply = vi.fn(async (_input: { overrides?: DesignOverrides }) => ({
      ok: true as const,
      design: design(),
      errors: [],
    }))
    await renderCard(stubApi({ designerApply: apply }))
    const coder = proposalNode('Coder')
    fireEvent.click(within(coder).getByRole('button', { name: 'Edit first' }))
    const dialog = await screen.findByRole('dialog')
    const name = within(dialog).getByLabelText('Name')
    fireEvent.change(name, { target: { value: 'Bug fixer' } })
    const connectors = within(dialog).getByLabelText('github') as HTMLInputElement
    fireEvent.click(connectors)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
    expect(apply).toHaveBeenCalledTimes(1)
    expect(apply.mock.calls[0]?.[0]).toMatchObject({
      proposal: 'p1',
      overrides: { name: 'Bug fixer', connectors: [] },
    })
  })
})
