import { randomUUID } from 'node:crypto'
import {
  ANTIGRAVITY_ACCOUNTS_FEATURE,
  engineName,
  HTTP_PROVIDERS,
  id as protocolId,
  parse,
  url as protocolUrl,
  type Account,
  FeatureMissingError,
  type Agent,
  type EventFrame,
  type MethodName,
  type Params,
  type Result,
} from '@chaeyn/classify-protocol'
import {
  describeChatGptSignInFailure,
  type CallbackResult,
  type ChatGptCredential,
} from '@chaeyn/classify-sign-in'
import { t } from '../../shared/i18n'
import { isLoopbackUrl, classifyServerReachUrl, serverHasFeature } from '../../shared/connection'
import { derivedAccountLabel } from '../../shared/provider-rows'
import { engineRowVisibility, engineSignOutParams } from './engine-sign-out'
import {
  AGENT_ENGINE_SPECS,
  buildSubscriptionsSnapshot,
  chatgptFailureText,
  engineCliState,
  isAgentStorageEngine,
  isSignInCodeFor,
  isSubscriptionEngine,
  signInJsonSecrets,
  ENGINE_CLI_INSTALL,
  subscriptionEngineSpec,
  type AddSubscriptionInput,
  type ChatGptFailureReason,
  type ConnectedServerSummary,
  type DeviceSignInEngine,
  type ServerAccountEntry,
  type SignInNotice,
  type SignInNoticeText,
  type SignInPhase,
  type SignInProgress,
  type SubscriptionActionInput,
  type SubscriptionActionResult,
  type SubscriptionCodeInput,
  type SubscriptionEngine,
  type SubscriptionEngineSpec,
  type SubscriptionKeyInput,
  type SubscriptionRenameInput,
  type SubscriptionsSnapshot,
} from '../../shared/subscriptions'
import type { ClassifyServerService } from './service'

export type ServerAccountSource = {
  readonly serverId: string
  readonly url: () => string | null
  readonly deviceName?: () => string | null
  readonly isConnected: () => boolean
  readonly supports?: (feature: string) => boolean
  readonly call: <M extends MethodName>(
    method: M,
    params: Params<M>,
    answered?: (result: Result<M>) => void,
  ) => Promise<Result<M>>
  readonly onEvent: (listener: (frame: EventFrame) => void) => () => void
  readonly onStatusChange: (listener: () => void) => () => void
}

export type ServerAccountsService = {
  snapshot(): SubscriptionsSnapshot
  onChange(listener: (snapshot: SubscriptionsSnapshot) => void): () => void
  signIn(input: SubscriptionActionInput): Promise<SubscriptionActionResult>
  signOut(input: SubscriptionActionInput): Promise<SubscriptionActionResult>
  test(input: SubscriptionActionInput): Promise<SubscriptionActionResult>
  add(input: AddSubscriptionInput): Promise<SubscriptionActionResult>
  cancel(input: SubscriptionActionInput): Promise<SubscriptionActionResult>
  submitCode(input: SubscriptionCodeInput): Promise<SubscriptionActionResult>
  submitKey(input: SubscriptionKeyInput): Promise<SubscriptionActionResult>
  check(input: SubscriptionActionInput): Promise<SubscriptionActionResult>
  rename(input: SubscriptionRenameInput): Promise<SubscriptionActionResult>
  stop(): void
}

export type ChatGptSignIn = (input: {
  clientId?: string
  signal: AbortSignal
  result?: Promise<CallbackResult>
}) => Promise<ChatGptCredential>

type ServerAccountsServiceDeps = {
  sources: readonly ServerAccountSource[]
  platform?: string
  newId?: () => string
  log?: (message: string) => void
  chatgptSignIn?: ChatGptSignIn
  openUrl?: (url: string) => Promise<void>
  onSignInFinished?: () => void
  claudeSignInMs?: number
  accountTestMs?: number
  codexWaitMs?: number
  codexKeyMs?: number
  now?: () => number
}

const CLAUDE_SIGN_IN_MS = 15 * 60 * 1000
const ACCOUNT_TEST_MS = 15 * 1000
const CODEX_WAIT_MS = 35 * 1000
const CODEX_KEY_MS = 35 * 1000

export function signInPhaseOf(result: Result<'account.signIn'>): SignInPhase {
  if (result.userCode !== undefined) {
    return { phase: 'waiting-for-browser', url: result.url, code: result.userCode }
  }
  return { phase: 'waiting-for-code', url: result.url }
}

function currentAgents(agents: readonly Agent[]): Agent[] {
  const current = agents.filter((agent) => engineName(agent.name) === agent.name)
  const seen = new Set(current.map((agent) => `${agent.device}\u0000${agent.name}`))
  return [
    ...current,
    ...agents
      .filter((agent) => engineName(agent.name) !== agent.name)
      .map((agent) => ({ ...agent, name: engineName(agent.name) }))
      .filter((agent) => !seen.has(`${agent.device}\u0000${agent.name}`)),
  ]
}

function deriveServerDeviceName(url: string | null, platform: string): string {
  if (!url) return platform === 'darwin' ? 'This Mac' : 'This computer'
  if (isLoopbackUrl(url)) return platform === 'darwin' ? 'This Mac' : 'This computer'
  try {
    const parsed = new URL(url)
    return parsed.hostname || url
  } catch {
    return url
  }
}

export function classifyServerAccountSource(
  service: Pick<ClassifyServerService, 'view' | 'call' | 'onEvent' | 'onView'>,
  serverId = 'primary',
): ServerAccountSource {
  return {
    serverId,
    url: () => {
      const reach = service.view().reach
      return reach ? classifyServerReachUrl(reach) : null
    },
    isConnected: () => service.view().status.kind === 'connected',
    supports: (feature) => serverHasFeature(service.view().status, feature),
    call: (method, params, answered) => service.call(method, params, answered),
    onEvent: (listener) => service.onEvent(listener),
    onStatusChange: (listener) => service.onView(() => listener()),
  }
}

type TrackedServer = {
  source: ServerAccountSource
  accounts: Map<string, Account>
  agents: Agent[]
  agentVersion: number
  addedEngines: Map<DeviceSignInEngine, string>
  primaryId: string | null
  primaryName: string | null
  connected: boolean
  syncSeq: number
  offEvent: () => void
  offStatus: () => void
}

type PendingSignIn = {
  readonly serverId: string
  readonly accountId: string
  readonly deviceId?: string
  readonly engine?: SubscriptionEngine
  readonly controller: AbortController
  readonly server?: ServerSignIn
}

type ServerSignIn = {
  phase: SignInPhase
  signInId?: string
  readonly startedAt: number
  readonly timer: ReturnType<typeof setTimeout>
}

