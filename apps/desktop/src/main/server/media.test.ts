import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ATTACHMENT_MAX_BYTES,
  encodeMediaName,
  fileNameFromContentDisposition,
  MEDIA_NAME_HEADER,
  MEDIA_SIZE_HEADER,
  mediaUploadPartPath,
  mediaUploadPath,
  nfc,
  type Attachment,
} from '@chaeyn/classify-protocol'
import type { IpcMain } from 'electron'
import { testDevice } from './test-device'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { UploadSource } from '../../shared/media-upload'
import { LOCAL_FILE_CHANNELS, serverMediaRef } from '../../shared/local-files'
import { zipStore } from '../artifactZip'
import { readLocalImageBytes } from '../local-files/image-bytes'
import { registerLocalFilesIpc } from '../local-files/ipc'
import { createServerAssistant } from './assistant'
import { connectClassifyServer } from './client'
import { FakeClassifyServer } from './fake-server'
import { createServerMedia, serverMediaUrl, type MediaFetch, type ServerMedia } from './media'

const KEY = 'agent:scout:main'
const CONVERSATION = 'scout-main'
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7])

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

type BytesSource = Extract<UploadSource, { kind: 'bytes' }>

function png(name = 'shot.png', data = PNG): BytesSource {
  return { kind: 'bytes', name, mimeType: 'image/png', data }
}

async function uploaded(media: ServerMedia, source: UploadSource): Promise<Attachment> {
  const result = await media.upload(source)
  if (!result.ok) throw new Error(result.error)
  return result.attachment
}

async function tempDir() {
  const dir = await mkdtemp(join(tmpdir(), 'classify-server-media-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  return join(dir, 'cache')
}

async function setup(
  fetchImpl: MediaFetch = (url, init) => fetch(url, init),
  options: { partBytes?: number } = {},
) {
  const server = await FakeClassifyServer.start()
  cleanups.push(() => server.close())
  server.createBot('scout', 'Scout')
  const keys = testDevice()
  const device = server.addDevice(keys.publicKey)
  const sign = (text: string) => keys.sign(text)
  const client = connectClassifyServer({
    url: server.url,
    device,
    sign,
    headers: () => undefined,
    onStatus: () => undefined,
    onRoster: () => undefined,
    onEvent: (frame) => chat.apply(frame),
    delay: () => 5,
  })
  cleanups.push(() => client.stop())
  const cacheDir = await tempDir()
  const makeMedia = (dir = cacheDir) =>
    createServerMedia({
      cacheDir: dir,
      target: () => ({ url: server.url, device }),
      sign,
      headers: () => undefined,
      fetch: (url, init) => fetchImpl(url, init),
      ...options,
    })
  const media = makeMedia()
  let ids = 0
  const chat = createServerAssistant({
    call: (method, params, answered) => client.call(method, params, answered),
    roster: () => client.roster(),
    emit: () => undefined,
    newId: () => `id-${String(++ids)}`,
  })
  await vi.waitFor(() => expect(client.roster().bots.map((bot) => bot.id)).toEqual(['scout']))
  const sends = () => server.requests.filter((frame) => frame.method === 'conversation.send')
  return { server, chat, media, makeMedia, cacheDir, sends }
}

describe('serverMediaUrl', () => {
  it('serves media on the same host as the WebSocket', () => {
    expect(serverMediaUrl('wss://classify.example.com/ws?x=1', '/media')).toBe(
      'https://classify.example.com/media',
    )
    expect(serverMediaUrl('ws://127.0.0.1:7777', '/media/abc')).toBe(
      'http://127.0.0.1:7777/media/abc',
    )
  })
})

const PPTX_TYPE = 'application/vnd.openxmlformats-officedocument.presentationml.presentation'

function notesPptx(): Uint8Array {
  const text = new TextEncoder()
  return zipStore([
    { path: '[Content_Types].xml', bytes: text.encode('<Types/>') },
    { path: 'ppt/presentation.xml', bytes: text.encode('<p:presentation/>') },
    {
      path: 'ppt/notesSlides/notesSlide1.xml',
      bytes: text.encode('<p:notes>speaker note</p:notes>'),
    },
  ])
}

function sentMediaName(init: RequestInit): string | undefined {
  const headers = init.headers
  if (typeof headers !== 'object' || headers === null) return undefined
  const value = (headers as Record<string, unknown>)[MEDIA_NAME_HEADER]
  return typeof value === 'string' ? value : undefined
}

function zipEntryNames(bytes: Uint8Array): string[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let eocd = -1
  const scanFrom = Math.max(0, bytes.byteLength - 22 - 0xffff)
  for (let index = bytes.byteLength - 22; index >= scanFrom; index -= 1) {
    if (view.getUint32(index, true) === 0x06054b50) {
      eocd = index
      break
    }
  }
  if (eocd < 0) throw new Error('not a zip')
  const count = view.getUint16(eocd + 10, true)
  let offset = view.getUint32(eocd + 16, true)
  const names: string[] = []
  const decoder = new TextDecoder()
  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > bytes.byteLength || view.getUint32(offset, true) !== 0x02014b50) {
      throw new Error('bad zip central directory')
    }
    const nameLength = view.getUint16(offset + 28, true)
    const extraLength = view.getUint16(offset + 30, true)
    const commentLength = view.getUint16(offset + 32, true)
    const start = offset + 46
    names.push(decoder.decode(bytes.subarray(start, start + nameLength)))
    offset = start + nameLength + extraLength + commentLength
  }
  return names
}

