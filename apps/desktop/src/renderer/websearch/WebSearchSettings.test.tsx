/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WebSearchProvider } from '@chaeyn/classify-protocol'
import type { ClassifyServerApi, ClassifyServerView } from '../../shared/connection'
import type { WebSearchApi } from '../../shared/websearch'
import { UiProvider } from '../assistant/ui'
import { WebSearchSettings } from './WebSearchSettings'

const EXA: WebSearchProvider = {
  provider: 'exa',
  ready: true,
  month: 2_100,
  today: 12,
  free: 2_500,
  dailyCap: null,
  last4: 'k042',
}
const GOOGLE: WebSearchProvider = {
  provider: 'google',
  ready: true,
  month: 30,
  today: 3,
  free: 5_000,
  dailyCap: 1_500,
  account: 'acct-google',
}

const REFUSAL = 'brave check failed: 401 Unauthorized. Nothing was saved.'

function fakeApi(
  providers: WebSearchProvider[] = [EXA, GOOGLE],
  accounts = [{ id: 'acct-google', label: 'Test key' }],
) {
  let current = providers
  const state = () => ({ ok: true as const, value: { providers: current } })
  const api = {
    get: vi.fn(async () => state()),
    googleAccounts: vi.fn(async () => ({ ok: true as const, value: accounts })),
    set: vi.fn<WebSearchApi['set']>(async (input) => {
      if ('apiKey' in input && input.apiKey === 'test-wrong-key') {
        return { ok: false, code: 'refused', error: REFUSAL }
      }
      current = [
        ...current,
        { provider: input.provider, ready: true, month: 0, today: 0, free: 1_000, dailyCap: null },
      ]
      return state()
    }),
    remove: vi.fn<WebSearchApi['remove']>(async (provider) => {
      current = current.filter((item) => item.provider !== provider)
      return state()
    }),
    order: vi.fn<WebSearchApi['order']>(async (names) => {
      current = names.flatMap((name) => current.filter((item) => item.provider === name))
      return state()
    }),
  } satisfies WebSearchApi
  return api
}

function serve(api: WebSearchApi, features?: readonly string[]) {
  const view: ClassifyServerView = {
    reach: { kind: 'address', url: 'http://test-box.example.com:8787' },
    status: { kind: 'connected', ...(features ? { features } : {}) },
  }
  const classifyServer: Partial<ClassifyServerApi> = {
    get: async () => view,
    onChange: () => () => undefined,
  }
  Object.defineProperty(window, 'classify', {
    value: { connection: { classifyServer }, websearch: api },
    configurable: true,
    writable: true,
  })
}

function renderSection(onOpenModels = vi.fn()) {
  render(
    <UiProvider container={document.body}>
      <WebSearchSettings onOpenModels={onOpenModels} />
    </UiProvider>,
  )
  return onOpenModels
}

function shownOrder(): string[] {
  return [...document.querySelectorAll('[data-provider]')].map(
    (row) => row.getAttribute('data-provider') ?? '',
  )
}

afterEach(() => {
  cleanup()
  delete (window as { classify?: unknown }).classify
})

describe('Web search settings', () => {
  it('shows the update notice for a server without web search and never asks it', async () => {
    const api = fakeApi()
    serve(api, ['hello', 'app.version', 'account.list'])
    renderSection()
    expect(
      await screen.findByText('This needs a newer Classify Server. Update Classify Server.'),
    ).toBeTruthy()
    expect(api.get).not.toHaveBeenCalled()
    expect(api.googleAccounts).not.toHaveBeenCalled()
  })

  it('lists providers in try order with usage, the key ending, and a near-limit warning', async () => {
    serve(fakeApi(), ['websearch.get'])
    renderSection()
    const list = await screen.findByRole('list', {
      name: 'Search providers in the order bots try them',
    })
    expect(shownOrder()).toEqual(['exa', 'google'])
    const exa = within(list).getAllByRole('listitem')[0] as HTMLElement
    expect(exa.textContent).toContain('Key ••••k042')
    expect(exa.textContent).toContain('2,100 of 2,500 free searches this month')
    expect(exa.textContent).toContain('Near the free amount: 84% used this month.')
    const google = within(list).getAllByRole('listitem')[1] as HTMLElement
    expect(google.textContent).toContain('Key from Test key')
    expect(google.textContent).toContain('3 of 1,500 today')
    expect(google.textContent).not.toContain('Near the')
  })

  it('moves a provider down and removes one', async () => {
    const api = fakeApi()
    serve(api)
    renderSection()
    fireEvent.click(await screen.findByRole('button', { name: 'Move Exa down' }))
    await waitFor(() => expect(shownOrder()).toEqual(['google', 'exa']))
    expect(api.order).toHaveBeenCalledWith(['google', 'exa'])
    fireEvent.click(screen.getByRole('button', { name: 'Remove Google' }))
    await waitFor(() => expect(shownOrder()).toEqual(['exa']))
    expect(api.remove).toHaveBeenCalledWith('google')
    expect(screen.getByRole('button', { name: 'Add Google' })).toBeTruthy()
  })

  it('shows a refused key under its field, then saves a good key and clears it', async () => {
    const api = fakeApi()
    serve(api)
    renderSection()
    fireEvent.click(await screen.findByRole('button', { name: 'Add Brave Search' }))
    const field = screen.getByLabelText('Brave Search API key') as HTMLInputElement
    expect(field.type).toBe('password')
    fireEvent.input(field, { target: { value: 'test-wrong-key' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe(REFUSAL)
    expect(field.getAttribute('aria-invalid')).toBe('true')
    expect(field.getAttribute('aria-describedby')).toBe(alert.id)
    expect(api.set).toHaveBeenCalledWith({ provider: 'brave', apiKey: 'test-wrong-key' })

    fireEvent.input(field, { target: { value: 'test-good-key' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(shownOrder()).toEqual(['exa', 'google', 'brave']))
    expect(field.value).toBe('')
    expect(screen.queryByLabelText('Brave Search API key')).toBeNull()
    expect(document.body.textContent).not.toContain('test-good-key')
  })

  it('points to Models when there is no Google API key to use', async () => {
    serve(fakeApi([], []))
    const onOpenModels = renderSection()
    expect(await screen.findByText('Add a Google API key in Models first.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open Models' }))
    expect(onOpenModels).toHaveBeenCalled()
  })

  it('refuses a SearXNG address that is not a URL without asking the server', async () => {
    const api = fakeApi([])
    serve(api)
    renderSection()
    fireEvent.click(await screen.findByRole('button', { name: 'Add SearXNG' }))
    expect(screen.getByText(/Turn on the JSON format in SearXNG/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Server address'), {
      target: { value: 'search.example.com' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Use a full address that starts with http:// or https://.',
    )
    expect(api.set).not.toHaveBeenCalled()
  })
})
