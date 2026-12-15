import { isExternalWebUrl } from '../external-link'
import { BrowserWindow, screen, shell, type WebContents } from 'electron'
import { join } from 'node:path'
import {
  PANE_WINDOW_CHANNELS,
  PANE_WINDOW_QUERY,
  type PaneDockRequest,
  type PaneDockTarget,
  type PaneWindowOpenInput,
} from '../../shared/pane-windows'
import { t } from '../../shared/i18n'
import type { PaneNode, PoppedOutWindowV1, WindowBounds } from '../../shared/workspace-layout'
import { clampPaneWindowBounds, paneWindowOptions } from '../window'
import type { WorkspaceLayoutStore } from '../workspace-layout/store'

type LogFn = (message: string) => void

export type PaneWindowManager = {
  open(input: PaneWindowOpenInput): void
  restoreAll(entries: readonly PoppedOutWindowV1[]): void
  dock(id: string, target?: PaneDockTarget): void
  closePane(id: string): void
  closeAll(): void
  isPaneWindow(sender: WebContents): boolean
  liveBounds(id: string): { bounds: WindowBounds; displayId: number | null } | null
}

type OpenWindow = {
  readonly id: string
  readonly pane: PaneNode
  readonly window: BrowserWindow
  suppressDock: boolean
}

export function createPaneWindowManager(deps: {
  preload: string
  getMainWindow: () => BrowserWindow | null
  store: WorkspaceLayoutStore
  log?: LogFn
}): PaneWindowManager {
  const log = deps.log ?? (() => undefined)
  const open = new Map<string, OpenWindow>()
  let boundsTimer: ReturnType<typeof setTimeout> | null = null

  function displays() {
    return screen.getAllDisplays().map((display) => ({
      id: display.id,
      bounds: display.bounds,
      workArea: display.workArea,
    }))
  }

  function mainBounds(): WindowBounds | null {
    const main = deps.getMainWindow()
    if (!main || main.isDestroyed()) return null
    const bounds = main.getBounds()
    return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }
  }

  function captureBounds(entry: OpenWindow): void {
    if (entry.window.isDestroyed()) return
    const bounds = entry.window.getBounds()
    const display = screen.getDisplayMatching(bounds)
    void deps.store.updatePoppedOutBounds(
      entry.id,
      {
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
      },
      display.id,
    )
  }

  function scheduleBoundsSave(entry: OpenWindow): void {
    if (boundsTimer) clearTimeout(boundsTimer)
    boundsTimer = setTimeout(() => {
      boundsTimer = null
      captureBounds(entry)
    }, 300)
  }

  function loadRenderer(window: BrowserWindow, id: string): void {
    const devServerUrl = process.env['ELECTRON_RENDERER_URL']
    const query = `${PANE_WINDOW_QUERY}=${encodeURIComponent(id)}`
    if (devServerUrl) {
      const url = new URL(devServerUrl)
      url.searchParams.set(PANE_WINDOW_QUERY, id)
      void window.loadURL(url.toString())
    } else {
      void window.loadFile(join(__dirname, '../renderer/index.html'), { search: query })
    }
  }

  function notifyMain(
    channel: (typeof PANE_WINDOW_CHANNELS)[keyof typeof PANE_WINDOW_CHANNELS],
    payload: unknown,
  ): void {
    const main = deps.getMainWindow()
    if (main && !main.isDestroyed()) main.webContents.send(channel, payload)
  }

  function requestDock(pane: PaneNode, target: PaneDockTarget): void {
    const request: PaneDockRequest = { pane, target }
    notifyMain(PANE_WINDOW_CHANNELS.dockRequest, request)
  }

  function destroyEntry(
    id: string,
    options: { dock: PaneDockTarget | null; closedPane: boolean },
  ): void {
    const entry = open.get(id)
    if (!entry) return
    entry.suppressDock = true
    open.delete(id)
    if (options.dock) {
      requestDock(entry.pane, options.dock)
    } else if (options.closedPane) {
      notifyMain(PANE_WINDOW_CHANNELS.closedPane, entry.pane.id)
    }
    if (!entry.window.isDestroyed()) entry.window.close()
  }

  function createWindow(input: PaneWindowOpenInput): void {
    const existing = open.get(input.id)
    if (existing && !existing.window.isDestroyed()) {
      existing.window.setTitle(input.title)
      existing.window.focus()
      return
    }

    const main = deps.getMainWindow()
    const preferred =
      input.displayId ??
      (main && !main.isDestroyed()
        ? screen.getDisplayMatching(main.getBounds()).id
        : screen.getPrimaryDisplay().id)
    const clamped = clampPaneWindowBounds(input.bounds, displays(), preferred, mainBounds())
    const window = new BrowserWindow(
      paneWindowOptions(deps.preload, input.title, process.platform, clamped.bounds),
    )
    const entry: OpenWindow = {
      id: input.id,
      pane: input.pane,
      window,
      suppressDock: false,
    }
    open.set(input.id, entry)

    window.once('ready-to-show', () => window.show())
    window.on('resize', () => scheduleBoundsSave(entry))
    window.on('move', () => scheduleBoundsSave(entry))
    window.on('close', (event) => {
      if (entry.suppressDock) return
      event.preventDefault()
      entry.suppressDock = true
      captureBounds(entry)
      open.delete(input.id)
      requestDock(entry.pane, 'split')
      void deps.store.removePoppedOut(input.id)
      window.destroy()
    })
    window.on('closed', () => {
      if (open.get(input.id)?.window === window) open.delete(input.id)
    })

    window.webContents.setWindowOpenHandler(({ url }) => {
      if (isExternalWebUrl(url)) void shell.openExternal(url)
      return { action: 'deny' }
    })
    window.webContents.on('will-navigate', (event) => event.preventDefault())

    loadRenderer(window, input.id)
    void deps.store.upsertPoppedOut({
      id: input.id,
      pane: input.pane,
      bounds: clamped.bounds,
      displayId: clamped.displayId,
    })
    log(`opened pane window ${input.id} (${input.pane.kind})`)
  }

  return {
    open: createWindow,

    restoreAll(entries) {
      for (const entry of entries) {
        createWindow({
          id: entry.id,
          pane: entry.pane,
          bounds: entry.bounds,
          displayId: entry.displayId,
          title:
            entry.pane.kind === 'chat'
              ? t('workspace.kind.chat')
              : (entry.pane.ref ?? entry.pane.kind),
        })
      }
    },

    dock(id, target = 'split') {
      destroyEntry(id, { dock: target, closedPane: false })
      void deps.store.removePoppedOut(id)
    },

    closePane(id) {
      destroyEntry(id, { dock: null, closedPane: true })
      void deps.store.removePoppedOut(id)
    },

    closeAll() {
      for (const id of [...open.keys()]) {
        const entry = open.get(id)
        if (!entry) continue
        entry.suppressDock = true
        open.delete(id)
        if (!entry.window.isDestroyed()) entry.window.destroy()
      }
    },

    isPaneWindow(sender) {
      for (const entry of open.values()) {
        if (!entry.window.isDestroyed() && entry.window.webContents === sender) return true
      }
      return false
    },

    liveBounds(id) {
      const entry = open.get(id)
      if (!entry || entry.window.isDestroyed()) return null
      const bounds = entry.window.getBounds()
      const display = screen.getDisplayMatching(bounds)
      return {
        bounds: {
          x: bounds.x,
          y: bounds.y,
          width: bounds.width,
          height: bounds.height,
        },
        displayId: display.id,
      }
    },
  }
}
