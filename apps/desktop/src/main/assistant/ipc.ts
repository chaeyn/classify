import { isModelRef, parseSaveModelChainInput } from '../../shared/model-chains'
import { parseModelApplyInput } from '../../shared/bot-models'
import { FeatureMissingError, MODEL_ONLY_CHAIN_FEATURE } from '@chaeyn/classify-protocol'
import { app, ipcMain, Notification, powerMonitor, type BrowserWindow } from 'electron'
import { serverHasFeature } from '../../shared/connection'
import { broadcastToWindows } from '../broadcast'
import type { DockBadge } from '../dock-badge'
import type { NotificationSettingsStore } from '../notifications/settings'
import {
  ASSISTANT_CHANNELS,
  type AssistantIndex,
  type AssistantPush,
  type DesignerApplyInput,
  type DesignerApplyResult,
  type DesignerDismissInput,
  type DesignerDismissResult,
  type DesignerRecommendInput,
  type DesignerRecommendResult,
  type DesignerSourcesResult,
  type DesignerWeeklyResult,
  type Run,
} from '../../shared/assistant'
import { parseSaveTeamInput } from '../../shared/teams'
import { createServerAssistant, toMessage } from '../server/assistant'
import { createServerControls, parseModelRef } from '../server/controls'
import { createServerMemory } from '../server/memory'
import { createServerRoutines } from '../server/routines'
import { currentLanguage, onLanguageChange } from '../../shared/i18n'
import { sendLatencyFromEnv } from '../../shared/send-latency'
import { createServerWorkers } from '../server/workers'
import { cachedServerIndex, serverIndex } from '../server/roster'
import type { CachedRosterView } from '../server/roster-cache'
import { createServerUnread } from '../server/unread'
import type { ClassifyServerService } from '../server/service'
import type { ServerPrefsService } from '../server/prefs'
import { parseBotModelPatch, parseControlsTarget, parseSettingsPatch } from './controls'
import {
  parseMessageSearchInput,
  parseQueueAction,
  parseReactInput,
  parseSendInput,
} from './inputs'
import { startDesktopActivity } from './activity'
import type { ShownNotice } from './notices'
import { createNoticeShower } from './osNotices'
import type { DesktopNotificationFactory } from '../notifications/communication'
import type { AvatarCache } from '../notifications/avatar-cache'
import { NOTICE_AVATAR_CHANNELS, NOTICE_AVATAR_PNG_MAX } from '../../shared/notice-avatar'
import { registerMemoryIpc } from './memoryIpc'
import { registerRoutinesIpc } from './routinesIpc'
import { registerWorkersIpc } from './workersIpc'

