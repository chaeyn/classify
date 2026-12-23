import type { Account, HTTP_PROVIDERS } from '@chaeyn/classify-protocol'
import { t } from './i18n'

export type HttpProvider = (typeof HTTP_PROVIDERS)[number]

const SUBSCRIPTION_ENGINE_IDS = [
  'claude',
  'codex',
  'copilot',
  'kiro',
  'auggie',
  'grok',
  'antigravity',
  'opencode',
  'pi',
] as const

export type SubscriptionEngine = (typeof SUBSCRIPTION_ENGINE_IDS)[number]

export type EngineCliState = {
  readonly installed: boolean
  readonly signedIn: boolean | null
  readonly version: string | null
  readonly installCommand: string | null
}

export const ENGINE_CLI_INSTALL: Readonly<Record<SubscriptionEngine, string | null>> = {
  claude: 'curl -fsSL https://claude.ai/install.sh | bash',
  codex: 'npm install -g @openai/codex',
  copilot: 'npm install -g @github/copilot',
  kiro: 'curl -fsSL https://cli.kiro.dev/install | bash',
  auggie: 'npm install -g @augmentcode/auggie',
  grok: null,
  antigravity: null,
  opencode: 'npm install -g opencode-ai',
  pi: 'npm install -g @earendil-works/pi-coding-agent pi-acp@0.0.35',
}

export function engineCliName(engine: SubscriptionEngine): string {
  return engine === 'claude' ? 'Claude Code' : subscriptionEngineSpec(engine).label
}

export function engineCliState(
  engine: SubscriptionEngine,
  agent: { readonly version: string; readonly signedIn: boolean | null } | null,
): EngineCliState {
  return {
    installed: agent !== null,
    signedIn: agent?.signedIn ?? null,
    version: agent?.version ?? null,
    installCommand: agent === null ? ENGINE_CLI_INSTALL[engine] : null,
  }
}

export type DeviceSignInEngine = Exclude<SubscriptionEngine, 'claude'>

type EngineSignInVariant = 'code-paste' | 'device-code' | 'api-key-only' | 'on-device'

type EngineIconName = 'providerClaude' | 'providerChatgpt' | 'providerApiKey'

type EngineCodePasteSpec = {
  readonly placeholder: string
  readonly hint: string
  readonly acceptsUrl: boolean
  readonly acceptsJson: boolean
}

type EngineApiKeySpec = {
  readonly placeholder: string
  readonly hint: string
}

export type SubscriptionEngineSpec = {
  readonly id: SubscriptionEngine
  readonly label: string
  readonly signedInLabel: string
  readonly subtitle: string
  readonly addLabel: string
  readonly addPlaceholder: string
  readonly addNote: string
  readonly icon: EngineIconName | null
  readonly storage: 'account' | 'agent'
  readonly signIn: EngineSignInVariant
  readonly codePaste: EngineCodePasteSpec | null
  readonly apiKey: EngineApiKeySpec | null
  readonly onDeviceCommand: string | null
  readonly onDeviceThen?: string
  readonly reportsStatus: boolean
  readonly chat: boolean
  readonly order: number
}

