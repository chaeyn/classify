/** @vitest-environment jsdom */
import type { TeamMemoryEvent } from '@chaeyn/classify-protocol'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ClassifyServerApi, ClassifyServerView } from '../../shared/connection'
import type { TeamMemoryApi, TeamMemoryChangeResult } from '../../shared/teamMemory'
import { TeamMemoryRow } from './TeamMemoryRow'
import { setTeamMemoryApi } from './teamMemoryClient'
import { listToasts, resetToasts } from './toasts'

const EVENT: TeamMemoryEvent = {
  team: 'design-review',
  op: 'add',
  before: null,
  after: 'Workers commit once per step.',
  undone: false,
}

const RESULT: TeamMemoryChangeResult = {
  rules: [],
  tokens: 0,
  cap: 600,
  message: 'msg-team-memory',
}

function connectedTo(features: readonly string[]) {
  const view: ClassifyServerView = {
    reach: { kind: 'address', url: 'http://test-box.example.com:8787' },
    status: { kind: 'connected', features },
  }
  const get = vi.fn(async () => view)
  const classifyServer: Partial<ClassifyServerApi> = {
    get,
    onChange: () => () => undefined,
  }
  Object.defineProperty(window, 'classify', {
    value: { connection: { classifyServer } },
    configurable: true,
    writable: true,
  })
  return get
}

function teamApi(change: TeamMemoryApi['change']): TeamMemoryApi {
  const api = {
    read: vi.fn(async () => ({ ok: true as const, value: { rules: [], tokens: 0, cap: 600 } })),
    change: vi.fn(change),
  } satisfies TeamMemoryApi
  setTeamMemoryApi(api)
  return api
}

function renderRow(event: TeamMemoryEvent = EVENT) {
  render(
    <TeamMemoryRow
      id="msg-team-memory"
      text="Scout added a team rule: Workers commit once per step."
      event={event}
    />,
  )
}

afterEach(() => {
  cleanup()
  setTeamMemoryApi(null)
  resetToasts()
  Reflect.deleteProperty(window, 'classify')
})

describe('team memory thread row', () => {
  it('shows the change and undoes it through team.memory.change', async () => {
    const api = teamApi(async () => ({ ok: true, value: RESULT }))
    renderRow()
    expect(screen.getByText('Scout added a team rule: Workers commit once per step.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(await screen.findByText('Undone')).toBeTruthy()
    expect(api.change).toHaveBeenCalledWith('design-review', {
      op: 'undo',
      message: 'msg-team-memory',
    })
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it('shows no Undo action once the row is undone', () => {
    teamApi(async () => ({ ok: true, value: RESULT }))
    renderRow({ ...EVENT, undone: true })
    expect(screen.getByText('Undone')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it('shows the update notice when the server turns out to be older', async () => {
    const missing = { side: 'server' as const, feature: 'team.memory.change' }
    teamApi(async () => ({
      ok: false,
      code: 'outdated',
      error: 'This needs a newer Classify Server. Update Classify Server.',
      missing,
    }))
    renderRow()
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(
      await screen.findByText('This needs a newer Classify Server. Update Classify Server.'),
    ).toBeTruthy()
    expect(listToasts()).toEqual([])
  })

  it('reports a failed undo in a toast and keeps the button', async () => {
    teamApi(async () => ({ ok: false, code: 'conflict', error: 'This rule changed since.' }))
    renderRow()
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await vi.waitFor(() =>
      expect(listToasts().map((toast) => toast.message)).toEqual([
        'Couldn’t undo the team rule: This rule changed since.',
      ]),
    )
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy()
  })

  it('hides Undo when the server does not list team.memory.change', async () => {
    const get = connectedTo([])
    const api = teamApi(async () => ({ ok: true, value: RESULT }))
    renderRow()
    await vi.waitFor(() => expect(get).toHaveBeenCalled())
    expect(screen.getByText('Scout added a team rule: Workers commit once per step.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    expect(api.change).not.toHaveBeenCalled()
  })
})
