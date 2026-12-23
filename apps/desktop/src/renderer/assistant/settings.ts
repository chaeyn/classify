import { useSyncExternalStore } from 'react'
import { isPermissionMode, NO_OVERRIDES, type SessionSettings } from '../../shared/session-settings'
import { isAppIcon, type AppIcon } from '../../shared/app-icon'
import { THEME_SURFACES } from '../../shared/themeSurfaces'
import {
  isWindowMaterial,
  type ResolvedTheme,
  type WindowMaterial,
} from '../../shared/window-material'

export type { WindowMaterial }

export type ThemePreference = 'system' | 'light' | 'dark'

type Appearance = { theme: ThemePreference; material: WindowMaterial; appIcon: AppIcon }

const DEFAULT_APPEARANCE: Appearance = {
  theme: 'system',
  material: 'solid',
  appIcon: 'color',
}

const STORAGE_KEY = 'maru.appearance'
const RETIRED_KEYS = ['maru.show-test-sessions']
const DARK_QUERY = '(prefers-color-scheme: dark)'

function parseAppearance(raw: string | null): Appearance {
  if (!raw) return DEFAULT_APPEARANCE
  const value: unknown = JSON.parse(raw)
  if (typeof value !== 'object' || value === null) return DEFAULT_APPEARANCE
  const { theme, material, appIcon } = value as Record<string, unknown>
  return {
    theme: theme === 'light' || theme === 'dark' || theme === 'system' ? theme : 'system',
    material: isWindowMaterial(material) ? material : 'solid',
    appIcon: isAppIcon(appIcon) ? appIcon : DEFAULT_APPEARANCE.appIcon,
  }
}

function loadAppearance(): Appearance {
  try {
    for (const key of RETIRED_KEYS) window.localStorage.removeItem(key)
    return parseAppearance(window.localStorage.getItem(STORAGE_KEY))
  } catch {
    return DEFAULT_APPEARANCE
  }
}

function saveAppearance(appearance: Appearance): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(appearance))
  } catch {} // oxlint-disable-line no-empty
}

function prefersDark(): boolean {
  return window.matchMedia?.(DARK_QUERY).matches ?? true
}

export function resolveTheme(theme: ThemePreference): 'dark' | 'light' {
  return theme === 'system' ? (prefersDark() ? 'dark' : 'light') : theme
}

export function sidebarSurfaceColor(theme: 'dark' | 'light'): string {
  return THEME_SURFACES[theme].sidebar
}

function apply(appearance: Appearance): void {
  const root = document.documentElement
  const theme = resolveTheme(appearance.theme)
  const bg = THEME_SURFACES[theme].bg
  const bgSidebar = sidebarSurfaceColor(theme)
  const chrome = THEME_SURFACES[theme].chrome
  root.dataset['theme'] = theme
  root.dataset['material'] = appearance.material
  root.style.setProperty('--bg', bg)
  root.style.setProperty('--bg-pane', bg)
  root.style.setProperty('--bg-chrome', chrome)
  root.style.setProperty('--bg-sidebar', bgSidebar)
  void syncWindowMaterial(appearance.material, theme)
}

let builtMaterial: WindowMaterial | null = null

async function syncWindowMaterial(material: WindowMaterial, theme: ResolvedTheme): Promise<void> {
  const built = (await window.classify?.setWindowMaterial(material, theme)) ?? null
  if (built === builtMaterial) return
  builtMaterial = built
  for (const listener of listeners) listener()
}

function applyAppIcon(icon: AppIcon): void {
  if (window.classify?.platform === 'darwin') void window.classify.setAppIcon?.(icon)
}

let current: Appearance | null = null
let stopThemeWatch: (() => void) | null = null
const listeners = new Set<() => void>()

export const appearanceStore = {
  get(): Appearance {
    current ??= loadAppearance()
    return current
  },
  set(next: Appearance): void {
    const lastIcon = appearanceStore.get().appIcon
    current = next
    saveAppearance(next)
    apply(next)
    if (next.appIcon !== lastIcon) applyAppIcon(next.appIcon)
    for (const listener of listeners) listener()
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  start(): () => void {
    const appearance = appearanceStore.get()
    apply(appearance)
    applyAppIcon(appearance.appIcon)
    stopThemeWatch?.()
    const query = window.matchMedia?.(DARK_QUERY)
    const onChange = () => {
      apply(appearanceStore.get())
      for (const listener of listeners) listener()
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY) return
      const lastIcon = appearanceStore.get().appIcon
      current = loadAppearance()
      apply(current)
      if (current.appIcon !== lastIcon) applyAppIcon(current.appIcon)
      for (const listener of listeners) listener()
    }
    query?.addEventListener('change', onChange)
    window.addEventListener('storage', onStorage)
    const stop = () => {
      query?.removeEventListener('change', onChange)
      window.removeEventListener('storage', onStorage)
    }
    stopThemeWatch = stop
    return () => {
      stop()
      if (stopThemeWatch === stop) stopThemeWatch = null
    }
  },
}

export function useAppearance(): Appearance {
  return useSyncExternalStore(appearanceStore.subscribe, appearanceStore.get, appearanceStore.get)
}

const CHAT_DEFAULTS_KEY = 'maru.chatDefaults'

function loadChatDefaults(): SessionSettings {
  try {
    const raw = window.localStorage.getItem(CHAT_DEFAULTS_KEY)
    const value: unknown = raw ? JSON.parse(raw) : null
    if (typeof value !== 'object' || value === null) return NO_OVERRIDES
    const { model, thinkingLevel, permissionMode } = value as Record<string, unknown>
    return {
      model: typeof model === 'string' ? model : null,
      thinkingLevel: typeof thinkingLevel === 'string' ? thinkingLevel : null,
      permissionMode: isPermissionMode(permissionMode) ? permissionMode : null,
    }
  } catch {
    return NO_OVERRIDES
  }
}

let chatDefaults: SessionSettings | null = null
const chatDefaultsListeners = new Set<() => void>()

export const chatDefaultsStore = {
  get(): SessionSettings {
    chatDefaults ??= loadChatDefaults()
    return chatDefaults
  },
  set(next: SessionSettings): void {
    chatDefaults = next
    try {
      window.localStorage.setItem(CHAT_DEFAULTS_KEY, JSON.stringify(next))
    } catch {} // oxlint-disable-line no-empty
    for (const listener of chatDefaultsListeners) listener()
  },
  subscribe(listener: () => void): () => void {
    chatDefaultsListeners.add(listener)
    return () => chatDefaultsListeners.delete(listener)
  },
}
