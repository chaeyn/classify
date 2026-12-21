import { access, chmod, copyFile } from 'node:fs/promises'
import { extname, join, parse } from 'node:path'
import type { BrowserWindow, IpcMain, WebContents } from 'electron'
import {
  LOCAL_FILE_CHANNELS,
  parseServerMediaRef,
  type LocalFileOpenResult,
  type LocalFileSaveResult,
  type LocalFileThumbnailResult,
} from '../../shared/local-files'
import { resolveLocalFile, resolveLocalPath } from './paths'

type IpcMainLike = Pick<IpcMain, 'handle' | 'removeHandler'>

export type MediaResult = { ok: true; path: string } | { ok: false; error: string }

type LocalFilesIpcDeps = {
  ipc: IpcMainLike
  getWindow: () => BrowserWindow | null
  openPath: (path: string) => Promise<string>
  showItemInFolder: (path: string) => void
  chooseSavePath?: (name: string) => Promise<string | null>
  serverMedia?: (ref: string) => Promise<MediaResult>
  openCopy?: (cachedPath: string, name?: string) => Promise<string>
  chooseApp?: (path: string) => Promise<string>
  downloadsDir?: () => string
}

function nameOf(raw: unknown): string | undefined {
  return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined
}

function failure(reason: Extract<LocalFileOpenResult, { ok: false }>['reason'], error: string) {
  return { ok: false as const, error, reason }
}

async function freeDownloadPath(dir: string, name: string): Promise<string> {
  const { name: stem } = parse(name)
  const ext = extname(name)
  for (let n = 0; ; n += 1) {
    const candidate = join(dir, n === 0 ? name : `${stem} (${String(n)})${ext}`)
    const taken = await access(candidate).then(
      () => true,
      () => false,
    )
    if (!taken) return candidate
  }
}

function fromAppWindow(getWindow: () => BrowserWindow | null, sender: WebContents): boolean {
  const window = getWindow()
  if (window && !window.isDestroyed() && sender === window.webContents) return true
  return sender.getType() === 'window'
}