export function startAssistant(
  getWindow: () => BrowserWindow | null,
  {
    notificationSettings,
    dockBadge,
    server,
    prefs,
    headers,
    warn,
    onRun,
    createNotification,
    avatarCache,
  }: {
    notificationSettings: NotificationSettingsStore
    dockBadge: DockBadge
    server: Pick<
      ClassifyServerService,
      | 'roster'
      | 'onRoster'
      | 'onEvent'
      | 'call'
      | 'view'
      | 'onView'
      | 'target'
      | 'hello'
      | 'pstackMetadata'
    > & {
      cachedRoster?(): CachedRosterView | null
      onCachedRoster?(listener: () => void): () => void
    }
    prefs?: Pick<ServerPrefsService, 'snapshot' | 'onChange'>
    headers?: (url: string) => Record<string, string> | undefined
    warn: (message: string) => void
    onRun?: (run: Run) => void
    createNotification?: DesktopNotificationFactory
    avatarCache?: AvatarCache
  },
): void {
  const liveWindow = () => {
    const window = getWindow()
    return window && !window.isDestroyed() ? window : null
  }
  const broadcast = (message: AssistantPush) => {
    if (message.type === 'run') onRun?.(message.run)
    const main = liveWindow()
    broadcastToWindows(ASSISTANT_CHANNELS.push, [message], main ? main.webContents : null)
  }
  const routines = createServerRoutines({
    call: (method, params) => server.call(method, params),
    changed: () => rebroadcast(),
    log: warn,
  })
  const index = (): AssistantIndex => {
    const view = server.view()
    const hidden = new Set(prefs?.snapshot().hidden ?? [])
    const cached = server.cachedRoster?.() ?? null
    const built = cached
      ? cachedServerIndex(cached.roster, view.status, cached.dataId)
      : serverIndex(
          server.roster(),
          view.status,
          routines.routines(),
          server.hello()?.dataId,
          hidden,
          view.status.kind === 'reconnecting' && server.roster().bots.length > 0,
        )
    dockBadge.set('server-unread', built.unread)
    return built.index
  }
  const rebroadcast = () => broadcast({ type: 'index', index: index() })
  const hiddenKey = () => JSON.stringify(prefs?.snapshot().hidden ?? null)
  let currentHiddenKey = hiddenKey()
  const offPrefs = prefs?.onChange(() => {
    const next = hiddenKey()
    if (next === currentHiddenKey) return
    currentHiddenKey = next
    rebroadcast()
  })
  const showNotice = createNoticeShower({
    create: createNotification ?? ((options) => new Notification(options)),
    open: (sessionKey) => {
      const window = liveWindow()
      if (!window) return
      if (window.isMinimized()) window.restore()
      window.show()
      window.focus()
      broadcast({ type: 'open-session', sessionKey })
    },
  })
  const show = (notice: ShownNotice) => {
    if (Notification.isSupported()) showNotice(notice)
  }
  if (avatarCache) {
    ipcMain.handle(
      NOTICE_AVATAR_CHANNELS.drawn,
      (event, bot: unknown, key: unknown, png: unknown) => {
        const window = liveWindow()
        if (
          !window ||
          event.sender !== window.webContents ||
          event.senderFrame !== window.webContents.mainFrame
        )
          return
        if (typeof bot !== 'string' || bot === '' || typeof key !== 'string' || key === '') return
        if (
          typeof png !== 'string' ||
          !png.startsWith('data:image/png;base64,') ||
          png.length > NOTICE_AVATAR_PNG_MAX
        )
          return
        avatarCache.put(bot, key, Buffer.from(png.slice('data:image/png;base64,'.length), 'base64'))
      },
    )
  }
  const isBot = (agentId: string): boolean => server.roster().bots.some((bot) => bot.id === agentId)
  const unread = createServerUnread({
    call: (method, params) => server.call(method, params),
    roster: () => server.roster(),
    isFocused: () => liveWindow()?.isFocused() ?? false,
    settings: () => notificationSettings.current(),
    show,
    owns: isBot,
    log: warn,
  })
  let activityMissing = false
  const activity = startDesktopActivity({
    idleSeconds: () => powerMonitor.getSystemIdleTime(),
    timeoutMinutes: () => notificationSettings.current().phonePushIdleMinutes,
    connected: () => server.view().status.kind === 'connected',
    send: (active) => {
      if (activityMissing) return
      server.call('push.activity', { active }).catch((error: unknown) => {
        if (error instanceof FeatureMissingError) {
          activityMissing = true
          return
        }
        if (error instanceof Error && error.message === 'Classify Server is not connected') return
        warn(
          `desktop activity report failed: ${error instanceof Error ? error.message : String(error)}`,
        )
      })
    },
  })
  const onResume = () => activity.poke()
  powerMonitor.on('resume', onResume)
  app.once('before-quit', () => activity.stop())
  const offRoster = server.onRoster(() => {
    rebroadcast()
    unread.rosterChanged()
  })
  const offCachedRoster = server.onCachedRoster?.(() => rebroadcast()) ?? (() => undefined)
  const chat = createServerAssistant({
    call: (method, params, answered) => server.call(method, params, answered),
    roster: () => server.roster(),
    emit: broadcast,
    routineName: (id) => routines.name(id),
    hasFeature: (feature) => serverHasFeature(server.view().status, feature),
    sendLatency: sendLatencyFromEnv(process.env),
  })
  const controls = createServerControls({
    call: (method, params) => server.call(method, params),
    roster: () => server.roster(),
    modelOnly: () => {
      const status = server.view().status
      return serverHasFeature(status, MODEL_ONLY_CHAIN_FEATURE)
    },
  })
  const workers = createServerWorkers({
    call: (method, params) => server.call(method, params),
    connected: () => server.view().status.kind === 'connected',
    hasFeature: (method) => serverHasFeature(server.view().status, method),
    pstackMetadata: () => server.pstackMetadata(),
    roster: () => server.roster(),
    self: () => server.target()?.device ?? null,
    serverUrl: () => server.target()?.url ?? null,
    headers,
    log: warn,
  })
  const offEvents = server.onEvent((frame) => {
    routines.apply(frame)
    chat.apply(frame)
    workers.apply(frame)
    unread.apply(frame)
  })
  let status = server.view().status.kind
  if (status === 'connected') routines.resume()
  const offView = server.onView((view) => {
    const previous = status
    status = view.status.kind
    if (previous === status) return
    if (status === 'connected') {
      activityMissing = false
      activity.poke()
      routines.resume()
      chat.resume()
      workers.resume()
    }
    rebroadcast()
  })
  const offLanguage = onLanguageChange(() => rebroadcast())
  app.on('will-quit', () => {
    activity.stop()
    powerMonitor.off('resume', onResume)
    offPrefs?.()
    workers.dispose()
    offLanguage()
    offRoster()
    offCachedRoster()
    offEvents()
    offView()
  })
  const sessionKeyOf = (value: unknown): string | null =>
    typeof value === 'string' && value !== '' ? value : null

  ipcMain.handle(ASSISTANT_CHANNELS.snapshot, () => ({
    index: index(),
    runs: chat.runs(),
    routing: chat.routing(),
  }))
  ipcMain.handle(ASSISTANT_CHANNELS.openSession, (_event, raw: unknown) => {
    const sessionKey = sessionKeyOf(raw)
    unread.open(sessionKey)
    if (!sessionKey) return { messages: [], hasMore: false }
    return chat.openSession(sessionKey).then((history) => {
      unread.shown(sessionKey, history.messages)
      return history
    })
  })
  ipcMain.handle(ASSISTANT_CHANNELS.noteOpen, (_event, raw: unknown, rawSeq: unknown) => {
    const sessionKey = sessionKeyOf(raw)
    unread.open(sessionKey)
    const newestSeq = typeof rawSeq === 'number' && Number.isFinite(rawSeq) ? rawSeq : null
    if (sessionKey && newestSeq !== null) unread.shown(sessionKey, [{ seq: newestSeq }])
  })
  ipcMain.handle(ASSISTANT_CHANNELS.readSession, (_event, raw: unknown, rawOptions: unknown) => {
    const sessionKey = sessionKeyOf(raw)
    if (!sessionKey) return { messages: [], hasMore: false }
    const keepOlder =
      typeof rawOptions === 'object' &&
      rawOptions !== null &&
      (rawOptions as { keepOlder?: unknown }).keepOlder === true
    return chat.openSession(sessionKey, { keepOlder })
  })
  ipcMain.handle(ASSISTANT_CHANNELS.loadOlder, (_event, raw: unknown) => {
    const sessionKey = sessionKeyOf(raw)
    return sessionKey ? chat.loadOlder(sessionKey) : { messages: [], hasMore: false }
  })
  ipcMain.handle(ASSISTANT_CHANNELS.searchMessages, (_event, raw: unknown) => {
    const input = parseMessageSearchInput(raw)
    return input ? chat.searchMessages(input) : { ok: false, reason: 'unavailable' }
  })
  ipcMain.handle(ASSISTANT_CHANNELS.reading, (_event, raw: unknown, atBottom: unknown) => {
    const sessionKey = sessionKeyOf(raw)
    if (sessionKey && typeof atBottom === 'boolean') unread.reading(sessionKey, atBottom)
  })
  app.on('browser-window-focus', (_event, window) => {
    if (window === liveWindow()) unread.focused()
  })
  ipcMain.handle(ASSISTANT_CHANNELS.send, (_event, raw: unknown) => {
    const input = parseSendInput(raw)
    return input ? chat.send(input) : { ok: false, error: 'Invalid message' }
  })
  ipcMain.handle(ASSISTANT_CHANNELS.queue, (_event, raw: unknown, rawAction: unknown) => {
    const sessionKey = sessionKeyOf(raw)
    const action = parseQueueAction(rawAction)
    return sessionKey && action
      ? chat.queue(sessionKey, action)
      : { ok: false, error: 'Invalid queue change' }
  })
  ipcMain.handle(ASSISTANT_CHANNELS.retryTurn, (_event, raw: unknown, turnId: unknown) => {
    const sessionKey = sessionKeyOf(raw)
    return sessionKey && typeof turnId === 'string' && turnId !== ''
      ? chat.retry(sessionKey, turnId)
      : { ok: false, error: 'Invalid retry' }
  })
  ipcMain.handle(ASSISTANT_CHANNELS.abort, async (_event, raw: unknown) => {
    const sessionKey = sessionKeyOf(raw)
    if (sessionKey) await chat.abort(sessionKey)
  })
  registerWorkersIpc(ipcMain, workers)
  registerMemoryIpc(
    ipcMain,
    createServerMemory({ call: (method, params) => server.call(method, params) }),
  )
  registerRoutinesIpc(ipcMain, routines)
  ipcMain.handle(ASSISTANT_CHANNELS.createAgent, (_event, raw: unknown) => {
    if (typeof raw !== 'object' || raw === null) return { ok: false, error: 'Invalid bot request' }
    const value = raw as Record<string, unknown>
    if (typeof value.name !== 'string' || typeof value.id !== 'string' || value.id === '') {
      return { ok: false, error: 'Invalid bot request' }
    }
    return chat.createBot({
      id: value.id,
      name: value.name,
      title: typeof value.title === 'string' ? value.title : null,
      emoji: typeof value.emoji === 'string' ? value.emoji : null,
      chain: isModelRef(value.model) ? parseModelRef(value.model) : null,
      instructions:
        typeof value.instructions === 'string' && value.instructions.trim() !== ''
          ? value.instructions
          : null,
      greet: value.greet === true,
      ...(value.greet === true ? { greetingLanguage: currentLanguage() } : {}),
    })
  })
  ipcMain.handle(ASSISTANT_CHANNELS.designBots, async () => {
    try {
      const result = await server.call('designer.ensure', {})
      return { ok: true as const, agentId: result.bot.id }
    } catch (error) {
      return {
        ok: false as const,
        error: error instanceof Error ? error.message : 'Designer is unavailable',
      }
    }
  })
  ipcMain.handle(ASSISTANT_CHANNELS.designerSources, async (): Promise<DesignerSourcesResult> => {
    try {
      const result = await server.call('designer.sources', {})
      return { ok: true, packs: result.packs }
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Designer is unavailable',
      }
    }
  })
  ipcMain.handle(
    ASSISTANT_CHANNELS.designerRecommend,
    async (_event, input: DesignerRecommendInput): Promise<DesignerRecommendResult> => {
      try {
        const result = await server.call('designer.recommend', input)
        if (result.status === 'empty' || result.message === undefined) {
          return { ok: true, status: 'empty' }
        }
        const message = toMessage(result.message)
        if (message === null) return { ok: false, error: 'Designer card is unavailable' }
        return { ok: true, status: 'card', message }
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : 'Designer is unavailable',
        }
      }
    },
  )
  ipcMain.handle(
    ASSISTANT_CHANNELS.designerApply,
    async (_event, input: DesignerApplyInput): Promise<DesignerApplyResult> => {
      try {
        const result = await server.call('designer.apply', input)
        return { ok: true, design: result.design, errors: result.errors }
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : 'Designer is unavailable',
        }
      }
    },
  )
  ipcMain.handle(
    ASSISTANT_CHANNELS.designerDismiss,
    async (_event, input: DesignerDismissInput): Promise<DesignerDismissResult> => {
      try {
        const result = await server.call('designer.dismiss', input)
        return { ok: true, design: result.design }
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : 'Designer is unavailable',
        }
      }
    },
  )
  ipcMain.handle(ASSISTANT_CHANNELS.designerWeeklyGet, async (): Promise<DesignerWeeklyResult> => {
    try {
      const result = await server.call('designer.weekly.get', {})
      return { ok: true, state: result }
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Designer is unavailable',
      }
    }
  })
  ipcMain.handle(
    ASSISTANT_CHANNELS.designerWeeklySet,
    async (_event, enabled: boolean): Promise<DesignerWeeklyResult> => {
      try {
        const result = await server.call('designer.weekly.set', {
          enabled,
          key: crypto.randomUUID(),
        })
        return { ok: true, state: result }
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : 'Designer is unavailable',
        }
      }
    },
  )
  ipcMain.handle(ASSISTANT_CHANNELS.newBotModels, () => controls.newBotModels())
  ipcMain.handle(ASSISTANT_CHANNELS.deleteAgent, (_event, agentId: unknown) =>
    typeof agentId === 'string' && agentId !== ''
      ? chat.deleteBot(agentId)
      : { ok: false, error: 'Invalid agent id' },
  )
  ipcMain.handle(ASSISTANT_CHANNELS.createTeam, (_event, raw: unknown) => {
    const input = parseSaveTeamInput(raw)
    return input ? chat.createTeam(input) : { ok: false, error: 'Invalid team' }
  })
  ipcMain.handle(ASSISTANT_CHANNELS.updateTeam, (_event, raw: unknown) => {
    const input = parseSaveTeamInput(raw)
    return input ? chat.updateTeam(input) : { ok: false, error: 'Invalid team' }
  })
  ipcMain.handle(ASSISTANT_CHANNELS.deleteTeam, (_event, id: unknown) =>
    typeof id === 'string' && id !== ''
      ? chat.deleteTeam(id)
      : { ok: false, error: 'Invalid team' },
  )
  ipcMain.handle(ASSISTANT_CHANNELS.rerouteTeamPost, (_event, post: unknown, bot: unknown) =>
    typeof post === 'string' && post !== '' && typeof bot === 'string' && bot !== ''
      ? chat.rerouteTeamPost(post, bot)
      : { ok: false, error: 'Invalid team post' },
  )
  ipcMain.handle(ASSISTANT_CHANNELS.cancelTeamPlan, (_event, post: unknown) =>
    typeof post === 'string' && post !== ''
      ? chat.cancelTeamPlan(post)
      : { ok: false, error: 'Invalid team post' },
  )
  ipcMain.handle(ASSISTANT_CHANNELS.modelChains, () => ({
    ok: true,
    chains: controls.chains(),
    readOnlyReason: null,
  }))
  ipcMain.handle(ASSISTANT_CHANNELS.saveModelChain, (_event, raw: unknown) => {
    const parsed = parseSaveModelChainInput(raw)
    return parsed.ok ? controls.saveChain(parsed.input) : parsed
  })
  ipcMain.handle(
    ASSISTANT_CHANNELS.botModels,
    (_event, rawAgentId: unknown, rawOptions: unknown) => {
      if (typeof rawAgentId !== 'string' || rawAgentId.trim() === '') {
        throw new Error('Invalid bot id')
      }
      const refresh =
        typeof rawOptions === 'object' &&
        rawOptions !== null &&
        (rawOptions as Record<string, unknown>).refresh === true
      return controls.botModels(rawAgentId, { refresh })
    },
  )
  ipcMain.handle(ASSISTANT_CHANNELS.applyModel, (_event, raw: unknown) => {
    const parsed = parseModelApplyInput(raw)
    return parsed.ok ? controls.applyModel(parsed.input) : parsed
  })
  ipcMain.handle(ASSISTANT_CHANNELS.react, (_event, raw: unknown) => {
    const input = parseReactInput(raw)
    return input ? chat.react(input) : { ok: false, error: 'Invalid reaction' }
  })
  ipcMain.handle(ASSISTANT_CHANNELS.listReactions, (_event, raw: unknown) => {
    const sessionKey = sessionKeyOf(raw)
    return sessionKey ? chat.reactions(sessionKey) : {}
  })
  ipcMain.handle(ASSISTANT_CHANNELS.controls, (_event, raw: unknown) => {
    const target = parseControlsTarget(raw)
    if (!target) throw new Error('Invalid controls request')
    return controls.controls(target)
  })
  ipcMain.handle(ASSISTANT_CHANNELS.patchSession, (_event, raw: unknown, patchRaw: unknown) => {
    const sessionKey = sessionKeyOf(raw)
    const patch = parseSettingsPatch(patchRaw)
    return sessionKey && patch
      ? controls.patch(sessionKey, patch)
      : { ok: false, error: 'Invalid settings change' }
  })
  ipcMain.handle(ASSISTANT_CHANNELS.updateBotModel, (_event, raw: unknown, patchRaw: unknown) => {
    const target = parseControlsTarget(raw)
    const patch = parseBotModelPatch(patchRaw)
    return target && patch
      ? controls.updateBot(target, patch)
      : { ok: false, error: 'Invalid model change' }
  })
}
