import {
  contextBridge,
  ipcRenderer as electronIpc,
  webFrame,
  webUtils,
  type IpcRendererEvent,
} from 'electron'
import { gateIpcRenderer } from './mainReady'
import {
  BOT_APPEARANCE_CHANNELS,
  type BotAppearanceApi,
  type BotAppearanceMap,
} from '../shared/bot-appearance'
import { ASSISTANT_CHANNELS, type AssistantApi, type AssistantPush } from '../shared/assistant'
import {
  MEDIA_UPLOAD_CHANNELS,
  type ServerMediaUpload,
  type UploadProgress,
} from '../shared/media-upload'
import { APPROVALS_CHANNELS, type ApprovalsSnapshot } from '../shared/approvals'
import { ELICITATIONS_CHANNELS, type ElicitationsSnapshot } from '../shared/elicitations'
import { SECRETS_CHANNELS } from '../shared/secrets'
import { APP_MENU_CHANNELS, parseAppMenuAction, type AppMenuApi } from '../shared/app-menu'
import {
  BROWSER_CHANNELS,
  type BrowserApi,
  type BrowserAppShortcut,
  type BrowserDownloadEvent,
  type BrowserGuestCrashEvent,
  type BrowserHistoryEntry,
  type BrowserOpenUrlEvent,
} from '../shared/browser'
import { LOCAL_ACCOUNT_NAME_CHANNEL, type ClassifyBridge } from '../shared/bridge'
import { SEND_LATENCY_ENABLED_CHANNEL } from '../shared/send-latency'
import {
  ARTIFACT_LIST_CHANNELS,
  type ArtifactListApi,
  type ArtifactListQuery,
  type ArtifactListResult,
} from '../shared/artifactList'
import { MEDIA_SIZE_CHANNEL, type MediaApi, type MediaSizeResult } from '../shared/media-size'
import { TODOS_CHANNELS, type Todo, type TodoListResult, type TodosApi } from '../shared/todos'
import {
  USAGE_CHANNEL,
  USAGE_EVENT_CHANNEL,
  USAGE_TOKENS_CHANNEL,
  type TokenUsageResult,
  type UsageApi,
  type UsageListResult,
  type UsageListView,
} from '../shared/usage'
import {
  ARTIFACT_IPC_CHANNELS,
  type ArtifactApi,
  type ArtifactBytesResult,
  type ArtifactDocTextResult,
  type ArtifactSaveFolderResult,
  type ArtifactTextResult,
} from '../shared/artifacts'
import {
  CLIENT_PREFS_CHANNELS,
  type ClientPrefsApi,
  type ClientPrefsSnapshot,
} from '../shared/client-prefs'
import { LANGUAGE_CHANNEL } from '../shared/i18n/ipc'
import { VOICE_LANGUAGE_CHANNEL } from '../shared/voice-language'
import { WINDOW_FULLSCREEN_CHANNELS } from '../shared/window-fullscreen'
import { APP_ICON_CHANNEL } from '../shared/app-icon'
import { NOTICE_AVATAR_CHANNELS } from '../shared/notice-avatar'
import { APP_RELAUNCH_CHANNEL, WINDOW_MATERIAL_CHANNEL } from '../shared/window-material'
import {
  CLASSIFY_SERVER_CHANNELS,
  type ConnectionApi,
  type ClassifyServerView,
} from '../shared/connection'
import {
  LOCAL_FILE_CHANNELS,
  type LocalFileOpenResult,
  type LocalFileSaveResult,
  type LocalFilesApi,
  type LocalFileThumbnailResult,
} from '../shared/local-files'
import { createLinuxDesktopApi } from './linuxDesktopApi'
import { createMacComputerApi } from './macComputerApi'
import { createMemoryApi } from './memoryApi'
import { createMemoryRecordsApi } from './memoryRecordsApi'
import { createMemoryManagementApi } from './memoryManagementApi'
import { createWorkersApi } from './workersApi'
import { CLEANUP_CHANNEL, type CleanupApi } from '../shared/cleanup'
import { CLIPBOARD_CHANNELS, type ClipboardApi } from '../shared/clipboard'
import {
  DISCORD_PRESENCE_CHANNELS,
  type DiscordPresenceApi,
  type DiscordPresenceSnapshot,
} from '../shared/discord-presence'
import {
  NOTIFICATIONS_CHANNELS,
  type NotificationSettings,
  type NotificationsApi,
} from '../shared/notifications'
import {
  DOCUMENTS_CHANNELS,
  type DocumentSave,
  type DocumentsApi,
  type DocumentsSnapshot,
} from '../shared/documents'
import { parseSessionKey, RUNS_CHANNEL, type RunsApi, type SessionKey } from '../shared/runs'
import {
  SERVER_SETTINGS_CHANNELS,
  type ServerSettingsApi,
  type ServerSettingsSnapshot,
} from '../shared/server-settings'
import {
  TASK_MODEL_CHANNELS,
  type TaskModelsApi,
  type TaskModelsSnapshot,
} from '../shared/task-models'
import { VAULT_CHANNELS, type VaultApi } from '../shared/vault'
import { SOUL_CHANNELS, type SoulApi } from '../shared/soul'
import { CATCH_UP_CHANNELS, type CatchUpApi } from '../shared/catch-up'
import { REPLY_SUGGEST_CHANNELS, type ReplySuggestApi } from '../shared/reply-suggest'
import { WEBSEARCH_CHANNELS, type WebSearchApi } from '../shared/websearch'
import { TYPESAFE_CHANNELS, type TypesafeApi } from '../shared/typesafe'
import {
  SPEECH_CHANNELS,
  VOICE_CALL_CHANNELS,
  VOICE_CHANNELS,
  type VoiceApi,
  type VoiceCallApi,
  type VoiceCallEvent,
  type VoiceDeviceApi,
  type VoiceDevicePartial,
  type VoicePartial,
} from '../shared/voice'
import { HANDOFF_CHANNELS, type HandoffApi } from '../shared/handoff'
import { TEAM_MEMORY_CHANNELS, type TeamMemoryApi } from '../shared/teamMemory'
import { TEAM_ROUTING_CHANNELS, type TeamRoutingApi } from '../shared/teamRoutingAdmin'
import { QUICK_CHANNELS, type QuickApi, type QuickEvent } from '../shared/quick'
import {
  IMPORT_CHANNELS,
  type ImportApi,
  type ImportPickResult,
  type ImportRunResult,
} from '../shared/import'
import {
  SERVER_DEVICES_CHANNELS,
  type ServerDevicesApi,
  type ServerDevicesSnapshot,
} from '../shared/server-devices'
import { MAC_SERVER_CHANNELS, type MacServerApi, type MacServerView } from '../shared/mac-server'
import {
  SERVER_CONNECTORS_CHANNELS,
  type ServerConnectorsApi,
  type ServerConnectorsSnapshot,
} from '../shared/server-connectors'
import {
  SETUP_CHANNELS,
  type PlaceEvent,
  type SetupApi,
  type SetupInstallInput,
} from '../shared/setup'
import { FIRST_RUN_CHANNELS, type FirstRunApi } from '../shared/first-run'
import {
  SUBSCRIPTIONS_CHANNELS,
  type SubscriptionsApi,
  type SubscriptionsSnapshot,
} from '../shared/subscriptions'
import { UPDATER_CHANNELS, type UpdaterApi, type UpdaterSnapshot } from '../shared/updater'
import { FEEDBACK_CHANNELS, type FeedbackApi } from '../shared/feedback'
import {
  PANE_WINDOW_CHANNELS,
  parsePaneDockTarget,
  type PaneDockRequest,
  type PaneDockTarget,
  type PaneWindowOpenInput,
  type PaneWindowsApi,
} from '../shared/pane-windows'
import {
  WORKSPACE_LAYOUT_CHANNELS,
  type WorkspaceLayoutApi,
  type WorkspaceLayoutDocument,
  type WorkspaceLayoutGetResult,
  type WorkspaceLayoutPatch,
} from '../shared/workspace-layout'