export function registerLocalFilesIpc({
  ipc,
  getWindow,
  openPath,
  showItemInFolder,
  chooseSavePath,
  serverMedia,
  openCopy,
  chooseApp,
  downloadsDir,
}: LocalFilesIpcDeps): () => void {
  const materialize = async (raw: unknown): Promise<MediaResult | { ok: true; path: unknown }> => {
    if (!parseServerMediaRef(raw)) return { ok: true, path: raw }
    if (!serverMedia) return { ok: false, error: 'Not connected to a Classify Server.' }
    return serverMedia(raw as string)
  }

  const named = async (
    raw: unknown,
    nameRaw: unknown,
  ): Promise<MediaResult | { ok: true; path: unknown }> => {
    const file = await materialize(raw)
    if (!file.ok || !openCopy || !parseServerMediaRef(raw) || typeof file.path !== 'string') {
      return file
    }
    try {
      return { ok: true, path: await openCopy(file.path, nameOf(nameRaw)) }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  ipc.handle(
    LOCAL_FILE_CHANNELS.open,
    async (event, pathRaw: unknown, nameRaw: unknown): Promise<LocalFileOpenResult> => {
      if (!fromAppWindow(getWindow, event.sender)) return failure('failed', 'Not allowed.')
      const file = await named(pathRaw, nameRaw)
      if (!file.ok) {
        return failure(parseServerMediaRef(pathRaw) ? 'remote' : 'failed', file.error)
      }
      const resolved = resolveLocalFile(file.path)
      if (typeof resolved === 'string') {
        return failure(resolved === 'File not found.' ? 'missing' : 'failed', resolved)
      }
      try {
        const error = await openPath(resolved.path)
        return error ? failure('no-app', error) : { ok: true }
      } catch (error) {
        return failure('failed', error instanceof Error ? error.message : String(error))
      }
    },
  )

  ipc.handle(
    LOCAL_FILE_CHANNELS.openWith,
    async (event, pathRaw: unknown, nameRaw: unknown): Promise<LocalFileSaveResult> => {
      if (!fromAppWindow(getWindow, event.sender) || !chooseApp) {
        return { ok: false, error: 'Not allowed.' }
      }
      const file = await named(pathRaw, nameRaw)
      if (!file.ok) return file
      const resolved = resolveLocalFile(file.path)
      if (typeof resolved === 'string') return { ok: false, error: resolved }
      const error = await chooseApp(resolved.path).catch((cause: unknown) =>
        cause instanceof Error ? cause.message : String(cause),
      )
      return error ? { ok: false, error } : { ok: true }
    },
  )

  ipc.handle(
    LOCAL_FILE_CHANNELS.reveal,
    async (event, pathRaw: unknown, nameRaw: unknown): Promise<boolean> => {
      if (!fromAppWindow(getWindow, event.sender)) return false
      const file = await named(pathRaw, nameRaw)
      if (!file.ok) return false
      const resolved = resolveLocalPath(file.path)
      if (typeof resolved !== 'string') return false
      try {
        showItemInFolder(resolved)
        return true
      } catch {
        return false
      }
    },
  )

  ipc.handle(
    LOCAL_FILE_CHANNELS.thumbnail,
    async (event, pathRaw: unknown, maxEdge: unknown): Promise<LocalFileThumbnailResult> => {
      if (!fromAppWindow(getWindow, event.sender)) {
        return { ok: false, error: 'Not allowed.' }
      }
      const file = await materialize(pathRaw)
      if (!file.ok) return file
      const { createLocalThumbnail } = await import('./thumbnail')
      return createLocalThumbnail(file.path, maxEdge)
    },
  )

  ipc.handle(
    LOCAL_FILE_CHANNELS.save,
    async (event, pathRaw: unknown, nameRaw: unknown): Promise<LocalFileSaveResult> => {
      if (!fromAppWindow(getWindow, event.sender) || !chooseSavePath) {
        return { ok: false, error: 'Not allowed.' }
      }
      const file = await materialize(pathRaw)
      if (!file.ok) return file
      const resolved = resolveLocalFile(file.path)
      if (typeof resolved === 'string') return { ok: false, error: resolved }
      const name = typeof nameRaw === 'string' && nameRaw.trim() ? nameRaw.trim() : 'file'
      const target = await chooseSavePath(name.replace(/[/\\\0]/g, '_'))
      if (!target) return { ok: true }
      try {
        await copyFile(resolved.path, target)
        return { ok: true }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    },
  )

  ipc.handle(
    LOCAL_FILE_CHANNELS.saveToDownloads,
    async (event, pathRaw: unknown, nameRaw: unknown): Promise<LocalFileSaveResult> => {
      if (!fromAppWindow(getWindow, event.sender) || !downloadsDir) {
        return { ok: false, error: 'Not allowed.' }
      }
      const file = await materialize(pathRaw)
      if (!file.ok) return file
      const resolved = resolveLocalFile(file.path)
      if (typeof resolved === 'string') return { ok: false, error: resolved }
      const name = (nameOf(nameRaw) ?? 'file').replace(/[/\\\0]/g, '_')
      try {
        const target = await freeDownloadPath(downloadsDir(), name)
        await copyFile(resolved.path, target)
        await chmod(target, 0o644)
        return { ok: true }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    },
  )

  return () => {
    ipc.removeHandler(LOCAL_FILE_CHANNELS.saveToDownloads)
    ipc.removeHandler(LOCAL_FILE_CHANNELS.openWith)
    ipc.removeHandler(LOCAL_FILE_CHANNELS.save)
    ipc.removeHandler(LOCAL_FILE_CHANNELS.open)
    ipc.removeHandler(LOCAL_FILE_CHANNELS.reveal)
    ipc.removeHandler(LOCAL_FILE_CHANNELS.thumbnail)
  }
}
