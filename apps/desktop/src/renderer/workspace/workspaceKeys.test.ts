// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import type { BrowserAppShortcut } from '../../shared/browser'
import {
  isShortcutBlockedTarget,
  matchPaneKey,
  paneActionFromBrowserShortcut,
  paneAriaKeyshortcuts,
  paneShortcutLabels,
} from './workspaceKeys'

const relay = (shortcut: string) => paneActionFromBrowserShortcut(shortcut as BrowserAppShortcut)

function key(
  partial: Partial<KeyboardEvent> & Pick<KeyboardEvent, 'key' | 'code'>,
): Pick<KeyboardEvent, 'key' | 'code' | 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey'> {
  return {
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    ...partial,
  }
}

describe('matchPaneKey on macOS', () => {
  it('matches new-tab, maximize, pop-out, and close', () => {
    expect(matchPaneKey(key({ key: 't', code: 'KeyT', metaKey: true }), 'darwin')).toEqual({
      type: 'new-tab',
    })
    expect(matchPaneKey(key({ key: 'd', code: 'KeyD', metaKey: true }), 'darwin')).toBeNull()
    expect(
      matchPaneKey(key({ key: 'd', code: 'KeyD', metaKey: true, shiftKey: true }), 'darwin'),
    ).toBeNull()
    expect(
      matchPaneKey(key({ key: 'Enter', code: 'Enter', metaKey: true, shiftKey: true }), 'darwin'),
    ).toEqual({ type: 'maximize' })
    expect(
      matchPaneKey(key({ key: 'o', code: 'KeyO', metaKey: true, shiftKey: true }), 'darwin'),
    ).toEqual({ type: 'pop-out' })
    expect(matchPaneKey(key({ key: 'w', code: 'KeyW', metaKey: true }), 'darwin')).toEqual({
      type: 'close',
    })
    expect(
      matchPaneKey(key({ key: 't', code: 'KeyT', metaKey: true, shiftKey: true }), 'darwin'),
    ).toEqual({ type: 'reopen-closed-tab' })
    expect(
      matchPaneKey(key({ key: 't', code: 'KeyT', ctrlKey: true, shiftKey: true }), 'darwin'),
    ).toBeNull()
  })

  it('matches focus and move with option and arrows', () => {
    expect(
      matchPaneKey(
        key({ key: 'ArrowRight', code: 'ArrowRight', metaKey: true, altKey: true }),
        'darwin',
      ),
    ).toEqual({ type: 'focus', direction: 'right' })
    expect(
      matchPaneKey(
        key({
          key: 'ArrowLeft',
          code: 'ArrowLeft',
          metaKey: true,
          altKey: true,
          shiftKey: true,
        }),
        'darwin',
      ),
    ).toEqual({ type: 'move', direction: 'left' })
  })

  it('ignores bare ctrl chords so the shell keeps Ctrl+D and Ctrl+W', () => {
    expect(matchPaneKey(key({ key: 'd', code: 'KeyD', ctrlKey: true }), 'darwin')).toBeNull()
    expect(matchPaneKey(key({ key: 'w', code: 'KeyW', ctrlKey: true }), 'darwin')).toBeNull()
  })
})

describe('matchPaneKey on Linux', () => {
  it('uses Ctrl+T for new tab and Ctrl+Shift for maximize, pop-out, and close', () => {
    expect(matchPaneKey(key({ key: 't', code: 'KeyT', ctrlKey: true }), 'linux')).toEqual({
      type: 'new-tab',
    })
    expect(
      matchPaneKey(key({ key: 'd', code: 'KeyD', ctrlKey: true, shiftKey: true }), 'linux'),
    ).toBeNull()
    expect(
      matchPaneKey(
        key({ key: 'd', code: 'KeyD', ctrlKey: true, shiftKey: true, altKey: true }),
        'linux',
      ),
    ).toBeNull()
    expect(
      matchPaneKey(key({ key: 'Enter', code: 'Enter', ctrlKey: true, shiftKey: true }), 'linux'),
    ).toEqual({ type: 'maximize' })
    expect(
      matchPaneKey(key({ key: 'o', code: 'KeyO', ctrlKey: true, shiftKey: true }), 'linux'),
    ).toEqual({ type: 'pop-out' })
    expect(
      matchPaneKey(key({ key: 'w', code: 'KeyW', ctrlKey: true, shiftKey: true }), 'linux'),
    ).toEqual({ type: 'close' })
    expect(
      matchPaneKey(key({ key: 't', code: 'KeyT', ctrlKey: true, shiftKey: true }), 'linux'),
    ).toEqual({ type: 'reopen-closed-tab' })
    expect(
      matchPaneKey(key({ key: 't', code: 'KeyT', metaKey: true, shiftKey: true }), 'linux'),
    ).toBeNull()
  })

  it('leaves Ctrl+D and Ctrl+W for the shell', () => {
    expect(matchPaneKey(key({ key: 'd', code: 'KeyD', ctrlKey: true }), 'linux')).toBeNull()
    expect(matchPaneKey(key({ key: 'w', code: 'KeyW', ctrlKey: true }), 'linux')).toBeNull()
  })

  it('matches focus and move with Ctrl+Alt arrows', () => {
    expect(
      matchPaneKey(
        key({ key: 'ArrowDown', code: 'ArrowDown', ctrlKey: true, altKey: true }),
        'linux',
      ),
    ).toEqual({ type: 'focus', direction: 'down' })
    expect(
      matchPaneKey(
        key({
          key: 'ArrowUp',
          code: 'ArrowUp',
          ctrlKey: true,
          altKey: true,
          shiftKey: true,
        }),
        'linux',
      ),
    ).toEqual({ type: 'move', direction: 'up' })
  })
})

