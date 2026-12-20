export const BROWSER_PARTITION = 'persist:maru-browser'

export const BROWSER_HISTORY_MAX = 500

export const BROWSER_INPUT_MAX = 2048

const BROWSER_ZOOM_MIN = 0.5
const BROWSER_ZOOM_MAX = 3
export const BROWSER_ZOOM_STEP = 0.1
const BROWSER_ZOOM_DEFAULT = 1

export type BrowserHistoryEntry = {
  readonly url: string
  readonly title: string
  readonly lastVisit: number
  readonly visitCount: number
}

export type BrowserDownloadState = 'progressing' | 'completed' | 'cancelled' | 'interrupted'

export type BrowserDownloadEvent = {
  readonly id: string
  readonly guestWebContentsId: number
  readonly fileName: string
  readonly savePath: string
  readonly receivedBytes: number
  readonly totalBytes: number
  readonly state: BrowserDownloadState
}

export type BrowserAppShortcut =
  | 'palette'
  | 'settings'
  | 'new-tab'
  | 'reopen-closed-tab'
  | 'close-pane'
  | 'address'
  | 'reload'
  | 'back'
  | 'forward'
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-reset'
  | 'find'
  | 'focus-left'
  | 'focus-right'
  | 'focus-up'
  | 'focus-down'
  | 'move-left'
  | 'move-right'
  | 'move-up'
  | 'move-down'
  | 'maximize'
  | 'pop-out'
  | 'bot-1'
  | 'bot-2'
  | 'bot-3'
  | 'bot-4'
  | 'bot-5'
  | 'bot-6'
  | 'bot-7'
  | 'bot-8'
  | 'next-tab'
  | 'previous-tab'
  | 'tab-1'
  | 'tab-2'
  | 'tab-3'
  | 'tab-4'
  | 'tab-5'
  | 'tab-6'
  | 'tab-7'
  | 'tab-8'
  | 'tab-9'

export type BrowserOpenUrlEvent = {
  readonly url: string
  readonly guestWebContentsId: number
}

export type BrowserGuestCrashEvent = {
  readonly guestWebContentsId: number
}

export const BROWSER_CHANNELS = {
  historyList: 'browser:history-list',
  historyRecord: 'browser:history-record',
  historyClear: 'browser:history-clear',
  historyChanged: 'browser:history-changed',
  openExternal: 'browser:open-external',
  showInFolder: 'browser:show-in-folder',
  defaultBrowserName: 'browser:default-browser-name',
  download: 'browser:download',
  openUrl: 'browser:open-url',
  guestCrashed: 'browser:guest-crashed',
  appShortcut: 'browser:app-shortcut',
} as const

export type BrowserApi = {
  historyList(): Promise<BrowserHistoryEntry[]>
  historyRecord(url: string, title: string): Promise<BrowserHistoryEntry[]>
  historyClear(): Promise<BrowserHistoryEntry[]>
  onHistoryChange(listener: (entries: BrowserHistoryEntry[]) => void): () => void
  openExternal(url: string): Promise<boolean>
  showInFolder(path: string): Promise<boolean>
  defaultBrowserName(): Promise<string>
  onDownload(listener: (event: BrowserDownloadEvent) => void): () => void
  onOpenUrl(listener: (event: BrowserOpenUrlEvent) => void): () => void
  onGuestCrashed(listener: (event: BrowserGuestCrashEvent) => void): () => void
  onAppShortcut(listener: (shortcut: BrowserAppShortcut) => void): () => void
}

export function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

const EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])

export function isExternalUrl(value: string): boolean {
  try {
    return EXTERNAL_PROTOCOLS.has(new URL(value).protocol)
  } catch {
    return false
  }
}

export function clampBrowserZoom(factor: number): number {
  if (!Number.isFinite(factor)) return BROWSER_ZOOM_DEFAULT
  const stepped = Math.round(factor / BROWSER_ZOOM_STEP) * BROWSER_ZOOM_STEP
  return Math.min(BROWSER_ZOOM_MAX, Math.max(BROWSER_ZOOM_MIN, Number(stepped.toFixed(1))))
}

export function parseHistoryRecord(
  urlRaw: unknown,
  titleRaw: unknown,
): { url: string; title: string } | string {
  if (typeof urlRaw !== 'string' || urlRaw.length === 0 || urlRaw.length > BROWSER_INPUT_MAX) {
    return 'invalid url'
  }
  if (!isHttpUrl(urlRaw)) return 'not http(s)'
  const title = typeof titleRaw === 'string' ? titleRaw.trim().slice(0, BROWSER_INPUT_MAX) : ''
  return { url: urlRaw, title }
}