describe('Classify Server media: a non-ASCII file name round-trips', () => {
  it('keeps Korean, Japanese, emoji, and spaced names from upload through download', async () => {
    const seen: { method: string; name: string | undefined; disposition: string | null }[] = []
    const h = await setup(async (url, init) => {
      const response = await fetch(url, init)
      seen.push({
        method: init.method ?? 'GET',
        name: sentMediaName(init),
        disposition: response.headers.get('content-disposition'),
      })
      return response
    })
    const pptx = notesPptx()
    const decomposed = '계획.png'.normalize('NFD')
    const files: BytesSource[] = [
      { kind: 'bytes', name: '사진.png', mimeType: 'image/png', data: new Uint8Array([1, 2, 3]) },
      { kind: 'bytes', name: '写真.jpg', mimeType: 'image/jpeg', data: new Uint8Array([4, 5, 6]) },
      {
        kind: 'bytes',
        name: 'note 📄.md',
        mimeType: 'text/markdown',
        data: new Uint8Array([7, 8, 9]),
      },
      {
        kind: 'bytes',
        name: 'my file.md',
        mimeType: 'text/markdown',
        data: new Uint8Array([10, 11, 12]),
      },
      { kind: 'bytes', name: '발표 ノート 📄.pptx', mimeType: PPTX_TYPE, data: pptx },
      {
        kind: 'bytes',
        name: decomposed,
        mimeType: 'image/png',
        data: new Uint8Array([13, 14, 15]),
      },
    ]
    const stored = files.map((file) => nfc(file.name))

    const attachments: Attachment[] = []
    for (const file of files) attachments.push(await uploaded(h.media, file))
    const result = await h.chat.send({ sessionKey: KEY, text: 'files', attachments })

    expect(result).toMatchObject({ ok: true })
    expect(h.sends().at(-1)?.params).toMatchObject({
      attachments: stored.map((name) => ({ name })),
    })
    expect(h.server.messages(CONVERSATION).at(-1)).toMatchObject({
      kind: 'user',
      attachments: stored.map((name) => ({ name })),
    })
    expect(seen.filter((row) => row.method === 'PUT').map((row) => row.name)).toEqual(
      files.map((file) => encodeMediaName(nfc(file.name))),
    )

    const fresh = h.makeMedia(await tempDir())
    const downloaded: Uint8Array[] = []
    for (const file of files) {
      const resolved = await fresh.resolve(serverMediaRef(sha(file.data)))
      expect(resolved.ok).toBe(true)
      if (!resolved.ok) continue
      const bytes = new Uint8Array(await readFile(resolved.path))
      expect(sha(bytes)).toBe(sha(file.data))
      expect(bytes).toEqual(file.data)
      downloaded.push(bytes)
    }
    const dispositions = seen
      .filter((row) => row.method === 'GET' && row.disposition)
      .map((row) => row.disposition ?? '')
    expect(dispositions.map((header) => fileNameFromContentDisposition(header))).toEqual(stored)
    for (const header of dispositions) {
      expect([...header].every((char) => char.charCodeAt(0) <= 0x7e)).toBe(true)
    }
    const saved = downloaded.find((bytes) => sha(bytes) === sha(pptx))
    if (!saved) throw new Error('missing pptx')
    expect(zipEntryNames(saved)).toEqual(zipEntryNames(pptx))
    expect(zipEntryNames(saved).filter((name) => name.startsWith('ppt/notesSlides/'))).toEqual([
      'ppt/notesSlides/notesSlide1.xml',
    ])
  })
})