describe('matchPaneKey F6', () => {
  it('cycles regions with bare F6 on every platform', () => {
    expect(matchPaneKey(key({ key: 'F6', code: 'F6' }), 'darwin')).toEqual({
      type: 'cycle-region',
    })
    expect(matchPaneKey(key({ key: 'F6', code: 'F6' }), 'linux')).toEqual({
      type: 'cycle-region',
    })
    expect(matchPaneKey(key({ key: 'F6', code: 'F6', ctrlKey: true }), 'linux')).toBeNull()
  })
})

describe('paneShortcutLabels', () => {
  it('returns mac and linux labels', () => {
    expect(paneShortcutLabels('darwin').newTab).toBe('⌘T')
    expect(paneShortcutLabels('darwin').popOut).toBe('⌘⇧O')
    expect(paneShortcutLabels('linux').newTab).toBe('Ctrl+T')
    expect(paneShortcutLabels('darwin').reopenClosedTab).toBe('⌘⇧T')
    expect(paneShortcutLabels('linux').close).toBe('Ctrl+Shift+W')
    expect(paneShortcutLabels('linux').reopenClosedTab).toBe('Ctrl+Shift+T')
    expect(paneShortcutLabels('linux').popOut).toBe('Ctrl+Shift+O')
  })

  it('does not include split pane labels', () => {
    for (const platform of ['darwin', 'linux', 'win32']) {
      expect('splitRight' in paneShortcutLabels(platform)).toBe(false)
      expect('splitDown' in paneShortcutLabels(platform)).toBe(false)
    }
  })
})

describe('paneAriaKeyshortcuts', () => {
  it('omits the split pane chords and keeps new tab', () => {
    expect(paneAriaKeyshortcuts('darwin')).toContain('Meta+T')
    expect(paneAriaKeyshortcuts('darwin')).not.toContain('Shift+D')
    expect(paneAriaKeyshortcuts('linux')).toContain('Ctrl+T')
    expect(paneAriaKeyshortcuts('linux')).not.toContain('Shift+D')
  })
})

describe('paneActionFromBrowserShortcut', () => {
  it('maps guest-relayed pane chords', () => {
    expect(paneActionFromBrowserShortcut('new-tab')).toEqual({ type: 'new-tab' })
    expect(relay('split-right')).toBeNull()
    expect(relay('split-down')).toBeNull()
    expect(paneActionFromBrowserShortcut('focus-down')).toEqual({
      type: 'focus',
      direction: 'down',
    })
    expect(paneActionFromBrowserShortcut('move-up')).toEqual({ type: 'move', direction: 'up' })
    expect(paneActionFromBrowserShortcut('maximize')).toEqual({ type: 'maximize' })
    expect(paneActionFromBrowserShortcut('pop-out')).toEqual({ type: 'pop-out' })
    expect(paneActionFromBrowserShortcut('close-pane')).toEqual({ type: 'close' })
    expect(paneActionFromBrowserShortcut('reopen-closed-tab')).toEqual({
      type: 'reopen-closed-tab',
    })
    expect(paneActionFromBrowserShortcut('palette')).toBeNull()
  })
})

