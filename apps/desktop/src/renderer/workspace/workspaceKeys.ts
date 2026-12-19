import type { BrowserAppShortcut } from '../../shared/browser'

export type PaneKeyAction =
  | { readonly type: 'split'; readonly direction: 'row' | 'column' }
  | { readonly type: 'new-tab' }
  | { readonly type: 'focus'; readonly direction: 'left' | 'right' | 'up' | 'down' }
  | { readonly type: 'move'; readonly direction: 'left' | 'right' | 'up' | 'down' }
  | { readonly type: 'maximize' }
  | { readonly type: 'pop-out' }
  | { readonly type: 'close' }
  | { readonly type: 'reopen-closed-tab' }
  | { readonly type: 'cycle-region' }
  | { readonly type: 'select-tab'; readonly position: number }
  | { readonly type: 'cycle-tab'; readonly delta: 1 | -1 }

type KeyFields = Pick<KeyboardEvent, 'key' | 'code' | 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey'>

function isMac(platform: string): boolean {
  return platform === 'darwin'
}

export type ZoomStep = 'in' | 'out' | 'reset'

export function matchZoomKey(event: KeyFields, platform: string): ZoomStep | null {
  if (event.altKey) return null
  if (
    isMac(platform)
      ? !event.metaKey || event.ctrlKey
      : !event.ctrlKey || !event.shiftKey || event.metaKey
  ) {
    return null
  }
  if (event.key === '=' || event.key === '+' || event.code === 'Equal') return 'in'
  if (event.key === '-' || event.key === '_' || event.code === 'Minus') return 'out'
  if (event.key === '0' || event.key === ')' || event.code === 'Digit0') return 'reset'
  return null
}

function arrowDirection(key: string): 'left' | 'right' | 'up' | 'down' | null {
  switch (key) {
    case 'ArrowLeft':
      return 'left'
    case 'ArrowRight':
      return 'right'
    case 'ArrowUp':
      return 'up'
    case 'ArrowDown':
      return 'down'
    default:
      return null
  }
}

export function isShortcutBlockedTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return Boolean(
    target.closest('[role="dialog"], [role="alertdialog"], [data-workspace-keys="ignore"]'),
  )
}

function tabPosition(event: KeyFields): number | null {
  const match = /^Digit([1-9])$/.exec(event.code) ?? /^([1-9])$/.exec(event.key)
  return match ? Number(match[1]) : null
}

function matchTabCycle(event: KeyFields, mac: boolean): PaneKeyAction | null {
  if (!event.ctrlKey || event.metaKey || event.altKey) return null
  if (event.key === 'Tab') return { type: 'cycle-tab', delta: event.shiftKey ? -1 : 1 }
  if (mac || event.shiftKey) return null
  if (event.key === 'PageDown') return { type: 'cycle-tab', delta: 1 }
  if (event.key === 'PageUp') return { type: 'cycle-tab', delta: -1 }
  return null
}

export function matchPaneKey(event: KeyFields, platform: string): PaneKeyAction | null {
  const mac = isMac(platform)
  const arrow = arrowDirection(event.key)

  if (event.key === 'F6' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
    return { type: 'cycle-region' }
  }

  const cycle = matchTabCycle(event, mac)
  if (cycle) return cycle

  if (mac) {
    if (!event.metaKey || event.ctrlKey) return null

    if (arrow && event.altKey) {
      return event.shiftKey
        ? { type: 'move', direction: arrow }
        : { type: 'focus', direction: arrow }
    }

    if (event.altKey) return null

    if (event.shiftKey && event.code === 'BracketLeft') return { type: 'cycle-tab', delta: -1 }
    if (event.shiftKey && event.code === 'BracketRight') return { type: 'cycle-tab', delta: 1 }
    const position = event.shiftKey ? null : tabPosition(event)
    if (position) return { type: 'select-tab', position }

    if (event.code === 'KeyT' && event.shiftKey) return { type: 'reopen-closed-tab' }
    if (event.code === 'KeyT') return { type: 'new-tab' }
    if (event.code === 'KeyD' && event.shiftKey) return { type: 'split', direction: 'column' }
    if ((event.key === 'Enter' || event.code === 'Enter') && event.shiftKey) {
      return { type: 'maximize' }
    }
    if (event.code === 'KeyO' && event.shiftKey) {
      return { type: 'pop-out' }
    }
    if (event.code === 'KeyW' && !event.shiftKey) {
      return { type: 'close' }
    }
    return null
  }

  if (arrow) {
    if (!event.ctrlKey || !event.altKey || event.metaKey) return null
    return event.shiftKey ? { type: 'move', direction: arrow } : { type: 'focus', direction: arrow }
  }

  if (event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
    if (event.code === 'KeyT') return { type: 'new-tab' }
    const position = tabPosition(event)
    if (position) return { type: 'select-tab', position }
  }

  if (!event.ctrlKey || !event.shiftKey || event.metaKey) return null

  if (event.code === 'KeyT' && !event.altKey) return { type: 'reopen-closed-tab' }
  if (event.code === 'KeyD' && event.altKey) return { type: 'split', direction: 'column' }
  if ((event.key === 'Enter' || event.code === 'Enter') && !event.altKey) {
    return { type: 'maximize' }
  }
  if (event.code === 'KeyO' && !event.altKey) {
    return { type: 'pop-out' }
  }
  if (event.code === 'KeyW' && !event.altKey) {
    return { type: 'close' }
  }
  return null
}

