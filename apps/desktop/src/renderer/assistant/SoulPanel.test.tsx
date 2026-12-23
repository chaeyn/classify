/** @vitest-environment jsdom */
import * as Tooltip from '@radix-ui/react-tooltip'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { ClassifyServerApi, ClassifyServerView } from '../../shared/connection'
import type { SoulApi } from '../../shared/soul'
import { SoulChangeRow } from './SoulChangeRow'
import { SoulPanel } from './SoulPanel'
import { createFakeSoulApi, setSoulApi } from './soulClient'

function connectedTo(features: readonly string[]) {
  const view: ClassifyServerView = {
    reach: { kind: 'address', url: 'http://test-box.example.com:8787' },
    status: { kind: 'connected', features },
  }
  const classifyServer: Partial<ClassifyServerApi> = {
    get: async () => view,
    onChange: () => () => undefined,
  }
  Object.defineProperty(window, 'classify', {
    value: { connection: { classifyServer } },
    configurable: true,
    writable: true,
  })
}

afterEach(() => {
  cleanup()
  setSoulApi(null)
  Reflect.deleteProperty(window, 'classify')
})

describe('SOUL tab', () => {
  it('shows each section, the size, and the history, and reverts an applied change', async () => {
    const api = createFakeSoulApi()
    setSoulApi(api)
    render(<SoulPanel bot="bot-1" />)
    expect(await screen.findAllByText('How I work')).not.toHaveLength(0)
    expect(screen.getByText(/School assignments/)).toBeTruthy()
    expect(screen.getByText(/of 4096 bytes/)).toBeTruthy()
    expect(screen.getByText(/Waits for approval/)).toBeTruthy()
    const [revert] = screen.getAllByRole('button', { name: 'Revert' })
    if (!revert) throw new Error('no Revert button')
    fireEvent.click(revert)
    expect(await screen.findByText(/revert, Applied/)).toBeTruthy()
    const after = await api.get('bot-1')
    expect(after.ok && after.value.changes.find((row) => row.id === 'soul-2')?.status).toBe(
      'reverted',
    )
  })

  it('approves a change that waits for approval', async () => {
    const api = createFakeSoulApi()
    setSoulApi(api)
    render(<SoulPanel bot="bot-1" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }))
    expect(await screen.findByText(/Classify\/Operations\/ in the vault/)).toBeTruthy()
  })

  it('opens the unified diff dialog from a history row', async () => {
    setSoulApi(createFakeSoulApi())
    render(
      <Tooltip.Provider>
        <SoulPanel bot="bot-1" />
      </Tooltip.Provider>,
    )
    const viewButtons = await screen.findAllByRole('button', { name: 'View' })
    expect(viewButtons).toHaveLength(3)
    const [, howView, roleView] = viewButtons
    if (!howView || !roleView) throw new Error('missing View buttons')
    fireEvent.click(howView)
    expect(await screen.findByText('SOUL: How I work')).toBeTruthy()
    expect(screen.getByLabelText('1 added, 1 removed')).toBeTruthy()
    expect(document.querySelector('del mark')?.textContent).toBe('at the end')
    expect(document.querySelector('ins mark')?.textContent).toBe('first')
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    fireEvent.click(roleView)
    expect(await screen.findByText('SOUL: Role')).toBeTruthy()
    expect(screen.getByLabelText('1 added, 0 removed')).toBeTruthy()
    expect(document.querySelectorAll('.soul-diff-line[data-kind="added"]')).toHaveLength(1)
    expect(document.querySelector('.soul-diff-body')?.textContent).not.toContain('Empty')
  })

  it('shows the update notice without asking a server that does not list bot.soul.get', async () => {
    connectedTo(['hello', 'app.version', 'bot.list'])
    const asked: string[] = []
    const api = createFakeSoulApi()
    const watched: SoulApi = {
      ...api,
      get: (bot) => {
        asked.push(bot)
        return api.get(bot)
      },
    }
    setSoulApi(watched)
    render(<SoulPanel bot="bot-1" />)
    expect(
      await screen.findByText('This needs a newer Classify Server. Update Classify Server.'),
    ).toBeTruthy()
    expect(asked).toEqual([])
  })
})

describe('SOUL change row', () => {
  it('shows the change with View and Revert, opens a unified diff, and toggles full view', async () => {
    setSoulApi(createFakeSoulApi())
    render(
      <Tooltip.Provider>
        <SoulChangeRow
          event={{ bot: 'bot-1', change: 'soul-2', section: 'how-i-work', status: 'applied' }}
        />
      </Tooltip.Provider>,
    )
    expect(screen.getByText('Updated SOUL: How I work')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Revert' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'View' }))
    expect(await screen.findByLabelText('1 added, 1 removed')).toBeTruthy()
    expect(document.querySelector('del mark')?.textContent).toBe('at the end')
    expect(document.querySelector('ins mark')?.textContent).toBe('first')
    fireEvent.click(screen.getByRole('button', { name: 'Before / After' }))
    expect(screen.getByText('Before')).toBeTruthy()
    expect(screen.getByText('After')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Diff' }))
    expect(document.querySelector('.soul-diff-lines')).toBeTruthy()
  })

  it('expands collapsed unchanged lines on click', async () => {
    const api = createFakeSoulApi()
    const longBefore = ['Line 1', 'Line 2', 'Line 3', 'Line 4', 'Line 5', 'Line 6', 'Old end'].join(
      '\n',
    )
    const longAfter = ['Line 1', 'Line 2', 'Line 3', 'Line 4', 'Line 5', 'Line 6', 'New end'].join(
      '\n',
    )
    setSoulApi({
      ...api,
      async get(bot) {
        const res = await api.get(bot)
        if (!res.ok) return res
        return {
          ok: true,
          value: {
            ...res.value,
            changes: res.value.changes.map((row) =>
              row.id === 'soul-2' ? { ...row, before: longBefore, after: longAfter } : row,
            ),
          },
        }
      },
    })
    render(
      <Tooltip.Provider>
        <SoulChangeRow
          event={{ bot: 'bot-1', change: 'soul-2', section: 'how-i-work', status: 'applied' }}
        />
      </Tooltip.Provider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'View' }))
    const expand = await screen.findByRole('button', { name: '4 unchanged lines' })
    expect(screen.queryByText('Line 1')).toBeNull()
    fireEvent.click(expand)
    expect(screen.getByText('Line 1')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '4 unchanged lines' })).toBeNull()
  })

  it('offers no Revert on a change that waits for approval', () => {
    setSoulApi(createFakeSoulApi())
    render(
      <SoulChangeRow
        event={{ bot: 'bot-1', change: 'soul-3', section: 'outputs', status: 'pending' }}
      />,
    )
    expect(screen.getByText('SOUL change waits for approval: Where my outputs live')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Revert' })).toBeNull()
  })

  it('keeps already-stored reverted and declined change rows readable', () => {
    setSoulApi(createFakeSoulApi())
    const { rerender } = render(
      <SoulChangeRow
        event={{ bot: 'bot-1', change: 'soul-2', section: 'how-i-work', status: 'reverted' }}
      />,
    )
    expect(screen.getByText('Reverted SOUL: How I work')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'View' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Revert' })).toBeNull()

    rerender(
      <SoulChangeRow
        event={{ bot: 'bot-1', change: 'soul-3', section: 'outputs', status: 'rejected' }}
      />,
    )
    expect(screen.getByText('Declined SOUL change: Where my outputs live')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'View' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Revert' })).toBeNull()
  })
})
