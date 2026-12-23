/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TypesafeState, WebSearchProvider } from '@chaeyn/classify-protocol'
import type { ClassifyServerApi, ClassifyServerView } from '../../shared/connection'
import type {
  ServerConnection,
  ServerConnectorsApi,
  ServerConnectorsSnapshot,
} from '../../shared/server-connectors'
import type { TypesafeApi } from '../../shared/typesafe'
import type { WebSearchApi } from '../../shared/websearch'
import { AssistantContext, type AssistantEnvironment } from './context'
import { FirstRunExtras } from './FirstRunExtras'
import { UiProvider } from './ui'

const EXA: WebSearchProvider = {
  provider: 'exa',
  ready: true,
  month: 10,
  today: 1,
  free: 2_500,
  dailyCap: null,
  last4: '0000',
}

const CONNECTION: ServerConnection = {
  id: 'conn-1',
  connector: 'gmail',
  label: 'work',
  state: 'connected',
  detail: null,
  lastError: null,
  scopes: [],
  notes: '',
  tools: [],
  toolsFetchedAt: null,
  isDefault: true,
  account: 'test@example.com',
}

function searchApi(providers: WebSearchProvider[] = []) {
  let current = providers
  const state = () => ({ ok: true as const, value: { providers: current } })
  return {
    get: vi.fn(async () => state()),
    googleAccounts: vi.fn(async () => ({ ok: true as const, value: [] })),
    set: vi.fn<WebSearchApi['set']>(async (input) => {
      if ('apiKey' in input && input.apiKey === 'test-wrong-key') {
        return { ok: false, code: 'refused', error: 'The search provider refused that key.' }
      }
      current = [
        ...current.filter((item) => item.provider !== input.provider),
        {
          provider: input.provider,
          ready: true,
          month: 0,
          today: 0,
          free: 1_000,
          dailyCap: null,
          ...('apiKey' in input ? { last4: input.apiKey.slice(-4) } : {}),
        },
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
}

function typesafeApi(start: TypesafeState) {
  let current = start
  const state = () => ({ ok: true as const, value: current })
  return {
    get: vi.fn(async () => state()),
    set: vi.fn<TypesafeApi['set']>(async (apiKey) => {
      if (apiKey === 'test-wrong-key') {
        return {
          ok: false,
          code: 'refused',
          error: 'TypeSafe refused the key: 401 invalid api key. Nothing was saved.',
        }
      }
      current = {
        status: 'set',
        last4: apiKey.slice(-4),
        checkedAt: '2026-12-07T01:00:00.000Z',
      }
      return state()
    }),
    test: vi.fn<TypesafeApi['test']>(async () => state()),
    remove: vi.fn<TypesafeApi['remove']>(async () => {
      current = { status: 'none' }
      return state()
    }),
  } satisfies TypesafeApi
}

function connectorsApi(connections: ServerConnection[] = [], id = 'gmail'): ServerConnectorsApi {
  const snapshot: ServerConnectorsSnapshot = {
    state: 'ready',
    connectors: [
      {
        id,
        title: 'Gmail',
        plugin: 'gmail',
        transport: 'http',
        target: 'https://gmail.example.com/mcp',
        auth: 'oauth',
        enabled: true,
        keyFields: [],
        connections,
        icon: null,
      },
    ],
  }
  return {
    snapshot: vi.fn(async () => snapshot),
    onChange: vi.fn(() => () => undefined),
  } as unknown as ServerConnectorsApi
}

function serve({
  search,
  typesafe,
  connectors,
  features,
}: {
  search?: WebSearchApi | null
  typesafe?: TypesafeApi | null
  connectors?: ServerConnectorsApi | null
  features?: readonly string[]
}) {
  const view: ClassifyServerView = {
    reach: { kind: 'address', url: 'http://test-box.example.com:8787' },
    status: { kind: 'connected', ...(features ? { features } : {}) },
  }
  const classifyServer: Partial<ClassifyServerApi> = {
    get: async () => view,
    onChange: () => () => undefined,
  }
  Object.defineProperty(window, 'classify', {
    value: {
      connection: { classifyServer },
      ...(search !== undefined ? { websearch: search } : {}),
      ...(typesafe !== undefined ? { typesafe } : {}),
      ...(connectors !== undefined ? { serverConnectors: connectors } : {}),
    },
    configurable: true,
    writable: true,
  })
}

function renderExtras({
  connectors = null,
  visible = true,
  onDone = vi.fn(),
  onEmpty = vi.fn(),
  onOpenApps = vi.fn(),
}: {
  connectors?: ServerConnectorsApi | null
  visible?: boolean
  onDone?: () => void
  onEmpty?: () => void
  onOpenApps?: () => void
} = {}) {
  const environment: AssistantEnvironment = {
    store: {} as AssistantEnvironment['store'],
    platform: 'darwin',
    versions: null,
    hasApprovals: false,
    connection: null,
    memory: null,
    workers: null,
    workspaceLayout: null,
    serverConnectors: connectors,
  }
  render(
    <AssistantContext.Provider value={environment}>
      <UiProvider container={document.body}>
        <FirstRunExtras
          visible={visible}
          onDone={onDone}
          onEmpty={onEmpty}
          onOpenApps={onOpenApps}
        />
      </UiProvider>
    </AssistantContext.Provider>,
  )
  return { onDone, onEmpty, onOpenApps }
}

function row(id: string): HTMLElement {
  const element = document.querySelector(`[data-row="${id}"]`)
  if (!(element instanceof HTMLElement)) throw new Error(`missing ${id} row`)
  return element
}

afterEach(() => {
  cleanup()
  delete (window as { classify?: unknown }).classify
})

describe('FirstRunExtras', () => {
  it('offers apps, a web search key, and a TypeSafe key when none is set', async () => {
    serve({
      search: searchApi(),
      typesafe: typesafeApi({ status: 'none' }),
      connectors: connectorsApi(),
    })
    renderExtras({ connectors: connectorsApi() })

    expect(await screen.findByText('Optional: apps and keys')).toBeTruthy()
    expect(within(row('apps')).getByText('Connect apps')).toBeTruthy()
    expect(within(row('search')).getByText('Web search key')).toBeTruthy()
    expect(within(row('typesafe')).getByText('TypeSafe key')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'Set up' })).toHaveLength(3)
    expect(screen.getByRole('button', { name: 'Done' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Not now' })).toBeTruthy()
  })

  it('hides rows that are already set and reports an empty block', async () => {
    const onEmpty = vi.fn()
    serve({
      search: searchApi([EXA]),
      typesafe: typesafeApi({
        status: 'set',
        last4: '0000',
        checkedAt: '2026-12-07T01:00:00.000Z',
      }),
      connectors: connectorsApi([CONNECTION]),
    })
    renderExtras({ connectors: connectorsApi([CONNECTION]), onEmpty })

    await waitFor(() => expect(onEmpty).toHaveBeenCalledTimes(1))
    expect(screen.queryByText('Optional: apps and keys')).toBeNull()
  })

  it('does not count the built-in desktop connection as a connected app', async () => {
    const desktop = { ...CONNECTION, id: 'desktop-conn', connector: 'desktop' }
    serve({
      search: searchApi([EXA]),
      typesafe: typesafeApi({
        status: 'set',
        last4: '0000',
        checkedAt: '2026-12-07T01:00:00.000Z',
      }),
      connectors: connectorsApi([desktop], 'desktop'),
    })
    renderExtras({ connectors: connectorsApi([desktop], 'desktop') })

    expect(await screen.findByText('Optional: apps and keys')).toBeTruthy()
    expect(within(row('apps')).getByText('Connect apps')).toBeTruthy()
    expect(screen.queryByText('Web search key')).toBeNull()
    expect(screen.queryByText('TypeSafe key')).toBeNull()
  })

  it('shows UpdateNeeded for a server without the optional methods', async () => {
    serve({ features: ['hello', 'app.version'] })
    renderExtras()

    expect(
      await screen.findAllByText('This needs a newer Classify Server. Update Classify Server.'),
    ).toHaveLength(3)
  })

  it('saves a web search key in the row and shows Works', async () => {
    const search = searchApi()
    serve({ search, typesafe: typesafeApi({ status: 'none' }), connectors: connectorsApi() })
    renderExtras({ connectors: connectorsApi() })

    await screen.findByText('Optional: apps and keys')
    const searchRow = row('search')
    fireEvent.click(await within(searchRow).findByRole('button', { name: 'Set up' }))
    fireEvent.click(within(searchRow).getByRole('button', { name: 'Exa' }))
    const field = within(searchRow).getByLabelText('Exa API key', { selector: 'input' })
    fireEvent.input(field, { target: { value: 'sk-test-0000' } })
    fireEvent.click(within(searchRow).getByRole('button', { name: 'Save' }))

    expect(await within(searchRow).findByText('Works')).toBeTruthy()
    expect(search.set).toHaveBeenCalledWith({ provider: 'exa', apiKey: 'sk-test-0000' })
    expect(screen.getByText('Optional: apps and keys')).toBeTruthy()
  })

  it('keeps a refused web search key in the field with its error', async () => {
    const search = searchApi()
    serve({ search, typesafe: typesafeApi({ status: 'none' }), connectors: connectorsApi() })
    renderExtras({ connectors: connectorsApi() })

    await screen.findByText('Optional: apps and keys')
    const searchRow = row('search')
    fireEvent.click(await within(searchRow).findByRole('button', { name: 'Set up' }))
    fireEvent.click(within(searchRow).getByRole('button', { name: 'Brave Search' }))
    const field = within(searchRow).getByLabelText('Brave Search API key', {
      selector: 'input',
    }) as HTMLInputElement
    fireEvent.input(field, { target: { value: 'test-wrong-key' } })
    fireEvent.click(within(searchRow).getByRole('button', { name: 'Save' }))

    expect(await within(searchRow).findByText('The search provider refused that key.')).toBeTruthy()
    expect(field.value).toBe('test-wrong-key')
    expect(within(searchRow).queryByText('Works')).toBeNull()
  })

  it('saves a TypeSafe key in the row and shows Works', async () => {
    const typesafe = typesafeApi({ status: 'none' })
    serve({ search: searchApi(), typesafe, connectors: connectorsApi() })
    renderExtras({ connectors: connectorsApi() })

    await screen.findByText('Optional: apps and keys')
    const typesafeRow = row('typesafe')
    fireEvent.click(await within(typesafeRow).findByRole('button', { name: 'Set up' }))
    const field = within(typesafeRow).getByLabelText('TypeSafe API key', {
      selector: 'input',
    }) as HTMLInputElement
    fireEvent.input(field, { target: { value: 'test-typesafe-key-0042abcd' } })
    fireEvent.click(within(typesafeRow).getByRole('button', { name: 'Save' }))

    expect(await within(typesafeRow).findByText('Works')).toBeTruthy()
    expect(typesafe.set).toHaveBeenCalledWith('test-typesafe-key-0042abcd')
    expect(field.value).toBe('')
  })

  it('cancels the TypeSafe form and closes the block with Done or Not now', async () => {
    const onDone = vi.fn()
    serve({
      search: searchApi(),
      typesafe: typesafeApi({ status: 'none' }),
      connectors: connectorsApi(),
    })
    renderExtras({ connectors: connectorsApi(), onDone })

    await screen.findByText('Optional: apps and keys')
    const typesafeRow = row('typesafe')
    fireEvent.click(await within(typesafeRow).findByRole('button', { name: 'Set up' }))
    fireEvent.click(within(typesafeRow).getByRole('button', { name: 'Cancel' }))
    expect(within(typesafeRow).getByRole('button', { name: 'Set up' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Not now' }))
    expect(onDone).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(onDone).toHaveBeenCalledTimes(2)
  })

  it('opens Connect apps from the apps row', async () => {
    const onOpenApps = vi.fn()
    serve({
      search: searchApi(),
      typesafe: typesafeApi({ status: 'none' }),
      connectors: connectorsApi(),
    })
    renderExtras({ connectors: connectorsApi(), onOpenApps })

    await screen.findByText('Optional: apps and keys')
    fireEvent.click(within(row('apps')).getByRole('button', { name: 'Set up' }))
    expect(onOpenApps).toHaveBeenCalledTimes(1)
  })
})
