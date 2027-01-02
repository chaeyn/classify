import { isExternalWebUrl } from './external-link'
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ClipboardItem,
  ipcMain,
  nativeImage,
  net,
  Notification,
  powerMonitor,
  protocol,
  safeStorage,
  screen,
  session,
  shell,
  systemPreferences,
} from 'electron'
import {
  displayVersion,
  MODEL_ONLY_CHAIN_FEATURE,
  type DeviceParams,
} from '@chaeyn/classify-protocol'
import { execFile } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir, hostname } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import colorIconPath from '../../build/icon.png?asset'
import outlineIconPath from '../../build/app-icons/outline.png?asset'
import darkOutlineIconPath from '../../build/app-icons/dark-outline.png?asset'
import { APP_ICON_CHANNEL, isAppIcon, type AppIcon } from '../shared/app-icon'
import { LOCAL_ACCOUNT_NAME_CHANNEL } from '../shared/bridge'
import { SEND_LATENCY_ENABLED_CHANNEL, sendLatencyFromEnv } from '../shared/send-latency'
import {
  isLoopbackUrl,
  classifyServerReachLabel,
  classifyServerReachUrl,
  serverHasFeature,
  type ClassifyServerView,
} from '../shared/connection'
import { WINDOW_FULLSCREEN_CHANNELS } from '../shared/window-fullscreen'
import type { WindowMaterial } from '../shared/window-material'
import { describeLayoutNotice } from '../shared/workspace-layout'
import { registerCleanupIpc, startCleanupScheduler, createCleanupSettingsStore } from './cleanup'
import { createLocalExec, createSshExec, createWorkspacesStore } from '@chaeyn/classify-runner'
import { registerRuns } from './runs'
import { askError, createTerminalNewHandler } from './runs/deviceTerminal'
import { createSetupPrefsStore, installScriptPath, registerSetupIpc } from './setup'
import { registerBotAppearanceIpc } from './bot-appearance/ipc'
import { createBotAppearanceStore } from './bot-appearance/store'
import { registerBrowser } from './browser'
import { readLocalImageBytes, registerLocalFiles } from './local-files'
import { startAssistant } from './assistant/ipc'
import { startDiscordPresence } from './discord/start'
import { startApprovals } from './approvals/ipc'
import { startElicitations } from './elicitations/ipc'
import { createAvatarCache } from './notifications/avatar-cache'
import { createDesktopNotificationFactory, loadNativeNotifier } from './notifications/communication'
import { conversationSessionKey } from './server/assistant'
import { BUILD_COMMIT } from './build-info'
import { logRendererConsole } from './feedback/console'
import { githubIssueDestination } from './feedback/destination'
import { registerFeedbackIpc } from './feedback/ipc'
import { readFeedbackLogs } from './feedback/logs'
import { feedbackLiterals, redactFeedback } from './feedback/redact'
import {
  boundedSecrets,
  cloudflareAccessHeaders,
  loadCloudflareAccess,
  settingsFile,
  type CloudflareAccess,
} from './connection/config'
import { loadDeviceRegistry, type DeviceRegistry } from './connection/device'
import { registerConnectionIpc } from './connection/ipc'
import { createServerAccountsService, classifyServerAccountSource } from './server/accounts'
import { registerSubscriptionsIpc } from './server/accounts-ipc'
import { createServerPrefsService, classifyServerPrefsSource } from './server/prefs'
import { registerClientPrefsIpc } from './server/prefs-ipc'
import { createServerHandover, classifyServerHandoverSource } from './server/handover'
import { withServerBotAppearance } from './server/appearance'
import { createServerSettingsService } from './server/settings'
import { desktopChatGptSignIn, SIGN_IN_HOST_ID_FILE } from './server/chatgpt-signin'
import { desktopConnectorSignIn } from './server/connector-signin'
import { createSignInReturn, returnUrlInArgv, SIGN_IN_RETURN_URLS } from './sign-in-return'
import { APP_MENU_CHANNELS } from '../shared/app-menu'
import { currentLanguage } from '../shared/i18n'
import { createServerConnectorsService } from './server/connectors'
import { joinRecordDevice, readJoinRecord } from './server/this-mac'
import {
  computerName,
  createMacServerHost,
  loginCommandV,
  macServerSupported,
  classifyBinDir,
  serverPort,
} from './mac-server/host'
import { registerMacServerIpc } from './mac-server/ipc'
import { createMacServerManager, macServerLink, type MacServerManager } from './mac-server/service'
import { MAC_SERVER_UNSUPPORTED } from '../shared/mac-server'
import { benchMode, registerReturnScheme, startMacServer } from './bench-mode'
import { registerServerConnectorsIpc } from './server/connectors-ipc'
import { registerServerSettingsIpc } from './server/settings-ipc'
import { createTaskModelsService } from './server/task-models'
import { registerTaskModelsIpc } from './server/task-models-ipc'
import { createVaultService } from './server/vault'
import { registerVaultIpc } from './server/vault-ipc'
import { createSoulService } from './server/soul'
import { registerSoulIpc } from './server/soul-ipc'
import { createTeamMemoryService } from './server/teamMemory'
import { registerTeamMemoryIpc } from './server/team-memory-ipc'
import { createMemoryRecordsService } from './server/memoryRecords'
import { registerMemoryRecordsIpc } from './server/memory-records-ipc'
import { createMemoryManagementService } from './server/memoryManagement'
import { registerMemoryManagementIpc } from './server/memory-management-ipc'
import { createTeamRoutingService } from './server/teamRouting'
import { registerTeamRoutingIpc } from './server/team-routing-ipc'
import { createCatchUpService } from './server/catch-up'
import { registerCatchUpIpc } from './server/catch-up-ipc'
import { createReplySuggestService } from './server/reply-suggest'
import { registerReplySuggestIpc } from './server/reply-suggest-ipc'
import { createWebSearchService } from './server/websearch'
import { registerWebSearchIpc } from './server/websearch-ipc'
import { createTypesafeService, registerTypesafeIpc } from './server/typesafe'
import { createVoiceService } from './server/voice'
import { registerVoiceIpc } from './server/voice-ipc'
import { createVoiceCallService } from './server/voice-call'
import { registerVoiceCallIpc } from './server/voice-call-ipc'
import { VOICE_CALL_CHANNELS } from '../shared/voice'
import { createSpeechDevice, loadNativeSpeech } from './speech/device'
import { registerSpeechIpc } from './speech/ipc'
import { createVoiceLanguageService } from './voice-language'
import {
  parseVoiceLanguagePreference,
  resolveVoiceLocale,
  VOICE_LANGUAGE_CHANNEL,
  voiceLanguageCode,
} from '../shared/voice-language'
import { allowsMicrophone, askMicrophone } from './microphone'
import { createHandoffService } from './server/handoff'
import { registerHandoffIpc } from './server/handoff-ipc'
import { createQuickService } from './server/quick'
import { registerQuickIpc } from './server/quick-ipc'
import { registerSecretsIpc } from './server/secrets-ipc'
import { createServerDevicesService } from './server/devices'
import { registerLinuxDesktopIpc } from './server/linux-desktop-ipc'
import { createLinuxDesktopService } from './server/linux-desktop'
import { registerMacComputerIpc } from './server/mac-computer-ipc'
import { createMacComputerService } from './server/mac-computer'
import { registerServerDevicesIpc } from './server/devices-ipc'
import { registerImportIpc } from './import/ipc'
import { detectFirstRun } from './first-run/detect'
import { registerFirstRunIpc } from './first-run/ipc'
import { createImportService } from './import/upload'
import { createServerMedia } from './server/media'
import { mediaCacheDir, removeLegacyMediaCache, rosterCacheDir } from './server/media-cache-dir'
import { createRosterCache, fileRosterCache, type RosterCache } from './server/roster-cache'
import { registerMediaUploadIpc } from './server/media-ipc'
import { configureArtifacts, registerArtifactScheme } from './artifacts'
import { registerArtifactIpc } from './artifactIpc'
import { registerArtifactListIpc } from './artifactListIpc'
import { registerMediaSizeIpc } from './mediaSizeIpc'
import { registerUsageIpc } from './usageIpc'
import { registerTodosIpc } from './todosIpc'
import { serverMediaRef } from '../shared/local-files'
import { createClassifyServerService, type ClassifyServerService } from './server/service'
import { diagnosticsReport } from './diagnostics'
import { createDockBadge } from './dock-badge'
import { createDockIcon } from './dock-icon'
import { APP_NAME, migrateUserData, userDataDir, type Migration } from './identity'
import { createMainReady } from './mainReady'
import { CONNECTION_FILE, DEVICE_FILE, migrateSettingsFileNames } from './connection/settings-files'
import { createMainLog } from './log'
import { createUncaughtExceptionHandler } from './nativeCallback'
import { registerClipboardIpc } from './clipboard'
import { registerNotificationsIpc } from './notifications/ipc'
import { registerDocumentsIpc } from './documents/ipc'
import { documentsCacheRoot } from './documents/cache'
import { attachDocuments } from './documents/session'
import { createNotificationSettingsStore } from './notifications/settings'
import {
  createPaneWindowManager,
  registerPaneWindowsIpc,
  type PaneWindowManager,
} from './pane-windows'
import { installAppMenu } from './app-menu'
import { createLanguageService } from './language'
import { LANGUAGE_CHANNEL, parseLanguagePreference } from '../shared/i18n/ipc'
import { clampWindowBounds, mainWindowOptions, restoreWindowState } from './window'
import { createWindowLookStore, registerWindowMaterialIpc } from './window-material'
import { registerWorkspaceLayoutIpc } from './workspace-layout/ipc'
import { createWorkspaceLayoutStore, type WorkspaceLayoutStore } from './workspace-layout/store'
import {
  createDisabledUpdaterService,
  createUpdaterService,
  createUpdaterSettingsStore,
  loadElectronAutoUpdater,
  readUpdateEligibility,
  registerUpdaterIpc,
} from './updater'
import { readSupportManifest } from './updater/feed'
import { classifyServerPeer } from './updater/peer'