export const SUBSCRIPTION_ENGINES: Readonly<Record<SubscriptionEngine, SubscriptionEngineSpec>> = {
  claude: {
    id: 'claude',
    label: 'Claude',
    signedInLabel: 'Claude Code',
    subtitle: 'Claude',
    get addLabel() {
      return t('models.engine.claude.addLabel')
    },
    addPlaceholder: 'Claude Pro',
    get addNote() {
      return t('models.engine.claude.addNote')
    },
    icon: 'providerClaude',
    storage: 'account',
    signIn: 'code-paste',
    codePaste: {
      get placeholder() {
        return t('models.engine.pasteCode')
      },
      get hint() {
        return t('models.engine.claude.hint')
      },
      acceptsUrl: false,
      acceptsJson: false,
    },
    apiKey: null,
    onDeviceCommand: 'claude auth login',
    reportsStatus: true,
    chat: true,
    order: 1,
  },
  codex: {
    id: 'codex',
    label: 'Codex',
    signedInLabel: 'Codex',
    subtitle: 'Codex CLI',
    addLabel: 'Codex',
    addPlaceholder: 'Codex',
    get addNote() {
      return t('models.engine.codex.addNote')
    },
    icon: 'providerChatgpt',
    storage: 'agent',
    signIn: 'device-code',
    codePaste: null,
    apiKey: {
      get placeholder() {
        return t('models.engine.pasteApiKey')
      },
      get hint() {
        return t('models.engine.codex.keyHint')
      },
    },
    onDeviceCommand: 'codex login',
    reportsStatus: true,
    chat: false,
    order: 2,
  },
  copilot: {
    id: 'copilot',
    label: 'GitHub Copilot',
    signedInLabel: 'GitHub Copilot',
    subtitle: 'GitHub Copilot CLI',
    addLabel: 'GitHub Copilot',
    addPlaceholder: 'GitHub Copilot',
    get addNote() {
      return t('models.engine.copilot.addNote')
    },
    icon: null,
    storage: 'agent',
    signIn: 'device-code',
    codePaste: null,
    apiKey: {
      get placeholder() {
        return t('models.engine.copilot.keyPlaceholder')
      },
      get hint() {
        return t('models.engine.copilot.keyHint')
      },
    },
    onDeviceCommand: 'copilot login',
    reportsStatus: true,
    chat: false,
    order: 3,
  },
  kiro: {
    id: 'kiro',
    label: 'Kiro',
    signedInLabel: 'Kiro',
    subtitle: 'Kiro CLI',
    addLabel: 'Kiro',
    addPlaceholder: 'Kiro',
    get addNote() {
      return t('models.engine.kiro.addNote')
    },
    icon: null,
    storage: 'agent',
    signIn: 'device-code',
    codePaste: null,
    apiKey: {
      get placeholder() {
        return t('models.engine.pasteApiKey')
      },
      get hint() {
        return t('models.engine.kiro.keyHint')
      },
    },
    onDeviceCommand: 'kiro-cli login',
    reportsStatus: true,
    chat: false,
    order: 4,
  },
  auggie: {
    id: 'auggie',
    label: 'Auggie',
    signedInLabel: 'Auggie',
    subtitle: 'Auggie CLI',
    addLabel: 'Auggie',
    addPlaceholder: 'Auggie',
    get addNote() {
      return t('models.engine.auggie.addNote')
    },
    icon: null,
    storage: 'agent',
    signIn: 'code-paste',
    codePaste: {
      get placeholder() {
        return t('models.engine.auggie.codePlaceholder')
      },
      get hint() {
        return t('models.engine.auggie.hint')
      },
      acceptsUrl: false,
      acceptsJson: true,
    },
    apiKey: {
      get placeholder() {
        return t('models.engine.auggie.keyPlaceholder')
      },
      get hint() {
        return t('models.engine.auggie.keyHint')
      },
    },
    onDeviceCommand: 'auggie auth login',
    reportsStatus: true,
    chat: false,
    order: 5,
  },
  grok: {
    id: 'grok',
    label: 'Grok Build',
    signedInLabel: 'Grok Build',
    subtitle: 'Grok Build CLI',
    addLabel: 'Grok Build',
    addPlaceholder: 'Grok Build',
    get addNote() {
      return t('models.engine.grok.addNote')
    },
    icon: null,
    storage: 'agent',
    signIn: 'device-code',
    codePaste: null,
    apiKey: {
      get placeholder() {
        return t('models.engine.pasteApiKey')
      },
      get hint() {
        return t('models.engine.grok.keyHint')
      },
    },
    onDeviceCommand: 'grok login',
    reportsStatus: false,
    chat: true,
    order: 6,
  },
  antigravity: {
    id: 'antigravity',
    label: 'Antigravity',
    signedInLabel: 'Antigravity',
    subtitle: 'Antigravity CLI (agy)',
    addLabel: 'Antigravity',
    addPlaceholder: 'Antigravity',
    get addNote() {
      return t('models.engine.antigravity.addNote')
    },
    icon: null,
    storage: 'agent',
    signIn: 'code-paste',
    codePaste: {
      get placeholder() {
        return t('models.engine.antigravity.codePlaceholder')
      },
      get hint() {
        return t('models.engine.antigravity.hint')
      },
      acceptsUrl: true,
      acceptsJson: false,
    },
    apiKey: null,
    onDeviceCommand: 'agy acp --login',
    reportsStatus: true,
    chat: true,
    order: 7,
  },
  opencode: {
    id: 'opencode',
    label: 'OpenCode',
    signedInLabel: 'OpenCode',
    subtitle: 'OpenCode CLI',
    addLabel: 'OpenCode',
    addPlaceholder: 'OpenCode',
    get addNote() {
      return t('models.engine.opencode.addNote')
    },
    icon: null,
    storage: 'agent',
    signIn: 'on-device',
    codePaste: null,
    apiKey: null,
    onDeviceCommand: 'opencode auth login',
    reportsStatus: false,
    chat: false,
    order: 9,
  },
  pi: {
    id: 'pi',
    label: 'Pi',
    signedInLabel: 'Pi',
    subtitle: 'Pi coding agent',
    addLabel: 'Pi',
    addPlaceholder: 'Pi',
    get addNote() {
      return t('models.engine.pi.addNote')
    },
    icon: null,
    storage: 'agent',
    signIn: 'on-device',
    codePaste: null,
    apiKey: null,
    onDeviceCommand: 'pi',
    onDeviceThen: '/login',
    reportsStatus: false,
    chat: false,
    order: 10,
  },
}