describe('Classify Server media: upload then send', () => {
  it('uploads the file, then sends the media id with the message', async () => {
    const h = await setup()
    const id = sha(PNG)

    const result = await h.chat.send({
      sessionKey: KEY,
      text: 'look',
      attachments: [await uploaded(h.media, png())],
    })

    expect(result).toMatchObject({ ok: true })
    expect(h.server.mediaRequests).toEqual([{ method: 'PUT', pathname: '/media' }])
    const attachment = { media: id, name: 'shot.png', type: 'image/png', size: PNG.byteLength }
    expect(h.sends().at(-1)?.params).toMatchObject({ text: 'look', attachments: [attachment] })
    expect(h.server.messages(CONVERSATION).at(-1)).toMatchObject({
      kind: 'user',
      attachments: [attachment],
    })
  })

  it('sends a file with no text and several files in order', async () => {
    const h = await setup()
    const other = new Uint8Array([1, 2, 3])

    const result = await h.chat.send({
      sessionKey: KEY,
      text: '',
      attachments: [
        await uploaded(h.media, png()),
        await uploaded(h.media, {
          kind: 'bytes',
          name: 'a.txt',
          mimeType: 'text/plain',
          data: other,
        }),
      ],
    })

    expect(result).toMatchObject({ ok: true })
    expect(h.sends().at(-1)?.params).toMatchObject({
      attachments: [{ media: sha(PNG) }, { media: sha(other) }],
    })
  })
})

describe('Classify Server media: the cache is keyed by media id', () => {
  it('keeps the uploaded bytes under the media id, so the sent image needs no download', async () => {
    const h = await setup()
    const id = sha(PNG)
    await uploaded(h.media, png())

    expect(await readdir(h.cacheDir)).toEqual([`${id}.png`])
    const resolved = await h.media.resolve(serverMediaRef(id))
    expect(resolved).toEqual({ ok: true, path: join(h.cacheDir, `${id}.png`) })
    expect(h.server.mediaRequests.filter((request) => request.method === 'GET')).toEqual([])
  })

  it('stores the same bytes once, whatever the local file was called', async () => {
    const h = await setup()
    await uploaded(h.media, png('a.png'))
    const second = await uploaded(h.media, png('b.png'))

    expect(await readdir(h.cacheDir)).toEqual([`${sha(PNG)}.png`])
    expect(second).toMatchObject({ name: 'a.png' })
  })

  it('downloads a media id once with a signed request and reads it from the cache after', async () => {
    const h = await setup()
    const sent = h.server.addMedia(PNG, 'chart.png', 'image/png')
    const fresh = h.makeMedia(await tempDir())

    const [first, second] = await Promise.all([
      fresh.resolve(serverMediaRef(sent.media)),
      fresh.resolve(serverMediaRef(sent.media)),
    ])
    const third = await fresh.resolve(serverMediaRef(sent.media))

    expect(first.ok && first.path.endsWith(`${sent.media}.png`)).toBe(true)
    expect(second).toEqual(first)
    expect(third).toEqual(first)
    if (first.ok) expect(new Uint8Array(await readFile(first.path))).toEqual(PNG)
    expect(h.server.mediaRequests).toEqual([{ method: 'GET', pathname: `/media/${sent.media}` }])
  })

  it('downloads a file whose name has Korean, spaces, or an emoji', async () => {
    const h = await setup()
    const fresh = h.makeMedia(await tempDir())
    const cases = [
      ['노트-검색어-각도.md', new Uint8Array([1, 2, 3])],
      ['my file.md', new Uint8Array([4, 5, 6])],
      ['note 📄.md', new Uint8Array([7, 8, 9])],
    ] as const
    for (const [name, bytes] of cases) {
      const sent = h.server.addMedia(bytes, name, 'text/markdown')
      const resolved = await fresh.resolve(serverMediaRef(sent.media))
      expect(resolved.ok).toBe(true)
      if (!resolved.ok) continue
      expect(resolved.path.endsWith(`${sent.media}.md`)).toBe(true)
      expect(new Uint8Array(await readFile(resolved.path))).toEqual(bytes)
    }
  })

  it('refuses refs that are not server media, and media the server does not have', async () => {
    const h = await setup()
    await expect(h.media.resolve('media://inbound/a.png')).resolves.toEqual({
      ok: false,
      error: 'Not a Classify Server media reference.',
    })
    await expect(h.media.resolve(serverMediaRef('0'.repeat(64)))).resolves.toEqual({
      ok: false,
      error: 'no media',
    })
  })
})