app.setName(APP_NAME)
app.setAboutPanelOptions({
  applicationVersion: displayVersion(app.getVersion()),
  version: displayVersion(app.getVersion()),
})
registerArtifactScheme(protocol)
const mainReady = createMainReady(ipcMain)
ipcMain.on(SEND_LATENCY_ENABLED_CHANNEL, (event) => {
  event.returnValue = sendLatencyFromEnv(process.env)
})
const OLD_MAIN_TIMEOUT_MS = 180_000
const bench = benchMode(process.env)
const userData = process.env['MARU_USER_DATA_DIR'] || userDataDir(app.getPath('appData'))
app.setPath('userData', userData)

const diagMode = process.argv.includes('--diag')
const measureMemoryPanes = process.argv.includes('--measure-memory-panes')
const measureMemoryMode = process.argv.includes('--measure-memory') || measureMemoryPanes
const measureMemoryActive = process.argv.includes('--measure-memory-active')
const measureMemoryPanesLean = process.argv.includes('--measure-memory-panes-lean')
  ? true
  : process.argv.includes('--measure-memory-panes-unlean')
    ? false
    : undefined

const primaryInstance = diagMode || measureMemoryMode ? true : app.requestSingleInstanceLock()
if (!primaryInstance && returnUrlInArgv(process.argv) !== null) app.exit(0)

const DEVICE_NAME = 'Classify (desktop)'
const DIAG_WAIT_MS = 10_000

type Identity = { devices: DeviceRegistry; access: CloudflareAccess | undefined }
let identity: Identity | null = null

const secretsInUse = () => [identity?.access?.clientId, identity?.access?.clientSecret]

const log = createMainLog({ dir: join(userData, 'logs'), secrets: secretsInUse })
process.on('unhandledRejection', (error) => log.error('app', 'unhandled rejection', error))
process.on('uncaughtException', createUncaughtExceptionHandler(log))

let migration: Migration = { from: null, copied: [] }
if (!bench) {
  try {
    migration = migrateUserData(app.getPath('appData'), userData)
    if (migration.from)
      log.info('app', `copied ${migration.copied.join(', ')} from ${migration.from}`)
  } catch (error) {
    log.error('app', 'copying data from the old folder failed', error)
  }
}
log.info(
  'app',
  `start ${APP_NAME} ${app.getVersion()} build ${BUILD_COMMIT} on ${process.platform}-${process.arch}, Electron ${process.versions.electron}${diagMode ? ' (--diag)' : ''}`,
)

let mainWindow: BrowserWindow | null = null
let runsController: ReturnType<typeof registerRuns> | null = null
let mainWindowMaterial: WindowMaterial = 'solid'
const windowLooks = createWindowLookStore(join(userData, 'window-look.json'))

const signInReturn = createSignInReturn({
  getWindow: () => mainWindow,
  focusApp: () => {
    if (process.platform === 'darwin') app.focus({ steal: true })
  },
  channel: APP_MENU_CHANNELS.action,
})
app.on('open-url', (event, url) => {
  event.preventDefault()
  signInReturn.open(url)
})
app.on('second-instance', (_event, argv) => {
  const url = returnUrlInArgv(argv)
  if (url !== null) signInReturn.open(url)
})
let classifyServerService: ClassifyServerService | null = null
let layoutStore: WorkspaceLayoutStore | null = null
let paneWindows: PaneWindowManager | null = null
let boundsTimer: ReturnType<typeof setTimeout> | null = null

function workspaceLayoutStore(): WorkspaceLayoutStore {
  layoutStore ??= createWorkspaceLayoutStore(join(userData, 'workspace-layout.json'), (message) =>
    log.warn('workspace-layout', message),
  )
  return layoutStore
}

