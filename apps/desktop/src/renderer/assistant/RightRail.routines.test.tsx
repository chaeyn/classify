// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AssistantApi,
  AssistantIndex,
  AssistantPush,
  Message,
  Routine,
} from '../../shared/assistant'
import { AssistantApp } from './AssistantPanel'
import { botAppearanceStore } from './botAppearance'

afterEach(async () => {
  cleanup()
  await botAppearanceStore.set('briefing', null)
})

const MAIN = 'agent:briefing:main'
const CRON = 'agent:briefing:cron:morning-today'
const now = Date.now()

const routines: Routine[] = [
  {
    id: 'r-morning',
    name: 'Morning briefing',
    agentId: 'briefing',
    enabled: true,
    schedule: 'Weekdays at 7:30 AM',
    cronExpr: '30 7 * * 1-5',
    tz: 'Asia/Seoul',
    nextRunAt: now + 60_000,
    lastStatus: 'ok',
    sessionKey: CRON,
    prompt: 'Brief me',
  },
  {
    id: 'r-inbox',
    name: 'Inbox triage',
    agentId: 'briefing',
    enabled: false,
    schedule: 'Every day at 8:00 AM',
    cronExpr: '0 8 * * *',
    tz: 'Asia/Seoul',
    nextRunAt: null,
    lastStatus: 'skipped',
    sessionKey: null,
  },
]

const index: AssistantIndex = {
  server: { kind: 'connected' },
  agents: [
    {
      id: 'briefing',
      name: 'Briefing',
      emoji: null,
      title: null,
      isDefault: true,
      status: 'idle',
      unread: 0,
      activity: null,
    },
  ],
  sessions: [
    {
      key: MAIN,
      agentId: 'briefing',
      title: 'Briefing desk',
      preview: '',
      updatedAt: now,
      unread: false,
      unreadCount: 0,
      readThrough: null,
      running: false,
      briefing: false,
    },
    {
      key: CRON,
      agentId: 'briefing',
      title: 'Morning briefing',
      preview: 'Calendar clear.',
      updatedAt: now - 3_600_000,
      unread: false,
      unreadCount: 0,
      readThrough: null,
      running: false,
      briefing: true,
    },
  ],
  routines,
}

function stubApi(overrides: Partial<AssistantApi> = {}) {
  return {
    snapshot: vi.fn(async () => ({ index, runs: [], subagents: [] })),
    openSession: vi.fn(async () => [] as Message[]),
    readSession: vi.fn(async () => [] as Message[]),
    send: vi.fn(async () => ({ ok: true as const, runId: 'run-1' })),
    abort: vi.fn(async () => undefined),
    react: vi.fn(async () => ({ ok: true as const, reactions: [] })),
    listReactions: vi.fn(async () => ({})),
    setRoutineEnabled: vi.fn(async () => ({ ok: true as const })),
    updateRoutineSchedule: vi.fn(async () => ({ ok: true as const })),
    runRoutine: vi.fn(async () => ({ ok: true as const })),
    deleteAgent: vi.fn(async () => ({ ok: false as const, error: 'unavailable' })),
    openRoutineSession: vi.fn(async () => ({ ok: true as const, sessionKey: CRON })),
    controls: vi.fn(() => new Promise<never>(() => undefined)),
    patchSession: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
    subscribe: vi.fn(() => () => undefined),
    ...overrides,
  } satisfies AssistantApi
}

async function renderPanel(api: AssistantApi = stubApi()) {
  render(
    <AssistantApp
      api={api}
      platform="linux"
      versions={null}
      hasApprovals={false}
      connection={null}
    />,
  )
  const toolbar = await screen.findByRole('banner', { name: 'Toolbar' })
  fireEvent.click(within(toolbar).getByRole('button', { name: 'Briefing' }))
  await screen.findByRole('region', { name: 'Routines' })
  return api
}

