import type { BrowserAppShortcut } from '../../shared/browser'

export type ShortcutInput = {
  readonly type: string
  readonly key: string
  readonly code: string
  readonly control: boolean
  readonly shift: boolean
  readonly alt: boolean
  readonly meta: boolean
}

export function matchBrowserAppShortcut(
  input: ShortcutInput,
  platform: NodeJS.Platform = process.platform,
): BrowserAppShortcut | null {
  if (input.type !== 'keyDown') return null
  const mac = platform === 'darwin'
  const key = input.key.length === 1 ? input.key.toLowerCase() : input.key
  const code = input.code

  if (input.control && !input.meta && !input.alt && key === 'Tab') {
    return input.shift ? 'previous-tab' : 'next-tab'
  }

  if (mac) {
    if (!input.meta || input.control) return null
    if (isFocusMove(input) && input.alt) {
      return focusOrMove(input, input.shift)
    }
    if (input.alt) return input.shift ? null : botSlot(key, code)
    if (input.shift) {
      if (code === 'BracketLeft' || key === '{') return 'previous-tab'
      if (code === 'BracketRight' || key === '}') return 'next-tab'
      if (key === 'd' || code === 'KeyD') return 'split-down'
      if (key === 'o' || code === 'KeyO') return 'pop-out'
      if (key === 't' || code === 'KeyT') return 'reopen-closed-tab'
      if (key === 'Enter') return 'maximize'
      return null
    }
    return simpleMac(key, code)
  }

  if (!input.control || input.meta) return null

  if (isFocusMove(input) && input.alt) {
    return focusOrMove(input, input.shift)
  }

  if (input.alt && input.shift && (key === 'd' || code === 'KeyD')) {
    return 'split-down'
  }

  if (input.alt) return input.shift ? null : botSlot(key, code)

  if (!input.shift) {
    if (key === 'k' || code === 'KeyK') return 'palette'
    if (key === ',' || code === 'Comma') return 'settings'
    if (key === 't' || code === 'KeyT') return 'new-tab'
    if (key === 'PageDown') return 'next-tab'
    if (key === 'PageUp') return 'previous-tab'
    return tabSlot(key, code)
  }

  return simpleNonMacShift(key, code)
}

function simpleMac(key: string, code: string): BrowserAppShortcut | null {
  if (key === 'k' || code === 'KeyK') return 'palette'
  if (key === ',' || code === 'Comma') return 'settings'
  if (key === 't' || code === 'KeyT') return 'new-tab'
  if (key === 'w' || code === 'KeyW') return 'close-pane'
  if (key === 'l' || code === 'KeyL') return 'address'
  if (key === 'r' || code === 'KeyR') return 'reload'
  if (key === '[' || code === 'BracketLeft') return 'back'
  if (key === ']' || code === 'BracketRight') return 'forward'
  if (key === 'f' || code === 'KeyF') return 'find'
  if (key === '=' || key === '+' || code === 'Equal') return 'zoom-in'
  if (key === '-' || code === 'Minus') return 'zoom-out'
  if (key === '0' || code === 'Digit0') return 'zoom-reset'
  return tabSlot(key, code)
}

function simpleNonMacShift(key: string, code: string): BrowserAppShortcut | null {
  if (key === 't' || code === 'KeyT') return 'reopen-closed-tab'
  if (key === 'w' || code === 'KeyW') return 'close-pane'
  if (key === 'l' || code === 'KeyL') return 'address'
  if (key === 'r' || code === 'KeyR') return 'reload'
  if (key === '[' || code === 'BracketLeft') return 'back'
  if (key === ']' || code === 'BracketRight') return 'forward'
  if (key === 'f' || code === 'KeyF') return 'find'
  if (key === 'o' || code === 'KeyO') return 'pop-out'
  if (key === 'Enter') return 'maximize'
  if (key === '=' || key === '+' || code === 'Equal') return 'zoom-in'
  if (key === '-' || code === 'Minus') return 'zoom-out'
  if (key === '0' || code === 'Digit0') return 'zoom-reset'
  return null
}

function digit(key: string, code: string): number | null {
  const match = /^Digit([1-9])$/.exec(code) ?? /^([1-9])$/.exec(key)
  return match ? Number(match[1]) : null
}

function botSlot(key: string, code: string): BrowserAppShortcut | null {
  const slot = digit(key, code)
  return slot && slot <= 8 ? (`bot-${slot}` as BrowserAppShortcut) : null
}

function tabSlot(key: string, code: string): BrowserAppShortcut | null {
  const slot = digit(key, code)
  return slot ? (`tab-${slot}` as BrowserAppShortcut) : null
}

function isFocusMove(input: ShortcutInput): boolean {
  return (
    input.code === 'ArrowLeft' ||
    input.code === 'ArrowRight' ||
    input.code === 'ArrowUp' ||
    input.code === 'ArrowDown' ||
    input.key === 'ArrowLeft' ||
    input.key === 'ArrowRight' ||
    input.key === 'ArrowUp' ||
    input.key === 'ArrowDown'
  )
}

function focusOrMove(input: ShortcutInput, move: boolean): BrowserAppShortcut | null {
  const dir =
    input.code === 'ArrowLeft' || input.key === 'ArrowLeft'
      ? 'left'
      : input.code === 'ArrowRight' || input.key === 'ArrowRight'
        ? 'right'
        : input.code === 'ArrowUp' || input.key === 'ArrowUp'
          ? 'up'
          : input.code === 'ArrowDown' || input.key === 'ArrowDown'
            ? 'down'
            : null
  if (!dir) return null
  return `${move ? 'move' : 'focus'}-${dir}` as BrowserAppShortcut
}
