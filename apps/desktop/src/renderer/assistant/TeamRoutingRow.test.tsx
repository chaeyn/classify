/** @vitest-environment jsdom */
import type { TeamRoutingEvent, TeamRoutingOp } from '@chaeyn/classify-protocol'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ClassifyServerApi, ClassifyServerView } from '../../shared/connection'
import type { TeamRoutingApi, TeamRoutingChangeResult } from '../../shared/teamRoutingAdmin'
import { TeamRoutingRow } from './TeamRoutingRow'
import { setTeamRoutingApi } from './teamRoutingClient'
import { listToasts, resetToasts } from './toasts'

const EVENT: TeamRoutingEvent = {
  team: 'design-review',
  op: 'add',
  before: [],
  after: [{ about: 'invoice questions', bot: 'ada', learned: false }],
  undone: false,
}

const RESULT: TeamRoutingChangeResult = {
  rules: [],
  tokens: 0,
  cap: 600,
  max: 20,
  message: 'msg-team-routing',
}

const LEARN_TEXT =
  'Learned a routing rule: Posts like "upload a beta" are answered by Classify Release'
const ADD_TEXT = 'Scout added a routing rule: Posts like "invoice questions" are answered by Ada'

const TEXTS: readonly [TeamRoutingOp, string][] = [
  ['add', 'Scout added a routing rule: Posts like "invoice questions" are answered by Ada'],
  [
    'edit',
    'Scout changed a routing rule: Posts like "upload a beta" are answered by Ada -> Posts like "upload a beta" are answered by Classify Release',
  ],
  ['remove', 'Scout removed a routing rule: Posts like "upload a beta" are answered by Ada'],
  ['clear', 'Scout cleared all routing rules'],
]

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

function routingApi(change: TeamRoutingApi['change']): TeamRoutingApi {
  const api = {
    read: vi.fn(async () => ({
      ok: true as const,
      value: { rules: [], tokens: 0, cap: 600, max: 20 },
    })),
    change: vi.fn(change),
  } satisfies TeamRoutingApi
  setTeamRoutingApi(api)
  return api
}

function renderRow(event: TeamRoutingEvent = EVENT, text = ADD_TEXT) {
  render(<TeamRoutingRow id="msg-team-routing" text={text} event={event} />)
}

afterEach(() => {
  cleanup()
  setTeamRoutingApi(null)
  resetToasts()
  Reflect.deleteProperty(window, 'classify')
})

describe('team routing thread row', () => {
  it.each(TEXTS)('shows the %s row text', (op, text) => {
    routingApi(async () => ({ ok: true, value: RESULT }))
    renderRow({ ...EVENT, op }, text)
    expect(screen.getByText(text)).toBeTruthy()
  })

  it('does not render an automatically learned rule row', () => {
    routingApi(async () => ({ ok: true, value: RESULT }))
    const { container } = render(
      <TeamRoutingRow id="msg-team-routing" text={LEARN_TEXT} event={{ ...EVENT, op: 'learn' }} />,
    )
    expect(container.textContent).toBe('')
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it('shows the change and undoes it through team.routing.change', async () => {
    const api = routingApi(async () => ({ ok: true, value: RESULT }))
    renderRow()
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(await screen.findByText('Undone')).toBeTruthy()
    expect(api.change).toHaveBeenCalledWith('design-review', {
      op: 'undo',
      message: 'msg-team-routing',
    })
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it('shows no Undo action once the row is undone', () => {
    routingApi(async () => ({ ok: true, value: RESULT }))
    renderRow({ ...EVENT, undone: true })
    expect(screen.getByText('Undone')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it('reports a refused undo in a toast and keeps the button', async () => {
    routingApi(async () => ({ ok: false, code: 'conflict', error: 'This rule changed since.' }))
    renderRow()
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await vi.waitFor(() =>
      expect(listToasts().map((toast) => toast.message)).toEqual([
        'Couldn’t undo the routing rule: This rule changed since.',
      ]),
    )
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy()
  })

  it('shows the update notice when the server turns out to be older', async () => {
    const missing = { side: 'server' as const, feature: 'team.routing.change' }
    routingApi(async () => ({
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

  it('hides Undo when the server does not list team.routing.change', async () => {
    const get = connectedTo([])
    const api = routingApi(async () => ({ ok: true, value: RESULT }))
    renderRow()
    await vi.waitFor(() => expect(get).toHaveBeenCalled())
    expect(screen.getByText(ADD_TEXT)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    expect(api.change).not.toHaveBeenCalled()
  })
})
