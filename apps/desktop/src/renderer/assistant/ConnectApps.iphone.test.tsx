// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ServerConnectInput, ServerConnectorsApi } from '../../shared/server-connectors'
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
  delete (globalThis as { __classifyThisMac?: string }).__classifyThisMac
})

function mount(): ServerConnectInput[] {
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
  return connects
}

async function openIphone() {
  const card = (await screen.findByText('iPhone')).closest('article')
  if (!card) throw new Error('no iPhone card')
  fireEvent.click(within(card).getByRole('button', { name: 'iPhone' }))
  await screen.findByRole('heading', { name: 'iPhone', level: 3 })
}

describe('Connect apps, iPhone', () => {
  it('connects the iPhone on this Mac with one button and shows what iph doctor reported', async () => {
    const connects = mount()
    await openIphone()
    expect(
      screen.queryByRole('button', { name: 'Use an app-specific password instead' }),
    ).toBeNull()
    expect(screen.queryByLabelText('Computer the iPhone plugs into')).toBeNull()
    expect(screen.getByText(/Plug the iPhone into Test Mac by USB once and tap Trust/)).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: 'Connect the iPhone on Test Mac' }))
    await waitFor(() => expect(connects).toHaveLength(1))
    expect(connects[0]).toEqual({
      connector: 'iphone',
      label: 'test-mac',
      plugin: 'iphone',
      fields: [{ field: 'host', value: 'dev-test-mac' }],
    })
    await waitFor(() =>
      expect(document.querySelector('.connect-apps-access')?.textContent).toMatch(
        /The iPhone on Test Mac is ready by USB\./,
      ),
    )
  })

  it('asks to open Maru on the Mac when this computer cannot reach it', async () => {
    ;(globalThis as { __classifyThisMac?: string }).__classifyThisMac = 'none'
    const connects = mount()
    await openIphone()
    expect(
      screen.getByText('Open Classify on the Mac the iPhone plugs into, and connect it there.'),
    ).toBeTruthy()
    const button = screen.getByRole('button', { name: 'Connect iPhone' })
    expect(button.hasAttribute('disabled')).toBe(true)
    expect(connects).toEqual([])
  })
})