export const SUBSCRIPTION_ENGINE_LIST: readonly SubscriptionEngineSpec[] =
  SUBSCRIPTION_ENGINE_IDS.map((id) => SUBSCRIPTION_ENGINES[id])

export const AGENT_ENGINE_SPECS: readonly SubscriptionEngineSpec[] =
  SUBSCRIPTION_ENGINE_LIST.filter((spec) => spec.storage === 'agent')

export function isSubscriptionEngine(value: unknown): value is SubscriptionEngine {
  return typeof value === 'string' && SUBSCRIPTION_ENGINE_IDS.includes(value as SubscriptionEngine)
}

export function subscriptionEngineSpec(engine: SubscriptionEngine): SubscriptionEngineSpec {
  return SUBSCRIPTION_ENGINES[engine]
}

export function isAgentStorageEngine(
  engine: SubscriptionEngine | null | undefined,
): engine is DeviceSignInEngine {
  return engine !== undefined && engine !== null && SUBSCRIPTION_ENGINES[engine].storage === 'agent'
}

type SubscriptionEngineAccount = Omit<Extract<Account, { kind: 'subscription' }>, 'engine'> & {
  readonly engine: SubscriptionEngine
}

export type SubscriptionAccount =
  Exclude<Account, { kind: 'subscription' }> | SubscriptionEngineAccount

export type SubscriptionProvider = 'chatgpt' | SubscriptionEngine | HttpProvider

export type SubscriptionRingTone = 'ok' | 'warn' | 'muted'

type SubscriptionStatusPresentation = {
  readonly tone: SubscriptionRingTone
  readonly label: string
}

export type ServerAccountEntry = {
  readonly serverId: string
  readonly deviceName: string
  readonly account: SubscriptionAccount
  readonly identity?: string | null
  readonly usage?: number | null
  readonly cli?: EngineCliState
}

export type SubscriptionUsageWindow = {
  readonly id: string
  readonly label: string
  readonly usedPercent: number
  readonly resetsAt: number | null
}

export type SubscriptionDeviceState = {
  readonly serverId: string
  readonly deviceName: string
  readonly accountId: string
  readonly status: SubscriptionAccount['status']
  readonly tone: SubscriptionRingTone
  readonly statusLabel: string
  readonly error: string | null
  readonly skipUntil: string | null
  readonly usage: number | null
  readonly usageWindows: readonly SubscriptionUsageWindow[]
  readonly action: 'sign-in' | 'sign-out' | 'remove' | null
  readonly engine: SubscriptionEngine | null
  readonly canTest: boolean
  readonly canUseApiKey: boolean
  readonly signingIn: boolean
  readonly signIn: DeviceSignIn | null
  readonly notice: SignInNoticeText | null
  readonly planShared: boolean | null
  readonly usageUrl: string | null
  readonly cli: EngineCliState | null
}

export type SubscriptionAccountGroup = {
  readonly key: string
  readonly kind: SubscriptionAccount['kind']
  readonly provider: SubscriptionProvider
  readonly providerLabel: string
  readonly label: string
  readonly identity: string | null
  readonly perDevice: boolean
  readonly tone: SubscriptionRingTone
  readonly statusLabel: string
  readonly usage: number | null
  readonly usageResetsAt: number | null
  readonly devices: readonly SubscriptionDeviceState[]
}

export type ConnectedServerSummary = {
  readonly serverId: string
  readonly deviceName: string
  readonly url: string
  readonly connected: boolean
}

export type SubscriptionsSnapshot = {
  readonly servers: readonly ConnectedServerSummary[]
  readonly entries: readonly ServerAccountEntry[]
  readonly accounts: readonly SubscriptionAccountGroup[]
  readonly signingIn: readonly SignInProgress[]
  readonly notices: readonly SignInNotice[]
}

export type SubscriptionActionInput = {
  readonly serverId: string
  readonly accountId: string
  readonly engine?: SubscriptionEngine
  readonly intent?: 'remove' | 'install'
}