function fakeIpc() {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
  const ipc = {
    handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
      handlers.set(channel, handler)
    },
    removeHandler: (channel: string) => handlers.delete(channel),
  } as unknown as Pick<IpcMain, 'handle' | 'removeHandler'>
  return { ipc, handlers }
}

describe('Classify Server media: a received attachment renders from the reference', () => {
  it('draws the chip from the reference, then saves and copies the image through the cache', async () => {
    const h = await setup()
    const sent = h.server.addMedia(PNG, 'chart.png', 'image/png')
    h.server.addRow({
      kind: 'assistant',
      id: 'reply-1',
      conversation: CONVERSATION,
      turn: null,
      text: 'here',
      post: 'reply',
      attachments: [sent],
      model: null,
    })

    const history = await h.chat.openSession(KEY)
    const ref = serverMediaRef(sent.media)
    expect(history.messages.at(-1)?.attachments).toEqual([
      { name: 'chart.png', mimeType: 'image/png', size: PNG.byteLength, ref },
    ])

    const target = join(await tempDir(), '..', 'saved.png')
    const { ipc, handlers } = fakeIpc()
    registerLocalFilesIpc({
      ipc,
      getWindow: () => null,
      openPath: vi.fn(),
      showItemInFolder: vi.fn(),
      chooseSavePath: async () => target,
      serverMedia: (value) => h.media.resolve(value),
    })
    const event = { sender: { getType: () => 'window' } }
    await expect(
      handlers.get(LOCAL_FILE_CHANNELS.save)?.(event, ref, 'chart.png'),
    ).resolves.toEqual({ ok: true })
    expect(new Uint8Array(await readFile(target))).toEqual(PNG)

    const copied = await readLocalImageBytes(ref, (value) => h.media.resolve(value))
    expect(copied.ok && new Uint8Array(copied.bytes)).toEqual(PNG)
    expect(h.server.mediaRequests).toEqual([{ method: 'GET', pathname: `/media/${sent.media}` }])
  })
})

describe('Classify Server media: an upload error surfaces', () => {
  it('returns the server reason and sends nothing', async () => {
    const h = await setup()
    h.server.mediaLimit = 4

    const result = await h.media.upload(png())

    expect(result).toEqual({
      ok: false,
      error: 'shot.png was not uploaded: upload is over the limit',
    })
    await expect(readdir(h.cacheDir)).rejects.toThrow()
  })

  it('returns the reason a revoked device is refused', async () => {
    const h = await setup()
    h.server.failMedia = { status: 401, code: 'revoked', message: 'this device was revoked' }

    const result = await h.media.upload(png())

    expect(result).toEqual({
      ok: false,
      error: 'shot.png was not uploaded: this device was revoked',
    })
    expect(h.server.mediaRequests).toHaveLength(1)
  })

  it('says so when the server cannot be reached, without a local copy', async () => {
    const cacheDir = await tempDir()
    const media = (target: { url: string; device: string } | null) =>
      createServerMedia({
        cacheDir,
        target: () => target,
        sign: () => 'x',
        headers: () => undefined,
        fetch: () => Promise.reject(new Error('connect ECONNREFUSED')),
      })

    await expect(media({ url: 'ws://127.0.0.1:9', device: 'd' }).upload(png())).resolves.toEqual({
      ok: false,
      error: 'Could not upload shot.png: connect ECONNREFUSED',
    })
    await expect(media(null).upload(png())).resolves.toEqual({
      ok: false,
      error: 'Not connected to a Classify Server.',
    })
    await expect(readdir(cacheDir)).rejects.toThrow()
  })

  it('does not change files on an edit', async () => {
    const h = await setup()
    const result = await h.chat.send({
      sessionKey: KEY,
      text: 'again',
      attachments: [await uploaded(h.media, png())],
      replaceId: 'm-1',
    })
    expect(result).toEqual({
      ok: false,
      error: 'Editing a message to a Classify Server bot cannot change its files.',
    })
    expect(h.sends()).toEqual([])
  })
})

