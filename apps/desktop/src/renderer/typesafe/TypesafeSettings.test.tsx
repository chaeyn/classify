/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TypesafeState } from '@chaeyn/classify-protocol'
import type { ClassifyServerApi, ClassifyServerView } from '../../shared/connection'
import type { TypesafeApi } from '../../shared/typesafe'
import { UiProvider } from '../assistant/ui'
import { TypesafeSettings } from './TypesafeSettings'

const REFUSAL = 'TypeSafe refused the key: 401 invalid api key. Nothing was saved.'

function fakeApi(start: TypesafeState) {
  let current = start
  const state = () => ({ ok: true as const, value: current })
  const api = {
    get: vi.fn(async () => state()),
    set: vi.fn<TypesafeApi['set']>(async (apiKey) => {
      if (apiKey === 'test-wrong-key') return { ok: false, code: 'refused', error: REFUSAL }
      current = { status: 'set', last4: apiKey.slice(-4), checkedAt: '2026-12-07T01:00:00.000Z' }
      return state()
    }),
    test: vi.fn<TypesafeApi['test']>(async () => state()),
    remove: vi.fn<TypesafeApi['remove']>(async () => {
      current = { status: 'none' }
      return state()
    }),
  } satisfies TypesafeApi
  return api
}

function serve(api: TypesafeApi, features?: readonly string[]) {
  const view: ClassifyServerView = {
    reach: { kind: 'address', url: 'http://test-box.example.com:8787' },
    status: { kind: 'connected', ...(features ? { features } : {}) },
  }
  const classifyServer: Partial<ClassifyServerApi> = {
    get: async () => view,
    onChange: () => () => undefined,
  }
  Object.defineProperty(window, 'classify', {
    value: { connection: { classifyServer }, typesafe: api },
    configurable: true,
    writable: true,
  })
}

function renderSection() {
  render(
    <UiProvider container={document.body}>
      <TypesafeSettings />
    </UiProvider>,
  )
}

function keyField(): HTMLInputElement {
  return screen.getByLabelText(/TypeSafe API key/, { selector: 'input' }) as HTMLInputElement
}

function typeKey(value: string) {
  const field = keyField()
  field.value = value
  fireEvent.input(field)
}

afterEach(() => {
  cleanup()
  delete (window as { classify?: unknown }).classify
})

describe('Team routing settings', () => {
  it('shows the update notice for a server without the TypeSafe methods and never asks it', async () => {
    const api = fakeApi({ status: 'none' })
    serve(api, ['hello', 'app.version', 'websearch.get'])
    renderSection()
    expect(
      await screen.findByText('This needs a newer Classify Server. Update Classify Server.'),
    ).toBeTruthy()
    expect(api.get).not.toHaveBeenCalled()
  })

  it('saves a key, clears the field, and shows only its last four characters', async () => {
    const api = fakeApi({ status: 'none' })
    serve(api, ['typesafe.get'])
    renderSection()
    expect(await screen.findByText('Not set')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Test' })).toBeNull()
    typeKey('test-typesafe-key-0042abcd')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Set · ••••abcd')).toBeTruthy()
    expect(api.set).toHaveBeenCalledWith('test-typesafe-key-0042abcd')
    expect(keyField().value).toBe('')
    expect(document.body.textContent).not.toContain('test-typesafe-key-0042abcd')
  })

  it('keeps a refused key in the field and marks it invalid', async () => {
    serve(fakeApi({ status: 'none' }))
    renderSection()
    await screen.findByText('Not set')
    typeKey('test-wrong-key')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText(REFUSAL)).toBeTruthy()
    expect(keyField().getAttribute('aria-invalid')).toBe('true')
    expect(keyField().value).toBe('test-wrong-key')
    expect(screen.getByText('Not set')).toBeTruthy()
  })

  it('tests a working key, shows an invalid one, and removes the key', async () => {
    const api = fakeApi({ status: 'set', last4: '7f3a', checkedAt: '2026-12-07T01:00:00.000Z' })
    serve(api)
    renderSection()
    fireEvent.click(await screen.findByRole('button', { name: 'Test' }))
    expect(await screen.findByText('Set · ••••7f3a · Works')).toBeTruthy()
    api.test.mockResolvedValueOnce({ ok: true, value: { status: 'invalid', last4: '7f3a' } })
    fireEvent.click(screen.getByRole('button', { name: 'Test' }))
    expect(await screen.findByText('Invalid key · ••••7f3a')).toBeTruthy()
    expect(screen.getByText('TypeSafe refused this key. Paste a new one.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(screen.getByText('Not set')).toBeTruthy())
    expect(api.remove).toHaveBeenCalledTimes(1)
  })

  it('shows a failure that is not about the key under the card', async () => {
    const api = fakeApi({ status: 'set', last4: '7f3a' })
    api.test.mockResolvedValueOnce({
      ok: false,
      code: 'failed',
      error: 'TypeSafe could not be reached: timeout',
    })
    serve(api)
    renderSection()
    fireEvent.click(await screen.findByRole('button', { name: 'Test' }))
    expect(
      await screen.findByText(
        'Couldn’t change the TypeSafe key: TypeSafe could not be reached: timeout',
      ),
    ).toBeTruthy()
    expect(screen.getByText('Set · ••••7f3a')).toBeTruthy()
  })
})
