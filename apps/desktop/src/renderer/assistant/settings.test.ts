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

  it.each([
    [{ theme: 'dark', material: 'transparent' }, 'color'],
    [{ theme: 'dark', material: 'transparent', appIcon: 'outline' }, 'outline'],
    [{ theme: 'dark', material: 'transparent', appIcon: 'dark-outline' }, 'dark-outline'],
    [{ theme: 'dark', material: 'transparent', appIcon: 'unsupported' }, 'color'],
  ])('applies the saved Dock icon on startup (%j)', async (saved, expected) => {
    window.localStorage.setItem('maru.appearance', JSON.stringify(saved))
    const setAppIcon = vi.fn()
    vi.stubGlobal('classify', { platform: 'darwin', setWindowMaterial: vi.fn(), setAppIcon })
    const { appearanceStore } = await import('./settings')

    const stop = appearanceStore.start()
    try {
      expect(appearanceStore.get()).toMatchObject({
        theme: 'dark',
        material: 'transparent',
        appIcon: expected,
      })
      expect(setAppIcon).toHaveBeenCalledExactlyOnceWith(expected)
    } finally {
      stop()
    }
  })
})