describe('Classify Server media: opening a reference', () => {
  it('sends server refs to the server cache', async () => {
    const serverMedia = vi.fn(async () => ({ ok: false as const, error: 'server' }))
    const { ipc, handlers } = fakeIpc()
    registerLocalFilesIpc({
      ipc,
      getWindow: () => null,
      openPath: vi.fn(),
      showItemInFolder: vi.fn(),
      serverMedia,
    })
    const event = { sender: { getType: () => 'window' } }
    const serverRef = serverMediaRef(sha(PNG))
    await expect(handlers.get(LOCAL_FILE_CHANNELS.open)?.(event, serverRef)).resolves.toEqual({
      ok: false,
      error: 'server',
      reason: 'remote',
    })
    expect(serverMedia.mock.calls).toEqual([[serverRef]])
  })

  it('says so when no server is paired', async () => {
    const { ipc, handlers } = fakeIpc()
    registerLocalFilesIpc({
      ipc,
      getWindow: () => null,
      openPath: vi.fn(),
      showItemInFolder: vi.fn(),
    })
    const event = { sender: { getType: () => 'window' } }
    await expect(
      handlers.get(LOCAL_FILE_CHANNELS.open)?.(event, serverMediaRef(sha(PNG))),
    ).resolves.toEqual({
      ok: false,
      error: 'Not connected to a Classify Server.',
      reason: 'remote',
    })
  })
})

type Sent = {
  method: string
  pathname: string
  headers: Record<string, string>
  body: unknown
  chunks: number[]
}

function recording(sent: Sent[]): MediaFetch {
  return async (url, init) => {
    const headers = { ...(init.headers as Record<string, string>) }
    const row: Sent = {
      method: init.method ?? 'GET',
      pathname: new URL(url).pathname,
      headers,
      body: init.body,
      chunks: [],
    }
    sent.push(row)
    if (!(init.body instanceof ReadableStream)) return fetch(url, init)
    const reader = (init.body as ReadableStream<Uint8Array>).getReader()
    const parts: Uint8Array[] = []
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      row.chunks.push(value.byteLength)
      parts.push(value)
    }
    return fetch(url, { ...init, body: Buffer.concat(parts), duplex: undefined })
  }
}

async function diskFile(name: string, bytes: Uint8Array): Promise<string> {
  const dir = join(await tempDir(), '..', 'files')
  await mkdir(dir, { recursive: true })
  const path = join(dir, name)
  await writeFile(path, bytes)
  return path
}

function filled(size: number): Uint8Array {
  const bytes = new Uint8Array(size)
  for (let index = 0; index < size; index += 1) bytes[index] = (index * 7 + 3) % 251
  return bytes
}

const UPLOAD_ID = '3f2c8a9e-1b7d-4c6a-9e2f-5d8b7a6c4e1f'