const ipcRenderer = gateIpcRenderer(electronIpc)

let sendLatencyEnabled = false
try {
  sendLatencyEnabled = electronIpc.sendSync(SEND_LATENCY_ENABLED_CHANNEL) === true
} catch {} // oxlint-disable-line no-empty

function subscribe<T>(channel: string, key: SessionKey, callback: (value: T) => void): () => void {
  const listener = (_event: IpcRendererEvent, from: unknown, value: T) => {
    if (from === key) callback(value)
  }
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const runs: RunsApi = {
  list: () => ipcRenderer.invoke(RUNS_CHANNEL.list),
  attach: (key, cols, rows) => ipcRenderer.invoke(RUNS_CHANNEL.attach, key, cols, rows),
  detach: (key) => ipcRenderer.send(RUNS_CHANNEL.detach, key),
  input: (key, data) => ipcRenderer.send(RUNS_CHANNEL.input, key, data),
  resize: (key, cols, rows) => ipcRenderer.send(RUNS_CHANNEL.resize, key, cols, rows),
  scroll: (key, lines) => ipcRenderer.send(RUNS_CHANNEL.scroll, key, lines),
  stop: (key) => ipcRenderer.invoke(RUNS_CHANNEL.stop, key),
  setControl: (key, control) => ipcRenderer.invoke(RUNS_CHANNEL.control, key, control),
  settings: () => ipcRenderer.invoke(RUNS_CHANNEL.settings),
  saveSettings: (settings) => ipcRenderer.invoke(RUNS_CHANNEL.saveSettings, settings),
  capabilities: (location) => ipcRenderer.invoke(RUNS_CHANNEL.capabilities, location),
  openTerminal: (input) => ipcRenderer.invoke(RUNS_CHANNEL.openTerminal, input),
  closeTerminal: (key) => ipcRenderer.invoke(RUNS_CHANNEL.closeTerminal, key),
  testHost: (host) => ipcRenderer.invoke(RUNS_CHANNEL.testHost, host),
  copy: (text) => ipcRenderer.invoke(RUNS_CHANNEL.copy, text),
  readClipboard: () => ipcRenderer.invoke(RUNS_CHANNEL.readClipboard),
  placeFiles: (target, input) => ipcRenderer.invoke(RUNS_CHANNEL.placeFiles, target, input),
  onData: (key, callback) => subscribe(RUNS_CHANNEL.data, key, callback),
  onStatus: (key, callback) => subscribe(RUNS_CHANNEL.status, key, callback),
  onRemote: (key, callback) => subscribe(RUNS_CHANNEL.remote, key, callback),
  onChanged: (callback) => {
    const listener = () => callback()
    ipcRenderer.on(RUNS_CHANNEL.changed, listener)
    return () => ipcRenderer.removeListener(RUNS_CHANNEL.changed, listener)
  },
  onRequestedTerminal: (callback) => {
    const listener = (_event: IpcRendererEvent, key: unknown) => {
      if (typeof key === 'string' && parseSessionKey(key)) callback(key as SessionKey)
    }
    ipcRenderer.on(RUNS_CHANNEL.requestedTerminal, listener)
    return () => ipcRenderer.removeListener(RUNS_CHANNEL.requestedTerminal, listener)
  },
}

const uploadListeners = new Map<string, (progress: UploadProgress) => void>()
ipcRenderer.on(MEDIA_UPLOAD_CHANNELS.progress, (_event, progress: UploadProgress) => {
  uploadListeners.get(progress.upload)?.(progress)
})

const assistant: AssistantApi = {
  upload: async (request, onProgress) => {
    uploadListeners.set(request.upload, onProgress)
    try {
      return (await ipcRenderer.invoke(MEDIA_UPLOAD_CHANNELS.start, request)) as ServerMediaUpload
    } finally {
      uploadListeners.delete(request.upload)
    }
  },
  cancelUpload: (upload) => ipcRenderer.invoke(MEDIA_UPLOAD_CHANNELS.cancel, upload),
  snapshot: () => ipcRenderer.invoke(ASSISTANT_CHANNELS.snapshot),
  openSession: (sessionKey) => ipcRenderer.invoke(ASSISTANT_CHANNELS.openSession, sessionKey),
  noteOpen: (sessionKey, newestSeq) =>
    ipcRenderer.invoke(ASSISTANT_CHANNELS.noteOpen, sessionKey, newestSeq),
  readSession: (sessionKey, options) =>
    ipcRenderer.invoke(ASSISTANT_CHANNELS.readSession, sessionKey, options),
  loadOlder: (sessionKey) => ipcRenderer.invoke(ASSISTANT_CHANNELS.loadOlder, sessionKey),
  searchMessages: (input) => ipcRenderer.invoke(ASSISTANT_CHANNELS.searchMessages, input),
  reading: (sessionKey, atBottom) =>
    ipcRenderer.invoke(ASSISTANT_CHANNELS.reading, sessionKey, atBottom),
  send: (input) => ipcRenderer.invoke(ASSISTANT_CHANNELS.send, input),
  abort: (sessionKey) => ipcRenderer.invoke(ASSISTANT_CHANNELS.abort, sessionKey),
  queue: (sessionKey, action) => ipcRenderer.invoke(ASSISTANT_CHANNELS.queue, sessionKey, action),
  retryTurn: (sessionKey, turnId) =>
    ipcRenderer.invoke(ASSISTANT_CHANNELS.retryTurn, sessionKey, turnId),
  controls: (target) => ipcRenderer.invoke(ASSISTANT_CHANNELS.controls, target),
  patchSession: (sessionKey, patch) =>
    ipcRenderer.invoke(ASSISTANT_CHANNELS.patchSession, sessionKey, patch),
  updateBotModel: (target, patch) =>
    ipcRenderer.invoke(ASSISTANT_CHANNELS.updateBotModel, target, patch),
  react: (input) => ipcRenderer.invoke(ASSISTANT_CHANNELS.react, input),
  listReactions: (sessionKey) => ipcRenderer.invoke(ASSISTANT_CHANNELS.listReactions, sessionKey),
  setRoutineEnabled: (id, enabled) =>
    ipcRenderer.invoke(ASSISTANT_CHANNELS.setRoutineEnabled, id, enabled),
  updateRoutineSchedule: (id, schedule) =>
    ipcRenderer.invoke(ASSISTANT_CHANNELS.updateRoutineSchedule, id, schedule),
  runRoutine: (id) => ipcRenderer.invoke(ASSISTANT_CHANNELS.runRoutine, id),
  openRoutineSession: (id) => ipcRenderer.invoke(ASSISTANT_CHANNELS.openRoutineSession, id),
  createRoutine: (input) => ipcRenderer.invoke(ASSISTANT_CHANNELS.createRoutine, input),
  editRoutine: (input) => ipcRenderer.invoke(ASSISTANT_CHANNELS.editRoutine, input),
  deleteRoutine: (id) => ipcRenderer.invoke(ASSISTANT_CHANNELS.deleteRoutine, id),
  createAgent: (input) => ipcRenderer.invoke(ASSISTANT_CHANNELS.createAgent, input),
  designBots: () => ipcRenderer.invoke(ASSISTANT_CHANNELS.designBots),
  designerSources: () => ipcRenderer.invoke(ASSISTANT_CHANNELS.designerSources),
  designerRecommend: (input) => ipcRenderer.invoke(ASSISTANT_CHANNELS.designerRecommend, input),
  designerApply: (input) => ipcRenderer.invoke(ASSISTANT_CHANNELS.designerApply, input),
  designerDismiss: (input) => ipcRenderer.invoke(ASSISTANT_CHANNELS.designerDismiss, input),
  designerWeeklyGet: () => ipcRenderer.invoke(ASSISTANT_CHANNELS.designerWeeklyGet),
  designerWeeklySet: (enabled) => ipcRenderer.invoke(ASSISTANT_CHANNELS.designerWeeklySet, enabled),
  newBotModels: () => ipcRenderer.invoke(ASSISTANT_CHANNELS.newBotModels),
  deleteAgent: (agentId) => ipcRenderer.invoke(ASSISTANT_CHANNELS.deleteAgent, agentId),
  createTeam: (input) => ipcRenderer.invoke(ASSISTANT_CHANNELS.createTeam, input),
  updateTeam: (input) => ipcRenderer.invoke(ASSISTANT_CHANNELS.updateTeam, input),
  deleteTeam: (id) => ipcRenderer.invoke(ASSISTANT_CHANNELS.deleteTeam, id),
  rerouteTeamPost: (post, bot) => ipcRenderer.invoke(ASSISTANT_CHANNELS.rerouteTeamPost, post, bot),
  cancelTeamPlan: (post) => ipcRenderer.invoke(ASSISTANT_CHANNELS.cancelTeamPlan, post),
  modelChains: () => ipcRenderer.invoke(ASSISTANT_CHANNELS.modelChains),
  saveModelChain: (input) => ipcRenderer.invoke(ASSISTANT_CHANNELS.saveModelChain, input),
  botModels: (agentId, options) =>
    ipcRenderer.invoke(ASSISTANT_CHANNELS.botModels, agentId, options),
  applyModel: (input) => ipcRenderer.invoke(ASSISTANT_CHANNELS.applyModel, input),
  subscribe: (listener) => {
    const handler = (_event: IpcRendererEvent, push: AssistantPush) => listener(push)
    ipcRenderer.on(ASSISTANT_CHANNELS.push, handler)
    return () => {
      ipcRenderer.removeListener(ASSISTANT_CHANNELS.push, handler)
    }
  },
}

const connection: ConnectionApi = {
  classifyServer: {
    get: () => ipcRenderer.invoke(CLASSIFY_SERVER_CHANNELS.get),
    pair: (input) => ipcRenderer.invoke(CLASSIFY_SERVER_CHANNELS.pair, input),
    pairLink: (link) => ipcRenderer.invoke(CLASSIFY_SERVER_CHANNELS.pairLink, link),
    remove: () => ipcRenderer.invoke(CLASSIFY_SERVER_CHANNELS.remove),
    move: (reach) => ipcRenderer.invoke(CLASSIFY_SERVER_CHANNELS.move, reach),
    onChange: (listener) => {
      const forward = (_event: IpcRendererEvent, view: ClassifyServerView) => listener(view)
      ipcRenderer.on(CLASSIFY_SERVER_CHANNELS.changed, forward)
      return () => {
        ipcRenderer.removeListener(CLASSIFY_SERVER_CHANNELS.changed, forward)
      }
    },
    onRtt: (listener) => {
      const forward = (_event: IpcRendererEvent, rtt: number | null) => listener(rtt)
      ipcRenderer.on(CLASSIFY_SERVER_CHANNELS.rtt, forward)
      return () => {
        ipcRenderer.removeListener(CLASSIFY_SERVER_CHANNELS.rtt, forward)
      }
    },
  },
}

const memory = createMemoryApi(ipcRenderer)
const memoryRecords = createMemoryRecordsApi(ipcRenderer)
const memoryManagement = createMemoryManagementApi(ipcRenderer)
const linuxDesktop = createLinuxDesktopApi(ipcRenderer)
const macComputer = createMacComputerApi(ipcRenderer)

const workers = createWorkersApi(ipcRenderer)

const subscriptions: SubscriptionsApi = {
  snapshot: () => ipcRenderer.invoke(SUBSCRIPTIONS_CHANNELS.snapshot),
  onChange: (listener) => listen<SubscriptionsSnapshot>(SUBSCRIPTIONS_CHANNELS.changed, listener),
  signIn: (input) => ipcRenderer.invoke(SUBSCRIPTIONS_CHANNELS.signIn, input),
  signOut: (input) => ipcRenderer.invoke(SUBSCRIPTIONS_CHANNELS.signOut, input),
  test: (input) => ipcRenderer.invoke(SUBSCRIPTIONS_CHANNELS.test, input),
  add: (input) => ipcRenderer.invoke(SUBSCRIPTIONS_CHANNELS.add, input),
  cancel: (input) => ipcRenderer.invoke(SUBSCRIPTIONS_CHANNELS.cancel, input),
  submitCode: (input) => ipcRenderer.invoke(SUBSCRIPTIONS_CHANNELS.submitCode, input),
  submitKey: (input) => ipcRenderer.invoke(SUBSCRIPTIONS_CHANNELS.submitKey, input),
  check: (input) => ipcRenderer.invoke(SUBSCRIPTIONS_CHANNELS.check, input),
  rename: (input) => ipcRenderer.invoke(SUBSCRIPTIONS_CHANNELS.rename, input),
}

const botAppearance: BotAppearanceApi = {
  get: () => ipcRenderer.invoke(BOT_APPEARANCE_CHANNELS.get),
  set: (agentId, override) => ipcRenderer.invoke(BOT_APPEARANCE_CHANNELS.set, agentId, override),
  onChange: (listener) => {
    const forward = (_event: IpcRendererEvent, map: BotAppearanceMap) => listener(map)
    ipcRenderer.on(BOT_APPEARANCE_CHANNELS.changed, forward)
    return () => {
      ipcRenderer.removeListener(BOT_APPEARANCE_CHANNELS.changed, forward)
    }
  },
}

const clientPrefs: ClientPrefsApi = {
  start: (local) => ipcRenderer.invoke(CLIENT_PREFS_CHANNELS.start, local),
  setPins: (pins) => ipcRenderer.invoke(CLIENT_PREFS_CHANNELS.setPins, pins),
  setTeams: (teams) => ipcRenderer.invoke(CLIENT_PREFS_CHANNELS.setTeams, teams),
  setHidden: (hidden) => ipcRenderer.invoke(CLIENT_PREFS_CHANNELS.setHidden, hidden),
  onChange: (listener) => listen<ClientPrefsSnapshot>(CLIENT_PREFS_CHANNELS.changed, listener),
}

const serverSettings: ServerSettingsApi = {
  snapshot: () => ipcRenderer.invoke(SERVER_SETTINGS_CHANNELS.snapshot),
  update: (patch) => ipcRenderer.invoke(SERVER_SETTINGS_CHANNELS.update, patch),
  updateBot: (edit) => ipcRenderer.invoke(SERVER_SETTINGS_CHANNELS.updateBot, edit),
  readProfile: () => ipcRenderer.invoke(SERVER_SETTINGS_CHANNELS.readProfile),
  writeProfile: (input) => ipcRenderer.invoke(SERVER_SETTINGS_CHANNELS.writeProfile, input),
  resetReplyStyle: () => ipcRenderer.invoke(SERVER_SETTINGS_CHANNELS.resetReplyStyle),
  onChange: (listener) =>
    listen<ServerSettingsSnapshot>(SERVER_SETTINGS_CHANNELS.changed, listener),
}

const taskModels: TaskModelsApi = {
  snapshot: () => ipcRenderer.invoke(TASK_MODEL_CHANNELS.snapshot),
  update: (patch) => ipcRenderer.invoke(TASK_MODEL_CHANNELS.update, patch),
  updateImage: (image) => ipcRenderer.invoke(TASK_MODEL_CHANNELS.updateImage, image),
  onChange: (listener) => listen<TaskModelsSnapshot>(TASK_MODEL_CHANNELS.changed, listener),
}

const vault: VaultApi = {
  status: () => ipcRenderer.invoke(VAULT_CHANNELS.status),
  use: (input) => ipcRenderer.invoke(VAULT_CHANNELS.use, input),
  list: (folder) => ipcRenderer.invoke(VAULT_CHANNELS.list, folder),
  read: (path) => ipcRenderer.invoke(VAULT_CHANNELS.read, path),
  write: (input) => ipcRenderer.invoke(VAULT_CHANNELS.write, input),
  search: (query) => ipcRenderer.invoke(VAULT_CHANNELS.search, query),
}

const soul: SoulApi = {
  get: (bot) => ipcRenderer.invoke(SOUL_CHANNELS.get, bot),
  revert: (bot, change) => ipcRenderer.invoke(SOUL_CHANNELS.revert, bot, change),
  resolve: (bot, change, decision) =>
    ipcRenderer.invoke(SOUL_CHANNELS.resolve, bot, change, decision),
}

const teamMemory: TeamMemoryApi = {
  read: (team) => ipcRenderer.invoke(TEAM_MEMORY_CHANNELS.read, team),
  change: (team, change) => ipcRenderer.invoke(TEAM_MEMORY_CHANNELS.change, team, change),
}

const teamRouting: TeamRoutingApi = {
  read: (team) => ipcRenderer.invoke(TEAM_ROUTING_CHANNELS.read, team),
  change: (team, change) => ipcRenderer.invoke(TEAM_ROUTING_CHANNELS.change, team, change),
}

const catchUp: CatchUpApi = {
  get: (sessionKey, after, awayMinutes) =>
    ipcRenderer.invoke(CATCH_UP_CHANNELS.get, sessionKey, after, awayMinutes),
  dismiss: (sessionKey, after) => ipcRenderer.invoke(CATCH_UP_CHANNELS.dismiss, sessionKey, after),
}

const replySuggest: ReplySuggestApi = {
  get: (sessionKey, after) => ipcRenderer.invoke(REPLY_SUGGEST_CHANNELS.get, sessionKey, after),
  mark: (suggestion, event, key) =>
    ipcRenderer.invoke(REPLY_SUGGEST_CHANNELS.mark, suggestion, event, key),
}

const websearch: WebSearchApi = {
  get: () => ipcRenderer.invoke(WEBSEARCH_CHANNELS.get),
  googleAccounts: () => ipcRenderer.invoke(WEBSEARCH_CHANNELS.googleAccounts),
  set: (input) => ipcRenderer.invoke(WEBSEARCH_CHANNELS.set, input),
  remove: (provider) => ipcRenderer.invoke(WEBSEARCH_CHANNELS.remove, provider),
  order: (providers) => ipcRenderer.invoke(WEBSEARCH_CHANNELS.order, providers),
}

const typesafe: TypesafeApi = {
  get: () => ipcRenderer.invoke(TYPESAFE_CHANNELS.get),
  set: (apiKey) => ipcRenderer.invoke(TYPESAFE_CHANNELS.set, apiKey),
  test: () => ipcRenderer.invoke(TYPESAFE_CHANNELS.test),
  remove: () => ipcRenderer.invoke(TYPESAFE_CHANNELS.remove),
}

const voice: VoiceApi = {
  status: () => ipcRenderer.invoke(VOICE_CHANNELS.status),
  open: () => ipcRenderer.invoke(VOICE_CHANNELS.open),
  push: (session, audio) => ipcRenderer.invoke(VOICE_CHANNELS.push, session, audio),
  close: (session) => ipcRenderer.invoke(VOICE_CHANNELS.close, session),
  cancel: (session) => ipcRenderer.invoke(VOICE_CHANNELS.cancel, session),
  microphone: () => ipcRenderer.invoke(VOICE_CHANNELS.microphone),
  ttsOpen: (text) => ipcRenderer.invoke(VOICE_CHANNELS.ttsOpen, text),
  ttsRead: (session) => ipcRenderer.invoke(VOICE_CHANNELS.ttsRead, session),
  ttsCancel: (session) => ipcRenderer.invoke(VOICE_CHANNELS.ttsCancel, session),
  setExternal: (input) => ipcRenderer.invoke(VOICE_CHANNELS.setExternal, input),
  install: () => ipcRenderer.invoke(VOICE_CHANNELS.install),
  setVoice: (voice) => ipcRenderer.invoke(VOICE_CHANNELS.setVoice, voice),
  onPartial(listener) {
    const handle = (_event: Electron.IpcRendererEvent, partial: VoicePartial) => {
      listener(partial)
    }
    ipcRenderer.on(VOICE_CHANNELS.partial, handle)
    return () => {
      ipcRenderer.removeListener(VOICE_CHANNELS.partial, handle)
    }
  },
}

const voiceCall: VoiceCallApi = {
  open: (input) => ipcRenderer.invoke(VOICE_CALL_CHANNELS.open, input),
  close: (session) => ipcRenderer.invoke(VOICE_CALL_CHANNELS.close, session),
  interrupt: (session, turn) => ipcRenderer.invoke(VOICE_CALL_CHANNELS.interrupt, session, turn),
  startTurn: (session, turn) =>
    ipcRenderer.send(VOICE_CALL_CHANNELS.control, session, { type: 'turn.start', turn }),
  endTurn: (session, turn) =>
    ipcRenderer.send(VOICE_CALL_CHANNELS.control, session, { type: 'turn.end', turn }),
  cancelTurn: (session, turn) =>
    ipcRenderer.send(VOICE_CALL_CHANNELS.control, session, { type: 'turn.cancel', turn }),
  pushAudio: (session, turn, audio) =>
    ipcRenderer.send(VOICE_CALL_CHANNELS.audio, session, turn, audio),
  onEvent(listener) {
    const handle = (_event: Electron.IpcRendererEvent, event: VoiceCallEvent) => {
      listener(event)
    }
    ipcRenderer.on(VOICE_CALL_CHANNELS.event, handle)
    return () => {
      ipcRenderer.removeListener(VOICE_CALL_CHANNELS.event, handle)
    }
  },
}

const speech: VoiceDeviceApi = {
  available: () => ipcRenderer.invoke(SPEECH_CHANNELS.available),
  locales: () => ipcRenderer.invoke(SPEECH_CHANNELS.locales),
  open: () => ipcRenderer.invoke(SPEECH_CHANNELS.open),
  push: (session, audio) => ipcRenderer.invoke(SPEECH_CHANNELS.push, session, audio),
  close: (session) => ipcRenderer.invoke(SPEECH_CHANNELS.close, session),
  cancel: (session) => ipcRenderer.invoke(SPEECH_CHANNELS.cancel, session),
  onPartial(listener) {
    const handle = (_event: Electron.IpcRendererEvent, partial: VoiceDevicePartial) => {
      listener(partial)
    }
    ipcRenderer.on(SPEECH_CHANNELS.partial, handle)
    return () => {
      ipcRenderer.removeListener(SPEECH_CHANNELS.partial, handle)
    }
  },
}

const handoff: HandoffApi = {
  answer: (message, choice) => ipcRenderer.invoke(HANDOFF_CHANNELS.answer, message, choice),
  undo: (message, bot) => ipcRenderer.invoke(HANDOFF_CHANNELS.undo, message, bot),
  hold: (message, hold) => ipcRenderer.invoke(HANDOFF_CHANNELS.hold, message, hold),
  setCountdown: (bot, on) => ipcRenderer.invoke(HANDOFF_CHANNELS.setCountdown, bot, on),
  setMode: (bot, mode) => ipcRenderer.invoke(HANDOFF_CHANNELS.setMode, bot, mode),
}

const serverDevices: ServerDevicesApi = {
  snapshot: () => ipcRenderer.invoke(SERVER_DEVICES_CHANNELS.snapshot),
  add: (input) => ipcRenderer.invoke(SERVER_DEVICES_CHANNELS.add, input),
  rename: (input) => ipcRenderer.invoke(SERVER_DEVICES_CHANNELS.rename, input),
  createPairing: (input) => ipcRenderer.invoke(SERVER_DEVICES_CHANNELS.createPairing, input),
  revoke: (id) => ipcRenderer.invoke(SERVER_DEVICES_CHANNELS.revoke, id),
  revokeMachine: (id) => ipcRenderer.invoke(SERVER_DEVICES_CHANNELS.revokeMachine, id),
  stopDaemon: (id) => ipcRenderer.invoke(SERVER_DEVICES_CHANNELS.stopDaemon, id),
  refresh: () => ipcRenderer.invoke(SERVER_DEVICES_CHANNELS.refresh),
  check: (input) => ipcRenderer.invoke(SERVER_DEVICES_CHANNELS.check, input),
  move: (input) => ipcRenderer.invoke(SERVER_DEVICES_CHANNELS.move, input),
  reconnect: (input) => ipcRenderer.invoke(SERVER_DEVICES_CHANNELS.reconnect, input),
  tally: () => ipcRenderer.invoke(SERVER_DEVICES_CHANNELS.tally),
  test: (bot) => ipcRenderer.invoke(SERVER_DEVICES_CHANNELS.test, bot),
  oldMain: (action) => ipcRenderer.invoke(SERVER_DEVICES_CHANNELS.oldMain, action),
  computer: (device) => ipcRenderer.invoke(SERVER_DEVICES_CHANNELS.computer, device),
  grant: (device) => ipcRenderer.invoke(SERVER_DEVICES_CHANNELS.grant, device),
  onChange: (listener) => listen<ServerDevicesSnapshot>(SERVER_DEVICES_CHANNELS.changed, listener),
}

const serverConnectors: ServerConnectorsApi = {
  snapshot: () => ipcRenderer.invoke(SERVER_CONNECTORS_CHANNELS.snapshot),
  catalog: (query) => ipcRenderer.invoke(SERVER_CONNECTORS_CHANNELS.catalog, query),
  install: (plugin) => ipcRenderer.invoke(SERVER_CONNECTORS_CHANNELS.install, plugin),
  add: (input) => ipcRenderer.invoke(SERVER_CONNECTORS_CHANNELS.add, input),
  update: (input) => ipcRenderer.invoke(SERVER_CONNECTORS_CHANNELS.update, input),
  remove: (id) => ipcRenderer.invoke(SERVER_CONNECTORS_CHANNELS.remove, id),
  connect: (input) => ipcRenderer.invoke(SERVER_CONNECTORS_CHANNELS.connect, input),
  cancel: () => ipcRenderer.invoke(SERVER_CONNECTORS_CHANNELS.cancel),
  updateConnection: (input) =>
    ipcRenderer.invoke(SERVER_CONNECTORS_CHANNELS.updateConnection, input),
  signOut: (id) => ipcRenderer.invoke(SERVER_CONNECTORS_CHANNELS.signOut, id),
  test: (id) => ipcRenderer.invoke(SERVER_CONNECTORS_CHANNELS.test, id),
  thisMac: () => ipcRenderer.invoke(SERVER_CONNECTORS_CHANNELS.thisMac),
  onChange: (listener) =>
    listen<ServerConnectorsSnapshot>(SERVER_CONNECTORS_CHANNELS.changed, listener),
}

const cleanup: CleanupApi = {
  settings: () => ipcRenderer.invoke(CLEANUP_CHANNEL.settings),
  saveSettings: (settings) => ipcRenderer.invoke(CLEANUP_CHANNEL.saveSettings, settings),
  scan: () => ipcRenderer.invoke(CLEANUP_CHANNEL.scan),
  apply: (confirmToken, ids) => ipcRenderer.invoke(CLEANUP_CHANNEL.apply, confirmToken, ids),
}

const firstRun: FirstRunApi = {
  detect: () => ipcRenderer.invoke(FIRST_RUN_CHANNELS.detect),
}

const setup: SetupApi = {
  snapshot: () => ipcRenderer.invoke(SETUP_CHANNELS.snapshot),
  install: (input: SetupInstallInput) => ipcRenderer.invoke(SETUP_CHANNELS.install, input),
  dismiss: () => ipcRenderer.invoke(SETUP_CHANNELS.dismiss),
  copy: (text) => ipcRenderer.invoke(SETUP_CHANNELS.copy, text),
  getStarted: () => ipcRenderer.invoke(SETUP_CHANNELS.getStarted),
  closeGetStarted: (outcome) => ipcRenderer.invoke(SETUP_CHANNELS.closeGetStarted, outcome),
  reopenGetStarted: () => ipcRenderer.invoke(SETUP_CHANNELS.reopenGetStarted),
  placeHosts: () => ipcRenderer.invoke(SETUP_CHANNELS.placeHosts),
  placeServer: (place, from) => ipcRenderer.invoke(SETUP_CHANNELS.place, place, from),
  cancelPlace: () => ipcRenderer.invoke(SETUP_CHANNELS.placeCancel),
  onPlaceEvent: (listener) => {
    const forward = (_event: IpcRendererEvent, event: PlaceEvent) => listener(event)
    ipcRenderer.on(SETUP_CHANNELS.placeEvent, forward)
    return () => {
      ipcRenderer.removeListener(SETUP_CHANNELS.placeEvent, forward)
    }
  },
  installServer: (location) => ipcRenderer.invoke(SETUP_CHANNELS.serverInstall, location),
  cancelServerInstall: () => ipcRenderer.invoke(SETUP_CHANNELS.serverCancel),
  onServerInstallProgress: (listener) => {
    const forward = (_event: IpcRendererEvent, line: string) => listener(line)
    ipcRenderer.on(SETUP_CHANNELS.serverProgress, forward)
    return () => {
      ipcRenderer.removeListener(SETUP_CHANNELS.serverProgress, forward)
    }
  },
}

const workspaceLayout: WorkspaceLayoutApi = {
  get: (): Promise<WorkspaceLayoutGetResult> => ipcRenderer.invoke(WORKSPACE_LAYOUT_CHANNELS.get),
  set: (patch: WorkspaceLayoutPatch): Promise<WorkspaceLayoutDocument> =>
    ipcRenderer.invoke(WORKSPACE_LAYOUT_CHANNELS.set, patch),
}

const paneWindows: PaneWindowsApi = {
  open: (input: PaneWindowOpenInput) => ipcRenderer.invoke(PANE_WINDOW_CHANNELS.open, input),
  dock: (id: string, target?: PaneDockTarget) =>
    ipcRenderer.invoke(PANE_WINDOW_CHANNELS.dock, id, target ?? 'split'),
  closePane: (id: string) => ipcRenderer.invoke(PANE_WINDOW_CHANNELS.closePane, id),
  onDockRequest: (listener) => {
    const forward = (_event: IpcRendererEvent, request: PaneDockRequest) =>
      listener(request.pane, parsePaneDockTarget(request.target))
    ipcRenderer.on(PANE_WINDOW_CHANNELS.dockRequest, forward)
    return () => {
      ipcRenderer.removeListener(PANE_WINDOW_CHANNELS.dockRequest, forward)
    }
  },
  onClosedPane: (listener) => {
    const forward = (_event: IpcRendererEvent, paneId: string) => listener(paneId)
    ipcRenderer.on(PANE_WINDOW_CHANNELS.closedPane, forward)
    return () => {
      ipcRenderer.removeListener(PANE_WINDOW_CHANNELS.closedPane, forward)
    }
  },
}

function listen<T>(channel: string, listener: (value: T) => void): () => void {
  const forward = (_event: IpcRendererEvent, value: T) => listener(value)
  ipcRenderer.on(channel, forward)
  return () => {
    ipcRenderer.removeListener(channel, forward)
  }
}

const macServer: MacServerApi = {
  view: () => ipcRenderer.invoke(MAC_SERVER_CHANNELS.view),
  retry: () => ipcRenderer.invoke(MAC_SERVER_CHANNELS.retry),
  rejoin: () => ipcRenderer.invoke(MAC_SERVER_CHANNELS.rejoin),
  setRun: (run) => ipcRenderer.invoke(MAC_SERVER_CHANNELS.setRun, run),
  linkCli: () => ipcRenderer.invoke(MAC_SERVER_CHANNELS.linkCli),
  addToPath: () => ipcRenderer.invoke(MAC_SERVER_CHANNELS.addToPath),
  onChange: (listener) => listen<MacServerView>(MAC_SERVER_CHANNELS.changed, listener),
}

const browser: BrowserApi = {
  historyList: () => ipcRenderer.invoke(BROWSER_CHANNELS.historyList),
  historyRecord: (url, title) => ipcRenderer.invoke(BROWSER_CHANNELS.historyRecord, url, title),
  historyClear: () => ipcRenderer.invoke(BROWSER_CHANNELS.historyClear),
  onHistoryChange: (listener) =>
    listen<BrowserHistoryEntry[]>(BROWSER_CHANNELS.historyChanged, listener),
  openExternal: (url) => ipcRenderer.invoke(BROWSER_CHANNELS.openExternal, url),
  showInFolder: (path) => ipcRenderer.invoke(BROWSER_CHANNELS.showInFolder, path),
  defaultBrowserName: () => ipcRenderer.invoke(BROWSER_CHANNELS.defaultBrowserName),
  onDownload: (listener) => listen<BrowserDownloadEvent>(BROWSER_CHANNELS.download, listener),
  onOpenUrl: (listener) => listen<BrowserOpenUrlEvent>(BROWSER_CHANNELS.openUrl, listener),
  onGuestCrashed: (listener) =>
    listen<BrowserGuestCrashEvent>(BROWSER_CHANNELS.guestCrashed, listener),
  onAppShortcut: (listener) => listen<BrowserAppShortcut>(BROWSER_CHANNELS.appShortcut, listener),
}

const appMenu: AppMenuApi = {
  onAction: (listener) => {
    const forward = (_event: IpcRendererEvent, raw: unknown) => {
      const action = parseAppMenuAction(raw)
      if (action) listener(action)
    }
    ipcRenderer.on(APP_MENU_CHANNELS.action, forward)
    return () => {
      ipcRenderer.removeListener(APP_MENU_CHANNELS.action, forward)
    }
  },
  onInvite: (listener) => {
    const forward = () => listener()
    ipcRenderer.on(APP_MENU_CHANNELS.invite, forward)
    return () => {
      ipcRenderer.removeListener(APP_MENU_CHANNELS.invite, forward)
    }
  },
  takeInvite: () =>
    ipcRenderer
      .invoke(APP_MENU_CHANNELS.takeInvite)
      .then((value: unknown) => (typeof value === 'string' ? value : null)),
  onPairLink: (listener) => {
    const forward = () => listener()
    ipcRenderer.on(APP_MENU_CHANNELS.pairLink, forward)
    return () => {
      ipcRenderer.removeListener(APP_MENU_CHANNELS.pairLink, forward)
    }
  },
  takePairLink: () =>
    ipcRenderer
      .invoke(APP_MENU_CHANNELS.takePairLink)
      .then((value: unknown) => (typeof value === 'string' ? value : null)),
}

const localFiles: LocalFilesApi = {
  open: (path, name) =>
    ipcRenderer.invoke(LOCAL_FILE_CHANNELS.open, path, name) as Promise<LocalFileOpenResult>,
  openWith: (path, name) =>
    ipcRenderer.invoke(LOCAL_FILE_CHANNELS.openWith, path, name) as Promise<LocalFileSaveResult>,
  reveal: (path, name) =>
    ipcRenderer.invoke(LOCAL_FILE_CHANNELS.reveal, path, name) as Promise<boolean>,
  save: (path, name) =>
    ipcRenderer.invoke(LOCAL_FILE_CHANNELS.save, path, name) as Promise<LocalFileSaveResult>,
  saveToDownloads: (path, name) =>
    ipcRenderer.invoke(
      LOCAL_FILE_CHANNELS.saveToDownloads,
      path,
      name,
    ) as Promise<LocalFileSaveResult>,
  thumbnail: (path, maxEdge) =>
    ipcRenderer.invoke(
      LOCAL_FILE_CHANNELS.thumbnail,
      path,
      maxEdge,
    ) as Promise<LocalFileThumbnailResult>,
  pathForFile: (file) => {
    try {
      const path = webUtils.getPathForFile(file)
      return typeof path === 'string' && path.length > 0 ? path : null
    } catch {
      return null
    }
  },
}

const updater: UpdaterApi = {
  get: () => ipcRenderer.invoke(UPDATER_CHANNELS.get),
  settings: () => ipcRenderer.invoke(UPDATER_CHANNELS.settings),
  saveSettings: (settings) => ipcRenderer.invoke(UPDATER_CHANNELS.saveSettings, settings),
  check: () => ipcRenderer.invoke(UPDATER_CHANNELS.check),
  restartToUpdate: () => ipcRenderer.invoke(UPDATER_CHANNELS.restart),
  updateServer: () => ipcRenderer.invoke(UPDATER_CHANNELS.updateServer),
  updateDevices: () => ipcRenderer.invoke(UPDATER_CHANNELS.updateDevices),
  updateDevice: (id) => ipcRenderer.invoke(UPDATER_CHANNELS.updateDevice, id),
  onChange: (listener) => listen<UpdaterSnapshot>(UPDATER_CHANNELS.changed, listener),
}

const feedback: FeedbackApi = {
  prepare: () => ipcRenderer.invoke(FEEDBACK_CHANNELS.prepare),
  send: (choice) => ipcRenderer.invoke(FEEDBACK_CHANNELS.send, choice),
}

const notifications: NotificationsApi = {
  get: () => ipcRenderer.invoke(NOTIFICATIONS_CHANNELS.get),
  save: (settings) => ipcRenderer.invoke(NOTIFICATIONS_CHANNELS.save, settings),
  onChange: (listener) => listen<NotificationSettings>(NOTIFICATIONS_CHANNELS.changed, listener),
}

const discord: DiscordPresenceApi = {
  get: () => ipcRenderer.invoke(DISCORD_PRESENCE_CHANNELS.get),
  save: (settings) => ipcRenderer.invoke(DISCORD_PRESENCE_CHANNELS.save, settings),
  onChange: (listener) =>
    listen<DiscordPresenceSnapshot>(DISCORD_PRESENCE_CHANNELS.changed, listener),
}

const documents: DocumentsApi = {
  state: (id) => ipcRenderer.invoke(DOCUMENTS_CHANNELS.state, id),
  apply: (id, update) => ipcRenderer.invoke(DOCUMENTS_CHANNELS.apply, id, update),
  save: (id) => ipcRenderer.invoke(DOCUMENTS_CHANNELS.save, id),
  index: () => ipcRenderer.invoke(DOCUMENTS_CHANNELS.index),
  open: (id) => ipcRenderer.invoke(DOCUMENTS_CHANNELS.open, id),
  close: (id) => ipcRenderer.invoke(DOCUMENTS_CHANNELS.close, id),
  create: (input) => ipcRenderer.invoke(DOCUMENTS_CHANNELS.create, input),
  move: (input) => ipcRenderer.invoke(DOCUMENTS_CHANNELS.move, input),
  trash: (input) => ipcRenderer.invoke(DOCUMENTS_CHANNELS.trash, input),
  restore: (input) => ipcRenderer.invoke(DOCUMENTS_CHANNELS.restore, input),
  stageMedia: (name, type, bytes) =>
    ipcRenderer.invoke(DOCUMENTS_CHANNELS.stageMedia, name, type, bytes),
  search: (query) => ipcRenderer.invoke(DOCUMENTS_CHANNELS.search, query),
  backlinks: (id) => ipcRenderer.invoke(DOCUMENTS_CHANNELS.backlinks, id),
  readPendingMedia: (id) => ipcRenderer.invoke(DOCUMENTS_CHANNELS.readPendingMedia, id),
  quarantine: () => ipcRenderer.invoke(DOCUMENTS_CHANNELS.quarantine),
  quarantineState: (dataId, id) =>
    ipcRenderer.invoke(DOCUMENTS_CHANNELS.quarantineState, dataId, id),
  revisions: (id) => ipcRenderer.invoke(DOCUMENTS_CHANNELS.revisions, id),
  revert: (input) => ipcRenderer.invoke(DOCUMENTS_CHANNELS.revert, input),
  exportMarkdown: (name, markdown) =>
    ipcRenderer.invoke(DOCUMENTS_CHANNELS.exportMarkdown, name, markdown),
  onUpdate: (listener) => {
    const forward = (_event: IpcRendererEvent, id: string, update: Uint8Array) =>
      listener(id, update)
    ipcRenderer.on(DOCUMENTS_CHANNELS.update, forward)
    return () => ipcRenderer.removeListener(DOCUMENTS_CHANNELS.update, forward)
  },
  onSave: (listener) => listen<DocumentSave>(DOCUMENTS_CHANNELS.saveChanged, listener),
  onIndex: (listener) => listen<DocumentsSnapshot>(DOCUMENTS_CHANNELS.indexChanged, listener),
}

const clipboardApi: ClipboardApi = {
  writeText: (text) => ipcRenderer.invoke(CLIPBOARD_CHANNELS.writeText, text),
  readText: () => ipcRenderer.invoke(CLIPBOARD_CHANNELS.readText),
  writeImage: (source) => ipcRenderer.invoke(CLIPBOARD_CHANNELS.writeImage, source),
}

const artifacts: ArtifactApi = {
  readText: (mediaId) =>
    ipcRenderer.invoke(ARTIFACT_IPC_CHANNELS.readText, mediaId) as Promise<ArtifactTextResult>,
  readBytes: (mediaId, maxBytes) =>
    ipcRenderer.invoke(
      ARTIFACT_IPC_CHANNELS.readBytes,
      mediaId,
      maxBytes,
    ) as Promise<ArtifactBytesResult>,
  readDocText: (mediaId) =>
    ipcRenderer.invoke(
      ARTIFACT_IPC_CHANNELS.readDocText,
      mediaId,
    ) as Promise<ArtifactDocTextResult>,
  saveFolder: (mediaId, name) =>
    ipcRenderer.invoke(
      ARTIFACT_IPC_CHANNELS.saveFolder,
      mediaId,
      name,
    ) as Promise<ArtifactSaveFolderResult>,
}

const artifactList: ArtifactListApi = {
  support: () => ipcRenderer.invoke(ARTIFACT_LIST_CHANNELS.support),
  list: (query: ArtifactListQuery) =>
    ipcRenderer.invoke(ARTIFACT_LIST_CHANNELS.list, query) as Promise<ArtifactListResult>,
}

const importApi: ImportApi = {
  run: (request, onProgress) => {
    const id = crypto.randomUUID()
    const forward = (_event: IpcRendererEvent, payload: { id?: string; line?: string }) => {
      if (payload.id === id && typeof payload.line === 'string') onProgress(payload.line)
    }
    ipcRenderer.on(IMPORT_CHANNELS.progress, forward)
    return (
      ipcRenderer.invoke(IMPORT_CHANNELS.run, id, request) as Promise<ImportRunResult>
    ).finally(() => {
      ipcRenderer.removeListener(IMPORT_CHANNELS.progress, forward)
    })
  },
  saveSkill: () => ipcRenderer.invoke(IMPORT_CHANNELS.saveSkill) as Promise<ImportPickResult>,
  pickBundle: () => ipcRenderer.invoke(IMPORT_CHANNELS.pickBundle) as Promise<ImportPickResult>,
  pickFolder: () => ipcRenderer.invoke(IMPORT_CHANNELS.pickFolder) as Promise<ImportPickResult>,
}

const usage: UsageApi = {
  list: (refresh) => ipcRenderer.invoke(USAGE_CHANNEL, refresh) as Promise<UsageListResult>,
  tokens: (since) => ipcRenderer.invoke(USAGE_TOKENS_CHANNEL, since) as Promise<TokenUsageResult>,
  onList: (callback) => {
    const listener = (_event: IpcRendererEvent, list: UsageListView) => callback(list)
    ipcRenderer.on(USAGE_EVENT_CHANNEL, listener)
    return () => ipcRenderer.removeListener(USAGE_EVENT_CHANNEL, listener)
  },
}

const todos: TodosApi = {
  list: (date) => ipcRenderer.invoke(TODOS_CHANNELS.list, date) as Promise<TodoListResult>,
  add: (text, source) => ipcRenderer.invoke(TODOS_CHANNELS.add, text, source) as Promise<Todo>,
  set: (id, patch) => ipcRenderer.invoke(TODOS_CHANNELS.set, id, patch) as Promise<Todo>,
}

const media: MediaApi = {
  size: () => ipcRenderer.invoke(MEDIA_SIZE_CHANNEL) as Promise<MediaSizeResult>,
}

const quick: QuickApi = {
  open: (bot) => ipcRenderer.invoke(QUICK_CHANNELS.open, bot),
  send: (conversation, text) => ipcRenderer.invoke(QUICK_CHANNELS.send, conversation, text),
  stop: (conversation) => ipcRenderer.invoke(QUICK_CHANNELS.stop, conversation),
  retry: (conversation, turn) => ipcRenderer.invoke(QUICK_CHANNELS.retry, conversation, turn),
  clear: (bot) => ipcRenderer.invoke(QUICK_CHANNELS.clear, bot),
  continueInMain: (conversation, message, id) =>
    ipcRenderer.invoke(QUICK_CHANNELS.continueInMain, conversation, message, id),
  subscribe: (listener) => {
    const forward = (_event: IpcRendererEvent, payload: QuickEvent) => listener(payload)
    ipcRenderer.on(QUICK_CHANNELS.event, forward)
    return () => ipcRenderer.removeListener(QUICK_CHANNELS.event, forward)
  },
}

const bridge: ClassifyBridge = {
  platform: process.platform,
  sendLatency: sendLatencyEnabled,
  localAccountName:
    process.platform === 'darwin'
      ? () => ipcRenderer.invoke(LOCAL_ACCOUNT_NAME_CHANNEL) as Promise<string | null>
      : undefined,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  },
  runs,
  assistant,
  connection,
  memory,
  memoryRecords,
  memoryManagement,
  workers,
  subscriptions,
  botAppearance,
  clientPrefs,
  serverSettings,
  taskModels,
  vault,
  soul,
  teamMemory,
  teamRouting,
  catchUp,
  replySuggest,
  websearch,
  typesafe,
  voice,
  voiceCall,
  speech,
  handoff,
  quick,
  serverDevices,
  macServer,
  linuxDesktop,
  macComputer,
  import: importApi,
  serverConnectors,
  cleanup,
  setup,
  firstRun,
  workspaceLayout,
  paneWindows,
  browser,
  appMenu,
  zoom: {
    get: () => webFrame.getZoomFactor(),
    set: (factor) => webFrame.setZoomFactor(factor),
  },
  localFiles,
  artifacts,
  artifactList,
  usage,
  todos,
  media,
  updater,
  feedback,
  notifications,
  discord,
  documents,
  clipboard: clipboardApi,
  language: {
    set: (preference) => ipcRenderer.invoke(LANGUAGE_CHANNEL, preference),
  },
  voiceLanguage: {
    set: (preference) => ipcRenderer.invoke(VOICE_LANGUAGE_CHANNEL, preference),
  },
  windowFullscreen: {
    get: () => ipcRenderer.invoke(WINDOW_FULLSCREEN_CHANNELS.get),
    onChange: (listener) => listen(WINDOW_FULLSCREEN_CHANNELS.changed, listener),
  },
  setAppIcon: (icon) => ipcRenderer.invoke(APP_ICON_CHANNEL, icon),
  ...(process.platform === 'darwin'
    ? {
        noticeAvatars: {
          drawn: (botId: string, key: string, png: string) =>
            ipcRenderer.invoke(NOTICE_AVATAR_CHANNELS.drawn, botId, key, png),
        },
      }
    : {}),
  setWindowMaterial: (material, theme) =>
    ipcRenderer.invoke(WINDOW_MATERIAL_CHANNEL, material, theme),
  relaunchApp: () => ipcRenderer.invoke(APP_RELAUNCH_CHANNEL),
  approvals: {
    snapshot: () => ipcRenderer.invoke(APPROVALS_CHANNELS.snapshot),
    onChange: (listener) => {
      const forward = (_event: IpcRendererEvent, snapshot: ApprovalsSnapshot) => listener(snapshot)
      ipcRenderer.on(APPROVALS_CHANNELS.changed, forward)
      return () => {
        ipcRenderer.removeListener(APPROVALS_CHANNELS.changed, forward)
      }
    },
    resolve: (id, decision) => ipcRenderer.invoke(APPROVALS_CHANNELS.resolve, id, decision),
    edit: (id, arguments_) => ipcRenderer.invoke(APPROVALS_CHANNELS.edit, id, arguments_),
  },
  elicitations: {
    snapshot: () => ipcRenderer.invoke(ELICITATIONS_CHANNELS.snapshot),
    onChange: (listener) => {
      const forward = (_event: IpcRendererEvent, snapshot: ElicitationsSnapshot) =>
        listener(snapshot)
      ipcRenderer.on(ELICITATIONS_CHANNELS.changed, forward)
      return () => {
        ipcRenderer.removeListener(ELICITATIONS_CHANNELS.changed, forward)
      }
    },
    answer: (id, action, content) =>
      ipcRenderer.invoke(ELICITATIONS_CHANNELS.answer, id, action, content),
  },
  secrets: {
    answer: (answer) => ipcRenderer.invoke(SECRETS_CHANNELS.answer, answer),
  },
}

contextBridge.exposeInMainWorld('classify', bridge)
