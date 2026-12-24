import { realpathSync } from 'node:fs'
import type { IpcMain } from 'electron'
import { chmod, mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_FILE_CHANNELS } from '../../shared/local-files'
import { registerLocalFilesIpc } from './ipc'

type Handler = (event: { sender: { getType(): string } }, ...args: unknown[]) => unknown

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
  const { rm } = await import('node:fs/promises')
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('registerLocalFilesIpc', () => {
  it('opens and reveals only absolute existing files from an app window', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'classify-local-ipc-'))
    dirs.push(dir)
    const file = join(dir, 'a.txt')
    await writeFile(file, 'x')

    const openPath = vi.fn(async (_path: string) => '')
    const showItemInFolder = vi.fn((_path: string) => {})
    const { ipc, handlers } = fakeIpc()
    const stop = registerLocalFilesIpc({
      ipc,
      getWindow: () => null,
      openPath,
      showItemInFolder,
    })

    const event = { sender: { getType: () => 'window' } }
    const open = handlers.get(LOCAL_FILE_CHANNELS.open)
    const reveal = handlers.get(LOCAL_FILE_CHANNELS.reveal)
    expect(open).toBeTruthy()
    expect(reveal).toBeTruthy()

    await expect(open?.(event, file)).resolves.toEqual({ ok: true })
    expect(realpathSync(String(openPath.mock.calls[0]?.[0]))).toBe(realpathSync(file))

    await expect(open?.(event, 'relative.txt')).resolves.toEqual({
      ok: false,
      error: 'Path must be an absolute local file path.',
      reason: 'failed',
    })

    await expect(reveal?.(event, file)).resolves.toBe(true)
    expect(realpathSync(String(showItemInFolder.mock.calls[0]?.[0]))).toBe(realpathSync(file))

    await expect(reveal?.(event, 'nope')).resolves.toBe(false)
    stop()
  })

  it('saves a copy of Classify Server media where the user picks', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'classify-local-ipc-'))
    dirs.push(dir)
    const cached = join(dir, 'abc.pdf')
    await writeFile(cached, 'pdf')
    const target = join(dir, 'report.pdf')
    const chooseSavePath = vi.fn(async (_name: string) => target as string | null)
    const { ipc, handlers } = fakeIpc()
    const stop = registerLocalFilesIpc({
      ipc,
      getWindow: () => null,
      openPath: vi.fn(),
      showItemInFolder: vi.fn(),
      chooseSavePath,
      serverMedia: async () => ({ ok: true as const, path: cached }),
    })
    const event = { sender: { getType: () => 'window' } }
    const save = handlers.get(LOCAL_FILE_CHANNELS.save)
    const ref = `media://${'a'.repeat(64)}`

    await expect(save?.(event, ref, 'report.pdf')).resolves.toEqual({ ok: true })
    expect(chooseSavePath).toHaveBeenCalledWith('report.pdf')
    expect(await readFile(target, 'utf8')).toBe('pdf')

    chooseSavePath.mockResolvedValueOnce(null)
    await expect(save?.(event, ref, 'report.pdf')).resolves.toEqual({ ok: true })
    stop()
  })

  it('says why a file did not open', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'classify-local-ipc-'))
    dirs.push(dir)
    const file = join(dir, 'plan.hwp')
    await writeFile(file, 'x')
    const openPath = vi.fn(async (_path: string) => 'Failed to open path')
    const { ipc, handlers } = fakeIpc()
    const stop = registerLocalFilesIpc({
      ipc,
      getWindow: () => null,
      openPath,
      showItemInFolder: vi.fn(),
    })
    const event = { sender: { getType: () => 'window' } }
    const open = handlers.get(LOCAL_FILE_CHANNELS.open)

    await expect(open?.(event, file)).resolves.toEqual({
      ok: false,
      error: 'Failed to open path',
      reason: 'no-app',
    })
    await expect(open?.(event, join(dir, 'gone.hwp'))).resolves.toEqual({
      ok: false,
      error: 'File not found.',
      reason: 'missing',
    })
    openPath.mockRejectedValueOnce(new Error('boom'))
    await expect(open?.(event, file)).resolves.toEqual({
      ok: false,
      error: 'boom',
      reason: 'failed',
    })
    stop()
  })

  it('reports a server file that cannot be fetched as remote', async () => {
    const { ipc, handlers } = fakeIpc()
    const stop = registerLocalFilesIpc({
      ipc,
      getWindow: () => null,
      openPath: vi.fn(),
      showItemInFolder: vi.fn(),
      serverMedia: async () => ({ ok: false as const, error: 'the server answered 502' }),
    })
    const event = { sender: { getType: () => 'window' } }

    await expect(
      handlers.get(LOCAL_FILE_CHANNELS.open)?.(event, `media://${'a'.repeat(64)}`, 'a.pdf'),
    ).resolves.toEqual({ ok: false, error: 'the server answered 502', reason: 'remote' })
    stop()
  })

  it('opens a server file through its named copy and a local file in place', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'classify-local-ipc-'))
    dirs.push(dir)
    const cached = join(dir, `${'a'.repeat(64)}.pdf`)
    await writeFile(cached, 'pdf')
    const local = join(dir, 'mine.txt')
    await writeFile(local, 'x')
    const named = join(dir, 'open-copy', 'report.pdf')
    const openCopy = vi.fn(async (_path: string, _name?: string) => {
      await mkdir(join(dir, 'open-copy'), { recursive: true })
      await writeFile(named, 'pdf')
      return named
    })
    const openPath = vi.fn(async (_path: string) => '')
    const { ipc, handlers } = fakeIpc()
    const stop = registerLocalFilesIpc({
      ipc,
      getWindow: () => null,
      openPath,
      showItemInFolder: vi.fn(),
      serverMedia: async () => ({ ok: true as const, path: cached }),
      openCopy,
    })
    const event = { sender: { getType: () => 'window' } }
    const open = handlers.get(LOCAL_FILE_CHANNELS.open)

    await expect(open?.(event, `media://${'a'.repeat(64)}`, 'report.pdf')).resolves.toEqual({
      ok: true,
    })
    expect(openCopy).toHaveBeenCalledWith(cached, 'report.pdf')
    expect(realpathSync(String(openPath.mock.calls[0]?.[0]))).toBe(realpathSync(named))

    await expect(open?.(event, local, 'mine.txt')).resolves.toEqual({ ok: true })
    expect(openCopy).toHaveBeenCalledTimes(1)
    expect(realpathSync(String(openPath.mock.calls[1]?.[0]))).toBe(realpathSync(local))
    stop()
  })

  it('saves a writable copy of a server file to Downloads without overwriting', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'classify-local-ipc-'))
    dirs.push(dir)
    const cached = join(dir, 'abc.pdf')
    await writeFile(cached, 'pdf')
    await chmod(cached, 0o444)
    const downloads = join(dir, 'Downloads')
    await mkdir(downloads)
    await writeFile(join(downloads, 'report.pdf'), 'earlier')
    const { ipc, handlers } = fakeIpc()
    const stop = registerLocalFilesIpc({
      ipc,
      getWindow: () => null,
      openPath: vi.fn(),
      showItemInFolder: vi.fn(),
      serverMedia: async () => ({ ok: true as const, path: cached }),
      downloadsDir: () => downloads,
    })
    const event = { sender: { getType: () => 'window' } }

    await expect(
      handlers.get(LOCAL_FILE_CHANNELS.saveToDownloads)?.(
        event,
        `media://${'a'.repeat(64)}`,
        'report.pdf',
      ),
    ).resolves.toEqual({ ok: true })
    expect(await readFile(join(downloads, 'report.pdf'), 'utf8')).toBe('earlier')
    expect(await readFile(join(downloads, 'report (1).pdf'), 'utf8')).toBe('pdf')
    expect((await stat(join(downloads, 'report (1).pdf'))).mode & 0o200).not.toBe(0)
    stop()
  })
})