function paneWindowManager(): PaneWindowManager {
  paneWindows ??= createPaneWindowManager({
    preload: join(__dirname, '../preload/index.js'),
    getMainWindow: () => mainWindow,
    store: workspaceLayoutStore(),
    log: (message) => log.info('pane-windows', message),
  })
  return paneWindows
}

function captureMainWindowBounds(window: BrowserWindow): void {
  const store = layoutStore
  if (!store || window.isDestroyed()) return
  const bounds = window.getBounds()
  const display = screen.getDisplayMatching(bounds)
  void store.setMainWindow({
    bounds: {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
    },
    isMaximized: window.isMaximized(),
    displayId: display.id,
  })
}

function scheduleBoundsSave(window: BrowserWindow): void {
  if (boundsTimer) clearTimeout(boundsTimer)
  boundsTimer = setTimeout(() => {
    boundsTimer = null
    captureMainWindowBounds(window)
  }, 300)
}

async function createMainWindow(): Promise<void> {
  const store = workspaceLayoutStore()
  const loaded = await store.load()
  if (loaded.notice) {
    log.warn('workspace-layout', describeLayoutNotice(loaded.notice))
  }
  const displays = screen.getAllDisplays().map((display) => ({
    id: display.id,
    bounds: display.bounds,
    workArea: display.workArea,
  }))
  const primaryId = screen.getPrimaryDisplay().id
  const clamped = clampWindowBounds(
    loaded.document.mainWindow?.bounds,
    displays,
    loaded.document.mainWindow?.displayId ?? primaryId,
  )
  const look = windowLooks.load()
  const window = new BrowserWindow(
    mainWindowOptions(
      join(__dirname, '../preload/index.js'),
      process.platform,
      clamped.bounds,
      look,
    ),
  )
  mainWindow = window
  mainWindowMaterial = look.material
  if (process.platform === 'darwin' && look.material === 'transparent') {
    let usesGlass = false
    try {
      const load = createRequire(__filename)
      const glass = load(join(__dirname, '..', 'macos-window-glass.node')) as {
        installWindowGlass(handle: Buffer): boolean
      }
      usesGlass = glass.installWindowGlass(window.getNativeWindowHandle())
    } catch (error) {
      log.warn('app', `could not load the macOS glass backdrop: ${String(error)}`)
    }
    if (usesGlass) {
      log.info('app', 'main window uses macOS Liquid Glass')
    } else {
      window.setVibrancy('popover')
    }
  }
  if (process.platform === 'darwin') {
    window.on('enter-full-screen', () =>
      window.webContents.send(WINDOW_FULLSCREEN_CHANNELS.changed, true),
    )
    window.on('leave-full-screen', () =>
      window.webContents.send(WINDOW_FULLSCREEN_CHANNELS.changed, false),
    )
  }
  restoreWindowState(window, loaded.document.mainWindow)
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null
  })

  window.once('ready-to-show', () => {
    window.show()
    log.info('app', `window shown ${Math.round(process.uptime() * 1000)} ms after launch`)
    paneWindowManager().restoreAll(loaded.document.poppedOut)
  })
  window.on('resize', () => scheduleBoundsSave(window))
  window.on('move', () => scheduleBoundsSave(window))
  window.on('close', () => {
    if (boundsTimer) {
      clearTimeout(boundsTimer)
      boundsTimer = null
    }
    captureMainWindowBounds(window)
    paneWindowManager().closeAll()
  })

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isExternalWebUrl(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.webContents.on('console-message', (details) => logRendererConsole(log, details))
  const devServerUrl = process.env['ELECTRON_RENDERER_URL']
  if (!app.isPackaged && devServerUrl) {
    void window.loadURL(devServerUrl)
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'))
  }

  const workspaces = openWorkspaces()
  const runs = registerRuns(window, {
    settings: workspaces,
    log,
  })
  runsController = runs
  const cleanupSettings = createCleanupSettingsStore(join(userData, 'cleanup-settings.json'))
  const disposeCleanup = registerCleanupIpc({
    window,
    deps: {
      ipcMain,
      cleanupSettings,
      workspaces,
      userData,
    },
  })
  const setupPrefs = createSetupPrefsStore(join(userData, 'setup-check.json'))
  const disposeSetup = registerSetupIpc({
    window,
    deps: {
      ipcMain,
      clipboard,
      workspaces,
      prefs: setupPrefs,
      userData,
      installScript: installScriptPath(app.isPackaged, process.resourcesPath, app.getAppPath()),
      deviceName: DEVICE_NAME,
      pairedServer: () => {
        const reach = classifyServerService?.paired()?.reach
        return reach ? classifyServerReachLabel(reach) : null
      },
      pair: async (input) =>
        classifyServerService
          ? classifyServerService.pair(input)
          : { ok: false, error: 'The Classify Server connection is not ready yet.' },
      pairAt: async (reach, code) =>
        classifyServerService
          ? classifyServerService.pairAt(reach, code)
          : { ok: false, error: 'The Classify Server connection is not ready yet.' },
    },
  })
  const stopCleanupScheduler = startCleanupScheduler({
    cleanupSettings,
    workspaces,
    onRan: (plan, result) => {
      if (result?.ok) {
        log.info(
          'cleanup',
          `auto-clean removed ${result.removed.length} item(s), ${result.bytes} bytes (scanned ${plan.items.length})`,
        )
      }
    },
  })
  window.on('closed', () => {
    if (runsController === runs) runsController = null
    runs.dispose()
    disposeCleanup()
    disposeSetup()
  })
  app.once('before-quit', () => {
    if (runsController === runs) runsController = null
    runs.dispose()
    disposeCleanup()
    disposeSetup()
    stopCleanupScheduler()
  })
}

async function loadIdentity(): Promise<Identity> {
  migrateSettingsFileNames(userData)
  const secrets = boundedSecrets(safeStorage)
  const devices = await loadDeviceRegistry({
    file: settingsFile(join(userData, DEVICE_FILE)),
    secrets,
    log: (message) => log.warn('device', message),
  })
  const access = await loadCloudflareAccess({
    file: settingsFile(join(userData, CONNECTION_FILE)),
    secrets,
    env: process.env,
    log: (message) => log.warn('connection', message),
  })
  identity = { devices, access }
  log.info(
    'connection',
    `Cloudflare Access ${access ? 'set' : 'not set'}; device ${devices.deviceId.slice(0, 8)} ${devices.persistent ? 'saved' : `not saved (${devices.unsavedReason ?? 'unknown'})`}`,
  )
  return identity
}