export type SignInPhase =
  | { readonly phase: 'preparing' }
  | { readonly phase: 'downloading' }
  | { readonly phase: 'waiting-for-code'; readonly url: string }
  | { readonly phase: 'waiting-for-browser'; readonly url: string; readonly code?: string }
  | { readonly phase: 'on-device'; readonly message?: string; readonly command?: string }
  | {
      readonly phase: 'not-installed'
      readonly details: string
      readonly command: string | null
      readonly failure?: { readonly text: string; readonly url?: string }
    }
  | { readonly phase: 'installing' }
  | { readonly phase: 'verifying' }
  | { readonly phase: 'done' }
  | { readonly phase: 'failed'; readonly reason: string }

type DeviceSignIn = {
  readonly phase: SignInPhase | null
  readonly startedAt: number | null
}

export type SignInProgress = SubscriptionActionInput & Partial<DeviceSignIn>

export type SignInRowView = {
  readonly text: string
  readonly panel: 'code' | 'device-code' | 'on-device' | 'not-installed' | null
  readonly url: string | null
  readonly code: string | null
  readonly message: string | null
}

const NO_PANEL = { panel: null, url: null, code: null, message: null } as const

export function waitsOnPerson(phase: SignInPhase | null | undefined): boolean {
  return phase?.phase === 'on-device' || phase?.phase === 'not-installed'
}

export function onDeviceStepText(engine: SubscriptionEngine, device: string): string {
  const spec = subscriptionEngineSpec(engine)
  return spec.onDeviceThen
    ? t('models.signIn.onDeviceRunThen', { device, next: spec.onDeviceThen })
    : t('models.signIn.onDeviceRun', { device })
}

export function signInRowView(phase: SignInPhase | null): SignInRowView {
  if (!phase) return { text: t('models.signIn.finishInBrowser'), ...NO_PANEL }
  switch (phase.phase) {
    case 'preparing':
      return { text: t('models.signIn.preparing'), ...NO_PANEL }
    case 'downloading':
      return { text: t('models.signIn.downloading'), ...NO_PANEL }
    case 'waiting-for-code':
      return {
        text: t('models.signIn.waitingForCode'),
        panel: 'code',
        url: phase.url,
        code: null,
        message: null,
      }
    case 'waiting-for-browser':
      return {
        text: t('models.signIn.waitingForBrowser'),
        panel: 'device-code',
        url: phase.url,
        code: phase.code ?? null,
        message: null,
      }
    case 'on-device':
      return {
        text: t('models.signIn.onDevice'),
        panel: 'on-device',
        url: null,
        code: phase.command ?? null,
        message: phase.message ?? null,
      }
    case 'not-installed':
      return {
        text: t('models.signIn.notInstalled'),
        panel: 'not-installed',
        url: phase.failure?.url ?? null,
        code: phase.command,
        message: phase.failure?.text ?? null,
      }
    case 'installing':
      return { text: t('models.signIn.installing'), ...NO_PANEL }
    case 'verifying':
      return { text: t('models.signIn.checking'), ...NO_PANEL }
    case 'done':
      return { text: t('models.status.signedIn'), ...NO_PANEL }
    case 'failed':
      return { text: phase.reason, ...NO_PANEL }
  }
}

export function formatElapsed(ms: number): string {
  return t('models.elapsedSeconds', { count: Math.max(0, Math.floor(ms / 1000)) })
}

type SignInRetry = 'sign-in' | 'test'

export type SignInNoticeText = {
  readonly tone: 'ok' | 'error'
  readonly text: string
  readonly retry?: SignInRetry
  readonly reason?: ChatGptFailureReason
  readonly detail?: string
}

const CHATGPT_FAILURE_REASONS = [
  'cancelled',
  'timeout',
  'declined',
  'planNotShared',
  'planNotEligible',
  'callback',
  'client',
  'tokenRequest',
  'tokenResponse',
  'idToken',
  'issuer',
  'save',
  'unknown',
] as const

export type ChatGptFailureReason = (typeof CHATGPT_FAILURE_REASONS)[number]

export function chatgptFailureText(reason: ChatGptFailureReason, detail?: string): string {
  const text = t(`models.chatgpt.failed.${reason}`)
  if (detail === undefined || detail.trim() === '') return text
  return t('models.chatgpt.failed.withDetail', { reason: text, detail })
}

export function noticeText(notice: SignInNoticeText): string {
  return notice.reason ? chatgptFailureText(notice.reason, notice.detail) : notice.text
}

export function actionErrorText(result: {
  readonly error: string
  readonly reason?: ChatGptFailureReason
  readonly detail?: string
}): string {
  return result.reason ? chatgptFailureText(result.reason, result.detail) : result.error
}

export type SignInNotice = SubscriptionActionInput & SignInNoticeText

export type SubscriptionCodeInput = SubscriptionActionInput & {
  readonly code: string
}

export type SubscriptionKeyInput = SubscriptionActionInput & {
  readonly apiKey: string
}

