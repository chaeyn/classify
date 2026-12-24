import { ARTIFACT_PARTITION } from '../../shared/artifacts'
import { describe, expect, it, vi } from 'vitest'
import { BROWSER_PARTITION } from '../../shared/browser'
import { isBrowserPermissionAllowed } from './permissions'
import { hardenWillAttach, uniqueDownloadPath, wireGuest } from './partition'

describe('browser permissions', () => {
  it('allows fullscreen, clipboard write, and persistent storage only', () => {
    expect(isBrowserPermissionAllowed('fullscreen')).toBe(true)
    expect(isBrowserPermissionAllowed('clipboard-sanitized-write')).toBe(true)
    expect(isBrowserPermissionAllowed('persistent-storage')).toBe(true)
    expect(isBrowserPermissionAllowed('media')).toBe(false)
    expect(isBrowserPermissionAllowed('notifications')).toBe(false)
    expect(isBrowserPermissionAllowed('geolocation')).toBe(false)
    expect(isBrowserPermissionAllowed('pointerLock')).toBe(false)
  })
})

describe('hardenWillAttach', () => {
  it('forces the partition, strips a foreign preload, and turns Node off', () => {
    const prefs = {
      preload: '/tmp/evil.js',
      preloadURL: 'file:///tmp/evil.js',
      nodeIntegration: true,
      sandbox: false,
      contextIsolation: false,
    }
    const params: Record<string, unknown> = { partition: 'persist:other' }
    hardenWillAttach({} as never, prefs as never, params)
    expect(params['partition']).toBe(BROWSER_PARTITION)
    const artifact: Record<string, unknown> = { partition: ARTIFACT_PARTITION }
    hardenWillAttach({} as never, { ...prefs } as never, artifact)
    expect(artifact['partition']).toBe(ARTIFACT_PARTITION)
    expect(prefs.preload).toBeUndefined()
    expect(prefs.preloadURL).toBeUndefined()
    expect(prefs.nodeIntegration).toBe(false)
    expect(prefs.sandbox).toBe(true)
    expect(prefs.contextIsolation).toBe(true)
  })

  it('gives an artifact its prompt preload and a browser pane the Chrome-compat one', () => {
    const foreign = {
      preload: '/tmp/evil.js',
      preloadURL: 'file:///tmp/evil.js',
      nodeIntegration: true,
      sandbox: false,
      contextIsolation: false,
    }
    const artifactPrefs = { ...foreign }
    const artifactParams: Record<string, unknown> = { partition: ARTIFACT_PARTITION }
    hardenWillAttach(
      {} as never,
      artifactPrefs as never,
      artifactParams,
      '/tmp/classify-chrome-compat.js',
      '/tmp/artifact-prompt.js',
    )
    expect(artifactParams['partition']).toBe(ARTIFACT_PARTITION)
    expect(artifactPrefs.preload).toBe('/tmp/artifact-prompt.js')
    expect(artifactPrefs.preloadURL).toBeUndefined()
    expect(artifactPrefs.nodeIntegration).toBe(false)
    expect(artifactPrefs.sandbox).toBe(true)
    expect(artifactPrefs.contextIsolation).toBe(true)

    const browserPrefs = { ...foreign }
    const browserParams: Record<string, unknown> = { partition: 'persist:other' }
    hardenWillAttach(
      {} as never,
      browserPrefs as never,
      browserParams,
      '/tmp/classify-chrome-compat.js',
      '/tmp/artifact-prompt.js',
    )
    expect(browserParams['partition']).toBe(BROWSER_PARTITION)
    expect(browserPrefs.preload).toBe('/tmp/classify-chrome-compat.js')
    expect(browserPrefs.preload).not.toBe('/tmp/artifact-prompt.js')
  })

  it('installs Maru Chrome-compat preload after stripping a foreign one', () => {
    const prefs = {
      preload: '/tmp/evil.js',
      preloadURL: 'file:///tmp/evil.js',
      nodeIntegration: true,
      sandbox: false,
      contextIsolation: false,
    }
    const params: Record<string, unknown> = { partition: 'persist:other' }
    hardenWillAttach({} as never, prefs as never, params, '/tmp/classify-chrome-compat.js')
    expect(prefs.preload).toBe('/tmp/classify-chrome-compat.js')
    expect(prefs.preloadURL).toBeUndefined()
    expect(prefs.nodeIntegration).toBe(false)
    expect(prefs.sandbox).toBe(true)
    expect(prefs.contextIsolation).toBe(true)
  })
})

describe('uniqueDownloadPath', () => {
  it('joins Downloads with a sanitized file name', () => {
    expect(uniqueDownloadPath('/tmp/Downloads', 'report.pdf')).toBe('/tmp/Downloads/report.pdf')
    expect(uniqueDownloadPath('/tmp/Downloads', 'a/../b')).toBe('/tmp/Downloads/a_.._b')
  })
})

describe('wireGuest', () => {
  it('denies window.open and relays http(s) URLs to the host', () => {
    const sendToHost = vi.fn()
    const host = { isDestroyed: () => false }
    type OpenHandler = (details: { url: string }) => { action: string }
    const setWindowOpenHandler = vi.fn<(handler: OpenHandler) => void>()
    const guest = {
      id: 42,
      hostWebContents: host,
      setWindowOpenHandler,
      on: vi.fn(),
    }
    wireGuest(guest as never, { sendToHost }, 'linux')
    const openHandler = setWindowOpenHandler.mock.calls[0]?.[0]
    expect(openHandler).toBeTypeOf('function')
    expect(openHandler?.({ url: 'https://example.com/' })).toEqual({ action: 'deny' })
    expect(sendToHost).toHaveBeenCalledWith(host, 'browser:open-url', {
      url: 'https://example.com/',
      guestWebContentsId: 42,
    })
    sendToHost.mockClear()
    expect(openHandler?.({ url: 'javascript:alert(1)' })).toEqual({ action: 'deny' })
    expect(sendToHost).not.toHaveBeenCalled()
  })
})
