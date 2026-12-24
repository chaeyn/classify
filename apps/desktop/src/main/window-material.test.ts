import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  APP_RELAUNCH_CHANNEL,
  WINDOW_MATERIAL_CHANNEL,
  type WindowMaterial,
} from '../shared/window-material'
import { createWindowLookStore, registerWindowMaterialIpc } from './window-material'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function tempFile(): string {
  const root = mkdtempSync(join(tmpdir(), 'classify-window-look-'))
  roots.push(root)
  return join(root, 'window-look.json')
}

function fakeWindow() {
  const webContents = { id: Math.random() }
  return {
    webContents,
    backgrounds: [] as string[],
    setBackgroundColor(color: string) {
      this.backgrounds.push(color)
    },
    isDestroyed: () => false,
  }
}

function setup({
  builtWith = 'solid' as WindowMaterial,
  platform = 'darwin' as NodeJS.Platform,
  saved = null as string | null,
} = {}) {
  const file = tempFile()
  if (saved !== null) writeFileSync(file, saved)
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
  const ipcMain = {
    handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) =>
      handlers.set(channel, fn),
    removeHandler: (channel: string) => handlers.delete(channel),
  }
  const main = fakeWindow()
  const pane = fakeWindow()
  const relaunch = vi.fn()
  const stop = registerWindowMaterialIpc({
    ipcMain: ipcMain as never,
    platform,
    store: createWindowLookStore(file),
    mainWindow: () => ({ window: main, builtWith }),
    fromSender: (sender) => [main, pane].find((window) => window.webContents === sender) ?? null,
    relaunch,
  })
  const invoke = (channel: string, sender: unknown, ...args: unknown[]) =>
    handlers.get(channel)?.({ sender }, ...args)
  const savedLook = () => JSON.parse(readFileSync(file, 'utf8')) as unknown
  return { file, handlers, main, pane, relaunch, stop, invoke, savedLook }
}

describe('createWindowLookStore', () => {
  it('starts Solid in dark when nothing was saved', () => {
    expect(createWindowLookStore(tempFile()).load()).toEqual({ material: 'solid', theme: 'dark' })
  })

  it('reads a saved look and ignores unknown values', () => {
    const file = tempFile()
    writeFileSync(file, JSON.stringify({ material: 'transparent', theme: 'light' }))
    expect(createWindowLookStore(file).load()).toEqual({ material: 'transparent', theme: 'light' })
    writeFileSync(file, JSON.stringify({ material: 'frosted', theme: 7 }))
    expect(createWindowLookStore(file).load()).toEqual({ material: 'solid', theme: 'dark' })
    writeFileSync(file, '{')
    expect(createWindowLookStore(file).load()).toEqual({ material: 'solid', theme: 'dark' })
  })
})

describe('registerWindowMaterialIpc', () => {
  it('saves the main window look for the next launch and reports what the window was built with', () => {
    const ipc = setup({ builtWith: 'solid' })
    expect(ipc.invoke(WINDOW_MATERIAL_CHANNEL, ipc.main.webContents, 'transparent', 'light')).toBe(
      'solid',
    )
    expect(ipc.savedLook()).toEqual({ material: 'transparent', theme: 'light' })
    expect(ipc.main.backgrounds).toEqual(['#ffffff'])
  })

  it('clears the background of a window built transparent', () => {
    const ipc = setup({ builtWith: 'transparent' })
    expect(ipc.invoke(WINDOW_MATERIAL_CHANNEL, ipc.main.webContents, 'transparent', 'dark')).toBe(
      'transparent',
    )
    expect(ipc.main.backgrounds).toEqual(['#00000000'])
  })

  it('does not rewrite the file when the look is unchanged', () => {
    const saved = `${JSON.stringify({ material: 'solid', theme: 'dark' })}\n  `
    const ipc = setup({ saved })
    ipc.invoke(WINDOW_MATERIAL_CHANNEL, ipc.main.webContents, 'solid', 'dark')
    expect(readFileSync(ipc.file, 'utf8')).toBe(saved)
  })

  it('paints pane windows without saving their look or asking for a restart', () => {
    const ipc = setup({ saved: JSON.stringify({ material: 'solid', theme: 'dark' }) })
    expect(ipc.invoke(WINDOW_MATERIAL_CHANNEL, ipc.pane.webContents, 'transparent', 'light')).toBe(
      null,
    )
    expect(ipc.pane.backgrounds).toEqual(['#00000000'])
    expect(ipc.savedLook()).toEqual({ material: 'solid', theme: 'dark' })
  })

  it('rejects malformed values and unknown senders', () => {
    const ipc = setup()
    expect(ipc.invoke(WINDOW_MATERIAL_CHANNEL, ipc.main.webContents, 'frosted', 'dark')).toBe(null)
    expect(ipc.invoke(WINDOW_MATERIAL_CHANNEL, ipc.main.webContents, 'solid', 'sepia')).toBe(null)
    expect(ipc.invoke(WINDOW_MATERIAL_CHANNEL, {}, 'solid', 'dark')).toBe(null)
    expect(ipc.main.backgrounds).toEqual([])
  })

  it('reports no built material off macOS', () => {
    const ipc = setup({ platform: 'linux' })
    expect(ipc.invoke(WINDOW_MATERIAL_CHANNEL, ipc.main.webContents, 'transparent', 'dark')).toBe(
      null,
    )
    expect(ipc.main.backgrounds).toEqual([])
  })

  it('relaunches only for the main window', () => {
    const ipc = setup()
    ipc.invoke(APP_RELAUNCH_CHANNEL, ipc.pane.webContents)
    expect(ipc.relaunch).not.toHaveBeenCalled()
    ipc.invoke(APP_RELAUNCH_CHANNEL, ipc.main.webContents)
    expect(ipc.relaunch).toHaveBeenCalledOnce()
  })

  it('removes both handlers when stopped', () => {
    const ipc = setup()
    ipc.stop()
    expect([...ipc.handlers.keys()]).toEqual([])
  })
})