export type SubscriptionRenameInput = SubscriptionActionInput & {
  readonly label: string
}

export const ACCOUNT_LABEL_MAX = 200

export type AddSubscriptionInput =
  | {
      readonly serverId: string
      readonly kind: 'api-key'
      readonly id: string
      readonly label: string
      readonly provider: HttpProvider
      readonly apiKey: string
      readonly baseUrl?: string | null
    }
  | {
      readonly serverId: string
      readonly kind: 'subscription'
      readonly id: string
      readonly label: string
      readonly engine: SubscriptionEngine
    }
  | {
      readonly serverId: string
      readonly kind: 'chatgpt'
      readonly id: string
      readonly label: string
    }

export type SubscriptionActionResult =
  | { readonly ok: true; readonly message?: string }
  | {
      readonly ok: false
      readonly error: string
      readonly onRow?: boolean
      readonly reason?: ChatGptFailureReason
      readonly detail?: string
    }

export interface SubscriptionsApi {
  snapshot(): Promise<SubscriptionsSnapshot>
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
}

export const SUBSCRIPTIONS_CHANNELS = {
  snapshot: 'subscriptions:snapshot',
  changed: 'subscriptions:changed',
  signIn: 'subscriptions:sign-in',
  signOut: 'subscriptions:sign-out',
  test: 'subscriptions:test',
  add: 'subscriptions:add',
  cancel: 'subscriptions:cancel',
  submitCode: 'subscriptions:submit-code',
  submitKey: 'subscriptions:submit-key',
  check: 'subscriptions:check',
  rename: 'subscriptions:rename',
} as const

