// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConnectAppsDialog } from './ConnectApps'
import { CONNECT_APPS_EMPTY_MESSAGE } from './connect-apps-empty'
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

function mount(api = createFakeConnectors()) {
  render(
    <UiProvider container={document.body}>
      <ConnectAppsDialog api={api} open onOpenChange={() => undefined} />
    </UiProvider>,
  )
}

describe('Connect apps layout', () => {
  it('uses colour logos for Design and the connected count', async () => {
    mount()
    const design = (await screen.findByText('Design')).closest('article')
    expect(design?.querySelector('svg.app-mark-logo')).not.toBeNull()
    expect(design?.querySelector('svg.app-mark:not(.app-mark-logo)')).toBeNull()
    const stack = document.querySelector('.connect-apps-stack')
    expect(stack?.querySelector('svg.app-mark-logo')).not.toBeNull()
    expect(stack?.querySelector('svg.app-mark:not(.app-mark-logo)')).toBeNull()
  })

  it('uses a colour logo for Team chat and one close control', async () => {
    mount()
    const chat = (await screen.findByText('Team chat')).closest('article')
    expect(chat?.querySelector('svg.app-mark-logo')).not.toBeNull()
    expect(screen.getAllByRole('button', { name: 'Close' })).toHaveLength(1)
    expect(screen.queryByRole('button', { name: 'Close' })?.textContent).toBe('')
  })

  it('lists an app that is not recommended under All apps', async () => {
    mount()
    const all = await screen.findByRole('region', { name: 'All apps' })
    expect(within(all).getByText('Flow')).toBeTruthy()
    const recommended = screen.getByRole('region', { name: 'Recommended for you' })
    expect(within(recommended).queryByText('Flow')).toBeNull()
  })

  it('keeps an empty category message instead of collapsing', async () => {
    mount()
    await screen.findByRole('heading', { name: 'Connect apps' })
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    expect(await screen.findByText(CONNECT_APPS_EMPTY_MESSAGE)).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'More' })).toBeTruthy()
    const css = readFileSync(join(__dirname, 'connect-apps.css'), 'utf8')
    expect(css).toContain('height: min(640px, 85vh)')
    expect(css).toContain('width: var(--size-avatar-md)')
  })

  it('puts the name, one description line, and Connect on one row', async () => {
    mount()
    const gmail = (await screen.findByText('Gmail')).closest('article')
    if (!(gmail instanceof HTMLElement)) throw new Error('no Gmail card')
    const open = within(gmail).getByRole('button', { name: 'Gmail' })
    const connect = within(gmail).getByRole('button', { name: 'Connect' })
    expect(open.contains(connect)).toBe(false)
    expect(open.compareDocumentPosition(connect) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
    expect(gmail.querySelector('.connect-app-line')?.textContent).toBe('Mail.')
    const css = readFileSync(join(__dirname, 'connect-apps.css'), 'utf8')
    expect(css).toContain('.connect-app-card {\n  display: flex;\n  flex-direction: row;')
    expect(css).toContain('minmax(min(100%, calc(var(--size-avatar-md) * 10)), 1fr)')
    expect(css).toContain(
      "[data-view='connected'] .connect-apps-grid {\n  grid-template-columns: 1fr;",
    )
  })

  it('shows the Google MCP Gmail sign-in while the Google MCP switch is on', async () => {
    vi.stubEnv('CLASSIFY_GOOGLE_MCP', '1')
    mount()
    const gmail = (await screen.findByText('Gmail')).closest('article')
    if (!(gmail instanceof HTMLElement)) throw new Error('no Gmail card')
    fireEvent.click(within(gmail).getByRole('button', { name: 'Gmail' }))
    expect(await screen.findByRole('button', { name: 'Connect Gmail' })).toBeTruthy()
    expect(screen.getByText(/Choose Advanced, then Go to Classify/)).toBeTruthy()
    expect(screen.getByRole('switch', { name: 'Use my own Google client' })).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Open Google Cloud console' })).toBeNull()
  })

  it('lists Docs, Sheets, and Slides with product logos and no gateway field', async () => {
    vi.stubEnv('CLASSIFY_GOOGLE_MCP', '1')
    mount(createFakeConnectors({ empty: true }))
    for (const title of ['Google Docs', 'Google Sheets', 'Google Slides']) {
      const card = (await screen.findByText(title)).closest('article')
      if (!(card instanceof HTMLElement)) throw new Error(`no ${title} card`)
      expect(card.querySelector('svg.app-mark-logo')).not.toBeNull()
      expect(card.querySelector('svg.app-mark:not(.app-mark-logo)')).toBeNull()
    }
    const docs = screen.getByText('Google Docs').closest('article')
    if (!(docs instanceof HTMLElement)) throw new Error('no Google Docs card')
    fireEvent.click(within(docs).getByRole('button', { name: 'Google Docs' }))
    expect(await screen.findByRole('button', { name: 'Connect Google Docs' })).toBeTruthy()
    expect(screen.queryByLabelText('Gateway URL')).toBeNull()
    expect(screen.getByText(/Choose Advanced, then Go to Classify/)).toBeTruthy()
    expect(screen.getByRole('switch', { name: 'Use my own Google client' })).toBeTruthy()
    fireEvent.click(screen.getByRole('switch', { name: 'Use my own Google client' }))
    expect(await screen.findByRole('link', { name: 'Open Google Cloud console' })).toBeTruthy()
    fireEvent.click(screen.getByRole('switch', { name: 'Use my own Google client' }))
    fireEvent.click(screen.getByRole('button', { name: 'Connect Google Docs' }))
    expect((await screen.findByRole('status')).textContent).toBe('Added Google Docs')
  })

  it('shows only the gateway Gmail sign-in while the Google MCP switch is off', async () => {
    vi.stubEnv('CLASSIFY_GOOGLE_MCP', '0')
    mount()
    const gmail = (await screen.findByText('Gmail')).closest('article')
    if (!(gmail instanceof HTMLElement)) throw new Error('no Gmail card')
    fireEvent.click(within(gmail).getByRole('button', { name: 'Gmail' }))
    expect(await screen.findByRole('button', { name: 'Connect Gmail' })).toBeTruthy()
    expect(screen.queryByText(/Choose Advanced, then Go to Classify/)).toBeNull()
    expect(screen.queryByRole('switch', { name: 'Use my own Google client' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Open Google Cloud console' })).toBeNull()
    expect(screen.queryByText(/Google MCP/)).toBeNull()
  })

  it('keeps the website on the accent link and the toast under the page', async () => {
    vi.stubEnv('CLASSIFY_GOOGLE_MCP', '1')
    mount()
    const gmail = (await screen.findByText('Gmail')).closest('article')
    if (!(gmail instanceof HTMLElement)) throw new Error('no Gmail card')
    fireEvent.click(within(gmail).getByRole('button', { name: 'Gmail' }))
    const information = await screen.findByRole('region', { name: 'Information' })
    expect(within(information).queryByRole('link')).toBeNull()
    fireEvent.click(within(information).getByRole('button', { name: /^Information/ }))
    expect(within(information).getByText('Read mail and leave replies as drafts.')).toBeTruthy()
    const link = within(information).getByRole('link', { name: 'https://mail.google.com' })
    expect(link.className).toContain('connect-apps-link')
    expect(screen.getByText(/Choose Advanced, then Go to Classify/)).toBeTruthy()
    fireEvent.click(screen.getByRole('switch', { name: 'Use my own Google client' }))
    expect(await screen.findByRole('link', { name: 'Open Google Cloud console' })).toBeTruthy()
    fireEvent.click(screen.getByRole('switch', { name: 'Use my own Google client' }))
    expect(screen.queryByLabelText('Client ID')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Connect Gmail' }))
    const toast = await screen.findByRole('status')
    expect(toast.textContent).toBe('Added Gmail')
    const view = document.querySelector('[data-view]')
    expect(view?.contains(toast)).toBe(false)
    expect(toast.parentElement).toBe(document.querySelector('.connect-apps'))
  })

  it('styles the add-account sign-in form as a card with inset dividers and a primary busy button', () => {
    const connectCss = readFileSync(join(__dirname, 'connect-apps.css'), 'utf8')
    expect(connectCss).toContain('.connect-apps-hero .connector-signin > * + *::before')
    expect(connectCss).toContain('.connect-apps-hero .connector-signin .connector-signin-footer')
    const panelCss = readFileSync(join(__dirname, 'panel.css'), 'utf8')
    expect(panelCss).toContain(".text-button[data-variant='primary'][aria-busy='true']")
    expect(panelCss).toContain('.connector-signin-footer > .status-line')
    expect(panelCss).toContain('.connect-card-form .connector-signin-footer')
  })
})