const ON_DEVICE_ERROR =
  /has no sign-in that (?:Maru|Classify) Server can run|signs in through (?:Maru|Classify) Server on the (?:primary|main device) only/i

function isOnDeviceSignInError(error: unknown, spec: SubscriptionEngineSpec): boolean {
  if (codeOf(error) !== 'unavailable') return false
  return spec.signIn === 'on-device' || ON_DEVICE_ERROR.test(errorText(error))
}

const NOT_INSTALLED = /^.+ isn't installed on this device\.\n(Checked: .*)$/s

function notInstalledOf(error: unknown, engine: SubscriptionEngine): SignInPhase | null {
  if (codeOf(error) !== 'unavailable') return null
  const found = NOT_INSTALLED.exec(errorText(error))
  if (!found) return null
  return { phase: 'not-installed', details: found[1] ?? '', command: ENGINE_CLI_INSTALL[engine] }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function codeOf(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
}

const DETAIL_MAX = 240

type ChatGptFailure = { readonly reason: ChatGptFailureReason; readonly detail?: string }

function fieldOf(error: unknown, key: string): unknown {
  return typeof error === 'object' && error !== null && key in error
    ? (error as Record<string, unknown>)[key]
    : undefined
}

function textField(error: unknown, key: string): string | undefined {
  const value = fieldOf(error, key)
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function clipDetail(parts: readonly (string | undefined)[]): string | undefined {
  const text = parts
    .filter((part): part is string => part !== undefined && part !== '')
    .join(' · ')
    .replace(/\s+/g, ' ')
    .trim()
  if (text === '') return undefined
  return text.length > DETAIL_MAX ? `${text.slice(0, DETAIL_MAX)}…` : text
}

function signInFailure(error: unknown): ChatGptFailure {
  const name = error instanceof Error ? error.name : ''
  const code = codeOf(error)
  if (name === 'OAuthError' && code === 'timeout') return { reason: 'timeout' }
  if (name !== 'ChatGptSignInError') return withDetail('unknown', [errorText(error)])
  if (code === 'scope') return { reason: 'planNotShared' }
  if (code === 'plan') return withDetail('planNotEligible', [planDetail(error)])
  if (code === 'access_denied') return { reason: 'declined' }
  const step = fieldOf(error, 'step')
  const status = fieldOf(error, 'status')
  const oauth = [
    typeof status === 'number' ? `HTTP ${String(status)}` : undefined,
    textField(error, 'oauthError'),
    textField(error, 'oauthErrorDescription'),
  ]
  if (step === 'callback') return withDetail('callback', [...oauth.slice(1), errorText(error)])
  if (step === 'client') return withDetail('client', [errorText(error)])
  if (step === 'token_request') return withDetail('tokenRequest', [...oauth, errorText(error)])
  if (step === 'token_response') return withDetail('tokenResponse', [errorText(error)])
  if (step === 'id_token') return withDetail('idToken', [errorText(error)])
  if (step === 'discovery') return withDetail('issuer', [errorText(error)])
  return withDetail('unknown', [errorText(error)])
}

function planDetail(error: unknown): string | undefined {
  const status = fieldOf(error, 'status')
  const plan = textField(error, 'plan')
  return clipDetail([
    typeof status === 'number' ? `HTTP ${String(status)}` : undefined,
    textField(error, 'oauthError'),
    plan === undefined ? undefined : `plan ${plan}`,
  ])
}

function chatgptPage(failure: ChatGptFailure): CallbackResult {
  return {
    ok: false,
    title: t('models.chatgpt.failed.title'),
    message: chatgptFailureText(failure.reason),
    ...(failure.detail === undefined ? {} : { detail: failure.detail }),
  }
}

function settleable<T>(): { readonly promise: Promise<T>; settle(value: T): void } {
  let settle: (value: T) => void = () => undefined
  const promise = new Promise<T>((resolve) => {
    settle = resolve
  })
  return { promise, settle: (value) => settle(value) }
}

function chatgptNotice(failure: ChatGptFailure): SignInNoticeText {
  return {
    tone: 'error',
    text: chatgptFailureText(failure.reason, failure.detail),
    retry: 'sign-in',
    reason: failure.reason,
    ...(failure.detail === undefined ? {} : { detail: failure.detail }),
  }
}

function chatgptFailed(failure: ChatGptFailure): SubscriptionActionResult {
  return {
    ok: false,
    error: chatgptFailureText(failure.reason, failure.detail),
    reason: failure.reason,
    ...(failure.detail === undefined ? {} : { detail: failure.detail }),
  }
}

function withDetail(
  reason: ChatGptFailureReason,
  parts: readonly (string | undefined)[],
): ChatGptFailure {
  const detail = clipDetail(parts)
  return detail === undefined ? { reason } : { reason, detail }
}

function withinTimeout<T>(
  promise: Promise<T>,
  ms: number,
  signal?: AbortSignal,
): Promise<T | null> {
  if (signal?.aborted) return Promise.resolve(null)
  return new Promise((resolve, reject) => {
    let settled = false
    const done = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      fn()
    }
    const onAbort = () => done(() => resolve(null))
    const timer = setTimeout(() => done(() => resolve(null)), ms)
    signal?.addEventListener('abort', onAbort, { once: true })
    void promise.then(
      (value) => done(() => resolve(value)),
      (error: unknown) =>
        done(() => reject(error instanceof Error ? error : new Error(String(error)))),
    )
  })
}

export function createServerAccountsService(
  deps: ServerAccountsServiceDeps,
): ServerAccountsService {
  const platform = deps.platform ?? process.platform
  const now = deps.now ?? (() => Date.now())
  const accountTestMs = deps.accountTestMs ?? ACCOUNT_TEST_MS
  const codexWaitMs = deps.codexWaitMs ?? CODEX_WAIT_MS
  const codexKeyMs = deps.codexKeyMs ?? CODEX_KEY_MS
  const couldNotCheck = `Couldn't check. The Classify Server did not answer in ${String(Math.round(accountTestMs / 1000))} seconds.`
  const newId = deps.newId ?? randomUUID
  const listeners = new Set<(snapshot: SubscriptionsSnapshot) => void>()
  const tracked = new Map<string, TrackedServer>()
  const pending = new Map<string, PendingSignIn>()
  const notices = new Map<string, SignInNotice>()
  const quietEngines = new Map<string, 'out' | 'hidden'>()
  const quietKey = (serverId: string, engine: string) => `${serverId}\u0000${engine}`
  const cancelling = new Set<string>()
  const cancelledSignIns = new Set<string>()
  const pendingKey = (serverId: string, accountId: string, engine?: SubscriptionEngine) =>
    isAgentStorageEngine(engine)
      ? `${serverId}\u0000${engine}\u0000${accountId}`
      : `${serverId}\u0000${accountId}`

  const supportsAntigravityAccounts = (state: TrackedServer): boolean =>
    state.source.supports?.(ANTIGRAVITY_ACCOUNTS_FEATURE) === true

  const targetsAntigravityAccount = (
    state: TrackedServer,
    engine: SubscriptionEngine | undefined,
  ): boolean => engine === 'antigravity' && supportsAntigravityAccounts(state)

  const usesLegacyAgent = (
    state: TrackedServer,
    engine: SubscriptionEngine | undefined,
  ): engine is DeviceSignInEngine =>
    isAgentStorageEngine(engine) && !targetsAntigravityAccount(state, engine)

  const hasAntigravityAccount = (state: TrackedServer): boolean =>
    [...state.accounts.values()].some(
      (account) => account.kind === 'subscription' && account.engine === 'antigravity',
    )

  type SignInTarget = {
    readonly accountId: string
    readonly deviceId?: string
    readonly engine?: SubscriptionEngine
  }

  const signInCallParams = (
    state: TrackedServer,
    target: SignInTarget,
  ): Params<'account.signIn'> => {
    if (!target.engine) return { id: target.accountId }
    if (targetsAntigravityAccount(state, target.engine)) {
      return {
        id: target.deviceId ?? target.accountId,
        engine: target.engine,
        account: target.accountId,
      }
    }
    return { id: target.accountId, engine: target.engine }
  }

  const signInCodeCallParams = (
    state: TrackedServer,
    target: SignInTarget,
    code: string,
  ): Params<'account.signIn.code'> => {
    if (!target.engine) return { id: target.accountId, code }
    if (targetsAntigravityAccount(state, target.engine)) {
      return {
        id: target.deviceId ?? target.accountId,
        engine: target.engine,
        account: target.accountId,
        code,
      }
    }
    return { id: target.accountId, engine: target.engine, code }
  }

  const agentOf = (state: TrackedServer, name: string): Agent | null => {
    if (state.primaryId === null) return null
    return (
      state.agents.find((agent) => agent.device === state.primaryId && agent.name === name) ?? null
    )
  }

  const deviceNameFor = (state: TrackedServer): string =>
    state.primaryName ??
    state.source.deviceName?.() ??
    deriveServerDeviceName(state.source.url(), platform)

  const buildSnapshot = (): SubscriptionsSnapshot => {
    const servers: ConnectedServerSummary[] = []
    const entries: ServerAccountEntry[] = []
    for (const state of tracked.values()) {
      const url = state.source.url()
      if (!url) continue
      const deviceName = deviceNameFor(state)
      servers.push({
        serverId: state.source.serverId,
        deviceName,
        url,
        connected: state.source.isConnected(),
      })
      const claudeAccounts = [...state.accounts.values()].filter(
        (account) => account.kind === 'subscription' && account.engine === 'claude',
      ).length
      for (const account of state.accounts.values()) {
        if (account.kind === 'subscription' && !isSubscriptionEngine(account.engine)) continue
        if (
          account.kind === 'subscription' &&
          isAgentStorageEngine(account.engine) &&
          !(account.engine === 'antigravity' && supportsAntigravityAccounts(state))
        ) {
          continue
        }
        const cliEngine =
          account.kind === 'subscription'
            ? account.engine
            : account.kind === 'chatgpt'
              ? 'codex'
              : null
        const cliAgent =
          cliEngine !== null && state.primaryId !== null ? agentOf(state, cliEngine) : null
        const identity =
          account.identity ??
          (account.kind === 'subscription' && account.engine === 'claude' && claudeAccounts === 1
            ? cliAgent?.identity
            : undefined)
        entries.push({
          serverId: state.source.serverId,
          deviceName,
          account,
          ...(identity ? { identity } : {}),
          ...(cliEngine !== null && state.primaryId !== null
            ? { cli: engineCliState(cliEngine, cliAgent) }
            : {}),
        })
      }
      if (state.primaryId !== null) {
        for (const spec of AGENT_ENGINE_SPECS) {
          if (spec.id === 'antigravity' && supportsAntigravityAccounts(state)) continue
          const agent = agentOf(state, spec.id)
          const addedLabel = isAgentStorageEngine(spec.id)
            ? state.addedEngines.get(spec.id)
            : undefined
          const quiet = isAgentStorageEngine(spec.id)
            ? quietEngines.get(quietKey(state.source.serverId, spec.id))
            : undefined
          const visibility = engineRowVisibility(agent?.signedIn, quiet)
          if (visibility === 'hidden') continue
          if (agent === null && addedLabel === undefined && quiet !== 'out') continue
          entries.push({
            serverId: state.source.serverId,
            deviceName,
            ...(agent?.identity ? { identity: agent.identity } : {}),
            cli: engineCliState(spec.id, agent),
            account: {
              kind: 'subscription',
              id: state.primaryId,
              label: addedLabel ?? spec.label,
              engine: spec.id,
              status: visibility === 'signed-in' ? 'signed-in' : 'signed-out',
              skipUntil: null,
              error: null,
            },
          })
        }
      }
    }
    return buildSubscriptionsSnapshot(
      servers,
      entries,
      [...pending.values()].map(({ serverId, accountId, engine, server }): SignInProgress => {
        const base: SubscriptionActionInput = {
          serverId,
          accountId,
          ...(isAgentStorageEngine(engine) ? { engine } : {}),
        }
        return server ? { ...base, phase: server.phase, startedAt: server.startedAt } : base
      }),
      [...notices.values()],
    )
  }

  let current = buildSnapshot()

  const emit = () => {
    current = buildSnapshot()
    for (const listener of listeners) listener(current)
  }

  const syncServer = (state: TrackedServer) => {
    if (!state.source.isConnected()) return
    state.syncSeq += 1
    const seq = state.syncSeq
    void state.source
      .call('account.list', {})
      .then((result) => {
        if (state.syncSeq !== seq || !state.source.isConnected()) return
        state.accounts.clear()
        for (const account of result.accounts) state.accounts.set(account.id, account)
        emit()
      })
      .catch((error: unknown) => {
        deps.log?.(`account.list failed for ${state.source.serverId}: ${errorText(error)}`)
      })
    void state.source
      .call('device.list', {})
      .then((result) => {
        if (state.syncSeq !== seq || !state.source.isConnected()) return
        const primary = result.devices.find(
          (device) => device.kind === 'primary' && !device.revoked,
        )
        if (primary && (primary.id !== state.primaryId || primary.name !== state.primaryName)) {
          state.primaryId = primary.id
          state.primaryName = primary.name
          emit()
        }
      })
      .catch(() => undefined)
    const agentVersion = state.agentVersion
    void state.source
      .call('agent.list', {})
      .then((result) => {
        if (
          state.syncSeq !== seq ||
          state.agentVersion !== agentVersion ||
          !state.source.isConnected()
        ) {
          return
        }
        state.agents = currentAgents(result.agents)
        emit()
      })
      .catch(() => undefined)
  }

  const setNotice = (input: SubscriptionActionInput, notice: SignInNoticeText | null) => {
    const key = pendingKey(input.serverId, input.accountId, input.engine)
    const had = notices.delete(key)
    if (notice) {
      notices.set(key, {
        serverId: input.serverId,
        accountId: input.accountId,
        ...(isAgentStorageEngine(input.engine) ? { engine: input.engine } : {}),
        ...notice,
      })
    }
    return had || notice !== null
  }

  const finishServerSignIn = (entry: PendingSignIn, notice: SignInNoticeText | null) => {
    const key = pendingKey(entry.serverId, entry.accountId, entry.engine)
    if (pending.get(key) !== entry) return false
    pending.delete(key)
    clearTimeout(entry.server?.timer)
    setNotice(entry, notice)
    emit()
    if (notice !== null) deps.onSignInFinished?.()
    return true
  }

  const handleEvent = (state: TrackedServer, frame: EventFrame) => {
    if (frame.event === 'account') {
      if (frame.data.change === 'upsert') {
        state.accounts.set(frame.data.account.id, frame.data.account)
      } else {
        state.accounts.delete(frame.data.id)
      }
      emit()
      return
    }
    if (frame.event === 'device') {
      if (frame.data.kind === 'primary' && !frame.data.revoked) {
        state.primaryId = frame.data.id
        state.primaryName = frame.data.name
        emit()
      }
      return
    }
    if (frame.event === 'agent') {
      state.agentVersion += 1
      state.agents = currentAgents(frame.data.agents)
      let emitted = false
      if (state.primaryId !== null) {
        for (const spec of AGENT_ENGINE_SPECS) {
          if (spec.id === 'antigravity' && supportsAntigravityAccounts(state)) continue
          if (agentOf(state, spec.id)?.signedIn !== true) continue
          const open = pending.get(pendingKey(state.source.serverId, state.primaryId, spec.id))
          if (open?.server) {
            open.controller.abort()
            if (
              finishServerSignIn(open, { tone: 'ok', text: `Signed in to ${spec.signedInLabel}.` })
            ) {
              emitted = true
            }
          }
        }
      }
      if (!emitted) emit()
      return
    }
    if (frame.event === 'account.signIn') {
      const {
        signIn: signInId,
        account: accountId,
        engine,
        phase,
        url,
        userCode,
        reason,
      } = frame.data
      if (!isSubscriptionEngine(engine)) return
      const spec = subscriptionEngineSpec(engine)
      const targetEngine = isAgentStorageEngine(engine) ? engine : undefined
      const input: SubscriptionActionInput = {
        serverId: state.source.serverId,
        accountId,
        ...(targetEngine ? { engine: targetEngine } : {}),
      }
      const key = pendingKey(state.source.serverId, accountId, targetEngine)
      const open = pending.get(key)
      if (open?.server && !open.server.signInId) open.server.signInId = signInId
      if (phase === 'done') {
        if (open?.server) {
          open.controller.abort()
          finishServerSignIn(open, { tone: 'ok', text: `Signed in to ${spec.signedInLabel}.` })
        } else {
          setNotice(input, { tone: 'ok', text: `Signed in to ${spec.signedInLabel}.` })
          emit()
        }
        syncServer(state)
        return
      }
      if (phase === 'failed') {
        if (cancelling.has(key) || cancelledSignIns.delete(signInId)) return
        const text = reason?.trim() || `${spec.signedInLabel} sign-in failed.`
        if (open?.server) {
          open.controller.abort()
          finishServerSignIn(open, { tone: 'error', text, retry: 'sign-in' })
        } else {
          setNotice(input, { tone: 'error', text, retry: 'sign-in' })
          emit()
        }
        return
      }
      if (open?.server) {
        if (phase === 'downloading' || phase === 'verifying') {
          advanceSignIn(state, open, { phase })
        } else if (phase === 'waiting-for-code' && url) {
          advanceSignIn(state, open, { phase: 'waiting-for-code', url })
        } else if (phase === 'waiting-for-browser' && url && userCode) {
          advanceSignIn(state, open, { phase: 'waiting-for-browser', url, code: userCode })
        }
      }
      return
    }
    if (frame.event === 'reset') {
      syncServer(state)
    }
  }

  const handleStatusChange = (state: TrackedServer) => {
    const connected = state.source.isConnected()
    const url = state.source.url()
    if (!url) {
      state.connected = false
      state.primaryId = null
      state.primaryName = null
      state.accounts.clear()
      state.agents = []
      state.agentVersion += 1
      state.addedEngines.clear()
      emit()
      return
    }
    if (connected && !state.connected) {
      state.connected = true
      emit()
      syncServer(state)
      return
    }
    if (!connected && state.connected) {
      state.connected = false
      emit()
    }
  }

  for (const source of deps.sources) {
    const state: TrackedServer = {
      source,
      accounts: new Map(),
      agents: [],
      agentVersion: 0,
      addedEngines: new Map(),
      primaryId: null,
      primaryName: null,
      connected: source.isConnected(),
      syncSeq: 0,
      offEvent: () => undefined,
      offStatus: () => undefined,
    }
    state.offEvent = source.onEvent((frame) => handleEvent(state, frame))
    state.offStatus = source.onStatusChange(() => handleStatusChange(state))
    tracked.set(source.serverId, state)
  }

  current = buildSnapshot()
  for (const state of tracked.values()) {
    if (state.connected) syncServer(state)
  }

  const requireConnected = (serverId: string): TrackedServer | SubscriptionActionResult => {
    const state = tracked.get(serverId)
    if (!state) return { ok: false, error: 'That Classify Server is not configured.' }
    if (!state.source.isConnected())
      return { ok: false, error: 'That Classify Server is not connected.' }
    return state
  }

  const cancelOnServer = (state: TrackedServer, target: SignInTarget) =>
    state.source.isConnected()
      ? state.source
          .call(
            'account.signIn.cancel',
            signInCallParams(state, target) as Params<'account.signIn.cancel'>,
          )
          .then(
            () => undefined,
            () => undefined,
          )
      : Promise.resolve()

  const cancelQuietly = async (
    state: TrackedServer,
    target: SignInTarget,
    signInId: string | undefined,
  ) => {
    const key = pendingKey(state.source.serverId, target.accountId, target.engine)
    cancelling.add(key)
    if (signInId) {
      if (cancelledSignIns.size >= 32) cancelledSignIns.clear()
      cancelledSignIns.add(signInId)
    }
    try {
      await cancelOnServer(state, target)
    } finally {
      cancelling.delete(key)
    }
  }

  const testWithin = (
    state: TrackedServer,
    accountId: string,
  ): Promise<Result<'account.test'> | null> =>
    withinTimeout(state.source.call('account.test', { id: accountId }), accountTestMs)

  const checkTimedOut = (input: SubscriptionActionInput): SubscriptionActionResult => {
    if (pending.has(pendingKey(input.serverId, input.accountId, input.engine))) {
      return { ok: false, error: couldNotCheck }
    }
    setNotice(input, { tone: 'error', text: couldNotCheck, retry: 'test' })
    emit()
    return { ok: false, error: couldNotCheck, onRow: true }
  }

  const advanceSignIn = (state: TrackedServer, entry: PendingSignIn, phase: SignInPhase) => {
    const key = pendingKey(entry.serverId, entry.accountId, entry.engine)
    if (!entry.server || pending.get(key) !== entry) return
    const spec = subscriptionEngineSpec(entry.engine ?? 'claude')
    if (phase.phase === 'done') {
      entry.controller.abort()
      finishServerSignIn(entry, { tone: 'ok', text: `Signed in to ${spec.signedInLabel}.` })
      syncServer(state)
      return
    }
    if (phase.phase === 'failed') {
      entry.controller.abort()
      finishServerSignIn(entry, { tone: 'error', text: phase.reason, retry: 'sign-in' })
      return
    }
    entry.server.phase = phase
    emit()
  }

  const waitForDeviceEngine = async (
    state: TrackedServer,
    entry: PendingSignIn,
    deviceId: string,
    engine: DeviceSignInEngine,
  ) => {
    const key = pendingKey(entry.serverId, entry.accountId, engine)
    const live = () => !entry.controller.signal.aborted && pending.get(key) === entry
    while (live()) {
      try {
        const result = await withinTimeout(
          state.source.call('account.signIn.wait', { id: deviceId, engine }),
          codexWaitMs,
          entry.controller.signal,
        )
        if (!live()) return
        if (result === null) {
          advanceSignIn(state, entry, {
            phase: 'failed',
            reason: 'The Classify Server did not answer in time.',
          })
          void cancelOnServer(state, { accountId: entry.accountId, deviceId, engine })
          return
        }
        if (result.outcome === 'pending') continue
        if (result.outcome === 'ok') {
          advanceSignIn(state, entry, { phase: 'done' })
          return
        }
        advanceSignIn(state, entry, { phase: 'failed', reason: result.error })
        return
      } catch (error: unknown) {
        if (!live()) return
        advanceSignIn(state, entry, { phase: 'failed', reason: errorText(error) })
        return
      }
    }
  }

  const signInOnServer = (
    state: TrackedServer,
    input: {
      readonly accountId: string
      readonly deviceId?: string
      readonly engine?: SubscriptionEngine
      readonly install?: boolean
    },
  ): SubscriptionActionResult => {
    const { accountId, engine, install = false } = input
    const spec = subscriptionEngineSpec(engine ?? 'claude')
    const agentEngine = isAgentStorageEngine(engine) ? engine : undefined
    const serverId = state.source.serverId
    const key = pendingKey(serverId, accountId, engine)
    const open = pending.get(key)
    if (open) {
      open.controller.abort()
      finishServerSignIn(open, null)
    }
    const entry: PendingSignIn = {
      serverId,
      accountId,
      deviceId: input.deviceId ?? accountId,
      ...(agentEngine ? { engine: agentEngine } : {}),
      controller: new AbortController(),
      server: {
        phase: { phase: 'preparing' },
        startedAt: now(),
        timer: setTimeout(() => {
          entry.controller.abort()
          const wasOnDevice = entry.server?.phase.phase === 'on-device'
          if (
            finishServerSignIn(entry, {
              tone: 'error',
              text: 'The sign-in timed out.',
              retry: 'sign-in',
            }) &&
            !wasOnDevice
          ) {
            void cancelOnServer(state, entry)
          }
        }, deps.claudeSignInMs ?? CLAUDE_SIGN_IN_MS),
      },
    }
    pending.set(key, entry)
    emit()
    const live = () => !entry.controller.signal.aborted && pending.get(key) === entry
    const begin = () =>
      void state.source.call('account.signIn', signInCallParams(state, entry)).then(
        (result) => {
          if (!live()) {
            void cancelQuietly(state, entry, result.signIn)
            return
          }
          if (result.signIn && entry.server) entry.server.signInId = result.signIn
          const phase = signInPhaseOf(result)
          if (spec.signIn === 'device-code' && phase.phase !== 'waiting-for-browser') {
            advanceSignIn(state, entry, {
              phase: 'failed',
              reason: `${spec.label} did not return a sign-in code.`,
            })
            void cancelOnServer(state, entry)
            return
          }
          advanceSignIn(state, entry, phase)
          void deps.openUrl?.(result.url).catch((error: unknown) => {
            deps.log?.(`could not open the sign-in page: ${errorText(error)}`)
          })
          if (
            agentEngine &&
            spec.signIn === 'device-code' &&
            phase.phase === 'waiting-for-browser'
          ) {
            void waitForDeviceEngine(state, entry, entry.deviceId ?? accountId, agentEngine)
          }
        },
        (error: unknown) => {
          if (!live()) return
          const missing = notInstalledOf(error, engine ?? 'claude')
          if (missing) {
            advanceSignIn(state, entry, missing)
            return
          }
          if (isOnDeviceSignInError(error, spec)) {
            advanceSignIn(state, entry, {
              phase: 'on-device',
              ...(spec.signIn === 'on-device' ? {} : { message: errorText(error) }),
              ...(spec.onDeviceCommand ? { command: spec.onDeviceCommand } : {}),
            })
            return
          }
          advanceSignIn(state, entry, { phase: 'failed', reason: errorText(error) })
        },
      )
    if (install) {
      advanceSignIn(state, entry, { phase: 'installing' })
      void state.source.call('agent.install', { name: engine ?? 'claude' }).then(
        (result) => {
          if (!live()) return
          if (result.outcome === 'ok') {
            advanceSignIn(state, entry, { phase: 'preparing' })
            begin()
            return
          }
          advanceSignIn(state, entry, {
            phase: 'not-installed',
            details: '',
            command: ENGINE_CLI_INSTALL[engine ?? 'claude'],
            failure: { text: result.error, url: result.url },
          })
        },
        (error: unknown) => {
          if (!live()) return
          if (error instanceof FeatureMissingError) {
            advanceSignIn(state, entry, {
              phase: 'not-installed',
              details: '',
              command: ENGINE_CLI_INSTALL[engine ?? 'claude'],
              failure: { text: error.message },
            })
            return
          }
          advanceSignIn(state, entry, { phase: 'failed', reason: errorText(error) })
        },
      )
    } else {
      begin()
    }
    if (!agentEngine) {
      void testWithin(state, accountId).then(
        (result) => {
          if (result?.outcome !== 'ok' || !live()) return
          const signInId = entry.server?.signInId
          advanceSignIn(state, entry, { phase: 'done' })
          void cancelQuietly(state, entry, signInId)
        },
        () => undefined,
      )
    }
    return { ok: true }
  }

  const signInChatGpt = async (
    state: TrackedServer,
    input: { accountId: string; label: string; clientId?: string },
  ): Promise<SubscriptionActionResult> => {
    if (!deps.chatgptSignIn) {
      return { ok: false, error: 'ChatGPT sign-in is not available in this build.' }
    }
    const serverId = state.source.serverId
    const key = pendingKey(serverId, input.accountId)
    if (pending.has(key)) return { ok: false, error: 'A sign-in is already open for this account.' }
    const controller = new AbortController()
    const noticeInput = { serverId, accountId: input.accountId }
    pending.set(key, { serverId, accountId: input.accountId, controller })
    setNotice(noticeInput, null)
    emit()
    const page = settleable<CallbackResult>()
    let credential: ChatGptCredential
    try {
      credential = await deps.chatgptSignIn({
        ...(input.clientId === undefined ? {} : { clientId: input.clientId }),
        signal: controller.signal,
        result: page.promise,
      })
    } catch (error) {
      pending.delete(key)
      if (controller.signal.aborted) {
        page.settle({ ok: false, message: chatgptFailureText('cancelled') })
        emit()
        return chatgptFailed({ reason: 'cancelled' })
      }
      deps.log?.(
        `ChatGPT sign-in failed for ${serverId}: ${String(codeOf(error) ?? 'error')} ${describeChatGptSignInFailure(error)}`,
      )
      const failure = signInFailure(error)
      page.settle(chatgptPage(failure))
      setNotice(noticeInput, chatgptNotice(failure))
      emit()
      deps.onSignInFinished?.()
      return chatgptFailed(failure)
    }
    try {
      const added = await state.source.call('account.add', {
        kind: 'chatgpt',
        id: input.accountId,
        label: input.label,
        clientId: credential.clientId,
        accessToken: credential.accessToken,
        refreshToken: credential.refreshToken,
        expiresAt: credential.expiresAt,
        scopes: [...credential.scopes],
        idToken: credential.idToken,
      })
      state.accounts.set(added.id, added)
      const message = t('models.chatgpt.signedIn')
      page.settle({ ok: true, message })
      return { ok: true, message }
    } catch (error) {
      deps.log?.(
        `ChatGPT sign-in failed for ${serverId}: ${String(codeOf(error) ?? 'error')} step=save message=${JSON.stringify(errorText(error).slice(0, DETAIL_MAX))}`,
      )
      const failure = withDetail('save', [errorText(error)])
      page.settle(chatgptPage(failure))
      setNotice(noticeInput, chatgptNotice(failure))
      return chatgptFailed(failure)
    } finally {
      pending.delete(key)
      emit()
      deps.onSignInFinished?.()
    }
  }

  return {
    snapshot: () => current,
    onChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    async signOut(input) {
      const state = requireConnected(input.serverId)
      if ('ok' in state) return state
      if (setNotice(input, null)) emit()
      if (input.engine !== undefined && usesLegacyAgent(state, input.engine)) {
        if (state.primaryId === null) {
          return { ok: false, error: 'Main device not found on that server.' }
        }
        const linked = [...state.accounts.values()].find(
          (account) => account.kind === 'subscription' && account.engine === input.engine,
        )?.id
        const params = engineSignOutParams(
          input.engine,
          state.primaryId,
          state.agents,
          newId,
          linked,
        )
        for (const disconnect of params.disconnects) {
          try {
            await state.source.call('agent.disconnect', disconnect)
          } catch (error) {
            deps.log?.(`engine disconnect failed on ${disconnect.device}: ${errorText(error)}`)
          }
        }
        try {
          await state.source.call('account.remove', params.remove)
        } catch (error) {
          deps.log?.(`engine token remove failed: ${errorText(error)}`)
        }
        const mode = input.intent === 'remove' ? 'hidden' : 'out'
        quietEngines.set(quietKey(input.serverId, input.engine), mode)
        if (mode === 'hidden') state.addedEngines.delete(input.engine)
        emit()
        return { ok: true, message: mode === 'hidden' ? 'Removed.' : 'Signed out.' }
      }
      if (input.engine && targetsAntigravityAccount(state, input.engine)) {
        const open = pending.get(pendingKey(input.serverId, input.accountId, input.engine))
        if (open) {
          open.controller.abort()
          finishServerSignIn(open, null)
        }
      }
      try {
        const apiKey = state.accounts.get(input.accountId)?.kind === 'api-key'
        await state.source.call('account.remove', { id: input.accountId, key: newId() })
        return { ok: true, message: apiKey ? 'Removed.' : 'Signed out.' }
      } catch (error) {
        return { ok: false, error: errorText(error) }
      }
    },
    async rename(input) {
      const state = requireConnected(input.serverId)
      if ('ok' in state) return state
      if (
        (input.engine !== undefined && usesLegacyAgent(state, input.engine)) ||
        !state.accounts.has(input.accountId)
      ) {
        return { ok: false, error: 'This account cannot be renamed.' }
      }
      try {
        const renamed = await state.source.call('account.rename', {
          id: input.accountId,
          key: newId(),
          label: input.label,
        })
        state.accounts.set(renamed.id, renamed)
        emit()
        return { ok: true, message: 'Renamed the account.' }
      } catch (error) {
        return { ok: false, error: errorText(error) }
      }
    },
    async test(input) {
      const state = requireConnected(input.serverId)
      if ('ok' in state) return state
      if (setNotice(input, null)) emit()
      try {
        const result = await testWithin(state, input.accountId)
        if (!result) return checkTimedOut(input)
        if (result.outcome === 'ok') return { ok: true, message: 'Account is ready.' }
        return { ok: false, error: result.error || 'Account check failed.' }
      } catch (error) {
        return { ok: false, error: errorText(error) }
      }
    },
    async signIn(input) {
      const state = requireConnected(input.serverId)
      if ('ok' in state) return state
      if (isAgentStorageEngine(input.engine)) {
        quietEngines.delete(quietKey(input.serverId, input.engine))
        const spec = subscriptionEngineSpec(input.engine)
        if (spec.signIn === 'api-key-only') {
          return { ok: false, error: `${spec.label} signs in with an API key.` }
        }
        if (state.primaryId === null) {
          return { ok: false, error: 'Main device not found on that server.' }
        }
        const targeted = targetsAntigravityAccount(state, input.engine)
        if (targeted) {
          const target = state.accounts.get(input.accountId)
          if (!target || target.kind !== 'subscription' || target.engine !== input.engine) {
            return { ok: false, error: 'Account not found on that server.' }
          }
        }
        const accountId = targeted ? input.accountId : state.primaryId
        const noticeInput: SubscriptionActionInput = {
          serverId: input.serverId,
          accountId,
          engine: input.engine,
        }
        if (setNotice(noticeInput, null)) emit()
        return signInOnServer(state, {
          accountId,
          deviceId: state.primaryId,
          engine: input.engine,
          install: input.intent === 'install',
        })
      }
      const account = state.accounts.get(input.accountId)
      if (!account) return { ok: false, error: 'Account not found on that server.' }
      if (setNotice(input, null)) emit()
      if (account.kind === 'chatgpt') {
        return signInChatGpt(state, {
          accountId: account.id,
          label: account.label,
          clientId: account.clientId,
        })
      }
      if (account.kind === 'subscription') {
        if (account.engine === 'antigravity' && targetsAntigravityAccount(state, 'antigravity')) {
          if (state.primaryId === null) {
            return { ok: false, error: 'Main device not found on that server.' }
          }
          return signInOnServer(state, {
            accountId: account.id,
            deviceId: state.primaryId,
            engine: 'antigravity',
            install: input.intent === 'install',
          })
        }
        return signInOnServer(state, {
          accountId: account.id,
          install: input.intent === 'install',
        })
      }
      try {
        const result = await testWithin(state, input.accountId)
        if (!result) return checkTimedOut(input)
        if (result.outcome === 'ok') return { ok: true, message: 'Signed in.' }
        return { ok: false, error: result.error || 'Sign-in check failed.' }
      } catch (error) {
        return { ok: false, error: errorText(error) }
      }
    },
    async cancel(input) {
      const key = pendingKey(input.serverId, input.accountId, input.engine)
      const entry = pending.get(key)
      if (!entry) return { ok: false, error: 'No sign-in is open for this account.' }
      entry.controller.abort()
      if (entry.server) {
        const wasOnDevice = entry.server.phase.phase === 'on-device'
        const signInId = entry.server.signInId
        finishServerSignIn(entry, null)
        const state = tracked.get(input.serverId)
        if (state && !wasOnDevice) await cancelQuietly(state, entry, signInId)
      }
      return { ok: true }
    },
    async submitCode(input) {
      const state = requireConnected(input.serverId)
      if ('ok' in state) return state
      const spec = subscriptionEngineSpec(input.engine ?? 'claude')
      const entry = pending.get(pendingKey(input.serverId, input.accountId, input.engine))
      if (entry?.server?.phase.phase !== 'waiting-for-code') {
        return {
          ok: false,
          error: `No ${spec.signedInLabel} sign-in is open. Select Sign in to start one.`,
        }
      }
      const code = input.code.trim()
      if (!isSignInCodeFor(spec.id, code)) {
        return {
          ok: false,
          error: spec.codePaste?.acceptsJson
            ? 'That does not look like the sign-in JSON. Copy the entire JSON response from the browser.'
            : spec.codePaste?.acceptsUrl
              ? 'That does not look like a sign-in code or URL. Copy the code or landing-page URL from the browser.'
              : 'That does not look like a sign-in code. Copy the whole code from the browser.',
        }
      }
      const scrub = (text: string) => {
        let out = text.split(code).join('[redacted]')
        if (spec.codePaste?.acceptsJson) {
          for (const secret of signInJsonSecrets(code)) out = out.split(secret).join('[redacted]')
        }
        try {
          const param = new URL(code).searchParams.get('code')
          if (param && param.length >= 4) {
            out = out
              .split(param)
              .join('[redacted]')
              .split(encodeURIComponent(param))
              .join('[redacted]')
          }
        } catch {
          return out
        }
        return out
      }
      try {
        const result = await state.source.call(
          'account.signIn.code',
          signInCodeCallParams(state, entry, code),
        )
        if (result.outcome === 'ok') {
          finishServerSignIn(entry, { tone: 'ok', text: `Signed in to ${spec.signedInLabel}.` })
          syncServer(state)
          return { ok: true, message: `Signed in to ${spec.signedInLabel}.` }
        }
        const error = scrub(result.error)
        finishServerSignIn(entry, {
          tone: 'error',
          text: `${error} Select Sign in to try again.`,
        })
        return { ok: false, error }
      } catch (error) {
        const text = scrub(errorText(error))
        finishServerSignIn(entry, {
          tone: 'error',
          text: `${text} Select Sign in to try again.`,
        })
        return { ok: false, error: text }
      }
    },
    async submitKey(input) {
      const state = requireConnected(input.serverId)
      if ('ok' in state) return state
      if (!isAgentStorageEngine(input.engine)) {
        return { ok: false, error: 'This account does not sign in with an API key.' }
      }
      const spec = subscriptionEngineSpec(input.engine)
      if (spec.apiKey === null) {
        return { ok: false, error: `${spec.label} does not sign in with an API key.` }
      }
      const deviceId = state.primaryId
      if (deviceId === null) {
        return { ok: false, error: 'Main device not found on that server.' }
      }
      const apiKey = input.apiKey.trim()
      if (apiKey.length === 0) return { ok: false, error: 'Enter an API key.' }
      if (apiKey.length > 4096) return { ok: false, error: 'That API key is too long.' }
      const scrub = (text: string) => text.split(apiKey).join('[redacted]')
      const noticeInput: SubscriptionActionInput = {
        serverId: input.serverId,
        accountId: deviceId,
        engine: input.engine,
      }
      if (setNotice(noticeInput, null)) emit()
      const open = pending.get(pendingKey(input.serverId, deviceId, input.engine))
      if (open) {
        open.controller.abort()
        finishServerSignIn(open, null)
      }
      try {
        const result = await withinTimeout(
          state.source.call('account.signIn.key', {
            id: deviceId,
            engine: input.engine,
            apiKey,
          }),
          codexKeyMs,
        )
        if (!result) return { ok: false, error: `${spec.label} did not answer in time.` }
        if (result.outcome === 'ok') {
          setNotice(noticeInput, { tone: 'ok', text: `Signed in to ${spec.signedInLabel}.` })
          emit()
          syncServer(state)
          return { ok: true, message: `Signed in to ${spec.signedInLabel}.` }
        }
        return { ok: false, error: scrub(result.error) }
      } catch (error) {
        return { ok: false, error: scrub(errorText(error)) }
      }
    },
    async check(input) {
      const state = requireConnected(input.serverId)
      if ('ok' in state) return state
      if (input.engine && usesLegacyAgent(state, input.engine)) {
        const spec = subscriptionEngineSpec(input.engine)
        if (!spec.reportsStatus) {
          return { ok: false, error: `Sign-in status isn't reported by ${spec.label}.` }
        }
        const deviceId = state.primaryId
        if (deviceId === null) {
          return { ok: false, error: 'Main device not found on that server.' }
        }
        try {
          const result = await withinTimeout(
            state.source.call('agent.list', { device: deviceId, refresh: true }),
            accountTestMs,
          )
          if (!result) {
            return checkTimedOut({
              serverId: input.serverId,
              accountId: deviceId,
              engine: input.engine,
            })
          }
          const matched = currentAgents(result.agents).find(
            (agent) => agent.device === deviceId && agent.name === input.engine,
          )
          if (matched?.signedIn !== true) {
            return { ok: false, error: `${spec.signedInLabel} is not signed in yet.` }
          }
        } catch (error) {
          return { ok: false, error: errorText(error) }
        }
        const entry = pending.get(pendingKey(input.serverId, deviceId, input.engine))
        if (entry?.server) {
          const wasOnDevice = entry.server.phase.phase === 'on-device'
          entry.controller.abort()
          if (
            finishServerSignIn(entry, {
              tone: 'ok',
              text: `Signed in to ${spec.signedInLabel}.`,
            }) &&
            !wasOnDevice
          ) {
            await cancelOnServer(state, entry)
          }
        }
        syncServer(state)
        return { ok: true, message: 'Signed in.' }
      }
      const spec = subscriptionEngineSpec(input.engine ?? 'claude')
      try {
        const result = await testWithin(state, input.accountId)
        if (!result) return checkTimedOut(input)
        if (result.outcome !== 'ok') {
          return { ok: false, error: `${spec.signedInLabel} is not signed in yet.` }
        }
      } catch (error) {
        return { ok: false, error: errorText(error) }
      }
      const entry = pending.get(pendingKey(input.serverId, input.accountId, input.engine))
      if (
        entry?.server &&
        finishServerSignIn(entry, {
          tone: 'ok',
          text: `Signed in to ${spec.signedInLabel}.`,
        })
      ) {
        await cancelOnServer(state, entry)
      }
      syncServer(state)
      return { ok: true, message: 'Signed in.' }
    },
    async add(input) {
      const state = requireConnected(input.serverId)
      if ('ok' in state) return state
      if (!parse(protocolId, input.id).ok) {
        return { ok: false, error: 'Account id may use only letters, digits, and . _ : -.' }
      }
      const trimmed = input.label.trim()
      const label =
        trimmed.length > 0
          ? trimmed
          : derivedAccountLabel(
              input.kind === 'chatgpt'
                ? 'chatgpt'
                : input.kind === 'subscription'
                  ? input.engine
                  : input.provider,
            )
      if (input.kind === 'chatgpt') {
        const existing = state.accounts.get(input.id)
        if (existing && existing.kind !== 'chatgpt') {
          return { ok: false, error: 'That account id is already used.' }
        }
        return signInChatGpt(state, {
          accountId: input.id,
          label,
          ...(existing?.kind === 'chatgpt' ? { clientId: existing.clientId } : {}),
        })
      }
      try {
        if (input.kind === 'subscription') {
          if (usesLegacyAgent(state, input.engine)) {
            if (input.engine === 'antigravity' && hasAntigravityAccount(state)) {
              return {
                ok: false,
                error: t('models.engine.antigravity.multiAccountNeedsUpdate'),
              }
            }
            const spec = subscriptionEngineSpec(input.engine)
            if (state.primaryId === null) {
              const devices = await state.source.call('device.list', {}).catch(() => null)
              const primary = devices?.devices.find(
                (device) => device.kind === 'primary' && !device.revoked,
              )
              if (primary) {
                state.primaryId = primary.id
                state.primaryName = primary.name
              }
            }
            if (state.primaryId === null) {
              return { ok: false, error: 'Main device not found on that server.' }
            }
            const deviceId = state.primaryId
            const agentVersion = state.agentVersion
            const refreshed = await state.source
              .call('agent.list', { device: deviceId, refresh: true })
              .catch(() => null)
            if (refreshed && state.agentVersion === agentVersion) {
              state.agents = [
                ...state.agents.filter((agent) => agent.device !== deviceId),
                ...currentAgents(refreshed.agents),
              ]
            }
            const detected = agentOf(state, input.engine)
            if (detected && !detected.connected) {
              const connected = await state.source
                .call('agent.connect', { device: deviceId, name: input.engine, key: newId() })
                .catch(() => null)
              if (connected) {
                state.agents = state.agents.map((agent) =>
                  agent.device === deviceId && agent.name === input.engine ? connected : agent,
                )
              }
            }
            quietEngines.delete(quietKey(input.serverId, input.engine))
            state.addedEngines.set(input.engine, label)
            emit()
            return { ok: true, message: `Added ${spec.label}.` }
          }
          if (input.engine !== 'claude' && input.engine !== 'antigravity') {
            return {
              ok: false,
              error: `${subscriptionEngineSpec(input.engine).label} cannot be added on that server.`,
            }
          }
          const added = await state.source.call('account.add', {
            kind: 'subscription',
            id: freeAccountId(state.accounts, input.id),
            label,
            engine: input.engine,
          })
          state.accounts.set(added.id, added)
          emit()
          return { ok: true, message: 'Added subscription.' }
        }
        if (!HTTP_PROVIDERS.includes(input.provider)) {
          return { ok: false, error: 'Choose a supported provider.' }
        }
        const apiKey = input.apiKey.trim()
        if (apiKey.length === 0) return { ok: false, error: 'Enter an API key.' }
        const baseUrl = input.baseUrl?.trim() ? input.baseUrl.trim() : undefined
        if (baseUrl !== undefined && !parse(protocolUrl, baseUrl).ok) {
          return { ok: false, error: 'Base URL must start with http:// or https://.' }
        }
        const added = await state.source.call('account.add', {
          kind: 'api-key',
          id: input.id,
          label,
          provider: input.provider,
          apiKey,
          ...(baseUrl !== undefined ? { baseUrl } : {}),
        })
        state.accounts.set(added.id, added)
        emit()
        void testWithin(state, added.id).catch(() => undefined)
        return { ok: true, message: 'Saved API key.' }
      } catch (error) {
        return { ok: false, error: errorText(error) }
      }
    },
    stop() {
      for (const entry of pending.values()) {
        entry.controller.abort()
        clearTimeout(entry.server?.timer)
      }
      for (const state of tracked.values()) {
        state.offEvent()
        state.offStatus()
      }
      tracked.clear()
      cancelling.clear()
      cancelledSignIns.clear()
      listeners.clear()
    },
  }
}

export function freeAccountId(taken: ReadonlyMap<string, unknown>, id: string): string {
  if (!taken.has(id)) return id
  for (let n = 2; ; n += 1) {
    const next = `${id}-${n}`
    if (!taken.has(next)) return next
  }
}
