// @vitest-environment jsdom
import { generateKeyPairSync, sign } from 'node:crypto'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { METHOD_NAMES } from '@chaeyn/classify-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ElicitationsApi } from '../../shared/elicitations'
import { classifyServerAccountSource } from '../../main/server/accounts'
import {
  createServerElicitationsService,
  type ServerElicitationsService,
} from '../../main/server/elicitations'
import { FakeClassifyServer } from '../../main/server/fake-server'
import { createClassifyServerService } from '../../main/server/service'
import { ElicitationDock } from './ElicitationDock'

const SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    confirm: { type: 'boolean', title: 'Post the reply' },
    note: { type: 'string', title: 'Reply text', minLength: 1 },
    visibility: {
      type: 'string',
      title: 'Visibility',
      oneOf: [
        { const: 'everyone', title: 'Everyone in the thread' },
        { const: 'mentioned', title: 'Only mentioned people' },
      ],
    },
  },
  required: ['note', 'visibility'],
}

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  cleanup()
  Reflect.deleteProperty(window, 'classify')
  for (const step of cleanups.splice(0).reverse()) await step()
})

function identity() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const jwk = publicKey.export({ format: 'jwk' })
  return {
    publicKey: String(jwk.x),
    sign: (text: string) => sign(null, Buffer.from(text, 'utf8'), privateKey).toString('base64url'),
  }
}

async function openElicitations(options?: { features?: readonly string[] }) {
  const server = await FakeClassifyServer.start()
  cleanups.push(() => server.close())
  server.createBot('scout', 'Scout')
  if (options?.features !== undefined) server.features = options.features
  let text: string | null = null
  const connection = createClassifyServerService({
    file: { read: () => text, write: (next) => (text = next) },
    identity: identity(),
    headers: () => undefined,
    fetch: (url, init) => fetch(url, init),
    deviceName: 'Maru (desktop)',
    log: () => undefined,
    client: { delay: () => 5 },
  })
  const elicitations = createServerElicitationsService({
    source: classifyServerAccountSource(connection),
  })
  cleanups.push(() => {
    elicitations.stop()
    connection.stop()
  })
  const paired = await connection.pair({ url: server.url, code: server.issueCode() })
  expect(paired.ok).toBe(true)
  await vi.waitFor(() => expect(elicitations.snapshot().state).toBe('connected'))
  Object.defineProperty(window, 'classify', {
    configurable: true,
    value: { elicitations: windowApi(elicitations) },
  })
  const view = render(<ElicitationDock sessionKeys={['agent:scout:main']} botName="Scout" />)
  return { server, elicitations, view }
}

function windowApi(service: ServerElicitationsService): ElicitationsApi {
  return {
    snapshot: async () => service.snapshot(),
    onChange: (listener) => service.onChange(() => listener(service.snapshot())),
    answer: (id, action, content) => service.answer(id, action, content),
  }
}

function ask(server: FakeClassifyServer, id: string) {
  return server.requestElicitation({
    id,
    bot: 'scout',
    tool: 'add_comment_reply',
    step: 'step-reply',
    message: 'Google Drive asks you to confirm this reply.',
    requestedSchema: SCHEMA,
  })
}

describe('elicitation cards for Classify Server bots', () => {
  it('shows a pending form, accepts it with the filled values, and resolves', async () => {
    const { server } = await openElicitations()
    await act(async () => {
      ask(server, 'el-1')
    })

    expect(await screen.findByText('Scout is waiting for confirmation')).toBeTruthy()
    expect(screen.getByText('Google Drive asks you to confirm this reply.')).toBeTruthy()
    expect(screen.getByText('Post the reply')).toBeTruthy()

    fireEvent.change(screen.getByLabelText(/Reply text/), { target: { value: 'Looks good' } })
    fireEvent.change(screen.getByLabelText(/Visibility/), { target: { value: '0' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Accept' }))
    })
    await vi.waitFor(() => expect(server.elicitation('el-1')?.state).toBe('accepted'))
    expect(await screen.findByText('Accepted')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeTruthy()
    for (const button of screen.getAllByRole('button')) {
      expect(button.hasAttribute('disabled')).toBe(true)
    }
  })

  it('declines and cancels with elicitation.answer', async () => {
    const { server } = await openElicitations()
    await act(async () => {
      ask(server, 'el-d')
      ask(server, 'el-c')
    })
    await screen.findAllByText('Scout is waiting for confirmation')
    const cardD = document.querySelector<HTMLElement>('[data-elicitation-id="el-d"]')
    const cardC = document.querySelector<HTMLElement>('[data-elicitation-id="el-c"]')
    if (!cardD || !cardC) throw new Error('missing cards')

    await act(async () => {
      fireEvent.click(within(cardD).getByRole('button', { name: 'Decline' }))
    })
    await vi.waitFor(() => expect(server.elicitation('el-d')?.state).toBe('declined'))
    await act(async () => {
      fireEvent.click(within(cardC).getByRole('button', { name: 'Cancel' }))
    })
    await vi.waitFor(() => expect(server.elicitation('el-c')?.state).toBe('cancelled'))
  })

  it('drops the pending card and shows the resolved state another client set', async () => {
    const { server } = await openElicitations()
    await act(async () => {
      ask(server, 'el-2')
    })
    await screen.findByText('Scout is waiting for confirmation')

    await act(async () => {
      server.decideElicitation('el-2', 'cancelled', 'other-device')
    })
    expect(await screen.findByText('Cancelled')).toBeTruthy()
    expect(screen.queryByText('Scout is waiting for confirmation')).toBeNull()
    expect(screen.getByText('Scout asked for confirmation')).toBeTruthy()
    for (const button of screen.getAllByRole('button')) {
      expect(button.hasAttribute('disabled')).toBe(true)
    }
  })

  it('disables the card while Classify Server is offline', async () => {
    const { server } = await openElicitations()
    await act(async () => {
      ask(server, 'el-3')
    })
    await screen.findByText('Scout is waiting for confirmation')
    server.dropNext = 1000
    await act(async () => server.cut())
    expect(await screen.findByText('Classify Server is offline. Reconnecting…')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Accept' }).hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('button', { name: 'Decline' }).hasAttribute('disabled')).toBe(true)
  })

  it('renders nothing on an old server without elicitation methods', async () => {
    const { server, view } = await openElicitations({
      features: METHOD_NAMES.filter(
        (method) => method !== 'elicitation.list' && method !== 'elicitation.answer',
      ),
    })
    await act(async () => {
      ask(server, 'el-4')
    })
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(view.container.firstChild).toBeNull()
    expect(screen.queryByText('Scout is waiting for confirmation')).toBeNull()
  })
})
