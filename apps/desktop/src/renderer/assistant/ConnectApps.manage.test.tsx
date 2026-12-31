// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ServerConnectorsApi, ServerConnectorsSnapshot } from '../../shared/server-connectors'
import type { ConnectAppsTarget } from './connectAppsNav'
import { ConnectAppsDialog } from './ConnectApps'
import { createFakeConnectors } from './fakeConnectors'
import { UiProvider } from './ui'

vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
)

afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
})

function mount(target: ConnectAppsTarget | null = null, api = createFakeConnectors()) {
  render(
    <UiProvider container={document.body}>
      <ConnectAppsDialog api={api} open target={target} onOpenChange={() => undefined} />
    </UiProvider>,
  )
  return api
}

async function openApp(name: string) {
  fireEvent.click(await screen.findByRole('button', { name }))
  return await screen.findByRole('region', { name: 'Accounts' })
}

function at<T>(items: readonly T[], index: number): T {
  const item = items[index]
  if (item === undefined) throw new Error(`no item at ${String(index)}`)
  return item
}

async function snapshotOf(api: ServerConnectorsApi) {
  const snapshot = await api.snapshot()
  if (snapshot.state !== 'ready') throw new Error('not ready')
  return snapshot.connectors
}

function withWikiIcon(icon: string | null): ServerConnectorsApi {
  const base = createFakeConnectors()
  const marked = (snapshot: ServerConnectorsSnapshot): ServerConnectorsSnapshot =>
    snapshot.state === 'ready'
      ? {
          ...snapshot,
          connectors: snapshot.connectors.map((connector) =>
            connector.id === 'wiki' ? { ...connector, icon } : connector,
          ),
        }
      : snapshot
  return {
    ...base,
    snapshot: async () => marked(await base.snapshot()),
    onChange: (listener) => base.onChange((snapshot) => listener(marked(snapshot))),
  }
}

