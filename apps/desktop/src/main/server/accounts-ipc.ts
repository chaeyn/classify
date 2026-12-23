import { HTTP_PROVIDERS } from '@chaeyn/classify-protocol'
import type { BrowserWindow, IpcMain } from 'electron'
import {
  SIGN_IN_CODE_MAX,
  SUBSCRIPTIONS_CHANNELS,
  isSubscriptionEngine,
  type AddSubscriptionInput,
  type HttpProvider,
  type SubscriptionActionInput,
  type SubscriptionActionResult,
  type SubscriptionCodeInput,
  type SubscriptionKeyInput,
  type SubscriptionRenameInput,
  ACCOUNT_LABEL_MAX,
} from '../../shared/subscriptions'
import { broadcastToWindows } from '../broadcast'
import type { ServerAccountsService } from './accounts'

type IpcMainLike = Pick<IpcMain, 'handle' | 'removeHandler'>

type SubscriptionsIpcDeps = {
  ipc: IpcMainLike
  service: ServerAccountsService
  getWindow: () => BrowserWindow | null
}

function parseActionInput(raw: unknown): SubscriptionActionInput | null {
  if (typeof raw !== 'object' || raw === null) return null
  const value = raw as Record<string, unknown>
  if (typeof value.serverId !== 'string' || value.serverId === '') return null
  if (typeof value.accountId !== 'string' || value.accountId === '') return null
  if (value.engine !== undefined && !isSubscriptionEngine(value.engine)) {
    return null
  }
  return {
    serverId: value.serverId,
    accountId: value.accountId,
    ...(value.engine !== undefined ? { engine: value.engine } : {}),
    ...(value.intent === 'remove' || value.intent === 'install' ? { intent: value.intent } : {}),
  }
}

function parseCodeInput(raw: unknown): SubscriptionCodeInput | null {
  const input = parseActionInput(raw)
  if (!input) return null
  const code = (raw as Record<string, unknown>).code
  if (typeof code !== 'string' || code.length > SIGN_IN_CODE_MAX) return null
  return { ...input, code }
}

function parseKeyInput(raw: unknown): SubscriptionKeyInput | null {
  const input = parseActionInput(raw)
  if (!input) return null
  const apiKey = (raw as Record<string, unknown>).apiKey
  if (typeof apiKey !== 'string' || apiKey.length === 0 || apiKey.length > 4096) return null
  return { ...input, apiKey }
}

function parseRenameInput(raw: unknown): SubscriptionRenameInput | null {
  const input = parseActionInput(raw)
  if (!input) return null
  const label = (raw as Record<string, unknown>).label
  if (typeof label !== 'string') return null
  const trimmed = label.trim()
  if (trimmed.length === 0 || trimmed.length > ACCOUNT_LABEL_MAX) return null
  return { ...input, label: trimmed }
}

function isHttpProvider(value: unknown): value is HttpProvider {
  return typeof value === 'string' && HTTP_PROVIDERS.includes(value as HttpProvider)
}

function parseAddInput(raw: unknown): AddSubscriptionInput | null {
  if (typeof raw !== 'object' || raw === null) return null
  const value = raw as Record<string, unknown>
  if (typeof value.serverId !== 'string' || value.serverId === '') return null
  if (typeof value.id !== 'string' || value.id === '') return null
  if (typeof value.label !== 'string') return null
  if (value.kind === 'chatgpt') {
    return { serverId: value.serverId, kind: 'chatgpt', id: value.id, label: value.label }
  }
  if (value.kind === 'subscription') {
    if (!isSubscriptionEngine(value.engine)) return null
    return {
      serverId: value.serverId,
      kind: 'subscription',
      id: value.id,
      label: value.label,
      engine: value.engine,
    }
  }
  if (value.kind === 'api-key') {
    if (!isHttpProvider(value.provider) || typeof value.apiKey !== 'string') return null
    const baseUrl =
      value.baseUrl === undefined || value.baseUrl === null
        ? null
        : typeof value.baseUrl === 'string'
          ? value.baseUrl
          : undefined
    if (baseUrl === undefined) return null
    return {
      serverId: value.serverId,
      kind: 'api-key',
      id: value.id,
      label: value.label,
      provider: value.provider,
      apiKey: value.apiKey,
      baseUrl,
    }
  }
  return null
}