describe('Upcoming routines', () => {
  it('shows schedule, next run, and last status on each row', async () => {
    await renderPanel()
    const section = screen.getByRole('region', { name: 'Routines' })
    expect(section).toBeTruthy()
    const list = within(section as HTMLElement)
    expect(list.getByText('Morning briefing')).toBeTruthy()
    expect(list.getByText('Weekdays at 7:30 AM')).toBeTruthy()
    expect(list.getByText('Last run ok')).toBeTruthy()
    expect(list.getByText('Inbox triage')).toBeTruthy()
    expect(list.getByText('Paused')).toBeTruthy()
    expect(list.getByText('Last run skipped')).toBeTruthy()
  })

  it('uses compact text buttons for each routine action beside the switch', async () => {
    await renderPanel()
    const section = screen.getByRole('region', { name: 'Routines' })
    const row = within(section as HTMLElement)
      .getByText('Morning briefing')
      .closest('.routine-row') as HTMLElement
    for (const name of [
      'Edit Morning briefing',
      'Run Morning briefing now',
      'Delete Morning briefing',
    ]) {
      const button = within(row).getByRole('button', { name })
      expect(button.className).toContain('text-button')
      expect(button.className).toContain('routine-row-action')
      expect(button.getAttribute('data-size')).toBe('sm')
    }
    expect(within(row).getByRole('switch', { name: 'Morning briefing enabled' })).toBeTruthy()
  })

  it('toggles a routine optimistically and rolls back on error', async () => {
    const setRoutineEnabled = vi.fn().mockResolvedValueOnce({
      ok: false as const,
      error:
        'The server denied cron.update: missing scope operator.admin (requires operator.admin)',
    })
    const api = stubApi({ setRoutineEnabled })
    await renderPanel(api)

    const toggle = screen.getByRole('switch', { name: 'Morning briefing enabled' })
    expect(toggle.getAttribute('data-state')).toBe('checked')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('data-state')).toBe('unchecked')
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('missing scope operator.admin'),
    )
    expect(toggle.getAttribute('data-state')).toBe('checked')
    expect(setRoutineEnabled).toHaveBeenCalledWith('r-morning', false)
  })

  it('confirms Run now before calling Classify Server', async () => {
    const runRoutine = vi.fn(async () => ({ ok: true as const }))
    await renderPanel(stubApi({ runRoutine }))

    fireEvent.click(screen.getByRole('button', { name: 'Run Morning briefing now' }))
    expect(screen.getByRole('heading', { name: 'Run Morning briefing now?' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Run now' }))
    await waitFor(() => expect(runRoutine).toHaveBeenCalledWith('r-morning'))
  })

  it('edits the bot from its name in the rail header and shows the new name', async () => {
    await renderPanel()
    const rail = document.querySelector('#bot-info-rail') as HTMLElement
    const name = within(rail).getByRole('heading', { name: 'Briefing' })
    const edit = within(rail).getByRole('button', { name: 'Edit bot' })
    expect(name.parentElement?.contains(edit)).toBe(true)

    fireEvent.click(edit)
    expect(screen.getByRole('heading', { name: 'Edit bot' })).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox', { name: 'Display name' }), {
      target: { value: 'Brief desk' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(within(rail).getByRole('heading', { name: 'Brief desk' })).toBeTruthy(),
    )
    expect(screen.queryByRole('heading', { name: 'Edit bot' })).toBeNull()
  })

  it('deletes only the confirmed routine and leaves the other routine and its switch', async () => {
    const listeners = new Set<(push: AssistantPush) => void>()
    let current: AssistantIndex = { ...index, routines: [...routines] }
    const deleteRoutine = vi.fn(async (id: string) => {
      current = {
        ...current,
        routines: current.routines.filter((routine) => routine.id !== id),
      }
      for (const listener of listeners) listener({ type: 'index', index: current })
      return { ok: true as const }
    })
    const api = stubApi({
      deleteRoutine,
      subscribe: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    })
    await renderPanel(api)
    const list = within(screen.getByRole('region', { name: 'Routines' }) as HTMLElement)
    expect(
      list.getByRole('switch', { name: 'Inbox triage enabled' }).getAttribute('data-state'),
    ).toBe('unchecked')

    fireEvent.click(list.getByRole('button', { name: 'Delete Morning briefing' }))
    expect(deleteRoutine).not.toHaveBeenCalled()
    expect(list.getByText('Morning briefing')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Delete Morning briefing?' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(deleteRoutine).toHaveBeenCalledWith('r-morning'))
    await waitFor(() => expect(list.queryByText('Morning briefing')).toBeNull())
    expect(list.getByText('Inbox triage')).toBeTruthy()
    expect(
      list.getByRole('switch', { name: 'Inbox triage enabled' }).getAttribute('data-state'),
    ).toBe('unchecked')
    expect(list.getByRole('button', { name: 'Run Inbox triage now' })).toBeTruthy()
  })

  it('opens the bot main conversation for a routine row (spec 0018)', async () => {
    const openRoutineSession = vi.fn(async () => ({ ok: true as const, sessionKey: CRON }))
    const openSession = vi.fn(async () => [] as Message[])
    await renderPanel(stubApi({ openRoutineSession, openSession }))

    const section = screen.getByRole('region', { name: 'Routines' })
    const open = within(section as HTMLElement)
      .getByText('Morning briefing')
      .closest('button.routine-row-open')
    expect(open).toBeTruthy()
    fireEvent.click(open as HTMLElement)
    await waitFor(() => expect(openRoutineSession).toHaveBeenCalledWith('r-morning'))
    await waitFor(() => expect(openSession).toHaveBeenCalledWith(MAIN))
  })

  it('shows the refusal when editing a routine fails', async () => {
    const editRoutine = vi.fn().mockResolvedValueOnce({
      ok: false as const,
      error: 'The server denied the update: missing scope operator.admin (requires operator.admin)',
    })
    await renderPanel(stubApi({ editRoutine }))

    fireEvent.click(screen.getByRole('button', { name: 'Edit Morning briefing' }))
    expect(screen.getByRole('heading', { name: 'Edit Morning briefing' })).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Prompt'), { target: { value: 'Brief me shorter' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(editRoutine).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'r-morning',
          name: 'Morning briefing',
          prompt: 'Brief me shorter',
        }),
      ),
    )
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('missing scope operator.admin'),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Edit Morning briefing' })).toBeNull(),
    )
    expect(screen.getByText('Weekdays at 7:30 AM')).toBeTruthy()
  })
})

