import { describe, expect, it } from 'vitest'
import { matchBrowserAppShortcut, type ShortcutInput } from './shortcuts'

function key(partial: Partial<ShortcutInput> & Pick<ShortcutInput, 'key' | 'code'>): ShortcutInput {
  return {
    type: 'keyDown',
    control: false,
    shift: false,
    alt: false,
    meta: false,
    ...partial,
  }
}

describe('matchBrowserAppShortcut', () => {
  it('matches macOS palette, new-tab, address, zoom, and bot shortcuts', () => {
    expect(matchBrowserAppShortcut(key({ key: 'k', code: 'KeyK', meta: true }), 'darwin')).toBe(
      'palette',
    )
    expect(matchBrowserAppShortcut(key({ key: ',', code: 'Comma', meta: true }), 'darwin')).toBe(
      'settings',
    )
    expect(matchBrowserAppShortcut(key({ key: 't', code: 'KeyT', meta: true }), 'darwin')).toBe(
      'new-tab',
    )
    expect(
      matchBrowserAppShortcut(key({ key: 't', code: 'KeyT', meta: true, shift: true }), 'darwin'),
    ).toBe('reopen-closed-tab')
    expect(matchBrowserAppShortcut(key({ key: 'l', code: 'KeyL', meta: true }), 'darwin')).toBe(
      'address',
    )
    expect(
      matchBrowserAppShortcut(key({ key: 'd', code: 'KeyD', meta: true }), 'darwin'),
    ).toBeNull()
    expect(
      matchBrowserAppShortcut(key({ key: 'd', code: 'KeyD', meta: true, shift: true }), 'darwin'),
    ).toBeNull()
    expect(matchBrowserAppShortcut(key({ key: '=', code: 'Equal', meta: true }), 'darwin')).toBe(
      'zoom-in',
    )
    expect(matchBrowserAppShortcut(key({ key: '3', code: 'Digit3', meta: true }), 'darwin')).toBe(
      'tab-3',
    )
    expect(
      matchBrowserAppShortcut(key({ key: '£', code: 'Digit3', meta: true, alt: true }), 'darwin'),
    ).toBe('bot-3')
  })

  it('matches macOS pane focus and move arrows', () => {
    expect(
      matchBrowserAppShortcut(
        key({ key: 'ArrowRight', code: 'ArrowRight', meta: true, alt: true }),
        'darwin',
      ),
    ).toBe('focus-right')
    expect(
      matchBrowserAppShortcut(
        key({ key: 'ArrowLeft', code: 'ArrowLeft', meta: true, alt: true, shift: true }),
        'darwin',
      ),
    ).toBe('move-left')
  })

  it('uses Ctrl on Linux for palette and new-tab, Ctrl+Shift for other pane keys', () => {
    expect(matchBrowserAppShortcut(key({ key: 'k', code: 'KeyK', control: true }), 'linux')).toBe(
      'palette',
    )
    expect(matchBrowserAppShortcut(key({ key: ',', code: 'Comma', control: true }), 'linux')).toBe(
      'settings',
    )
    expect(matchBrowserAppShortcut(key({ key: 't', code: 'KeyT', control: true }), 'linux')).toBe(
      'new-tab',
    )
    expect(
      matchBrowserAppShortcut(key({ key: 't', code: 'KeyT', control: true, shift: true }), 'linux'),
    ).toBe('reopen-closed-tab')
    expect(
      matchBrowserAppShortcut(key({ key: 'l', code: 'KeyL', control: true, shift: true }), 'linux'),
    ).toBe('address')
    expect(
      matchBrowserAppShortcut(key({ key: 'd', code: 'KeyD', control: true, shift: true }), 'linux'),
    ).toBeNull()
    expect(
      matchBrowserAppShortcut(
        key({ key: 'd', code: 'KeyD', control: true, shift: true, alt: true }),
        'linux',
      ),
    ).toBeNull()
    expect(matchBrowserAppShortcut(key({ key: 'k', code: 'KeyK', meta: true }), 'linux')).toBeNull()
  })

  it('matches Linux focus and move with Ctrl+Alt arrows', () => {
    expect(
      matchBrowserAppShortcut(
        key({ key: 'ArrowRight', code: 'ArrowRight', control: true, alt: true }),
        'linux',
      ),
    ).toBe('focus-right')
    expect(
      matchBrowserAppShortcut(
        key({
          key: 'ArrowLeft',
          code: 'ArrowLeft',
          control: true,
          alt: true,
          shift: true,
        }),
        'linux',
      ),
    ).toBe('move-left')
  })

  it('ignores keyUp and unmodified keys', () => {
    expect(
      matchBrowserAppShortcut(key({ type: 'keyUp', key: 'k', code: 'KeyK', meta: true }), 'darwin'),
    ).toBeNull()
    expect(matchBrowserAppShortcut(key({ key: 'k', code: 'KeyK' }), 'darwin')).toBeNull()
  })

  it('relays tab chords and moves bots to the Alt chord', () => {
    expect(matchBrowserAppShortcut(key({ key: '9', code: 'Digit9', meta: true }), 'darwin')).toBe(
      'tab-9',
    )
    expect(
      matchBrowserAppShortcut(
        key({ key: '}', code: 'BracketRight', meta: true, shift: true }),
        'darwin',
      ),
    ).toBe('next-tab')
    expect(
      matchBrowserAppShortcut(
        key({ key: '{', code: 'BracketLeft', meta: true, shift: true }),
        'darwin',
      ),
    ).toBe('previous-tab')
    expect(matchBrowserAppShortcut(key({ key: 'Tab', code: 'Tab', control: true }), 'darwin')).toBe(
      'next-tab',
    )
    expect(matchBrowserAppShortcut(key({ key: '2', code: 'Digit2', control: true }), 'linux')).toBe(
      'tab-2',
    )
    expect(
      matchBrowserAppShortcut(key({ key: '2', code: 'Digit2', control: true, alt: true }), 'linux'),
    ).toBe('bot-2')
    expect(
      matchBrowserAppShortcut(
        key({ key: 'Tab', code: 'Tab', control: true, shift: true }),
        'linux',
      ),
    ).toBe('previous-tab')
    expect(
      matchBrowserAppShortcut(key({ key: 'PageDown', code: 'PageDown', control: true }), 'linux'),
    ).toBe('next-tab')
    expect(
      matchBrowserAppShortcut(
        key({ key: '{', code: 'BracketLeft', control: true, shift: true }),
        'linux',
      ),
    ).toBe('back')
  })
})