describe('isShortcutBlockedTarget', () => {
  it('blocks dialogs', () => {
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    const input = document.createElement('input')
    dialog.appendChild(input)
    document.body.appendChild(dialog)
    expect(isShortcutBlockedTarget(input)).toBe(true)
    dialog.remove()
  })
})

describe('tab shortcuts', () => {
  it('selects tabs 1–9 with Cmd on macOS and Ctrl elsewhere', () => {
    expect(matchPaneKey(key({ key: '1', code: 'Digit1', metaKey: true }), 'darwin')).toEqual({
      type: 'select-tab',
      position: 1,
    })
    expect(matchPaneKey(key({ key: '9', code: 'Digit9', metaKey: true }), 'darwin')).toEqual({
      type: 'select-tab',
      position: 9,
    })
    expect(matchPaneKey(key({ key: '4', code: 'Digit4', ctrlKey: true }), 'linux')).toEqual({
      type: 'select-tab',
      position: 4,
    })
    expect(matchPaneKey(key({ key: '0', code: 'Digit0', metaKey: true }), 'darwin')).toBeNull()
  })

  it('leaves Cmd+Alt and Ctrl+Alt digits to the bot shortcuts', () => {
    expect(
      matchPaneKey(key({ key: '¡', code: 'Digit1', metaKey: true, altKey: true }), 'darwin'),
    ).toBeNull()
    expect(
      matchPaneKey(key({ key: '1', code: 'Digit1', ctrlKey: true, altKey: true }), 'linux'),
    ).toBeNull()
  })

  it('cycles tabs with Cmd+Shift+[ / ] on macOS', () => {
    expect(
      matchPaneKey(
        key({ key: '}', code: 'BracketRight', metaKey: true, shiftKey: true }),
        'darwin',
      ),
    ).toEqual({ type: 'cycle-tab', delta: 1 })
    expect(
      matchPaneKey(key({ key: '{', code: 'BracketLeft', metaKey: true, shiftKey: true }), 'darwin'),
    ).toEqual({ type: 'cycle-tab', delta: -1 })
    expect(matchPaneKey(key({ key: '[', code: 'BracketLeft', metaKey: true }), 'darwin')).toBeNull()
  })

  it('cycles tabs with Ctrl+Tab everywhere and Ctrl+PageUp/PageDown off macOS', () => {
    expect(matchPaneKey(key({ key: 'Tab', code: 'Tab', ctrlKey: true }), 'darwin')).toEqual({
      type: 'cycle-tab',
      delta: 1,
    })
    expect(
      matchPaneKey(key({ key: 'Tab', code: 'Tab', ctrlKey: true, shiftKey: true }), 'linux'),
    ).toEqual({ type: 'cycle-tab', delta: -1 })
    expect(
      matchPaneKey(key({ key: 'PageDown', code: 'PageDown', ctrlKey: true }), 'linux'),
    ).toEqual({ type: 'cycle-tab', delta: 1 })
    expect(matchPaneKey(key({ key: 'PageUp', code: 'PageUp', ctrlKey: true }), 'win32')).toEqual({
      type: 'cycle-tab',
      delta: -1,
    })
    expect(matchPaneKey(key({ key: 'PageUp', code: 'PageUp', ctrlKey: true }), 'darwin')).toBeNull()
  })

  it('keeps Ctrl+Shift+[ / ] for browser back and forward on Linux', () => {
    expect(
      matchPaneKey(key({ key: '{', code: 'BracketLeft', ctrlKey: true, shiftKey: true }), 'linux'),
    ).toBeNull()
  })

  it('maps relayed guest tab shortcuts', () => {
    expect(paneActionFromBrowserShortcut('tab-3')).toEqual({ type: 'select-tab', position: 3 })
    expect(paneActionFromBrowserShortcut('next-tab')).toEqual({ type: 'cycle-tab', delta: 1 })
    expect(paneActionFromBrowserShortcut('previous-tab')).toEqual({ type: 'cycle-tab', delta: -1 })
    expect(paneActionFromBrowserShortcut('bot-3')).toBeNull()
  })

  it('labels the tab shortcuts per platform', () => {
    expect(paneShortcutLabels('darwin')).toMatchObject({
      selectTab: '⌘1–⌘9',
      nextTab: '⌘⇧]',
      previousTab: '⌘⇧[',
    })
    expect(paneShortcutLabels('linux')).toMatchObject({
      selectTab: 'Ctrl+1–Ctrl+9',
      nextTab: 'Ctrl+Tab',
      previousTab: 'Ctrl+Shift+Tab',
    })
  })
})
