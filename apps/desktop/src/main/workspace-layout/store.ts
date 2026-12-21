import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  createDefaultWorkspaceLayout,
  parseWorkspaceLayoutDocument,
  WORKSPACE_LAYOUT_VERSION,
  type PoppedOutWindowV1,
  type WindowBounds,
  type WorkspaceLayoutDocument,
  type WorkspaceLayoutLoadNotice,
  type WorkspaceLayoutPatch,
} from '../../shared/workspace-layout'

type WorkspaceLayoutLoad = {
  readonly document: WorkspaceLayoutDocument
  readonly notice: WorkspaceLayoutLoadNotice | null
}

export interface WorkspaceLayoutStore {
  load(): Promise<WorkspaceLayoutLoad>
  applyPatch(patch: WorkspaceLayoutPatch): Promise<WorkspaceLayoutDocument>
  setMainWindow(mainWindow: WorkspaceLayoutDocument['mainWindow']): Promise<WorkspaceLayoutDocument>
  upsertPoppedOut(entry: PoppedOutWindowV1): Promise<WorkspaceLayoutDocument>
  updatePoppedOutBounds(
    id: string,
    bounds: WindowBounds,
    displayId: number | null,
  ): Promise<WorkspaceLayoutDocument>
  removePoppedOut(id: string): Promise<WorkspaceLayoutDocument>
  current(): WorkspaceLayoutDocument | null
}

type LogFn = (message: string) => void

export function createWorkspaceLayoutStore(
  file: string,
  log: LogFn = (message) => console.error(message),
): WorkspaceLayoutStore {
  let cache: WorkspaceLayoutDocument | null = null
  let notice: WorkspaceLayoutLoadNotice | null = null
  let writeChain: Promise<unknown> = Promise.resolve()

  async function quarantine(suffix: string, reason: string): Promise<void> {
    const target = file.replace(/\.json$/i, `${suffix}.json`)
    try {
      await rename(file, target)
      log(`workspace-layout: moved ${file} → ${target} (${reason})`)
    } catch (error) {
      log(
        `workspace-layout: could not quarantine ${file}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }
  }

  async function read(): Promise<WorkspaceLayoutLoad> {
    if (cache) return { document: cache, notice }
    const raw = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      return { readError: error.message }
    })

    if (raw === null) {
      cache = createDefaultWorkspaceLayout()
      notice = null
      return { document: cache, notice }
    }
    if (typeof raw === 'object' && 'readError' in raw) {
      cache = createDefaultWorkspaceLayout()
      notice = { kind: 'invalid', detail: raw.readError }
      log(`workspace-layout: ignoring ${file}: ${raw.readError}`)
      return { document: cache, notice }
    }

    let json: unknown
    try {
      json = JSON.parse(raw)
    } catch {
      await quarantine('.invalid', 'not JSON')
      cache = createDefaultWorkspaceLayout()
      notice = { kind: 'invalid', detail: 'not JSON' }
      log(`workspace-layout: ignoring ${file}: not JSON`)
      return { document: cache, notice }
    }

    const parsed = parseWorkspaceLayoutDocument(json)
    if ('error' in parsed) {
      if (parsed.newerVersion !== undefined) {
        await quarantine(`.v${parsed.newerVersion}.bak`, parsed.error)
        cache = createDefaultWorkspaceLayout()
        notice = { kind: 'newer', version: parsed.newerVersion }
        log(`workspace-layout: ${parsed.error}; using default layout`)
        return { document: cache, notice }
      }
      await quarantine('.invalid', parsed.error)
      cache = createDefaultWorkspaceLayout()
      notice = { kind: 'invalid', detail: parsed.error }
      log(`workspace-layout: ignoring ${file}: ${parsed.error}`)
      return { document: cache, notice }
    }

    cache = parsed
    notice = null
    return { document: cache, notice }
  }

  async function write(document: WorkspaceLayoutDocument): Promise<WorkspaceLayoutDocument> {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 })
    const temp = `${file}.${process.pid}.tmp`
    await writeFile(temp, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600 })
    await rename(temp, file)
    cache = document
    return cache
  }

  function enqueue(task: () => Promise<WorkspaceLayoutDocument>): Promise<WorkspaceLayoutDocument> {
    const next = writeChain.then(task, task)
    writeChain = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  return {
    load: read,
    current: () => cache,
    applyPatch(patch) {
      return enqueue(async () => {
        const { document } = await read()
        const poppedOut = document.poppedOut.map((entry) => {
          const fromPatch = patch.poppedOut.find((item) => item.id === entry.id)
          return fromPatch ? { ...entry, pane: fromPatch.pane } : entry
        })
        return write({
          ...document,
          version: WORKSPACE_LAYOUT_VERSION,
          tree: patch.tree,
          focusedPaneId: patch.focusedPaneId,
          maximizedPaneId: patch.maximizedPaneId,
          poppedOut,
          paneZooms: patch.paneZooms,
        })
      })
    },
    setMainWindow(mainWindow) {
      return enqueue(async () => {
        const { document } = await read()
        if (
          document.mainWindow?.isMaximized === mainWindow?.isMaximized &&
          document.mainWindow?.displayId === mainWindow?.displayId &&
          document.mainWindow?.bounds.x === mainWindow?.bounds.x &&
          document.mainWindow?.bounds.y === mainWindow?.bounds.y &&
          document.mainWindow?.bounds.width === mainWindow?.bounds.width &&
          document.mainWindow?.bounds.height === mainWindow?.bounds.height
        ) {
          return document
        }
        return write({ ...document, mainWindow })
      })
    },
    upsertPoppedOut(entry) {
      return enqueue(async () => {
        const { document } = await read()
        const rest = document.poppedOut.filter((item) => item.id !== entry.id)
        return write({ ...document, poppedOut: [...rest, entry] })
      })
    },
    updatePoppedOutBounds(id, bounds, displayId) {
      return enqueue(async () => {
        const { document } = await read()
        let changed = false
        const next = document.poppedOut.map((item) => {
          if (item.id !== id) return item
          if (
            item.bounds.x === bounds.x &&
            item.bounds.y === bounds.y &&
            item.bounds.width === bounds.width &&
            item.bounds.height === bounds.height &&
            item.displayId === displayId
          ) {
            return item
          }
          changed = true
          return { ...item, bounds, displayId }
        })
        if (!changed) return document
        return write({ ...document, poppedOut: next })
      })
    },
    removePoppedOut(id) {
      return enqueue(async () => {
        const { document } = await read()
        if (!document.poppedOut.some((item) => item.id === id)) return document
        return write({
          ...document,
          poppedOut: document.poppedOut.filter((item) => item.id !== id),
        })
      })
    },
  }
}
