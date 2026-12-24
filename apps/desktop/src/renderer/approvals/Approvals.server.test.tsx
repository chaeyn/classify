// @vitest-environment jsdom
import { generateKeyPairSync, sign } from 'node:crypto'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalsApi, ApprovalsSnapshot } from '../../shared/approvals'
import { classifyServerAccountSource } from '../../main/server/accounts'
import {
  createServerApprovalsService,
  type ServerApprovalsService,
} from '../../main/server/approvals'
import { FakeClassifyServer } from '../../main/server/fake-server'
import { createClassifyServerService } from '../../main/server/service'
import { ApprovalsSection } from './ApprovalsSection'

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

async function openApprovals() {
  const server = await FakeClassifyServer.start()
  cleanups.push(() => server.close())
  server.createBot('scout', 'Scout')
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
  const approvals = createServerApprovalsService({
    source: classifyServerAccountSource(connection),
  })
  cleanups.push(() => {
    approvals.stop()
    connection.stop()
  })
  const paired = await connection.pair({ url: server.url, code: server.issueCode() })
  expect(paired.ok).toBe(true)
  await vi.waitFor(() => expect(approvals.snapshot().state).toBe('connected'))
  Object.defineProperty(window, 'classify', {
    configurable: true,
    value: { approvals: windowApi(approvals) },
  })
  render(<ApprovalsSection />)
  return { server, approvals }
}

function windowApi(service: ServerApprovalsService): ApprovalsApi {
  const merged = (): ApprovalsSnapshot => {
    const fromServer = service.snapshot()
    return { state: fromServer.state, pending: fromServer.pending }
  }
  return {
    snapshot: async () => merged(),
    onChange: (listener) => service.onChange(() => listener(merged())),
    resolve: (id, decision) => service.resolve(id, decision),
    edit: (id, args) => service.edit(id, args),
  }
}

describe('approvals for Classify Server bots', () => {
  it('shows a pending approval and approves it once with approval.resolve', async () => {
    const { server } = await openApprovals()
    await act(async () => {
      server.requestApproval({
        id: 'ap-1',
        bot: 'scout',
        tool: 'shell',
        summary: 'git push origin main',
        detail: 'Pushes the release branch.',
      })
    })

    const card = (await screen.findByText('git push origin main')).closest('li')
    if (!card) throw new Error('no card')
    expect(within(card).getByText('scout')).toBeTruthy()
    expect(within(card).getByText('Pushes the release branch.')).toBeTruthy()
    expect(within(card).getByText('shell')).toBeTruthy()

    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: 'Approve once' }))
    })
    await vi.waitFor(() => expect(server.approval('ap-1')?.state).toBe('allowed'))
    expect(await screen.findByText('Nothing is waiting for your approval.')).toBeTruthy()
  })

  it('denies, and drops a card another client answered', async () => {
    const { server } = await openApprovals()
    await act(async () => {
      server.requestApproval({ id: 'ap-2', bot: 'scout', tool: 'shell', summary: 'rm notes.txt' })
      server.requestApproval({ id: 'ap-3', bot: 'scout', tool: 'browser', summary: 'open a page' })
    })
    const card = (await screen.findByText('rm notes.txt')).closest('li')
    if (!card) throw new Error('no card')

    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: 'Deny' }))
    })
    await vi.waitFor(() => expect(server.approval('ap-2')?.state).toBe('denied'))

    await act(async () => {
      server.decideApproval('ap-3', 'allowed', 'other-device')
    })
    expect(await screen.findByText('Nothing is waiting for your approval.')).toBeTruthy()
  })

  it('keeps the buttons off while Classify Server is offline', async () => {
    const { server } = await openApprovals()
    await act(async () => {
      server.requestApproval({ id: 'ap-4', bot: 'scout', tool: 'shell', summary: 'ls' })
    })
    const card = (await screen.findByText('ls')).closest('li')
    if (!card) throw new Error('no card')
    server.dropNext = 1000
    await act(async () => server.cut())
    expect(await screen.findByText('Classify Server is offline. Reconnecting…')).toBeTruthy()
    expect(
      within(card).getByRole<HTMLButtonElement>('button', { name: 'Approve once' }).disabled,
    ).toBe(true)
  })
})