function openClassifyServer(
  { devices, access }: Identity,
  rosterCache?: RosterCache,
): ClassifyServerService {
  const terminalNew = createTerminalNewHandler({
    openTerminal: (input, command) =>
      runsController === null
        ? Promise.resolve({ ok: false, reason: 'The Classify window is not open on this device.' })
        : runsController.openTerminal(input, command),
    window: () => mainWindow,
  })
  return createClassifyServerService({
    file: settingsFile(join(userData, 'maru-server.json')),
    identity: devices,
    headers: (url) => cloudflareAccessHeaders(url, access),
    fetch: (url, init) => net.fetch(url, init),
    deviceName: DEVICE_NAME,
    appVersion: app.getVersion(),
    client: { sendLatency: sendLatencyFromEnv(process.env) },
    log: (message) => log.info('classify-server', message),
    logError: (message) => log.error('classify-server', message),
    ...(rosterCache ? { rosterCache } : {}),
    onAsk: async (name, params, signal) => {
      if (name === 'terminal.new') {
        return terminalNew(params as DeviceParams<'terminal.new'>, signal)
      }
      throw askError('unknown_method', `this app does not answer ${name}`)
    },
  })
}

function settled(server: ClassifyServerService): Promise<ClassifyServerView> {
  const done = (view: ClassifyServerView) =>
    view.status.kind !== 'connecting' && view.status.kind !== 'reconnecting'
  if (done(server.view())) return Promise.resolve(server.view())
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      off()
      resolve(server.view())
    }, DIAG_WAIT_MS)
    const off = server.onView((view) => {
      if (!done(view)) return
      clearTimeout(timer)
      off()
      resolve(view)
    })
  })
}

function report({ devices, access }: Identity, server: ClassifyServerView): string {
  return diagnosticsReport({
    app: {
      version: app.getVersion(),
      build: BUILD_COMMIT,
      platform: process.platform,
      arch: process.arch,
      electron: process.versions.electron,
    },
    userData,
    home: homedir(),
    migration,
    hasCfAccess: access !== undefined,
    device: {
      id: devices.deviceId,
      persistent: devices.persistent,
      unsavedReason: devices.unsavedReason,
    },
    server,
    logTail: log.tail(20),
    secrets: secretsInUse(),
  })
}

async function runMeasureMemory(): Promise<void> {
  const { runMeasureMemory: run } = await import('./measure-memory')
  await run({
    ipc: ipcMain,
    active: measureMemoryActive,
    panes: measureMemoryPanes,
    panesLean: measureMemoryPanesLean,
    userData,
    createMainWindow: async () => {
      await createMainWindow()
      mainReady.ready()
    },
    getMainWindow: () => mainWindow,
    layoutStore: workspaceLayoutStore,
    paneWindows: paneWindowManager,
  })
}

async function runDiag(): Promise<void> {
  app.dock?.hide()
  const loaded = await loadIdentity()
  const server = openClassifyServer(loaded)
  const view = await settled(server)
  server.stop()
  process.stdout.write(`${report(loaded, view)}\n`)
  app.exit(view.status.kind === 'connected' ? 0 : 1)
}

function openWorkspaces() {
  return createWorkspacesStore(
    {
      settings: join(userData, 'workspaces.json'),
      legacy: join(userData, 'runs-settings.json'),
      recent: join(userData, 'workspaces-recent.json'),
    },
    process.env,
  )
}