describe('Connect apps, managing an app', () => {
  it('names each account by its email and adds a second account from the app page', async () => {
    const api = mount()
    const accounts = await openApp('Notes')
    const rows = within(accounts).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect(within(at(rows, 0)).getByText('work@example.com')).toBeTruthy()
    expect(within(at(rows, 0)).getByText('Default')).toBeTruthy()
    expect(within(at(rows, 1)).getByText('Notes')).toBeTruthy()
    expect(within(at(rows, 1)).getByText('Needs sign-in')).toBeTruthy()

    fireEvent.click(within(accounts).getByRole('button', { name: 'Add Notes account' }))
    fireEvent.change(await within(accounts).findByPlaceholderText('work'), {
      target: { value: 'school' },
    })
    await act(async () => {
      fireEvent.click(within(accounts).getByRole('button', { name: 'Sign in' }))
    })
    await waitFor(() => expect(within(accounts).getAllByRole('listitem')).toHaveLength(3))
    expect(within(accounts).getByText('notes/school')).toBeTruthy()
    const notes = (await snapshotOf(api)).find((connector) => connector.id === 'notes')
    expect(notes?.connections.map((connection) => connection.label)).toEqual([
      'work',
      'personal',
      'school',
    ])
  })

  it('lists a failing app first with its reason and signs in again on the failing row', async () => {
    mount({ view: 'connected' })
    const first = at(await screen.findAllByRole('article'), 0)
    expect(within(first).getByRole('status').textContent).toMatch(
      /Needs permission|Needs sign-in|Error/,
    )
    const chat = screen.getByRole('button', { name: 'Team chat' }).closest('article')
    if (!chat) throw new Error('no Team chat card')
    expect(within(chat).getByRole('status').textContent).toContain(
      'The server did not answer in 30 seconds.',
    )
    const titles = screen.getAllByRole('article').map((card) => card.textContent ?? '')
    const firstOk = titles.findIndex((text) => !/Needs|Error/.test(text))
    expect(titles.slice(0, firstOk).every((text) => /Needs|Error/.test(text))).toBe(true)

    fireEvent.click(within(chat).getByRole('button', { name: 'Team chat' }))
    const accounts = await screen.findByRole('region', { name: 'Accounts' })
    const row = within(accounts).getByRole('listitem')
    expect(row.getAttribute('data-focused')).toBe('true')
    expect(within(row).getByText('Error')).toBeTruthy()
    fireEvent.click(within(row).getByRole('button', { name: 'Sign in again chat/work' }))
    await act(async () => {
      fireEvent.click(await within(accounts).findByRole('button', { name: 'Sign in' }))
    })
    await waitFor(() => expect(within(accounts).getByText('Connected')).toBeTruthy())
    expect(within(accounts).queryByText('Error')).toBeNull()
  })

  it('opens the app on the failing row from a connection target', async () => {
    mount({ connection: 'chat-work' })
    const accounts = await screen.findByRole('region', { name: 'Accounts' })
    const row = within(accounts).getByRole('listitem')
    expect(row.getAttribute('data-focused')).toBe('true')
    expect(row.getAttribute('aria-label')).toContain('chat/work')
  })

  it('renames, makes default, and signs out a connection', async () => {
    const api = mount()
    const accounts = await openApp('Google Drive')
    const row = at(within(accounts).getAllByRole('listitem'), 0)
    fireEvent.keyDown(within(row).getByRole('button', { name: 'Actions for drive/school' }), {
      key: 'ArrowDown',
    })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }))
    const label = within(row).getByLabelText('Label')
    fireEvent.change(label, { target: { value: 'campus' } })
    await act(async () => {
      fireEvent.click(within(row).getByRole('button', { name: 'Save' }))
    })
    await waitFor(async () => {
      const drive = (await snapshotOf(api)).find((connector) => connector.id === 'drive')
      expect(drive?.connections[0]?.label).toBe('campus')
    })

    fireEvent.keyDown(within(row).getByRole('button', { name: 'Actions for drive/campus' }), {
      key: 'ArrowDown',
    })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Sign out' }))
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }))
    })
    await waitFor(async () => {
      const drive = (await snapshotOf(api)).find((connector) => connector.id === 'drive')
      expect(drive?.connections).toEqual([])
    })
  })

  it('folds the tools under one summary and saves a rule change at once', async () => {
    const api = mount()
    await openApp('Notes')
    const permissions = await screen.findByRole('region', { name: 'Permissions' })
    const toggle = within(permissions).getByRole('button', { name: /^Permissions/ })
    expect(toggle.textContent).toContain('1 Read, 1 Write, 1 Send, 1 Irreversible')
    expect(within(permissions).queryByRole('combobox')).toBeNull()
    fireEvent.click(toggle)
    const read = within(permissions).getByRole('combobox', {
      name: 'Rule for every Read tool in Notes',
    })
    expect((read as HTMLSelectElement).value).toBe('read')
    expect(within(permissions).getByText('Irreversible · 1 tool')).toBeTruthy()
    expect(within(permissions).queryByRole('combobox', { name: 'Rule for create page' })).toBeNull()
    fireEvent.click(within(permissions).getByRole('button', { name: 'Each tool' }))
    const rule = within(permissions).getByRole('combobox', { name: 'Rule for create page' })
    expect((rule as HTMLSelectElement).value).toBe('write')
    await act(async () => {
      fireEvent.change(rule, { target: { value: 'send' } })
    })
    await waitFor(() => expect(within(permissions).getByText('Send · 2 tools')).toBeTruthy())
    expect(within(permissions).queryByText(/^Write ·/)).toBeNull()
    const notes = (await snapshotOf(api)).find((connector) => connector.id === 'notes')
    const tool = notes?.connections[0]?.tools.find((item) => item.name === 'create_page')
    expect(tool).toMatchObject({ effect: 'send', chosen: true })
  })

  it('draws a custom connector with the icon the server stored, on its row and its page', async () => {
    const icon = 'data:image/png;base64,iVBORw0KGgo='
    mount({ view: 'connected' }, withWikiIcon(icon))
    const row = await screen.findByRole('button', { name: 'Team wiki' })
    expect(row.querySelector('img')?.getAttribute('src')).toBe(icon)
    expect(row.querySelector('.app-mark-fallback')).toBeNull()

    fireEvent.click(row)
    await waitFor(() =>
      expect(
        document.querySelector('[data-view=detail] .connect-apps-hero img')?.getAttribute('src'),
      ).toBe(icon),
    )
  })

  it('draws a letter for a custom connector with no stored icon', async () => {
    mount({ view: 'connected' }, withWikiIcon(null))
    const row = await screen.findByRole('button', { name: 'Team wiki' })
    expect(row.querySelector('img')).toBeNull()
    expect(row.querySelector('.app-mark-fallback')?.textContent).toBe('W')
  })

  it('adds a custom connector from the store and lists it', async () => {
    const api = mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Add a custom connector' }))
    fireEvent.change(await screen.findByPlaceholderText('Team wiki'), {
      target: { value: 'Study notes' },
    })
    fireEvent.change(screen.getByPlaceholderText(/^https:\/\//), {
      target: { value: 'https://study.example.com/mcp' },
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add connector' }))
    })
    expect(await screen.findByRole('button', { name: 'Study notes' })).toBeTruthy()
    const added = (await snapshotOf(api)).find((connector) => connector.title === 'Study notes')
    expect(added?.plugin).toBeNull()
  })

  it('lists the Docs, Sheets, and Slides MCP connections and scopes when the switch is on', async () => {
    vi.stubEnv('CLASSIFY_GOOGLE_MCP', '1')
    const api = createFakeConnectors()
    const connectors = await snapshotOf(api)
    const expected = [
      ['docs-mcp', 'Google Docs', 'documents', 'google-docs'],
      ['sheets-mcp', 'Google Sheets', 'spreadsheets', 'google-sheets'],
      ['slides-mcp', 'Google Slides', 'presentations', 'google-slides'],
    ] as const
    for (const [id, title, scope, plugin] of expected) {
      const connector = connectors.find((item) => item.id === id)
      expect(connector).toMatchObject({
        title: `${title} (Google MCP)`,
        plugin,
        target: `https://${id.replace('-mcp', '')}mcp.googleapis.com/mcp/v1self`,
        auth: 'oauth',
      })
      expect(connector?.connections[0]).toMatchObject({ account: 'school@example.com' })
      expect(connector?.connections[0]?.scopes).toContain(
        `https://www.googleapis.com/auth/${scope}`,
      )
    }
    mount(null, api)
    fireEvent.click(await screen.findByRole('button', { name: /connected/ }))
    expect(await screen.findByRole('button', { name: 'Google Docs' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Google Sheets' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Google Slides' })).toBeTruthy()
  })

  it('shows the waiting status and pending primary button in one footer row while signing in', async () => {
    const cancel = vi.fn(async () => undefined)
    const base = createFakeConnectors()
    const api: ServerConnectorsApi = {
      ...base,
      connect: () => new Promise(() => undefined),
      cancel,
    }
    mount(null, api)
    const accounts = await openApp('Google Drive')
    fireEvent.click(within(accounts).getByRole('button', { name: 'Add Google Drive account' }))
    const form = accounts.querySelector('form.connector-signin')
    if (!(form instanceof HTMLFormElement)) throw new Error('no sign-in form')
    const signIn = within(form).getByRole('button', { name: 'Sign in' })
    expect(signIn.getAttribute('aria-busy')).toBeNull()
    expect(signIn.querySelector('.spinner')).toBeNull()

    fireEvent.click(signIn)
    const waiting = await within(form).findByRole('button', { name: 'Waiting for browser…' })
    expect(waiting.getAttribute('data-variant')).toBe('primary')
    expect(waiting.getAttribute('aria-busy')).toBe('true')
    expect(waiting.hasAttribute('disabled')).toBe(true)
    expect(waiting.querySelector('.spinner')).not.toBeNull()

    const status = within(form).getByRole('status')
    expect(status.textContent).toBe('Finish signing in to Google Drive in your browser…')
    const footer = form.querySelector('.connector-signin-footer')
    expect(footer).not.toBeNull()
    expect(footer?.contains(status)).toBe(true)
    expect(footer?.contains(waiting)).toBe(true)
    expect(footer?.contains(within(form).getByRole('button', { name: 'Cancel' }))).toBe(true)

    fireEvent.click(within(form).getByRole('button', { name: 'Cancel' }))
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(accounts.querySelector('form.connector-signin')).toBeNull()
  })
})
