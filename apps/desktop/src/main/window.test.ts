import { describe, expect, it } from 'vitest'
import {
  applyWindowMaterial,
  clampPaneWindowBounds,
  clampWindowBounds,
  mainWindowOptions,
  paneWindowOptions,
  restoreWindowState,
} from './window'

const PRELOAD = '/app/out/preload/index.js'

describe('mainWindowOptions', () => {
  it('titles the window Classify', () => {
    expect(mainWindowOptions(PRELOAD, 'linux').title).toBe('Classify')
  })

  it('isolates and sandboxes the renderer and enables webviewTag for browser panes', () => {
    expect(mainWindowOptions(PRELOAD, 'linux').webPreferences).toEqual({
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
    })
  })

  it('uses a hiddenInset title bar with inset traffic lights on macOS', () => {
    const options = mainWindowOptions(PRELOAD, 'darwin')
    expect(options.titleBarStyle).toBe('hiddenInset')
    expect(options.trafficLightPosition).toEqual({ x: 16, y: 19 })
  })

  it('builds an opaque macOS window in the theme colour for Solid', () => {
    for (const [theme, bg] of [
      ['dark', '#161616'],
      ['light', '#ffffff'],
    ] as const) {
      const options = mainWindowOptions(PRELOAD, 'darwin', null, { material: 'solid', theme })
      expect(options.transparent).toBeUndefined()
      expect(options.visualEffectState).toBeUndefined()
      expect(options.backgroundColor).toBe(bg)
    }
  })

  it('builds Solid when no material was saved', () => {
    expect(mainWindowOptions(PRELOAD, 'darwin').transparent).toBeUndefined()
  })

  it('builds a transparent macOS window with an active backdrop for Transparent', () => {
    const options = mainWindowOptions(PRELOAD, 'darwin', null, {
      material: 'transparent',
      theme: 'dark',
    })
    expect(options.transparent).toBe(true)
    expect(options.visualEffectState).toBe('active')
    expect(options.backgroundColor).toBeUndefined()
  })

  it('keeps the normal window frame on Linux and Windows', () => {
    for (const platform of ['linux', 'win32'] as const) {
      const options = mainWindowOptions(PRELOAD, platform)
      expect(options.titleBarStyle).toBeUndefined()
      expect(options.trafficLightPosition).toBeUndefined()
    }
  })

  it('applies restored bounds when provided', () => {
    const options = mainWindowOptions(PRELOAD, 'linux', {
      x: 80,
      y: 40,
      width: 1400,
      height: 900,
    })
    expect(options).toMatchObject({ x: 80, y: 40, width: 1400, height: 900 })
  })
})

describe('clampWindowBounds', () => {
  const displays = [
    {
      id: 1,
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      workArea: { x: 0, y: 25, width: 1920, height: 1055 },
    },
    {
      id: 2,
      bounds: { x: 1920, y: 0, width: 1440, height: 900 },
      workArea: { x: 1920, y: 0, width: 1440, height: 900 },
    },
  ]

  it('returns the default size on the primary display when nothing was saved', () => {
    expect(clampWindowBounds(null, displays, 1)).toEqual({
      bounds: { x: 0, y: 25, width: 1200, height: 800 },
      displayId: 1,
    })
  })

  it('keeps bounds on the saved display', () => {
    expect(clampWindowBounds({ x: 2000, y: 40, width: 800, height: 600 }, displays, 2)).toEqual({
      bounds: { x: 2000, y: 40, width: 800, height: 600 },
      displayId: 2,
    })
  })

  it('pulls an off-screen window onto a connected display', () => {
    const clamped = clampWindowBounds({ x: -4000, y: -2000, width: 900, height: 700 }, displays, 1)
    expect(clamped.displayId).toBe(1)
    expect(clamped.bounds.x).toBeGreaterThanOrEqual(0)
    expect(clamped.bounds.y).toBeGreaterThanOrEqual(25)
    expect(clamped.bounds.width).toBe(900)
    expect(clamped.bounds.height).toBe(700)
  })
})