export function registerSubscriptionsIpc({
  ipc,
  service,
  getWindow,
}: SubscriptionsIpcDeps): () => void {
  const fromWindow = (sender: unknown) => {
    const window = getWindow()
    if (window !== null && !window.isDestroyed() && sender === window.webContents) return true
    const contents = sender as { getType?: () => string }
    try {
      return contents.getType?.() === 'window'
    } catch {
      return false
    }
  }

  const offChange = service.onChange((snapshot) => {
    const main = getWindow()
    broadcastToWindows(
      SUBSCRIPTIONS_CHANNELS.changed,
      [snapshot],
      main && !main.isDestroyed() ? main.webContents : null,
    )
  })

  ipc.handle(SUBSCRIPTIONS_CHANNELS.snapshot, () => service.snapshot())
  ipc.handle(
    SUBSCRIPTIONS_CHANNELS.signIn,
    async (event, raw: unknown): Promise<SubscriptionActionResult> => {
      if (!fromWindow(event.sender)) return { ok: false, error: 'Unknown sender.' }
      const input = parseActionInput(raw)
      return input ? service.signIn(input) : { ok: false, error: 'Invalid sign-in request.' }
    },
  )
  ipc.handle(
    SUBSCRIPTIONS_CHANNELS.signOut,
    async (event, raw: unknown): Promise<SubscriptionActionResult> => {
      if (!fromWindow(event.sender)) return { ok: false, error: 'Unknown sender.' }
      const input = parseActionInput(raw)
      return input ? service.signOut(input) : { ok: false, error: 'Invalid sign-out request.' }
    },
  )
  ipc.handle(
    SUBSCRIPTIONS_CHANNELS.test,
    async (event, raw: unknown): Promise<SubscriptionActionResult> => {
      if (!fromWindow(event.sender)) return { ok: false, error: 'Unknown sender.' }
      const input = parseActionInput(raw)
      return input ? service.test(input) : { ok: false, error: 'Invalid test request.' }
    },
  )
  ipc.handle(
    SUBSCRIPTIONS_CHANNELS.cancel,
    async (event, raw: unknown): Promise<SubscriptionActionResult> => {
      if (!fromWindow(event.sender)) return { ok: false, error: 'Unknown sender.' }
      const input = parseActionInput(raw)
      return input ? service.cancel(input) : { ok: false, error: 'Invalid cancel request.' }
    },
  )
  ipc.handle(
    SUBSCRIPTIONS_CHANNELS.submitCode,
    async (event, raw: unknown): Promise<SubscriptionActionResult> => {
      if (!fromWindow(event.sender)) return { ok: false, error: 'Unknown sender.' }
      const input = parseCodeInput(raw)
      return input ? service.submitCode(input) : { ok: false, error: 'Invalid code request.' }
    },
  )
  ipc.handle(
    SUBSCRIPTIONS_CHANNELS.submitKey,
    async (event, raw: unknown): Promise<SubscriptionActionResult> => {
      if (!fromWindow(event.sender)) return { ok: false, error: 'Unknown sender.' }
      const input = parseKeyInput(raw)
      return input ? service.submitKey(input) : { ok: false, error: 'Invalid API key request.' }
    },
  )
  ipc.handle(
    SUBSCRIPTIONS_CHANNELS.check,
    async (event, raw: unknown): Promise<SubscriptionActionResult> => {
      if (!fromWindow(event.sender)) return { ok: false, error: 'Unknown sender.' }
      const input = parseActionInput(raw)
      return input ? service.check(input) : { ok: false, error: 'Invalid check request.' }
    },
  )
  ipc.handle(
    SUBSCRIPTIONS_CHANNELS.rename,
    async (event, raw: unknown): Promise<SubscriptionActionResult> => {
      if (!fromWindow(event.sender)) return { ok: false, error: 'Unknown sender.' }
      const input = parseRenameInput(raw)
      return input ? service.rename(input) : { ok: false, error: 'Enter a name.' }
    },
  )
  ipc.handle(
    SUBSCRIPTIONS_CHANNELS.add,
    async (event, raw: unknown): Promise<SubscriptionActionResult> => {
      if (!fromWindow(event.sender)) return { ok: false, error: 'Unknown sender.' }
      const input = parseAddInput(raw)
      return input ? service.add(input) : { ok: false, error: 'Invalid subscription request.' }
    },
  )

  return () => {
    offChange()
    for (const channel of [
      SUBSCRIPTIONS_CHANNELS.snapshot,
      SUBSCRIPTIONS_CHANNELS.signIn,
      SUBSCRIPTIONS_CHANNELS.signOut,
      SUBSCRIPTIONS_CHANNELS.test,
      SUBSCRIPTIONS_CHANNELS.add,
      SUBSCRIPTIONS_CHANNELS.cancel,
      SUBSCRIPTIONS_CHANNELS.submitCode,
      SUBSCRIPTIONS_CHANNELS.submitKey,
      SUBSCRIPTIONS_CHANNELS.check,
      SUBSCRIPTIONS_CHANNELS.rename,
    ]) {
      ipc.removeHandler(channel)
    }
  }
}