const CLAUDE_SIGN_IN_CODE = /^[A-Za-z0-9_#.~-]{8,512}$/
const PASTE_SIGN_IN_CODE = /^[!-~]{8,2048}$/
export const SIGN_IN_CODE_MAX = 4096

function signInJsonOf(code: string): Record<string, unknown> | null {
  if (code.length > SIGN_IN_CODE_MAX) return null
  try {
    const parsed: unknown = JSON.parse(code)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

export function signInJsonSecrets(code: string): string[] {
  return Object.values(signInJsonOf(code) ?? {})
    .filter((value): value is string => typeof value === 'string' && value.length >= 8)
    .sort((a, b) => b.length - a.length)
}

export function isSignInCodeFor(engine: SubscriptionEngine, code: string): boolean {
  const paste = subscriptionEngineSpec(engine).codePaste
  if (paste?.acceptsJson) return signInJsonOf(code) !== null
  return paste?.acceptsUrl ? PASTE_SIGN_IN_CODE.test(code) : CLAUDE_SIGN_IN_CODE.test(code)
}

const CHATGPT_USAGE_URL = 'https://chatgpt.com/#settings/Usage'

export const EMPTY_SUBSCRIPTIONS_SNAPSHOT: SubscriptionsSnapshot = {
  servers: [],
  entries: [],
  accounts: [],
  signingIn: [],
  notices: [],
}

const HTTP_PROVIDER_NAMES: Record<Exclude<HttpProvider, 'openai-compatible'>, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  google: 'Google',
  xai: 'xAI',
  openrouter: 'OpenRouter',
}

function httpProviderName(provider: HttpProvider): string {
  return provider === 'openai-compatible'
    ? t('models.provider.openaiCompatible')
    : HTTP_PROVIDER_NAMES[provider]
}

const HTTP_PROVIDER_ORDER: Record<HttpProvider, number> = {
  openai: 100,
  anthropic: 101,
  google: 102,
  xai: 103,
  openrouter: 104,
  'openai-compatible': 105,
}

function providerOrderOf(provider: SubscriptionProvider): number {
  if (provider === 'chatgpt') return 0
  if (isSubscriptionEngine(provider)) return subscriptionEngineSpec(provider).order
  return HTTP_PROVIDER_ORDER[provider]
}

const TONE_PRIORITY: Record<SubscriptionRingTone, number> = {
  warn: 2,
  ok: 1,
  muted: 0,
}

const EMAIL_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i

export function extractAccountEmail(text: string): string | null {
  const match = EMAIL_PATTERN.exec(text)
  return match ? match[0].toLowerCase() : null
}

export function clampUsage(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  if (value <= 0) return 0
  if (value >= 1) return 1
  return value
}

export function usageWindowsOf(
  account: Pick<SubscriptionAccount, 'usage'>,
  now: number,
): SubscriptionUsageWindow[] {
  const windows: SubscriptionUsageWindow[] = []
  for (const window of account.usage?.windows ?? []) {
    if (!Number.isFinite(window.usedPercent)) continue
    const resetsAt = window.resetsAt === null ? null : Date.parse(window.resetsAt)
    if (resetsAt !== null && (!Number.isFinite(resetsAt) || resetsAt <= now)) continue
    windows.push({
      id: window.id,
      label: window.label,
      usedPercent: Math.min(100, Math.max(0, window.usedPercent)),
      resetsAt,
    })
  }
  return windows
}

export function fullestUsageWindow(
  windows: readonly SubscriptionUsageWindow[],
): SubscriptionUsageWindow | null {
  let fullest: SubscriptionUsageWindow | null = null
  for (const window of windows) {
    if (fullest === null || window.usedPercent > fullest.usedPercent) fullest = window
  }
  return fullest
}

export function providerOfAccount(account: SubscriptionAccount): SubscriptionProvider {
  if (account.kind === 'chatgpt') return 'chatgpt'
  if (account.kind === 'subscription') return account.engine
  return account.provider
}

export function providerLabelOf(account: SubscriptionAccount): string {
  if (account.kind === 'chatgpt') return 'ChatGPT'
  if (account.kind === 'subscription') return subscriptionEngineSpec(account.engine).label
  return t('models.provider.apiKeyLabel', { provider: httpProviderName(account.provider) })
}

export function providerSubtitleOf(provider: SubscriptionProvider, fallback: string): string {
  return isSubscriptionEngine(provider) ? subscriptionEngineSpec(provider).subtitle : fallback
}

export function accountKindLabel(account: SubscriptionAccount): string {
  if (account.kind === 'chatgpt') return t('models.kind.chatgptPlan')
  if (account.kind === 'subscription') {
    return t('models.kind.engineSubscription', { provider: providerLabelOf(account) })
  }
  return providerLabelOf(account)
}

const KIND_ORDER: Record<Account['kind'], number> = { chatgpt: 0, subscription: 1, 'api-key': 2 }

export function accountKindOrder(account: SubscriptionAccount | undefined): number {
  return account ? KIND_ORDER[account.kind] : 3
}

export function statusPresentation(
  account: Pick<SubscriptionAccount, 'kind' | 'status'> & { readonly engine?: SubscriptionEngine },
): SubscriptionStatusPresentation {
  if (account.kind === 'chatgpt') {
    switch (account.status) {
      case 'signed-in':
        return { tone: 'ok', label: t('models.status.signedIn') }
      case 'needs-sign-in':
        return { tone: 'warn', label: t('models.status.needsSignIn') }
      case 'plan-sharing-not-granted':
        return { tone: 'warn', label: t('models.status.planSharingNotGranted') }
      case 'usage-limit-reached':
        return { tone: 'warn', label: t('models.status.usageLimitReached') }
      case 'signed-out':
        return { tone: 'muted', label: t('models.status.signedOut') }
    }
  }
  if (account.kind === 'subscription') {
    if (
      account.status !== 'signed-in' &&
      account.status !== 'usage-limit-reached' &&
      account.engine &&
      !subscriptionEngineSpec(account.engine).reportsStatus
    ) {
      return {
        tone: 'muted',
        label: t('models.status.notReported', {
          engine: subscriptionEngineSpec(account.engine).label,
        }),
      }
    }
    switch (account.status) {
      case 'signed-in':
        return { tone: 'ok', label: t('models.status.signedIn') }
      case 'needs-sign-in':
        return { tone: 'warn', label: t('models.status.needsSignIn') }
      case 'usage-limit-reached':
        return { tone: 'warn', label: t('models.status.usageLimitReached') }
      case 'signed-out':
        return { tone: 'muted', label: t('models.status.signedOut') }
    }
  }
  switch (account.status) {
    case 'ok':
      return { tone: 'ok', label: t('models.status.ok') }
    case 'needs-sign-in':
      return { tone: 'warn', label: t('models.status.needsSignIn') }
    case 'unusable':
      return { tone: 'warn', label: t('models.status.unusable') }
    case 'unknown':
      return { tone: 'muted', label: t('models.status.unknown') }
  }
  return { tone: 'muted', label: t('models.status.unknown') }
}

export function deviceActionOf(
  account: SubscriptionAccount,
): 'sign-in' | 'sign-out' | 'remove' | null {
  if (account.kind === 'chatgpt') {
    return account.status === 'signed-in' || account.status === 'usage-limit-reached'
      ? 'sign-out'
      : 'sign-in'
  }
  if (account.kind === 'subscription') {
    const spec = subscriptionEngineSpec(account.engine)
    if (spec.storage === 'agent') {
      if (account.status === 'signed-in' || account.status === 'usage-limit-reached') return null
      return spec.signIn === 'api-key-only' ? null : 'sign-in'
    }
    return account.status === 'signed-in' || account.status === 'usage-limit-reached'
      ? 'sign-out'
      : 'sign-in'
  }
  return 'remove'
}

function accountIdentityOf(entry: ServerAccountEntry): string | null {
  const explicit = entry.identity?.trim()
  if (explicit) return explicit.toLowerCase()
  return extractAccountEmail(entry.account.label)
}

function providerBucket(account: SubscriptionAccount): string {
  if (account.kind === 'chatgpt') return 'chatgpt'
  if (account.kind === 'subscription') return `subscription:${account.engine}`
  return `api-key:${account.provider}${account.baseUrl ? `:${account.baseUrl}` : ''}`
}

function aggregateTone(devices: readonly SubscriptionDeviceState[]): SubscriptionRingTone {
  let best: SubscriptionRingTone = 'muted'
  for (const device of devices) {
    if (TONE_PRIORITY[device.tone] > TONE_PRIORITY[best]) best = device.tone
  }
  return best
}

function aggregateStatusLabel(
  devices: readonly SubscriptionDeviceState[],
  tone: SubscriptionRingTone,
): string {
  const first = devices[0]
  if (!first) return t('models.status.unknown')
  if (devices.every((device) => device.statusLabel === first.statusLabel)) {
    return first.statusLabel
  }
  const matching = devices.find((device) => device.tone === tone)
  return matching ? matching.statusLabel : first.statusLabel
}

function aggregateUsage(devices: readonly SubscriptionDeviceState[]): number | null {
  let peak: number | null = null
  for (const device of devices) {
    if (device.usage === null) continue
    peak = peak === null ? device.usage : Math.max(peak, device.usage)
  }
  return peak
}

function aggregateUsageReset(
  devices: readonly SubscriptionDeviceState[],
  usage: number | null,
): number | null {
  if (usage === null) return null
  const device = devices.find((candidate) => candidate.usage === usage)
  const fullest = device ? fullestUsageWindow(device.usageWindows) : null
  return fullest !== null && fullest.usedPercent / 100 === usage ? fullest.resetsAt : null
}

function planSharedOf(account: SubscriptionAccount): boolean | null {
  if (account.kind !== 'chatgpt') return null
  if (account.status === 'plan-sharing-not-granted') return false
  if (account.status === 'signed-in' || account.status === 'usage-limit-reached') return true
  return null
}

function normalizedEngine(
  engine: SubscriptionEngine | null | undefined,
): DeviceSignInEngine | undefined {
  return isAgentStorageEngine(engine) ? engine : undefined
}

export function groupSubscriptions(
  entries: readonly ServerAccountEntry[],
  signingIn: readonly SignInProgress[] = [],
  notices: readonly SignInNotice[] = [],
  now: number = Date.now(),
): SubscriptionAccountGroup[] {
  const buckets = new Map<
    string,
    {
      kind: SubscriptionAccount['kind']
      provider: SubscriptionProvider
      providerLabel: string
      label: string
      identity: string | null
      perDevice: boolean
      devices: SubscriptionDeviceState[]
    }
  >()

  for (const entry of entries) {
    const { account } = entry
    const identity = accountIdentityOf(entry)
    const bucket = providerBucket(account)
    const key =
      identity !== null
        ? `${bucket}::identity:${identity}`
        : `${bucket}::device:${entry.serverId}:${account.id}`
    const engine = account.kind === 'subscription' ? account.engine : null
    const spec = engine ? subscriptionEngineSpec(engine) : null
    const entryEngine = normalizedEngine(engine)
    const sameAccount = (input: SubscriptionActionInput) =>
      input.serverId === entry.serverId &&
      input.accountId === account.id &&
      normalizedEngine(input.engine) === entryEngine
    const progress = signingIn.find(sameAccount)
    const pending = progress !== undefined
    const notice = notices.find(sameAccount)
    const presentation =
      pending && !waitsOnPerson(progress?.phase)
        ? { tone: 'muted' as const, label: t('models.status.signingIn') }
        : statusPresentation(account)
    const signedInAs =
      !pending &&
      account.kind === 'subscription' &&
      (account.engine === 'antigravity' || account.engine === 'claude') &&
      account.status === 'signed-in'
        ? entry.identity?.trim() || null
        : null
    const redundantOk =
      notice?.tone === 'ok' &&
      account.kind === 'subscription' &&
      account.engine === 'antigravity' &&
      account.status === 'signed-in'
    const usageWindows = usageWindowsOf(account, now)
    const fullest = fullestUsageWindow(usageWindows)
    const deviceState: SubscriptionDeviceState = {
      serverId: entry.serverId,
      deviceName: entry.deviceName,
      accountId: account.id,
      status: account.status,
      tone: presentation.tone,
      statusLabel: signedInAs
        ? t('models.status.signedInAs', { identity: signedInAs })
        : presentation.label,
      error: account.error,
      skipUntil: account.skipUntil,
      usage: clampUsage(entry.usage ?? (fullest === null ? null : fullest.usedPercent / 100)),
      usageWindows,
      action: deviceActionOf(account),
      engine,
      canTest: account.kind === 'api-key',
      canUseApiKey: spec !== null && spec.apiKey !== null && account.status !== 'signed-in',
      signingIn: pending,
      signIn: progress
        ? { phase: progress.phase ?? null, startedAt: progress.startedAt ?? null }
        : null,
      notice:
        notice && !redundantOk
          ? {
              tone: notice.tone,
              text: noticeText(notice),
              ...(notice.retry ? { retry: notice.retry } : {}),
              ...(notice.reason ? { reason: notice.reason } : {}),
            }
          : null,
      planShared: planSharedOf(account),
      usageUrl: account.kind === 'chatgpt' ? CHATGPT_USAGE_URL : null,
      cli: entry.cli ?? null,
    }
    const existing = buckets.get(key)
    if (existing) {
      const sameDevice = existing.devices.findIndex(
        (candidate) =>
          candidate.serverId === deviceState.serverId &&
          candidate.accountId === deviceState.accountId,
      )
      if (sameDevice >= 0) existing.devices[sameDevice] = deviceState
      else existing.devices.push(deviceState)
    } else {
      buckets.set(key, {
        kind: account.kind,
        provider: providerOfAccount(account),
        providerLabel: providerLabelOf(account),
        label: account.label,
        identity,
        perDevice: identity === null,
        devices: [deviceState],
      })
    }
  }

  return [...buckets.entries()]
    .map(([key, group]): SubscriptionAccountGroup => {
      const devices = [...group.devices].sort(
        (a, b) =>
          a.deviceName.localeCompare(b.deviceName) ||
          a.serverId.localeCompare(b.serverId) ||
          a.accountId.localeCompare(b.accountId),
      )
      const tone = aggregateTone(devices)
      const usage = aggregateUsage(devices)
      return {
        key,
        kind: group.kind,
        provider: group.provider,
        providerLabel: group.providerLabel,
        label: group.label,
        identity: group.identity,
        perDevice: group.perDevice,
        tone,
        statusLabel: aggregateStatusLabel(devices, tone),
        usage,
        usageResetsAt: aggregateUsageReset(devices, usage),
        devices,
      }
    })
    .sort(
      (a, b) =>
        providerOrderOf(a.provider) - providerOrderOf(b.provider) ||
        a.label.localeCompare(b.label) ||
        a.key.localeCompare(b.key),
    )
}

export function buildSubscriptionsSnapshot(
  servers: readonly ConnectedServerSummary[],
  entries: readonly ServerAccountEntry[],
  signingIn: readonly SignInProgress[] = [],
  notices: readonly SignInNotice[] = [],
  now: number = Date.now(),
): SubscriptionsSnapshot {
  return {
    servers: [...servers],
    entries: [...entries],
    accounts: groupSubscriptions(entries, signingIn, notices, now),
    signingIn: [...signingIn],
    notices: [...notices],
  }
}

function isAgentEngineProvider(provider: SubscriptionProvider): boolean {
  return isSubscriptionEngine(provider) && subscriptionEngineSpec(provider).storage === 'agent'
}

function isPlan(group: SubscriptionAccountGroup): boolean {
  return (
    group.kind === 'chatgpt' ||
    (group.kind === 'subscription' && !isAgentEngineProvider(group.provider))
  )
}

export function needsBackupAccount(groups: readonly SubscriptionAccountGroup[]): boolean {
  return groups.some(
    (group) =>
      isPlan(group) &&
      !groups.some(
        (other) =>
          other.key !== group.key &&
          !isAgentEngineProvider(other.provider) &&
          (other.kind === 'api-key' || other.provider !== group.provider),
      ),
  )
}

export function formatUsagePercent(usage: number | null): string | null {
  if (usage === null) return null
  return t('models.usage.percentUsed', { percent: Math.round(usage * 100) })
}

export function subscriptionAriaLabel(group: SubscriptionAccountGroup): string {
  const usage = formatUsagePercent(group.usage)
  const deviceSummary = group.devices
    .map((device) => `${device.deviceName}: ${device.statusLabel}`)
    .join(', ')
  const title =
    group.label.toLowerCase() === group.providerLabel.toLowerCase()
      ? group.label
      : `${group.providerLabel} ${group.label}`
  const parts = [title, usage ?? group.statusLabel, deviceSummary]
  return parts.join(', ')
}
