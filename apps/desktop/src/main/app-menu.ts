import { BrowserWindow, Menu, shell, type MenuItemConstructorOptions } from 'electron'
import { APP_MENU_CHANNELS, GUIDES_URL, type AppMenuAction } from '../shared/app-menu'
import { t } from '../shared/i18n'
import { APP_NAME } from './appInfo'

type AppMenuDeps = {
  readonly platform: NodeJS.Platform
  readonly getMainWindow: () => BrowserWindow | null
}

export function newTabAccelerator(_platform: NodeJS.Platform): string {
  return 'CmdOrCtrl+T'
}

export function closeTabAccelerator(platform: NodeJS.Platform): string {
  return platform === 'darwin' ? 'Cmd+W' : 'Ctrl+Shift+W'
}

export function reopenClosedTabAccelerator(): string {
  return 'CmdOrCtrl+Shift+T'
}

function nextTabAccelerator(platform: NodeJS.Platform): string {
  return platform === 'darwin' ? 'Cmd+Shift+]' : 'Ctrl+Tab'
}

function previousTabAccelerator(platform: NodeJS.Platform): string {
  return platform === 'darwin' ? 'Cmd+Shift+[' : 'Ctrl+Shift+Tab'
}

export function settingsAccelerator(): string {
  return 'CmdOrCtrl+,'
}

function asBrowserWindow(window: unknown): BrowserWindow | null {
  if (!window || typeof window !== 'object') return null
  if (!('webContents' in window)) return null
  return window as BrowserWindow
}

function sendMenuAction(
  action: AppMenuAction,
  browserWindow: unknown,
  getMainWindow: () => BrowserWindow | null,
): void {
  if (
    action === 'new-tab' ||
    action === 'reopen-closed-tab' ||
    action === 'settings' ||
    action === 'feedback' ||
    action === 'get-started' ||
    action === 'shortcuts' ||
    action === 'whats-new'
  ) {
    const main = getMainWindow()
    if (!main || main.isDestroyed()) return
    if (!main.isFocused()) main.focus()
    main.webContents.send(APP_MENU_CHANNELS.action, action)
    return
  }

  const target =
    asBrowserWindow(browserWindow) ?? BrowserWindow.getFocusedWindow() ?? getMainWindow()
  if (!target || target.isDestroyed()) return
  target.webContents.send(APP_MENU_CHANNELS.action, action)
}

export function buildAppMenuTemplate(deps: AppMenuDeps): MenuItemConstructorOptions[] {
  const { platform, getMainWindow } = deps
  const settingsItem: MenuItemConstructorOptions = {
    label: t('menu.settings'),
    accelerator: settingsAccelerator(),
    click: (_item, browserWindow) =>
      sendMenuAction('settings', browserWindow ?? undefined, getMainWindow),
  }
  const fileSubmenu: MenuItemConstructorOptions[] = [
    {
      label: t('menu.newTab'),
      accelerator: newTabAccelerator(platform),
      click: (_item, browserWindow) =>
        sendMenuAction('new-tab', browserWindow ?? undefined, getMainWindow),
    },
    {
      label: t('menu.closeTab'),
      accelerator: closeTabAccelerator(platform),
      click: (_item, browserWindow) =>
        sendMenuAction('close-tab', browserWindow ?? undefined, getMainWindow),
    },
    {
      label: t('menu.reopenClosedTab'),
      accelerator: reopenClosedTabAccelerator(),
      click: (_item, browserWindow) =>
        sendMenuAction('reopen-closed-tab', browserWindow ?? undefined, getMainWindow),
    },
  ]
  if (platform !== 'darwin') fileSubmenu.push({ type: 'separator' }, settingsItem)

  const template: MenuItemConstructorOptions[] = []

  if (platform === 'darwin') {
    template.push({
      label: APP_NAME,
      submenu: [
        { role: 'about', label: t('menu.about', { app: APP_NAME }) },
        { type: 'separator' },
        settingsItem,
        { type: 'separator' },
        { role: 'services', label: t('menu.services') },
        { type: 'separator' },
        { role: 'hide', label: t('menu.hide', { app: APP_NAME }) },
        { role: 'hideOthers', label: t('menu.hideOthers') },
        { role: 'unhide', label: t('menu.showAll') },
        { type: 'separator' },
        { role: 'quit', label: t('menu.quit', { app: APP_NAME }) },
      ],
    })
  }

  template.push({ label: t('menu.file'), submenu: fileSubmenu })

  template.push({
    label: t('menu.edit'),
    submenu: [
      { role: 'undo', label: t('menu.undo') },
      { role: 'redo', label: t('menu.redo') },
      { type: 'separator' },
      { role: 'cut', label: t('menu.cut') },
      { role: 'copy', label: t('menu.copy') },
      { role: 'paste', label: t('menu.paste') },
      { role: 'selectAll', label: t('menu.selectAll') },
    ],
  })

  const tabItems: MenuItemConstructorOptions[] = [
    {
      label: t('menu.nextTab'),
      accelerator: nextTabAccelerator(platform),
      click: (_item, browserWindow) =>
        sendMenuAction('next-tab', browserWindow ?? undefined, getMainWindow),
    },
    {
      label: t('menu.previousTab'),
      accelerator: previousTabAccelerator(platform),
      click: (_item, browserWindow) =>
        sendMenuAction('previous-tab', browserWindow ?? undefined, getMainWindow),
    },
    { type: 'separator' },
  ]

  template.push({
    label: t('menu.window'),
    submenu:
      platform === 'darwin'
        ? [
            ...tabItems,
            { role: 'minimize', label: t('menu.minimize') },
            { role: 'zoom', label: t('menu.zoom') },
            { type: 'separator' },
            { role: 'front', label: t('menu.front') },
          ]
        : [
            ...tabItems,
            { role: 'minimize', label: t('menu.minimize') },
            { role: 'close', label: t('menu.closeWindow') },
          ],
  })

  template.push({
    label: t('menu.help'),
    role: 'help',
    submenu: [
      {
        label: t('menu.gettingStarted'),
        click: (_item, browserWindow) =>
          sendMenuAction('get-started', browserWindow ?? undefined, getMainWindow),
      },
      {
        label: t('menu.guides'),
        click: () => void shell.openExternal(GUIDES_URL),
      },
      {
        label: t('menu.shortcuts'),
        click: (_item, browserWindow) =>
          sendMenuAction('shortcuts', browserWindow ?? undefined, getMainWindow),
      },
      {
        label: t('menu.whatsNew'),
        click: (_item, browserWindow) =>
          sendMenuAction('whats-new', browserWindow ?? undefined, getMainWindow),
      },
      { type: 'separator' },
      {
        label: t('menu.feedback'),
        click: (_item, browserWindow) =>
          sendMenuAction('feedback', browserWindow ?? undefined, getMainWindow),
      },
    ],
  })

  return template
}

export function installAppMenu(deps: AppMenuDeps): void {
  Menu.setApplicationMenu(Menu.buildFromTemplate(buildAppMenuTemplate(deps)))
}
