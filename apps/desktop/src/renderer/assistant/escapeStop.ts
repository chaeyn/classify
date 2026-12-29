const DIALOG_OR_MENU_SELECTOR = [
  '[role="dialog"]:not([hidden]):not([data-state="closed"])',
  '[role="alertdialog"]:not([hidden]):not([data-state="closed"])',
  '[role="menu"]:not([hidden]):not([data-state="closed"])',
  '[data-radix-popover-content]:not([hidden]):not([data-state="closed"])',
].join(', ')

const BLOCKING_OVERLAY_SELECTOR = `${DIALOG_OR_MENU_SELECTOR}, #quick-chat-pane:not([hidden]), [data-comment-popover]`

export function isImeComposing(event: {
  isComposing?: boolean
  keyCode?: number
  key?: string
}): boolean {
  return Boolean(event.isComposing) || event.keyCode === 229 || event.key === 'Process'
}

export function isPlainEscape(event: {
  key: string
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
}): boolean {
  return (
    event.key === 'Escape' && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
  )
}

export function hasOpenDialogOrMenu(doc: Document | null | undefined): boolean {
  if (!doc) return false
  return doc.querySelector(DIALOG_OR_MENU_SELECTOR) !== null
}

export function hasBlockingOverlay(doc: Document | null | undefined): boolean {
  if (!doc) return false
  return doc.querySelector(BLOCKING_OVERLAY_SELECTOR) !== null
}

export function isNonComposerInput(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  if (target.closest('.composer')) return false
  return Boolean(
    target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]'),
  )
}
