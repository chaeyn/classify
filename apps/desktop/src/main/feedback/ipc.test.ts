import type { IpcMain } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import {
  FEEDBACK_CHANNELS,
  FEEDBACK_TEXT_MAX,
  type FeedbackDraft,
  type FeedbackLog,
  type FeedbackVersions,
} from '../../shared/feedback'
import type { FeedbackBundle } from './destination'
import { registerFeedbackIpc } from './ipc'

type Handler = (event: { sender: unknown }, ...args: unknown[]) => Promise<unknown>

const versions: FeedbackVersions = {
  app: '20261207.1.0',
  build: 'abc1234',
  platform: 'darwin-arm64',
  server: '20261205.2.0',
}
const logs: FeedbackLog[] = [{ name: 'main.log', text: 'line on <host>' }]
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47])

function setup({ empty = false }: { empty?: boolean } = {}) {
  const handlers = new Map<string, Handler>()
  const ipc = {
    handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
    removeHandler: (channel: string) => handlers.delete(channel),
  } as unknown as Pick<IpcMain, 'handle' | 'removeHandler'>
  const capturePage = vi.fn(async () => ({ isEmpty: () => empty, toPNG: () => png }))
  const webContents = { capturePage }
  const deliver = vi.fn(async (_bundle: FeedbackBundle) => ({
    ok: true as const,
    folder: '/downloads/Classify feedback',
  }))
  let next = 0
  const stop = registerFeedbackIpc({
    ipc,
    getWindow: () => ({ isDestroyed: () => false, webContents }),
    collect: async () => ({ versions, logs }),
    destination: { deliver },
    newId: () => `draft-${String(++next)}`,
  })
  const prepare = (sender: unknown = webContents) =>
    handlers.get(FEEDBACK_CHANNELS.prepare)?.({ sender }) as Promise<FeedbackDraft>
  const send = (choice: unknown, sender: unknown = webContents) =>
    handlers.get(FEEDBACK_CHANNELS.send)?.({ sender }, choice)
  return { prepare, send, deliver, capturePage, stop, handlers }
}

describe('registerFeedbackIpc prepare', () => {
  it('returns the versions, the redacted logs, and the window as a PNG', async () => {
    const { prepare } = setup()
    await expect(prepare()).resolves.toEqual({
      id: 'draft-1',
      versions,
      logs,
      screenshot: `data:image/png;base64,${png.toString('base64')}`,
    })
  })

  it('leaves the screenshot out when the capture is empty', async () => {
    const { prepare } = setup({ empty: true })
    await expect(prepare()).resolves.toMatchObject({ screenshot: null })
  })

  it('refuses a window other than the main window', async () => {
    const { prepare, capturePage } = setup()
    await expect(prepare({ id: 'pane-window' })).rejects.toThrow()
    expect(capturePage).not.toHaveBeenCalled()
  })
})

describe('registerFeedbackIpc send', () => {
  it('delivers the stored logs and screenshot the person kept', async () => {
    const { prepare, send, deliver } = setup()
    const draft = await prepare()
    await expect(
      send({ draft: draft.id, text: '  The chat froze  ', logs: true, screenshot: true }),
    ).resolves.toEqual({ ok: true, folder: '/downloads/Classify feedback' })
    expect(deliver).toHaveBeenCalledWith({
      text: 'The chat froze',
      versions,
      logs,
      screenshot: png,
    })
  })

  it('leaves out the parts the person turned off', async () => {
    const { prepare, send, deliver } = setup()
    const draft = await prepare()
    await send({ draft: draft.id, text: 'The chat froze', logs: false, screenshot: false })
    expect(deliver).toHaveBeenCalledWith({
      text: 'The chat froze',
      versions,
      logs: [],
      screenshot: null,
    })
  })

  it('clips text past the limit', async () => {
    const { prepare, send, deliver } = setup()
    const draft = await prepare()
    await send({
      draft: draft.id,
      text: 'a'.repeat(FEEDBACK_TEXT_MAX + 50),
      logs: false,
      screenshot: false,
    })
    expect(deliver.mock.calls[0]?.[0].text).toHaveLength(FEEDBACK_TEXT_MAX)
  })

  it.each([
    ['an unknown draft', { draft: 'draft-9', text: 'Hi', logs: true, screenshot: true }],
    ['empty text', { draft: 'draft-1', text: '   ', logs: true, screenshot: true }],
    [
      'log text from the window',
      {
        draft: 'draft-1',
        text: 'Hi',
        logs: [{ name: 'main.log', text: 'forged' }],
        screenshot: true,
      },
    ],
    [
      'a path for the screenshot',
      { draft: 'draft-1', text: 'Hi', logs: true, screenshot: '/etc/passwd' },
    ],
    ['no choice', null],
  ])('refuses %s without delivering', async (_name, choice) => {
    const { prepare, send, deliver } = setup()
    await prepare()
    await expect(send(choice)).resolves.toMatchObject({ ok: false })
    expect(deliver).not.toHaveBeenCalled()
  })

  it('refuses a window other than the main window', async () => {
    const { prepare, send, deliver } = setup()
    const draft = await prepare()
    await expect(
      send({ draft: draft.id, text: 'Hi', logs: true, screenshot: true }, { id: 'other' }),
    ).resolves.toMatchObject({ ok: false })
    expect(deliver).not.toHaveBeenCalled()
  })

  it('keeps only the latest few drafts', async () => {
    const { prepare, send, deliver } = setup()
    const first = await prepare()
    for (let count = 0; count < 3; count += 1) await prepare()
    await expect(
      send({ draft: first.id, text: 'Hi', logs: true, screenshot: true }),
    ).resolves.toMatchObject({ ok: false })
    expect(deliver).not.toHaveBeenCalled()
  })

  it('removes the handlers on stop', () => {
    const { stop, handlers } = setup()
    stop()
    expect(handlers.size).toBe(0)
  })
})