describe('Upcoming routines for a Classify Server bot', () => {
  const serverRoutine: Routine = {
    id: 'srv-brief',
    name: 'Server brief',
    agentId: 'briefing',
    enabled: true,
    schedule: 'Weekdays at 8:15 AM (Asia/Seoul)',
    cronExpr: null,
    tz: 'Asia/Seoul',
    scheduleKind: 'cron',
    weekly: { days: [1, 2, 3, 4, 5], times: [{ hour: 8, minute: 15 }] },
    nextRunAt: now + 60_000,
    lastStatus: null,
    sessionKey: MAIN,

    prompt: 'Brief me',
  }
  const serverIndex = (list: Routine[]): AssistantIndex => ({
    ...index,
    agents: index.agents.map((agent) => ({ ...agent })),
    sessions: index.sessions.filter((session) => !session.briefing),
    routines: list,
  })
  const serverApi = (list: Routine[], overrides: Partial<AssistantApi> = {}) =>
    stubApi({
      snapshot: vi.fn(async () => ({ index: serverIndex(list), runs: [], subagents: [] })),
      createRoutine: vi.fn(async () => ({ ok: true as const })),
      editRoutine: vi.fn(async () => ({ ok: true as const })),
      deleteRoutine: vi.fn(async () => ({ ok: true as const })),
      ...overrides,
    })

  it('shows no delete buttons when the bot has no routines', async () => {
    await renderPanel(serverApi([]))
    const rail = document.querySelector('#bot-info-rail') as HTMLElement
    expect(within(rail).getByRole('button', { name: 'Edit bot' })).toBeTruthy()
    const section = within(screen.getByRole('region', { name: 'Routines' }) as HTMLElement)
    expect(section.getByText('No routines for this bot.')).toBeTruthy()
    expect(section.queryAllByRole('button', { name: /Delete/ })).toHaveLength(0)
    expect(section.getByRole('button', { name: 'New routine' })).toBeTruthy()
  })

  it('offers New routine with no routines yet and creates one on the server', async () => {
    const api = serverApi([])
    await renderPanel(api)
    expect(screen.getByText('No routines for this bot.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'New routine' }))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Alerts' } })
    fireEvent.change(screen.getByLabelText('Prompt'), { target: { value: 'Check my inbox' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create routine' }))
    await waitFor(() =>
      expect(api.createRoutine).toHaveBeenCalledWith(
        expect.objectContaining({ agentId: 'briefing', name: 'Alerts', prompt: 'Check my inbox' }),
      ),
    )
  })

  it('edits name, prompt, and schedule of a server routine and runs it on the server', async () => {
    const api = serverApi([serverRoutine])
    await renderPanel(api)
    fireEvent.click(screen.getByRole('button', { name: 'Run Server brief now' }))
    expect(screen.getByText(/asks the Classify Server to start this routine now/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Run now' }))
    await waitFor(() => expect(api.runRoutine).toHaveBeenCalledWith('srv-brief'))

    fireEvent.click(screen.getByRole('button', { name: 'Edit Server brief' }))
    expect(screen.getByRole('heading', { name: 'Edit Server brief' })).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Prompt'), { target: { value: 'Brief me shorter' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(api.editRoutine).toHaveBeenCalledWith({
        id: 'srv-brief',
        name: 'Server brief',
        prompt: 'Brief me shorter',
        schedule: { days: [1, 2, 3, 4, 5], times: [{ hour: 8, minute: 15 }] },
      }),
    )
    expect(api.updateRoutineSchedule).not.toHaveBeenCalled()
  })
})