export function paneShortcutLabels(platform: string): {
  newTab: string
  splitRight: string | null
  splitDown: string
  focus: string
  move: string
  maximize: string
  popOut: string
  close: string
  reopenClosedTab: string
  cycleRegion: string
  selectTab: string
  nextTab: string
  previousTab: string
} {
  if (isMac(platform)) {
    return {
      selectTab: '⌘1–⌘9',
      nextTab: '⌘⇧]',
      previousTab: '⌘⇧[',
      newTab: '⌘T',
      splitRight: null,
      splitDown: '⌘⇧D',
      focus: '⌘⌥←↑↓→',
      move: '⌘⌥⇧←↑↓→',
      maximize: '⌘⇧↩',
      popOut: '⌘⇧O',
      close: '⌘W',
      reopenClosedTab: '⌘⇧T',
      cycleRegion: 'F6',
    }
  }
  return {
    selectTab: 'Ctrl+1–Ctrl+9',
    nextTab: 'Ctrl+Tab',
    previousTab: 'Ctrl+Shift+Tab',
    newTab: 'Ctrl+T',
    splitRight: null,
    splitDown: 'Ctrl+Alt+Shift+D',
    focus: 'Ctrl+Alt+←↑↓→',
    move: 'Ctrl+Alt+Shift+←↑↓→',
    maximize: 'Ctrl+Shift+Enter',
    popOut: 'Ctrl+Shift+O',
    close: 'Ctrl+Shift+W',
    reopenClosedTab: 'Ctrl+Shift+T',
    cycleRegion: 'F6',
  }
}

export function paneAriaKeyshortcuts(platform: string): string {
  const labels = paneShortcutLabels(platform)
  if (isMac(platform)) {
    return 'Meta+T Meta+Shift+T Meta+Shift+D Meta+Alt+ArrowLeft Meta+Alt+Shift+ArrowLeft Meta+Shift+Enter Meta+Shift+O Meta+W Meta+1 Meta+Shift+BracketRight Meta+Shift+BracketLeft Control+Tab F6'
  }
  return `${labels.newTab} ${labels.reopenClosedTab} ${labels.splitDown} Control+Alt+ArrowLeft Control+Alt+Shift+ArrowLeft ${labels.maximize} ${labels.popOut} ${labels.close} Control+1 Control+Tab Control+Shift+Tab Control+PageDown Control+PageUp F6`
}

export function paneActionFromBrowserShortcut(shortcut: BrowserAppShortcut): PaneKeyAction | null {
  switch (shortcut) {
    case 'new-tab':
      return { type: 'new-tab' }
    case 'split-right':
      return { type: 'split', direction: 'row' }
    case 'split-down':
      return { type: 'split', direction: 'column' }
    case 'focus-left':
      return { type: 'focus', direction: 'left' }
    case 'focus-right':
      return { type: 'focus', direction: 'right' }
    case 'focus-up':
      return { type: 'focus', direction: 'up' }
    case 'focus-down':
      return { type: 'focus', direction: 'down' }
    case 'move-left':
      return { type: 'move', direction: 'left' }
    case 'move-right':
      return { type: 'move', direction: 'right' }
    case 'move-up':
      return { type: 'move', direction: 'up' }
    case 'move-down':
      return { type: 'move', direction: 'down' }
    case 'maximize':
      return { type: 'maximize' }
    case 'pop-out':
      return { type: 'pop-out' }
    case 'close-pane':
      return { type: 'close' }
    case 'reopen-closed-tab':
      return { type: 'reopen-closed-tab' }
    case 'next-tab':
      return { type: 'cycle-tab', delta: 1 }
    case 'previous-tab':
      return { type: 'cycle-tab', delta: -1 }
    default: {
      const tab = /^tab-([1-9])$/.exec(shortcut)
      return tab ? { type: 'select-tab', position: Number(tab[1]) } : null
    }
  }
}
