import type { BotAppearanceApi } from './bot-appearance'
import type { AppMenuApi } from './app-menu'
import type { ArtifactListApi } from './artifactList'
import type { ArtifactApi } from './artifacts'
import type { BrowserApi } from './browser'
import type { CleanupApi } from './cleanup'
import type { ClientPrefsApi } from './client-prefs'
import type { ClipboardApi } from './clipboard'
import type { RunsApi } from './runs'
import type { AssistantApi } from './assistant'
import type { ApprovalsApi } from './approvals'
import type { ElicitationsApi } from './elicitations'
import type { SecretsApi } from './secrets'
import type { ConnectionApi } from './connection'
import type { LocalFilesApi } from './local-files'
import type { WorkersApi } from './jobs'
import type { MemoryApi } from './memory'
import type { MemoryRecordsApi } from './memoryRecords'
import type { MemoryManagementApi } from './memoryManagement'
import type { DocumentsApi } from './documents'
import type { DiscordPresenceApi } from './discord-presence'
import type { NotificationsApi } from './notifications'
import type { PaneWindowsApi } from './pane-windows'
import type { ServerSettingsApi } from './server-settings'
import type { TaskModelsApi } from './task-models'
import type { VaultApi } from './vault'
import type { SoulApi } from './soul'
import type { TeamMemoryApi } from './teamMemory'
import type { TeamRoutingApi } from './teamRoutingAdmin'
import type { CatchUpApi } from './catch-up'
import type { ReplySuggestApi } from './reply-suggest'
import type { WebSearchApi } from './websearch'
import type { TypesafeApi } from './typesafe'
import type { VoiceApi, VoiceCallApi, VoiceDeviceApi } from './voice'
import type { HandoffApi } from './handoff'
import type { QuickApi } from './quick'
import type { ImportApi } from './import'
import type { LinuxDesktopApi } from './linux-desktop'
import type { MacComputerApi } from './mac-computer'
import type { ServerDevicesApi } from './server-devices'
import type { MacServerApi } from './mac-server'
import type { ServerConnectorsApi } from './server-connectors'
import type { FirstRunApi } from './first-run'
import type { SetupApi } from './setup'
import type { SubscriptionsApi } from './subscriptions'
import type { UpdaterApi } from './updater'
import type { FeedbackApi } from './feedback'
import type { MediaApi } from './media-size'
import type { TodosApi } from './todos'
import type { UsageApi } from './usage'
import type { WorkspaceLayoutApi } from './workspace-layout'
import type { LanguageApi } from './i18n/ipc'
import type { VoiceLanguageApi } from './voice-language'
import type { WindowFullscreenApi } from './window-fullscreen'
import type { NoticeAvatarBridge } from './notice-avatar'
import type { AppIcon } from './app-icon'
import type { ResolvedTheme, WindowMaterial } from './window-material'

export const LOCAL_ACCOUNT_NAME_CHANNEL = 'local-account:name'

export interface ClassifyBridge {
  readonly platform: string
  readonly sendLatency: boolean
  readonly localAccountName?: () => Promise<string | null>
  readonly versions: {
    readonly electron: string
    readonly chrome: string
    readonly node: string
  }
  readonly runs: RunsApi
  readonly assistant: AssistantApi
  readonly approvals: ApprovalsApi
  readonly elicitations: ElicitationsApi
  readonly secrets: SecretsApi
  readonly connection: ConnectionApi
  readonly memory: MemoryApi
  readonly memoryRecords?: MemoryRecordsApi
  readonly memoryManagement?: MemoryManagementApi
  readonly workers: WorkersApi
  readonly subscriptions: SubscriptionsApi
  readonly botAppearance: BotAppearanceApi
  readonly clientPrefs: ClientPrefsApi
  readonly serverSettings: ServerSettingsApi
  readonly taskModels?: TaskModelsApi
  readonly vault?: VaultApi
  readonly soul?: SoulApi
  readonly teamMemory?: TeamMemoryApi
  readonly teamRouting?: TeamRoutingApi
  readonly catchUp?: CatchUpApi
  readonly replySuggest?: ReplySuggestApi
  readonly websearch?: WebSearchApi
  readonly typesafe?: TypesafeApi
  readonly voice?: VoiceApi
  readonly voiceCall?: VoiceCallApi
  readonly speech?: VoiceDeviceApi
  readonly handoff?: HandoffApi
  readonly quick?: QuickApi
  readonly serverDevices: ServerDevicesApi
  readonly macServer?: MacServerApi
  readonly linuxDesktop: LinuxDesktopApi
  readonly macComputer?: MacComputerApi
  readonly import: ImportApi
  readonly serverConnectors: ServerConnectorsApi
  readonly cleanup: CleanupApi
  readonly setup: SetupApi
  readonly firstRun?: FirstRunApi
  readonly workspaceLayout: WorkspaceLayoutApi
  readonly paneWindows: PaneWindowsApi
  readonly browser: BrowserApi
  readonly appMenu: AppMenuApi
  readonly zoom: { get(): number; set(factor: number): void }
  readonly localFiles: LocalFilesApi
  readonly artifacts: ArtifactApi
  readonly artifactList?: ArtifactListApi
  readonly usage?: UsageApi
  readonly todos?: TodosApi
  readonly media?: MediaApi
  readonly updater: UpdaterApi
  readonly feedback: FeedbackApi
  readonly notifications: NotificationsApi
  readonly discord?: DiscordPresenceApi
  readonly documents: DocumentsApi
  readonly clipboard: ClipboardApi
  readonly language?: LanguageApi
  readonly voiceLanguage?: VoiceLanguageApi
  readonly windowFullscreen?: WindowFullscreenApi
  setAppIcon(icon: AppIcon): Promise<void>
  readonly noticeAvatars?: NoticeAvatarBridge
  setWindowMaterial(material: WindowMaterial, theme: ResolvedTheme): Promise<WindowMaterial | null>
  relaunchApp(): Promise<void>
}