describe('Classify Server media: a file on disk streams to the server', () => {
  it('sends a file up to one part as a single streamed PUT with its length', async () => {
    const sent: Sent[] = []
    const h = await setup(recording(sent))
    const bytes = filled(300 * 1024)
    const path = await diskFile('report.pdf', bytes)
    const progress: [number, number][] = []

    const result = await h.media.upload(
      { kind: 'path', path, mimeType: 'application/pdf' },
      { onProgress: (done, total) => progress.push([done, total]) },
    )

    expect(result).toEqual({
      ok: true,
      attachment: {
        media: sha(bytes),
        name: 'report.pdf',
        type: 'application/pdf',
        size: bytes.byteLength,
      },
    })
    expect(sent.map((row) => [row.method, row.pathname])).toEqual([['PUT', '/media']])
    const [put] = sent
    expect(put?.body).toBeInstanceOf(ReadableStream)
    expect(put?.headers['content-length']).toBe(String(bytes.byteLength))
    expect(put?.chunks.length).toBeGreaterThan(1)
    expect(Math.max(...(put?.chunks ?? []))).toBeLessThan(bytes.byteLength)
    expect(progress.at(-1)).toEqual([bytes.byteLength, bytes.byteLength])
    expect(progress.map(([done]) => done)).toEqual(
      [...progress.map(([done]) => done)].sort((a, b) => a - b),
    )
    expect(await readdir(h.cacheDir)).toEqual([`${sha(bytes)}.pdf`])
  })

  it('sends a larger file in ordered parts and leaves no copy in the cache', async () => {
    const sent: Sent[] = []
    const partBytes = 64 * 1024
    const h = await setup(recording(sent), { partBytes })
    h.server.partLimit = partBytes
    const bytes = filled(partBytes * 3 + 1000)
    const path = await diskFile('클립 영상.mov', bytes)
    const progress: number[] = []

    const result = await h.media.upload(
      { kind: 'path', path, mimeType: 'video/quicktime' },
      { id: UPLOAD_ID, onProgress: (done) => progress.push(done) },
    )

    expect(result).toEqual({
      ok: true,
      attachment: {
        media: sha(bytes),
        name: '클립 영상.mov',
        type: 'video/quicktime',
        size: bytes.byteLength,
      },
    })
    expect(sent.map((row) => row.pathname)).toEqual(
      [0, 1, 2, 3].map((n) => mediaUploadPartPath(UPLOAD_ID, n)),
    )
    expect(sent.map((row) => Number(row.headers['content-length']))).toEqual([
      partBytes,
      partBytes,
      partBytes,
      1000,
    ])
    expect(sent.every((row) => row.body instanceof ReadableStream)).toBe(true)
    expect(sent[0]?.headers[MEDIA_SIZE_HEADER]).toBe(String(bytes.byteLength))
    expect(sent[0]?.headers[MEDIA_NAME_HEADER]).toBe(encodeMediaName('클립 영상.mov'))
    expect(sent[1]?.headers[MEDIA_SIZE_HEADER]).toBeUndefined()
    expect(progress.at(-1)).toBe(bytes.byteLength)
    expect(h.server.openUploads()).toEqual([])
    await expect(readdir(h.cacheDir)).rejects.toThrow()
  })

  it('streams parts through the real fetch with their lengths', async () => {
    const partBytes = 64 * 1024
    const h = await setup(undefined, { partBytes })
    h.server.partLimit = partBytes
    const bytes = filled(partBytes * 2 + 17)
    const path = await diskFile('dump.bin', bytes)

    const result = await h.media.upload({ kind: 'path', path, mimeType: '' })

    expect(result).toMatchObject({
      ok: true,
      attachment: { media: sha(bytes), size: bytes.byteLength },
    })
    expect(h.server.mediaRequests.map((request) => request.pathname)).toHaveLength(3)
  })

  it('says the file changed when it shrinks while it uploads', async () => {
    const bytes = filled(300 * 1024)
    const path = await diskFile('notes.log', bytes)
    const h = await setup(async (url, init) => {
      await truncate(path, 1000)
      return fetch(url, init)
    })

    await expect(h.media.upload({ kind: 'path', path, mimeType: 'text/plain' })).resolves.toEqual({
      ok: false,
      error: 'notes.log changed while it was uploading.',
    })
  })

  it('refuses a file over 1 GB and a folder before sending anything', async () => {
    const sent: Sent[] = []
    const h = await setup(recording(sent))
    const big = await diskFile('backup.tar', new Uint8Array())
    await truncate(big, ATTACHMENT_MAX_BYTES + 1)
    const folder = join(big, '..')

    await expect(
      h.media.upload({ kind: 'path', path: big, mimeType: 'application/x-tar' }),
    ).resolves.toEqual({ ok: false, error: 'backup.tar is over the 1 GB limit.' })
    await expect(h.media.upload({ kind: 'path', path: folder, mimeType: '' })).resolves.toEqual({
      ok: false,
      error: 'Could not read files.',
    })
    expect(sent).toEqual([])
  })

  it('cancels a chunked upload: reading stops and the partial upload is deleted', async () => {
    const partBytes = 256 * 1024
    const bytes = filled(partBytes * 4)
    const path = await diskFile('long.mov', bytes)
    const requests: [string, string][] = []
    let read = 0
    let after: Promise<unknown> | null = null
    let media: ServerMedia | null = null
    const fakeFetch: MediaFetch = async (url, init) => {
      const pathname = new URL(url).pathname
      requests.push([init.method ?? 'GET', pathname])
      if (init.method === 'DELETE') return new Response('{}', { status: 200 })
      const reader = (init.body as ReadableStream<Uint8Array>).getReader()
      if (pathname === mediaUploadPartPath(UPLOAD_ID, 0)) {
        for (let next = await reader.read(); !next.done; next = await reader.read()) {
          read += next.value.byteLength
        }
        return Response.json({ received: partBytes }, { status: 202 })
      }
      const first = await reader.read()
      read += first.value?.byteLength ?? 0
      media?.cancel(UPLOAD_ID)
      after = reader.read()
      after.catch(() => undefined)
      throw init.signal?.reason ?? new Error('aborted')
    }
    media = createServerMedia({
      cacheDir: await tempDir(),
      target: () => ({ url: 'ws://127.0.0.1:9', device: 'd' }),
      sign: () => 'x',
      headers: () => undefined,
      fetch: fakeFetch,
      partBytes,
    })

    const result = await media.upload(
      { kind: 'path', path, mimeType: 'video/quicktime' },
      { id: UPLOAD_ID },
    )

    expect(result).toEqual({ ok: false, error: 'The upload of long.mov was cancelled.' })
    expect(requests).toEqual([
      ['PUT', mediaUploadPartPath(UPLOAD_ID, 0)],
      ['PUT', mediaUploadPartPath(UPLOAD_ID, 1)],
      ['DELETE', mediaUploadPath(UPLOAD_ID)],
    ])
    await expect(after).rejects.toBeDefined()
    expect(read).toBeLessThan(partBytes * 2)
  })

  it('gives up when an upload stops moving, and deletes the partial upload', async () => {
    const requests: string[] = []
    const media = createServerMedia({
      cacheDir: await tempDir(),
      target: () => ({ url: 'ws://127.0.0.1:9', device: 'd' }),
      sign: () => 'x',
      headers: () => undefined,
      partBytes: 4,
      idleMs: 50,
      fetch: (url, init) => {
        requests.push(`${init.method ?? 'GET'} ${new URL(url).pathname}`)
        if (init.method === 'DELETE') return Promise.resolve(new Response('{}'))
        return new Promise((_, reject) => {
          init.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        })
      },
    })

    const result = await media.upload(
      { kind: 'bytes', name: 'slow.bin', mimeType: '', data: filled(10) },
      { id: UPLOAD_ID },
    )

    expect(result).toEqual({
      ok: false,
      error: 'Could not upload slow.bin: the upload stopped moving for 1 seconds',
    })
    expect(requests).toEqual([
      `PUT ${mediaUploadPartPath(UPLOAD_ID, 0)}`,
      `DELETE ${mediaUploadPath(UPLOAD_ID)}`,
    ])
  })

  it('downloads a large file into the cache without a total time limit', async () => {
    const h = await setup()
    const bytes = filled(2 * 1024 * 1024)
    const sent = h.server.addMedia(bytes, 'scan.pdf', 'application/pdf')
    const fresh = h.makeMedia(await tempDir())

    const resolved = await fresh.resolve(serverMediaRef(sent.media))

    expect(resolved.ok).toBe(true)
    if (resolved.ok) expect(sha(new Uint8Array(await readFile(resolved.path)))).toBe(sha(bytes))
    expect(
      (await readdir(join(resolved.ok ? resolved.path : '', '..'))).some((name) =>
        name.endsWith('.part'),
      ),
    ).toBe(false)
  })
})
