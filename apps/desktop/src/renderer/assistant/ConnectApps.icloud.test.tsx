// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ServerConnectInput, ServerConnectorsApi } from '../../shared/server-connectors'
import { ConnectAppsDialog } from './ConnectApps'
import { macLabel } from './connect-apps'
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
  delete (globalThis as { __classifyThisMac?: string }).__classifyThisMac
})

function mount(): { api: ServerConnectorsApi; connects: ServerConnectInput[] } {
  const fake = createFakeConnectors()
  const connects: ServerConnectInput[] = []
  const api: ServerConnectorsApi = {
    ...fake,
    connect: (input) => {
      connects.push(input)
      return fake.connect(input)
    },
  }
  render(
    <UiProvider container={document.body}>
      <ConnectAppsDialog api={api} open onOpenChange={() => undefined} />
    </UiProvider>,
  )
  return { api, connects }
}

async function openICloud() {
  const card = (await screen.findByText('iCloud')).closest('article')
  if (!card) throw new Error('no iCloud card')
  fireEvent.click(within(card).getByRole('button', { name: 'iCloud' }))
  await screen.findByRole('heading', { name: 'iCloud', level: 3 })
}

describe('Connect apps, iCloud on a Mac', () => {
  it('preselects This Mac with one button, no password, and the rest folded', async () => {
    const { connects } = mount()
    await openICloud()
    expect(screen.queryByRole('radiogroup')).toBeNull()
    expect(screen.getByText('iCloud Mail, Calendar, Reminders, and Contacts.')).toBeTruthy()
    expect(
      screen.getByRole('button', { name: 'Use an app-specific password instead' }),
    ).toBeTruthy()
    expect(screen.queryByLabelText('App-specific password', { selector: 'input' })).toBeNull()
    const includes = screen.getByRole('region', { name: 'Includes' })
    const shown = within(includes).getByRole('button', { name: /^Includes/ })
    expect(shown.getAttribute('aria-expanded')).toBe('false')
    expect(shown.textContent).toContain('Mail, Calendar, Reminders, Contacts')
    expect(within(includes).queryByRole('listitem')).toBeNull()
    const information = screen.getByRole('region', { name: 'Information' })
    expect(within(information).getByRole('button').getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText(/search Contacts\.$/)).toBeNull()
    fireEvent.click(shown)
    expect(
      within(includes)
        .getAllByRole('listitem')
        .map((item) => item.textContent?.trim()),
    ).toEqual(['Mail', 'Calendar', 'Reminders', 'Contacts'])
    fireEvent.click(screen.getByRole('button', { name: 'Allow iCloud on Test Mac' }))
    await waitFor(() => expect(connects).toHaveLength(1))
    expect(connects[0]).toEqual({
      connector: 'icloud-mac',
      label: 'test-mac',
      plugin: 'icloud',
      fields: [{ field: 'mac', value: 'dev-test-mac' }],
    })
    await waitFor(() =>
      expect(document.querySelector('.connect-apps-access')?.textContent).toMatch(
        /Contacts denied/,
      ),
    )
  })

  it('keeps the app-specific password as the other way, with its help folded by the field', async () => {
    const { connects } = mount()
    await openICloud()
    fireEvent.click(screen.getByRole('button', { name: 'Use an app-specific password instead' }))
    expect(screen.getByText('Works when the Mac is off.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Use this Mac instead' })).toBeTruthy()
    expect(screen.queryByText(/App-Specific Passwords, and make one/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'How do I get this?' }))
    expect(screen.getByText(/open Sign-In and Security, then App-Specific Passwords/)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'appleid.apple.com' }).getAttribute('href')).toBe(
      'https://appleid.apple.com',
    )
    fireEvent.change(screen.getByLabelText('Apple ID email'), {
      target: { value: 'test@example.com' },
    })
    fireEvent.change(screen.getByLabelText('App-specific password', { selector: 'input' }), {
      target: { value: 'abcd-efgh-ijkl-mnop' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Connect iCloud' }))
    await waitFor(() => expect(connects).toHaveLength(1))
    expect(connects[0]?.connector).toBe('icloud')
    expect(connects[0]?.label).toBe('primary')
  })

  it('shows only the password way when this app is not on a Mac the server can reach', async () => {
    ;(globalThis as { __classifyThisMac?: string }).__classifyThisMac = 'none'
    mount()
    await openICloud()
    expect(await screen.findByLabelText('Apple ID email')).toBeTruthy()
    expect(
      screen.queryByRole('button', { name: 'Use an app-specific password instead' }),
    ).toBeNull()
    expect(screen.queryByRole('button', { name: 'Use this Mac instead' })).toBeNull()
    expect(screen.queryByText('Works when the Mac is off.')).toBeNull()
    expect(screen.getByRole('button', { name: 'How do I get this?' })).toBeTruthy()
  })

  it('folds permissions by part and moves every tool of one effect in a part at once', async () => {
    const { api } = mount()
    await openICloud()
    fireEvent.click(screen.getByRole('button', { name: 'Allow iCloud on Test Mac' }))
    const permissions = await screen.findByRole('region', { name: 'Permissions' })
    const toggle = within(permissions).getByRole('button', { name: /^Permissions/ })
    expect(toggle.textContent).toContain('10 Read, 9 Write, 1 Send, 3 Irreversible')
    for (const name of ['Permissions', 'Includes', 'Information']) {
      const section = screen.getByRole('region', { name })
      expect(within(section).getAllByRole('button')[0]?.getAttribute('aria-expanded')).toBe('false')
    }
    expect(screen.queryByText(/through macOS, with no password/)).toBeNull()
    fireEvent.click(toggle)
    const parts = within(permissions)
      .getAllByRole('button')
      .filter((button) => button !== toggle)
      .map((button) => button.textContent)
    expect(parts).toEqual([
      'Mail3 Read, 3 Write, 1 Send, 1 Irreversible',
      'Calendar3 Read, 2 Write, 1 Irreversible',
      'Reminders2 Read, 2 Write',
      'Contacts2 Read, 2 Write, 1 Irreversible',
    ])
    fireEvent.click(within(permissions).getByRole('button', { name: /^Mail/ }))
    const mail = within(permissions).getByRole('region', { name: 'iCloud on a Mac Mail' })
    await act(async () => {
      fireEvent.change(
        within(mail).getByRole('combobox', { name: 'Rule for every Write tool in Mail' }),
        { target: { value: 'irreversible' } },
      )
    })
    await waitFor(() => expect(within(mail).getByText('Irreversible · 4 tools')).toBeTruthy())
    const snapshot = await api.snapshot()
    if (snapshot.state !== 'ready') throw new Error('not ready')
    const tools = snapshot.connectors.find((item) => item.id === 'icloud-mac')?.connections[0]
      ?.tools
    const effect = (name: string) => tools?.find((item) => item.name === name)?.effect
    expect(['mark', 'move', 'create_draft'].map((verb) => effect(`icloud_mail_${verb}`))).toEqual([
      'irreversible',
      'irreversible',
      'irreversible',
    ])
    expect(effect('icloud_calendar_create_event')).toBe('write')
    fireEvent.click(within(mail).getByRole('button', { name: 'Each tool' }))
    const each = within(mail).getByRole('combobox', { name: 'Rule for icloud mail mark' })
    expect((each as HTMLSelectElement).value).toBe('irreversible')
  })

  it('names a Mac connection after the Mac', () => {
    expect(macLabel('Test Mac')).toBe('test-mac')
    expect(macLabel('  Mac mini (2)  ')).toBe('mac-mini-2')
    expect(macLabel('맥')).toBe('this-mac')
  })
})
