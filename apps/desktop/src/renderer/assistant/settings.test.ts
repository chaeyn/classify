// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

beforeEach(() => {
  window.localStorage.clear()
  vi.resetModules()
})

afterEach(() => vi.unstubAllGlobals())

describe('appearance settings', () => {
  it('drops the retired show-test-sessions key when settings load', async () => {
    window.localStorage.setItem('maru.show-test-sessions', '1')
    const { appearanceStore } = await import('./settings')

    expect(appearanceStore.get().theme).toBe('system')
    expect(window.localStorage.getItem('maru.show-test-sessions')).toBeNull()
  })

  it.each(['outline', 'dark-outline', 'unsupported'])(
    'ignores a saved appIcon value (%s) on startup',
    async (appIcon) => {
      window.localStorage.setItem(
        'maru.appearance',
        JSON.stringify({ theme: 'dark', material: 'transparent', appIcon }),
      )
      const setAppIcon = vi.fn()
      vi.stubGlobal('maru', { platform: 'darwin', setWindowMaterial: vi.fn(), setAppIcon })
      const { appearanceStore } = await import('./settings')

      const stop = appearanceStore.start()
      try {
        const appearance = appearanceStore.get()
        expect(appearance).toEqual({ theme: 'dark', material: 'transparent' })
        expect(appearance).not.toHaveProperty('appIcon')
        expect(setAppIcon).not.toHaveBeenCalled()
      } finally {
        stop()
      }
    },
  )

  it('writes only theme and material when appearance changes', async () => {
    const setAppIcon = vi.fn()
    vi.stubGlobal('maru', { platform: 'darwin', setWindowMaterial: vi.fn(), setAppIcon })
    const { appearanceStore } = await import('./settings')

    appearanceStore.set({ ...appearanceStore.get(), theme: 'dark', material: 'transparent' })

    expect(JSON.parse(window.localStorage.getItem('maru.appearance') ?? 'null')).toEqual({
      theme: 'dark',
      material: 'transparent',
    })
    expect(setAppIcon).not.toHaveBeenCalled()
  })
})
