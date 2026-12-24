import type { IpcMain } from 'electron'
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ARTIFACT_IPC_CHANNELS,
  ARTIFACT_TEXT_MAX_BYTES,
  type ArtifactTextResult,
} from '../shared/artifacts'
import { documentText } from '../../../server/src/doc-text/index.js'
import { registerArtifactIpc } from './artifactIpc'

type Handler = (event: { sender: { getType(): string } }, ...args: unknown[]) => unknown

const ID = 'a'.repeat(64)
const event = { sender: { getType: () => 'window' } }

function fakeIpc() {
  const handlers = new Map<string, Handler>()
  const ipc = {
    handle: (channel: string, handler: Handler) => {
      handlers.set(channel, handler)
    },
    removeHandler: (channel: string) => {
      handlers.delete(channel)
    },
  } as unknown as Pick<IpcMain, 'handle' | 'removeHandler'>
  return { handlers, ipc }
}

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function storedFile(text: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'classify-artifact-ipc-'))
  dirs.push(dir)
  const file = join(dir, 'page.html')
  await writeFile(file, text)
  return file
}

async function readTextOf(
  resolve: (mediaId: string) => Promise<string | null | { error: string }>,
): Promise<ArtifactTextResult> {
  const { ipc, handlers } = fakeIpc()
  registerArtifactIpc({ ipc, getWindow: () => null, resolve })
  const handler = handlers.get(ARTIFACT_IPC_CHANNELS.readText)
  expect(handler).toBeTruthy()
  return (await handler?.(event, ID)) as ArtifactTextResult
}

describe('registerArtifactIpc', () => {
  it('returns the stored file text for a media id', async () => {
    const file = await storedFile('<h1>Report</h1>\n')
    const resolve = vi.fn(async () => file)
    await expect(readTextOf(resolve)).resolves.toEqual({ ok: true, text: '<h1>Report</h1>\n' })
    expect(resolve).toHaveBeenCalledWith(ID)
  })

  it('refuses a file over 5 MB and accepts one just under it', async () => {
    const over = await storedFile('x'.repeat(ARTIFACT_TEXT_MAX_BYTES + 1))
    const under = await storedFile('x'.repeat(ARTIFACT_TEXT_MAX_BYTES - 1))
    await expect(readTextOf(async () => over)).resolves.toEqual({
      ok: false,
      error: 'This file is too large to copy (5 MB at most).',
    })
    const ok = await readTextOf(async () => under)
    expect(ok.ok).toBe(true)
  })

  it('rejects an unknown media id and a page that cannot be found', async () => {
    const { ipc, handlers } = fakeIpc()
    registerArtifactIpc({ ipc, getWindow: () => null, resolve: async () => null })
    const handler = handlers.get(ARTIFACT_IPC_CHANNELS.readText)
    await expect(handler?.(event, '../etc/passwd')).resolves.toEqual({
      ok: false,
      error: 'Unknown page.',
    })
    await expect(readTextOf(async () => null)).resolves.toEqual({
      ok: false,
      error: 'This page could not be loaded.',
    })
    await expect(readTextOf(async () => ({ error: 'no media' }))).resolves.toEqual({
      ok: false,
      error: 'no media',
    })
  })
})

describe('artifact read-bytes', () => {
  async function readBytesOf(
    resolve: (mediaId: string) => Promise<string | null | { error: string }>,
    id: unknown,
    max: unknown,
    sender = event.sender,
  ): Promise<unknown> {
    const { ipc, handlers } = fakeIpc()
    registerArtifactIpc({ ipc, getWindow: () => null, resolve })
    return handlers.get(ARTIFACT_IPC_CHANNELS.readBytes)?.({ sender }, id, max)
  }

  it('returns the stored bytes for a media id', async () => {
    const file = await storedFile('%PDF-1.4\n')
    const result = (await readBytesOf(async () => file, ID, 1024)) as {
      ok: true
      bytes: Uint8Array
    }
    expect(result.ok).toBe(true)
    expect(new TextDecoder().decode(result.bytes)).toBe('%PDF-1.4\n')
  })

  it('refuses a file above the asked limit without reading it whole', async () => {
    const file = await storedFile('x'.repeat(20))
    await expect(readBytesOf(async () => file, ID, 10)).resolves.toEqual({
      ok: false,
      error: 'This file is too large to preview.',
      tooLarge: true,
    })
  })

  it('refuses anything but a media id and calls from other web contents', async () => {
    const resolve = vi.fn(async () => '/etc/hosts')
    await expect(readBytesOf(resolve, '/etc/hosts', 10)).resolves.toEqual({
      ok: false,
      error: 'Unknown file.',
    })
    await expect(readBytesOf(resolve, ID, 10, { getType: () => 'webview' })).resolves.toEqual({
      ok: false,
      error: 'Not allowed.',
    })
    expect(resolve).not.toHaveBeenCalled()
  })

  it('passes on the media store error', async () => {
    await expect(readBytesOf(async () => ({ error: 'Offline.' }), ID, 10)).resolves.toEqual({
      ok: false,
      error: 'Offline.',
    })
  })

  async function readDocTextOf(
    resolve: (mediaId: string) => Promise<string | null | { error: string }>,
    id: unknown = ID,
    sender = event.sender,
    sizeOf?: (path: string) => Promise<number>,
  ): Promise<unknown> {
    const { ipc, handlers } = fakeIpc()
    registerArtifactIpc({
      ipc,
      getWindow: () => null,
      resolve,
      docText: async (bytes) => documentText(bytes).text,
      ...(sizeOf ? { sizeOf } : {}),
    })
    return handlers.get(ARTIFACT_IPC_CHANNELS.readDocText)?.({ sender }, id)
  }

  it('returns the text the server extraction reads from an office file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'classify-artifact-ipc-'))
    dirs.push(dir)
    const file = join(dir, 'plan.docx')
    await copyFile(
      new URL('../../../server/src/doc-text/fixtures/plan.docx', import.meta.url),
      file,
    )
    await expect(readDocTextOf(async () => file)).resolves.toEqual({
      ok: true,
      text: ['Quarterly plan', 'Owner:\tTest Person', 'First line', 'Second line <draft>'].join(
        '\n',
      ),
    })
  })

  it('says why a file has no text', async () => {
    const file = await storedFile('\u0000\u0001 not a document')
    const result = (await readDocTextOf(async () => file)) as { ok: boolean; error: string }
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/\.$/)
  })

  it('refuses an office file above the limit before reading it', async () => {
    const file = await storedFile('x')
    await expect(
      readDocTextOf(
        async () => file,
        ID,
        event.sender,
        async () => 33 * 1024 * 1024,
      ),
    ).resolves.toEqual({ ok: false, error: 'This file is too large to preview.', tooLarge: true })
  })

  it('refuses other ids and senders for office text', async () => {
    const resolve = vi.fn(async () => '/etc/hosts')
    await expect(readDocTextOf(resolve, '/etc/hosts')).resolves.toEqual({
      ok: false,
      error: 'Unknown file.',
    })
    await expect(readDocTextOf(resolve, ID, { getType: () => 'webview' })).resolves.toEqual({
      ok: false,
      error: 'Not allowed.',
    })
    expect(resolve).not.toHaveBeenCalled()
  })
})