describe('paneWindowOptions', () => {
  it('titles the window from the pane and allows smaller minimums', () => {
    const options = paneWindowOptions(PRELOAD, 'dev · tmux', 'linux', {
      x: 10,
      y: 20,
      width: 400,
      height: 300,
    })
    expect(options.title).toBe('dev · tmux')
    expect(options.minWidth).toBe(240)
    expect(options.minHeight).toBe(160)
    expect(options.webPreferences?.sandbox).toBe(true)
  })

  it('uses inset traffic lights on macOS for the pane header', () => {
    const options = paneWindowOptions(PRELOAD, 'Chat', 'darwin')
    expect(options.titleBarStyle).toBe('hiddenInset')
    expect(options.transparent).toBe(true)
    expect(options.trafficLightPosition).toEqual({ x: 12, y: 9 })
  })
})

describe('applyWindowMaterial', () => {
  function fakeWindow() {
    const calls: string[] = []
    return {
      calls,
      setBackgroundColor: (color: string) => calls.push(`bg:${color}`),
    }
  }

  it('clears a transparent macOS window once across theme changes', () => {
    const window = fakeWindow()
    applyWindowMaterial(window, 'transparent', { material: 'transparent', theme: 'dark' }, 'darwin')
    applyWindowMaterial(
      window,
      'transparent',
      { material: 'transparent', theme: 'light' },
      'darwin',
    )
    expect(window.calls).toEqual(['bg:#00000000'])
  })

  it('paints the theme colour for Solid', () => {
    const dark = fakeWindow()
    applyWindowMaterial(dark, 'transparent', { material: 'solid', theme: 'dark' }, 'darwin')
    expect(dark.calls).toEqual(['bg:#161616'])

    const light = fakeWindow()
    applyWindowMaterial(light, 'solid', { material: 'solid', theme: 'light' }, 'darwin')
    expect(light.calls).toEqual(['bg:#ffffff'])
  })

  it('keeps an opaque window opaque until restart when Transparent is chosen', () => {
    const window = fakeWindow()
    applyWindowMaterial(window, 'solid', { material: 'transparent', theme: 'dark' }, 'darwin')
    expect(window.calls).toEqual(['bg:#161616'])
  })

  it('leaves Linux and Windows windows alone', () => {
    for (const platform of ['linux', 'win32'] as const) {
      const window = fakeWindow()
      applyWindowMaterial(
        window,
        'transparent',
        { material: 'transparent', theme: 'dark' },
        platform,
      )
      expect(window.calls).toEqual([])
    }
  })
})

describe('clampPaneWindowBounds', () => {
  const displays = [
    {
      id: 1,
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      workArea: { x: 0, y: 25, width: 1920, height: 1055 },
    },
  ]

  it('cascades from the main window when nothing was saved', () => {
    const clamped = clampPaneWindowBounds(null, displays, 1, {
      x: 40,
      y: 60,
      width: 1200,
      height: 800,
    })
    expect(clamped.displayId).toBe(1)
    expect(clamped.bounds.x).toBe(64)
    expect(clamped.bounds.y).toBe(84)
    expect(clamped.bounds.width).toBeGreaterThanOrEqual(240)
    expect(clamped.bounds.height).toBeGreaterThanOrEqual(160)
  })
})

describe('restoreWindowState', () => {
  it('keeps saved bounds and maximizes a saved maximized window', () => {
    const displays = [
      {
        id: 1,
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        workArea: { x: 0, y: 25, width: 1920, height: 1055 },
      },
    ]
    const saved = {
      bounds: { x: 80, y: 40, width: 1400, height: 900 },
      displayId: 1,
      isMaximized: true,
    }
    const clamped = clampWindowBounds(saved.bounds, displays, saved.displayId)
    const options = mainWindowOptions(PRELOAD, 'linux', clamped.bounds)
    expect(options).toMatchObject(saved.bounds)
    const maximized: string[] = []
    restoreWindowState({ maximize: () => maximized.push('maximize') }, saved)
    expect(maximized).toEqual(['maximize'])
  })

  it('leaves a normal window unmaximized when no saved state says otherwise', () => {
    for (const saved of [null, undefined, { isMaximized: false }]) {
      const maximized: string[] = []
      restoreWindowState({ maximize: () => maximized.push('maximize') }, saved)
      expect(maximized).toEqual([])
    }
  })
})