async function runApp(): Promise<void> {
  const rendererPage = {
    file: pathToFileURL(join(__dirname, '../renderer/index.html')).href,
    devServer: app.isPackaged ? null : (process.env['ELECTRON_RENDERER_URL'] ?? null),
  }
  session.defaultSession.setPermissionRequestHandler(
    (_webContents, permission, callback, details) =>
      callback(allowsMicrophone(permission, details, rendererPage)),
  )
  const stopBrowser = registerBrowser({
    userData,
    getWindow: () => mainWindow,
  })
  app.on('will-quit', stopBrowser)
  await createMainWindow()
  registerReturnScheme(app, process.env)
  ipcMain.handle(APP_MENU_CHANNELS.takeInvite, () => signInReturn.takeInvite())
  ipcMain.handle(APP_MENU_CHANNELS.takePairLink, () => signInReturn.takePairLink())
  const launchUrl = returnUrlInArgv(process.argv)
  if (launchUrl !== null) signInReturn.open(launchUrl)
  const loaded = await loadIdentity()
  const rosterCache = createRosterCache({
    io: fileRosterCache(
      rosterCacheDir({
        platform: process.platform,
        home: app.getPath('home'),
        env: process.env,
      }),
    ),
    log: (message) => log.warn('classify-server', message),
  })
  const classifyServer = openClassifyServer(loaded, rosterCache)
  classifyServerService = classifyServer
  powerMonitor.on('resume', () => classifyServer.wake())
  app.on('will-quit', () => classifyServer.stop())
  const serverAccounts = createServerAccountsService({
    sources: [classifyServerAccountSource(classifyServer)],
    platform: process.platform,
    log: (message) => log.warn('classify-server', message),
    chatgptSignIn: desktopChatGptSignIn({
      hostIdPath: join(userData, SIGN_IN_HOST_ID_FILE),
      open: async (url) => {
        await shell.openExternal(url)
        return true
      },
      returnUrl: SIGN_IN_RETURN_URLS.models,
      language: currentLanguage,
    }),
    openUrl: (url) => shell.openExternal(url),
    onSignInFinished: () => signInReturn.finished(),
  })
  const stopSubscriptionsIpc = registerSubscriptionsIpc({
    ipc: ipcMain,
    service: serverAccounts,
    getWindow: () => mainWindow,
  })
  app.on('will-quit', () => {
    stopSubscriptionsIpc()
    serverAccounts.stop()
  })
  const stopConnectionIpc = registerConnectionIpc({
    ipc: ipcMain,
    classifyServer,
    getWindow: () => mainWindow,
  })
  app.on('will-quit', stopConnectionIpc)
  const serverPrefs = createServerPrefsService({
    source: classifyServerPrefsSource(classifyServer),
    markers: settingsFile(join(userData, 'maru-server-prefs.json')),
    local: createBotAppearanceStore(
      join(userData, 'bot-appearance.json'),
      join(userData, 'agent-appearance.json'),
    ),
    cache: rosterCache,
    log: (message) => log.warn('classify-server', message),
  })
  const serverHandover = createServerHandover({
    source: classifyServerHandoverSource(classifyServer),
    records: settingsFile(join(userData, 'maru-server-handover.json')),
    appearance: () => serverPrefs.appearance.load(),
    log: (message) => log.warn('classify-server', message),
  })
  const stopClientPrefsIpc = registerClientPrefsIpc({
    ipc: ipcMain,
    service: serverPrefs,
    handover: serverHandover,
    getWindow: () => mainWindow,
  })
  const botAppearance = withServerBotAppearance({
    store: serverPrefs.appearance,
    roster: () => classifyServer.roster(),
    onRoster: (listener) => classifyServer.onRoster(listener),
    onAppearance: (listener) => serverPrefs.onAppearance(listener),
  })
  const stopAppearanceIpc = registerBotAppearanceIpc({
    ipc: ipcMain,
    store: botAppearance.store,
    changes: botAppearance.changes,
    getWindow: () => mainWindow,
  })
  const serverSettings = createServerSettingsService({
    source: classifyServerAccountSource(classifyServer),
    log: (message) => log.warn('classify-server', message),
  })
  const stopServerSettingsIpc = registerServerSettingsIpc({
    ipc: ipcMain,
    service: serverSettings,
    getWindow: () => mainWindow,
  })
  const taskModels = createTaskModelsService({
    source: classifyServerAccountSource(classifyServer),
    log: (message) => log.warn('classify-server', message),
    modelOnly: () => {
      const status = classifyServer.view().status
      return serverHasFeature(status, MODEL_ONLY_CHAIN_FEATURE)
    },
  })
  const stopTaskModelsIpc = registerTaskModelsIpc({
    ipc: ipcMain,
    service: taskModels,
    getWindow: () => mainWindow,
  })
  const stopVaultIpc = registerVaultIpc({
    ipc: ipcMain,
    service: createVaultService(classifyServerAccountSource(classifyServer)),
  })
  const stopSoulIpc = registerSoulIpc({
    ipc: ipcMain,
    service: createSoulService(classifyServerAccountSource(classifyServer)),
  })
  const stopTeamMemoryIpc = registerTeamMemoryIpc({
    ipc: ipcMain,
    service: createTeamMemoryService(classifyServerAccountSource(classifyServer)),
  })
  const stopMemoryRecordsIpc = registerMemoryRecordsIpc({
    ipc: ipcMain,
    service: createMemoryRecordsService(classifyServerAccountSource(classifyServer)),
  })
  const stopMemoryManagementIpc = registerMemoryManagementIpc({
    ipc: ipcMain,
    service: createMemoryManagementService(classifyServerAccountSource(classifyServer)),
    dialog: {
      showOpenDialog: (options) => {
        const open = {
          properties: options.properties as ('openFile' | 'openDirectory')[] | undefined,
          filters: options.filters,
        }
        const window = mainWindow
        return window && !window.isDestroyed()
          ? dialog.showOpenDialog(window, open)
          : dialog.showOpenDialog(open)
      },
    },
  })
  const stopTeamRoutingIpc = registerTeamRoutingIpc({
    ipc: ipcMain,
    service: createTeamRoutingService(classifyServerAccountSource(classifyServer)),
  })
  const stopCatchUpIpc = registerCatchUpIpc({
    ipc: ipcMain,
    service: createCatchUpService({
      ...classifyServerAccountSource(classifyServer),
      roster: () => classifyServer.roster(),
    }),
  })
  const stopReplySuggestIpc = registerReplySuggestIpc({
    ipc: ipcMain,
    service: createReplySuggestService({
      ...classifyServerAccountSource(classifyServer),
      roster: () => classifyServer.roster(),
    }),
  })
  const stopWebSearchIpc = registerWebSearchIpc({
    ipc: ipcMain,
    service: createWebSearchService(classifyServerAccountSource(classifyServer)),
  })
  const stopTypesafeIpc = registerTypesafeIpc({
    ipc: ipcMain,
    service: createTypesafeService(classifyServerAccountSource(classifyServer)),
  })
  const voiceLanguage = createVoiceLanguageService({
    file: join(userData, 'voice-language.json'),
  })
  ipcMain.handle(VOICE_LANGUAGE_CHANNEL, (_event, raw: unknown) => {
    const next = parseVoiceLanguagePreference(raw)
    if (next && next !== voiceLanguage.preference()) voiceLanguage.set(next)
  })
  const stopVoiceIpc = registerVoiceIpc({
    ipc: ipcMain,
    service: createVoiceService(
      classifyServerAccountSource(classifyServer),
      () => askMicrophone(process.platform, systemPreferences),
      () => voiceLanguageCode(resolveVoiceLocale(voiceLanguage.preference(), currentLanguage())),
    ),
    getWindow: () => mainWindow,
  })
  const voiceCalls = createVoiceCallService({
    call: (method, params) => classifyServer.call(method, params),
    hasFeature: (feature) => {
      const status = classifyServer.view().status
      return status.kind === 'connected' && status.features?.includes(feature) === true
    },
    isConnected: () => classifyServer.view().status.kind === 'connected',
    serverUrl: () => {
      const reach = classifyServer.view().reach
      return reach ? classifyServerReachUrl(reach) : null
    },
    headers: (url) => cloudflareAccessHeaders(url, loaded.access),
    conversationOf: (sessionKey) => {
      const conversation = classifyServer
        .roster()
        .conversations.find((candidate) => conversationSessionKey(candidate) === sessionKey)
      return conversation ? conversation.id : null
    },
    language: () =>
      voiceLanguageCode(resolveVoiceLocale(voiceLanguage.preference(), currentLanguage())),
    emit: (event) => {
      const window = mainWindow
      if (window && !window.isDestroyed()) window.webContents.send(VOICE_CALL_CHANNELS.event, event)
    },
    onConnectionChange: (listener) => classifyServer.onView(() => listener()),
    log: (message) => log.warn('voice-call', message),
  })
  const stopVoiceCallIpc = registerVoiceCallIpc({ ipc: ipcMain, service: voiceCalls })
  const speechAddon = loadNativeSpeech({
    platform: process.platform,
    load: () => {
      const require = createRequire(__filename)
      return require(join(__dirname, '..', 'macos-speech.node')) as unknown
    },
    log: (message) => log.warn('speech', message),
  })
  const stopSpeechIpc = registerSpeechIpc({
    ipc: ipcMain,
    device: createSpeechDevice({
      addon: speechAddon,
      locale: () => resolveVoiceLocale(voiceLanguage.preference(), currentLanguage()),
      log: (message) => log.warn('speech', message),
    }),
    getWindow: () => mainWindow,
  })
  const stopHandoffIpc = registerHandoffIpc({
    ipc: ipcMain,
    service: createHandoffService(classifyServerAccountSource(classifyServer)),
  })
  const quickService = createQuickService(classifyServerAccountSource(classifyServer))
  const stopQuickIpc = registerQuickIpc({
    ipc: ipcMain,
    service: quickService,
    getWindow: () => mainWindow,
  })
  const stopSecretsIpc = registerSecretsIpc({
    ipc: ipcMain,
    source: classifyServerAccountSource(classifyServer),
    getWindow: () => mainWindow,
  })
  app.on('will-quit', () => {
    stopSecretsIpc()
    stopQuickIpc()
    quickService.stopService()
    stopVaultIpc()
    stopSoulIpc()
    stopTeamMemoryIpc()
    stopMemoryRecordsIpc()
    stopMemoryManagementIpc()
    stopTeamRoutingIpc()
    stopCatchUpIpc()
    stopReplySuggestIpc()
    stopWebSearchIpc()
    stopTypesafeIpc()
    stopVoiceIpc()
    stopVoiceCallIpc()
    voiceCalls.stop()
    stopSpeechIpc()
    stopHandoffIpc()
    stopTaskModelsIpc()
    taskModels.stop()
    stopServerSettingsIpc()
    serverSettings.stop()
    stopAppearanceIpc()
    stopClientPrefsIpc()
    serverHandover.stop()
    serverPrefs.stop()
  })
  const serverDevices = createServerDevicesService({
    source: classifyServerAccountSource(classifyServer),
    server: classifyServer,
    exec: (way) =>
      way.kind === 'local'
        ? createLocalExec(process.env, OLD_MAIN_TIMEOUT_MS)
        : createSshExec(
            { socketDir: join(userData, 'ssh'), hostKeys: 'ssh-config', host: way.host },
            OLD_MAIN_TIMEOUT_MS,
          ),
    log: (message) => log.warn('classify-server', message),
  })
  const stopServerDevicesIpc = registerServerDevicesIpc({
    ipc: ipcMain,
    service: serverDevices,
    getWindow: () => mainWindow,
  })
  app.on('will-quit', () => {
    stopServerDevicesIpc()
    serverDevices.stop()
  })
  const home = homedir()
  const macHost = createMacServerHost({
    env: process.env,
    home,
    uid: process.getuid?.() ?? 0,
    resources: process.resourcesPath,
    fetch: (url, init) => net.fetch(url, init),
  })
  const macServer = startMacServer(process.env, () =>
    createMacServerManager({
      supported: macServerSupported(process.platform, app.isPackaged, process.resourcesPath),
      host: macHost,
      prefs: settingsFile(join(userData, 'mac-server.json')),
      link: macServerLink(classifyServer),
      cli: {
        link: join(classifyBinDir(process.env, home), 'classify'),
        launcher: join(macHost.dir, 'bin', 'maru'),
        home,
        shell: process.env['SHELL'] || '/bin/zsh',
        commandV: loginCommandV(process.env),
      },
      role: {
        port: serverPort(process.env, home),
        deviceName: DEVICE_NAME,
        exec: createLocalExec(
          { ...process.env, MARU_SERVER_DIR: macHost.dir },
          OLD_MAIN_TIMEOUT_MS,
        ),
        computerName: computerName(process.env, hostname()),
      },
      cloudflareAccess: async () => loaded.access,
      joinRecord: readJoinRecord(process.env, home),
      log: (message) => log.warn('mac-server', message),
    }),
  )
  const disabledMacServer: MacServerManager = {
    view: () => MAC_SERVER_UNSUPPORTED,
    run: async () => undefined,
    setRun: async () => ({ ok: false, error: 'Mac Server is off in bench mode.' }),
    linkCli: async () => ({ ok: false, error: 'Mac Server is off in bench mode.' }),
    addToPath: async () => ({ ok: false, error: 'Mac Server is off in bench mode.' }),
    ownsServer: () => false,
    ownDaemon: async () => null,
    update: async () => ({ ok: false, message: 'Mac Server is off in bench mode.' }),
    rejoin: async () => ({ ok: false, error: 'Mac Server is off in bench mode.' }),
    onChange: () => () => undefined,
    stop: () => undefined,
  }
  const stopMacServerIpc = registerMacServerIpc({
    ipc: ipcMain,
    manager: macServer ?? disabledMacServer,
    getWindow: () => mainWindow,
  })
  app.on('will-quit', () => {
    stopMacServerIpc()
    macServer?.stop()
  })
  const linuxDesktop = createLinuxDesktopService({
    source: classifyServerAccountSource(classifyServer),
  })
  const stopLinuxDesktopIpc = registerLinuxDesktopIpc({
    ipc: ipcMain,
    service: linuxDesktop,
  })
  app.on('will-quit', stopLinuxDesktopIpc)
  const macComputer = createMacComputerService({
    source: classifyServerAccountSource(classifyServer),
  })
  const stopMacComputerIpc = registerMacComputerIpc({
    ipc: ipcMain,
    service: macComputer,
  })
  app.on('will-quit', stopMacComputerIpc)
  const serverConnectors = createServerConnectorsService({
    source: classifyServerAccountSource(classifyServer),
    signIn: desktopConnectorSignIn({
      open: async (url) => {
        await shell.openExternal(url)
        return true
      },
      returnUrl: SIGN_IN_RETURN_URLS.connectors,
      language: currentLanguage,
    }),
    onSignInFinished: () => signInReturn.finished(),
    log: (message) => log.warn('classify-server', message),
    thisMac: {
      platform: process.platform,
      reach: () => classifyServer.stored()?.reach ?? null,
      joinedDevice: joinRecordDevice(process.env),
    },
  })
  const stopServerConnectorsIpc = registerServerConnectorsIpc({
    ipc: ipcMain,
    service: serverConnectors,
    getWindow: () => mainWindow,
  })
  app.on('will-quit', () => {
    stopServerConnectorsIpc()
    serverConnectors.stop()
  })
  const stopLayoutIpc = registerWorkspaceLayoutIpc({
    ipc: ipcMain,
    store: workspaceLayoutStore(),
    getWindow: () => mainWindow,
  })
  app.on('will-quit', stopLayoutIpc)
  const stopPaneWindowsIpc = registerPaneWindowsIpc({
    ipc: ipcMain,
    manager: paneWindowManager(),
    getMainWindow: () => mainWindow,
  })
  app.on('will-quit', () => {
    stopPaneWindowsIpc()
    paneWindowManager().closeAll()
  })
  const mediaDir = mediaCacheDir({
    platform: process.platform,
    home: app.getPath('home'),
    env: process.env,
  })
  void removeLegacyMediaCache(userData).catch(() => undefined)
  const serverMedia = createServerMedia({
    cacheDir: mediaDir,
    target: () => classifyServer.target(),
    sign: (text) => loaded.devices.sign(text),
    headers: (url) => cloudflareAccessHeaders(url, loaded.access),
    fetch: (url, init) => fetch(url, init),
  })
  const stopMediaUploadIpc = registerMediaUploadIpc({ ipc: ipcMain, media: serverMedia })
  app.on('will-quit', stopMediaUploadIpc)
  const stopFirstRunIpc = registerFirstRunIpc({
    ipc: ipcMain,
    getWindow: () => mainWindow,
    detect: () =>
      detectFirstRun({
        fetch,
        env: process.env,
        home: app.getPath('home'),
        platform: process.platform,
        serverIsLocal: () => {
          const reach = classifyServer.stored()?.reach
          return reach?.kind === 'address' && isLoopbackUrl(reach.url)
        },
      }),
  })
  app.on('will-quit', stopFirstRunIpc)
  const stopImportIpc = registerImportIpc({
    ipc: ipcMain,
    service: createImportService({
      call: (method, params) => classifyServer.call(method, params),
      onEvent: (listener) => classifyServer.onEvent(listener),
      target: () => classifyServer.target(),
      sign: (text) => loaded.devices.sign(text),
      headers: (url) => cloudflareAccessHeaders(url, loaded.access),
    }),
    getWindow: () => mainWindow,
    dialog: {
      showSaveDialog: (options) => {
        const window = mainWindow
        return window && !window.isDestroyed()
          ? dialog.showSaveDialog(window, options)
          : dialog.showSaveDialog(options)
      },
      showOpenDialog: (options) => {
        const open = {
          properties: options.properties as ('openFile' | 'openDirectory')[] | undefined,
          filters: options.filters,
        }
        const window = mainWindow
        return window && !window.isDestroyed()
          ? dialog.showOpenDialog(window, open)
          : dialog.showOpenDialog(open)
      },
    },
  })
  app.on('will-quit', stopImportIpc)
  const documentsSync = attachDocuments({
    root: documentsCacheRoot(userData),
    server: classifyServer,
    upload: (source) => serverMedia.upload(source),
  })
  const stopDocumentsIpc = registerDocumentsIpc({
    ipc: ipcMain,
    documents: documentsSync,
    getWindow: () => mainWindow,
    pickSavePath: async (name) => {
      const window = mainWindow
      const options = { defaultPath: name }
      const picked =
        window && !window.isDestroyed()
          ? await dialog.showSaveDialog(window, options)
          : await dialog.showSaveDialog(options)
      if (picked.canceled || !picked.filePath) return null
      return picked.filePath
    },
  })
  app.on('will-quit', () => {
    stopDocumentsIpc()
    void documentsSync.stop()
  })
  const resolveArtifactMedia = async (
    mediaId: string,
  ): Promise<string | { error: string } | null> => {
    const result = await serverMedia.resolve(serverMediaRef(mediaId))
    return result.ok ? result.path : { error: result.error }
  }
  const artifacts = configureArtifacts({
    session,
    resolve: resolveArtifactMedia,
    sendToHost: (host, channel, payload) => {
      if (!host.isDestroyed()) host.send(channel, payload)
    },
  })
  app.on('web-contents-created', artifacts.onWebContentsCreated)
  app.on('will-quit', artifacts.dispose)
  const stopLocalFiles = registerLocalFiles({
    getWindow: () => mainWindow,
    serverMedia: (ref) => serverMedia.resolve(ref),
    cacheDir: mediaDir,
  })
  app.on('will-quit', stopLocalFiles)
  const stopArtifactIpc = registerArtifactIpc({
    ipc: ipcMain,
    getWindow: () => mainWindow,
    resolve: resolveArtifactMedia,
    chooseSavePath: async (name) => {
      const window = mainWindow
      const options = { defaultPath: name }
      const result =
        window && !window.isDestroyed()
          ? await dialog.showSaveDialog(window, options)
          : await dialog.showSaveDialog(options)
      return result.canceled ? null : (result.filePath ?? null)
    },
    writeFile: (path, bytes) => writeFile(path, bytes),
  })
  app.on('will-quit', stopArtifactIpc)
  const stopArtifactListIpc = registerArtifactListIpc({
    ipc: ipcMain,
    getWindow: () => mainWindow,
    call: (params) => classifyServer.call('artifact.list', params),
    roster: () => classifyServer.roster(),
  })
  app.on('will-quit', stopArtifactListIpc)
  const stopUsageIpc = registerUsageIpc({
    ipc: ipcMain,
    getWindow: () => mainWindow,
    call: (refresh) => classifyServer.call('usage.list', refresh ? { refresh: true } : {}),
    tokens: (since) => classifyServer.call('usage.tokens', { since }),
    onEvent: (listener) => classifyServer.onEvent(listener),
  })
  app.on('will-quit', stopUsageIpc)
  const stopTodosIpc = registerTodosIpc({
    ipc: ipcMain,
    getWindow: () => mainWindow,
    list: (date) => classifyServer.call('todo.list', date === undefined ? {} : { date }),
    add: (input) => classifyServer.call('todo.add', input),
    set: (input) => classifyServer.call('todo.set', input),
  })
  app.on('will-quit', stopTodosIpc)
  const stopMediaSizeIpc = registerMediaSizeIpc({
    ipc: ipcMain,
    getWindow: () => mainWindow,
    call: () => classifyServer.call('media.size', {}),
  })
  app.on('will-quit', stopMediaSizeIpc)
  const notificationSettings = createNotificationSettingsStore(
    join(userData, 'notifications.json'),
    (message) => log.warn('notifications', message),
  )
  await notificationSettings.load()
  const stopNotificationsIpc = registerNotificationsIpc({
    ipc: ipcMain,
    store: notificationSettings,
    getWindow: () => mainWindow,
  })
  app.on('will-quit', stopNotificationsIpc)
  const stopClipboardIpc = registerClipboardIpc({
    ipc: ipcMain,
    clipboard,
    getWindow: () => mainWindow,
    decodeImage: (bytes) => nativeImage.createFromBuffer(bytes),
    writePng: (png) =>
      clipboard.write([
        new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) }),
      ]),
    readImageFile: (raw) => readLocalImageBytes(raw, (ref) => serverMedia.resolve(ref)),
  })
  app.on('will-quit', stopClipboardIpc)
  const updaterSettings = createUpdaterSettingsStore(join(userData, 'updater-settings.json'))
  const updaterEligibility = bench ? null : readUpdateEligibility(app, process.platform)
  const updater =
    updaterEligibility === null
      ? createDisabledUpdaterService(app.getVersion())
      : createUpdaterService({
          eligibility: updaterEligibility,
          currentVersion: app.getVersion(),
          settings: updaterSettings,
          createAutoUpdater: loadElectronAutoUpdater,
          readManifest: readSupportManifest,
          peer: classifyServerPeer(classifyServer, app.getVersion()),
          ownServer: {
            owns: () => macServer?.ownsServer() ?? false,
            daemon: () => macServer?.ownDaemon() ?? Promise.resolve(null),
            update: () =>
              macServer?.update() ?? Promise.resolve({ ok: false, message: 'Mac Server is off.' }),
          },
          onResume: (listener) => {
            powerMonitor.on('resume', listener)
            return () => powerMonitor.off('resume', listener)
          },
          onDeviceChange: (listener) =>
            classifyServer.onEvent((frame) => {
              if (frame.event === 'device') listener()
            }),
          log: (message, error) => log.warn('updater', message, error),
          beforeRestart: async () => {
            session.defaultSession.flushStorageData()
          },
        })
  const stopServerVersion = classifyServer.onView((view) => {
    if (view.status.kind === 'connected') void updater.refreshServer()
  })
  const stopUpdaterIpc = registerUpdaterIpc({
    ipc: ipcMain,
    updater,
    getWindow: () => mainWindow,
  })
  const stopUpdater = updater.start()
  app.on('will-quit', () => {
    stopUpdater()
    stopUpdaterIpc()
    stopServerVersion()
  })
  const stopFeedbackIpc = registerFeedbackIpc({
    ipc: ipcMain,
    getWindow: () => mainWindow,
    collect: async () => ({
      versions: {
        app: app.getVersion(),
        build: BUILD_COMMIT,
        platform: `${process.platform}-${process.arch}`,
        server: updater.snapshot().server,
      },
      logs: await readFeedbackLogs({
        mainDir: log.dir,
        daemonFile: join(
          process.env['MARU_HOME']?.trim() || join(homedir(), '.maru'),
          'logs',
          'daemon.log',
        ),
        now: new Date(),
        redact: (text) =>
          redactFeedback(text, {
            secrets: secretsInUse(),
            literals: feedbackLiterals(hostname(), classifyServer.stored()?.reach ?? null),
            home: homedir(),
          }),
      }),
    }),
    destination: githubIssueDestination({
      downloads: app.getPath('downloads'),
      now: () => new Date(),
      showFolder: (folder) => void shell.openPath(folder),
      openExternal: (url) => shell.openExternal(url),
    }),
  })
  app.on('will-quit', stopFeedbackIpc)
  if (updaterEligibility !== null) {
    void updaterEligibility.then(() => {
      const snap = updater.snapshot()
      const detail =
        snap.status.kind === 'disabled'
          ? `disabled (${snap.status.reason})`
          : snap.allowed
            ? 'enabled'
            : 'disabled'
      log.info('updater', detail)
    })
  }
  const installMenu = () =>
    installAppMenu({
      platform: process.platform,
      getMainWindow: () => mainWindow,
    })
  const language = createLanguageService({
    file: join(userData, 'language.json'),
    systemLanguages: () => app.getPreferredSystemLanguages(),
    onChange: installMenu,
  })
  installMenu()
  ipcMain.handle(LANGUAGE_CHANNEL, (_event, preference: unknown) => {
    const next = parseLanguagePreference(preference)
    if (next && next !== language.preference()) language.set(next)
  })
  ipcMain.handle(LOCAL_ACCOUNT_NAME_CHANNEL, ({ sender, senderFrame }) => {
    const window = mainWindow
    if (
      process.platform !== 'darwin' ||
      !window ||
      window.isDestroyed() ||
      sender !== window.webContents ||
      senderFrame !== sender.mainFrame
    ) {
      return null
    }
    return new Promise<string | null>((resolve) => {
      execFile('/usr/bin/id', ['-F'], { timeout: 1500, maxBuffer: 4096 }, (error, stdout) => {
        resolve(error ? null : stdout.trim() || null)
      })
    })
  })
  ipcMain.handle(WINDOW_FULLSCREEN_CHANNELS.get, ({ sender }) => {
    const window = mainWindow
    return (
      process.platform === 'darwin' &&
      window !== null &&
      !window.isDestroyed() &&
      sender === window.webContents &&
      window.isFullScreen()
    )
  })
  const stopWindowMaterialIpc = registerWindowMaterialIpc({
    ipcMain,
    platform: process.platform,
    store: windowLooks,
    mainWindow: () => (mainWindow ? { window: mainWindow, builtWith: mainWindowMaterial } : null),
    fromSender: (sender) => BrowserWindow.fromWebContents(sender),
    relaunch: () => {
      app.relaunch()
      app.quit()
    },
  })
  app.on('will-quit', stopWindowMaterialIpc)
  const appIconPaths: Record<AppIcon, string> = {
    color: colorIconPath,
    outline: outlineIconPath,
    'dark-outline': darkOutlineIconPath,
  }
  const fromMainFrame = (
    sender: Electron.WebContents,
    senderFrame: Electron.WebFrameMain | null,
  ) => {
    const window = mainWindow
    return (
      !!window &&
      !window.isDestroyed() &&
      sender === window.webContents &&
      senderFrame === sender.mainFrame
    )
  }
  const dockIcon = createDockIcon({
    apply: (icon) => {
      const image = nativeImage.createFromPath(appIconPaths[icon])
      if (!image.isEmpty()) app.dock?.setIcon(image)
    },
  })
  ipcMain.handle(APP_ICON_CHANNEL, ({ sender, senderFrame }, icon: unknown) => {
    if (!app.dock || !fromMainFrame(sender, senderFrame) || !isAppIcon(icon)) return
    dockIcon.choose(icon)
  })
  const dockBadge = createDockBadge((count) => app.setBadgeCount(count))
  const nativeNotifications = loadNativeNotifier({
    platform: process.platform,
    load: () => {
      const require = createRequire(__filename)
      return require(join(__dirname, '..', 'macos-communication-notifications.node')) as unknown
    },
    log: (message) => log.warn('notifications', message),
  })
  const avatarCache = createAvatarCache(join(userData, 'notification-avatars'))
  const createNotification = createDesktopNotificationFactory({
    native: nativeNotifications,
    avatarPath: (agentId) => avatarCache.get(agentId),
    fallback: (options) => new Notification(options),
  })
  const notificationSenderName = (agentId: string): string =>
    classifyServer.roster().bots.find((bot) => bot.id === agentId)?.name ?? agentId
  const discordPresence = await startDiscordPresence({
    userData,
    ipc: ipcMain,
    getWindow: () => mainWindow,
    log: (message) => log.info('discord', message),
  })
  app.on('will-quit', () => discordPresence.stop())
  startAssistant(() => mainWindow, {
    notificationSettings,
    dockBadge,
    server: classifyServer,
    prefs: serverPrefs,
    headers: (url) => cloudflareAccessHeaders(url, loaded.access),
    warn: (message) => log.warn('classify-server', message),
    onRun: (run) => discordPresence.noteRun(run),
    createNotification,
    avatarCache,
  })
  const stopApprovals = startApprovals(
    () => BrowserWindow.getAllWindows()[0] ?? null,
    dockBadge,
    classifyServerAccountSource(classifyServer),
    (conversationId) => {
      const conversation = classifyServer
        .roster()
        .conversations.find((candidate) => candidate.id === conversationId)
      return conversation ? conversationSessionKey(conversation) : null
    },
    { create: createNotification, senderName: notificationSenderName },
  )
  app.on('will-quit', stopApprovals)
  const stopElicitations = startElicitations(
    () => BrowserWindow.getAllWindows()[0] ?? null,
    classifyServerAccountSource(classifyServer),
    (conversationId) => {
      const conversation = classifyServer
        .roster()
        .conversations.find((candidate) => candidate.id === conversationId)
      return conversation ? conversationSessionKey(conversation) : null
    },
  )
  app.on('will-quit', stopElicitations)
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void createMainWindow()
  })
  mainReady.ready()
}

void app
  .whenReady()
  .then(diagMode ? runDiag : measureMemoryMode ? runMeasureMemory : runApp)
  .catch((error: unknown) => {
    log.error('app', 'startup failed', error)
    if (diagMode || measureMemoryMode) {
      process.stdout.write(
        `startup failed: ${error instanceof Error ? error.message : String(error)}\n`,
      )
      app.exit(2)
    }
  })

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
