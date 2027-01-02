import {
  createHash,
  createPublicKey,
  randomBytes,
  randomUUID,
  verify,
  type KeyObject,
} from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { VOICE_CALL_TEAM_FEATURE } from '../../shared/voice'
import {
  applyOps,
  createScreen,
  DEFAULT_CELL,
  decodeFrame,
  diffScreens,
  encodeFrame,
  type ScreenState,
} from '@chaeyn/classify-protocol/terminal-state'
import {
  COMMENT_QUOTE_MAX,
  COMMENT_TEXT_MAX,
  MESSAGE_COMMENTS_MAX,
  contentDispositionInline,
  decodeMediaName,
  engineName,
  helloSignedText,
  MEDIA_DEVICE_HEADER,
  MEDIA_EXPIRES_HEADER,
  MEDIA_NAME_HEADER,
  MEDIA_PART_BYTES,
  MEDIA_SIGNATURE_HEADER,
  MEDIA_SIZE_HEADER,
  MEDIA_UPLOADS_PATH,
  MEDIA_URL_TTL_SECONDS,
  mediaSignedText,
  type MediaSignedMethod,
  nfc,
  pairRequest,
  parse,
  decodeVoiceCallAudioFrame,
  encodeVoiceCallAudioFrame,
  parseJson,
  parseRequestFrame,
  parseVoiceCallClientFrame,
  PROTOCOL_VERSION,
  TEAM_MEMBER_LIMIT,
  VOICE_CALL_AUDIO_KIND_SPEECH,
  VOICE_CALL_FEATURE,
  type Account,
  type Agent,
  type Approval,
  type DraftPreview,
  type Elicitation,
  type ElicitationState,
  type Attachment,
  type Bot,
  type Machine,
  type MachinePart,
  type BotAppearance,
  type BotFile,
  type BotTeam,
  type CatalogPlugin,
  type ClientPrefs,
  type CommentInput,
  type Connection,
  type ConnectionTool,
  type Connector,
  type ConnectInfo,
  type Conversation,
  type Device,
  type DeviceRequestName,
  type ErrorCode,
  type EventFrame,
  type Message,
  type MessageComment,
  type ModelInfo,
  type ModelList,
  type Move,
  type MovedTo,
  type Params,
  type QueuedItem,
  type RequestFrame,
  type Result,
  type Routine,
  type RoutineRun,
  type Schedule,
  type SecretCard,
  type Settings,
  type TeamSeat,
  type VoiceCallAudioFrame,
  type VoiceCallClientFrame,
  type VoiceCallErrorCode,
  type VoiceCallServerFrame,
  type VoiceEngineState,
  type VoiceTtsVoice,
  type Turn,
  type WebSearchProvider,
  type WebSearchProviderName,
  type Worker,
  type WorkerDefault,
} from '@chaeyn/classify-protocol'
import { WebSocket, WebSocketServer } from 'ws'
import { botDisplayName } from '../../shared/botDisplayName'
import { observedText } from '../../shared/draft'
import { FakeDocuments } from '../documents/fake-documents'

const AT = '2026-01-02T03:04:05.000Z'

const FAKE_BODY_ARGUMENTS = new Set([
  'contents',
  'content',
  'text',
  'body',
  'message',
  'subject',
  'title',
  'description',
  'comment',
  'caption',
  'note',
  'prompt',
])

const FAKE_RECIPIENT_ARGUMENTS = new Set([
  'to',
  'cc',
  'bcc',
  'recipient',
  'recipients',
  'attendee',
  'attendees',
  'member',
  'members',
  'user',
  'users',
  'email',
  'emails',
])

type FakeDraftMapping = {
  readonly to: string
  readonly subject: string
  readonly body: string
}

type FakeDraftEditHook = (nextArguments: Record<string, unknown>) => {
  preview?: DraftPreview
  observed?: unknown
  recipientChanged?: boolean
}

function fakeTokenArgument(name: string): boolean {
  return /^(?:confirm|confirmation|approve|approval)?token$/i.test(name.replace(/[-_]/g, ''))
}

function fakeIdLike(name: string): boolean {
  return name === 'id' || name === 'ids' || /[_-]ids?$/i.test(name) || /(?:Id|ID)$/.test(name)
}

function fakeEditableArgument(name: string, mapping: FakeDraftMapping | null): boolean {
  if (fakeTokenArgument(name) || fakeIdLike(name) || FAKE_RECIPIENT_ARGUMENTS.has(name)) {
    return false
  }
  if (mapping !== null && (name === mapping.body || name === mapping.subject)) return true
  return FAKE_BODY_ARGUMENTS.has(name)
}

function fakeCell(value: unknown): string {
  if (value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean' || value === null)
    return String(value)
  return JSON.stringify(value)
}

function fakeTableRows(
  arguments_: Readonly<Record<string, unknown>>,
): { name: string; value: string }[] {
  return Object.keys(arguments_)
    .sort()
    .map((name) => ({ name, value: fakeCell(arguments_[name]) }))
}

function derivedDraftArguments(preview: DraftPreview): Record<string, unknown> {
  if (preview.form === 'mapped') {
    const arguments_: Record<string, unknown> = {}
    if (typeof preview.to === 'string') arguments_.to = preview.to
    if (typeof preview.subject === 'string') arguments_.subject = preview.subject
    if (typeof preview.body === 'string') arguments_.body = preview.body
    return arguments_
  }
  return Object.fromEntries(preview.rows.map((row) => [row.name, row.value]))
}

function inferMappedName(
  arguments_: Readonly<Record<string, unknown>>,
  value: string | null,
  preferred: string,
  fallbacks: readonly string[],
): string {
  if (typeof arguments_[preferred] === 'string') return preferred
  if (value !== null) {
    const matches = Object.keys(arguments_).filter(
      (name) =>
        typeof arguments_[name] === 'string' &&
        arguments_[name] === value &&
        !fakeTokenArgument(name) &&
        !fakeIdLike(name) &&
        !FAKE_RECIPIENT_ARGUMENTS.has(name),
    )
    for (const name of fallbacks) if (matches.includes(name)) return name
    if (matches.length === 1) return matches[0] ?? preferred
  }
  return preferred
}

function inferMappedMapping(
  preview: DraftPreview,
  arguments_: Record<string, unknown>,
): FakeDraftMapping {
  if (preview.form === 'mapped') {
    return {
      to: inferMappedName(arguments_, preview.to, 'to', ['to', 'recipient', 'email']),
      subject: inferMappedName(arguments_, preview.subject, 'subject', ['subject', 'title']),
      body: inferMappedName(arguments_, preview.body, 'body', [
        'body',
        'message',
        'contents',
        'content',
        'text',
      ]),
    }
  }
  return { to: 'to', subject: 'subject', body: 'body' }
}

function mappedText(arguments_: Readonly<Record<string, unknown>>, name: string): string | null {
  const value = arguments_[name]
  return typeof value === 'string' ? value : null
}

const WEB_SEARCH_FREE: Readonly<
  Record<WebSearchProviderName, Pick<WebSearchProvider, 'free' | 'dailyCap'>>
> = {
  exa: { free: 2_500, dailyCap: null },
  brave: { free: 1_000, dailyCap: null },
  tavily: { free: 1_000, dailyCap: null },
  google: { free: 5_000, dailyCap: 1_500 },
  searxng: { free: null, dailyCap: null },
}

export const FAKE_WRONG_SEARCH_KEY = 'wrong-search-key'

const FAKE_DEVICE_ENGINES: Readonly<
  Record<
    string,
    {
      readonly label: string
      readonly bin: string
      readonly url: string
      readonly userCode: string
    }
  >
> = {
  codex: {
    label: 'Codex',
    bin: 'codex',
    url: 'https://auth.openai.com/codex/device',
    userCode: 'ABCD-1234',
  },
  copilot: {
    label: 'GitHub Copilot',
    bin: 'copilot',
    url: 'https://auth.example.com/login/device',
    userCode: 'ABCD-1234',
  },
  kiro: {
    label: 'Kiro',
    bin: 'kiro-cli',
    url: 'https://auth.example.com/device?user_code=WXYZ-5678',
    userCode: 'WXYZ-5678',
  },
  grok: {
    label: 'Grok Build',
    bin: 'grok',
    url: 'https://accounts.x.ai/oauth2/device?user_code=ABCD-1234',
    userCode: 'ABCD-1234',
  },
}

const FAKE_PASTE_ENGINES = {
  antigravity: { label: 'Antigravity', command: 'agy acp --login' },
  auggie: { label: 'Auggie', command: 'auggie auth login --headless --json' },
} as const

const FAKE_ON_DEVICE_ENGINES: Readonly<Record<string, { label: string; command: string }>> = {
  opencode: { label: 'OpenCode', command: 'opencode auth login' },
  pi: { label: 'Pi', command: 'pi, then /login' },
}

function fakeDeviceEngineMeta(engine: string) {
  return (
    FAKE_DEVICE_ENGINES[engine] ?? {
      label: engine,
      bin: engine,
      url: `https://auth.example.com/${engine}/device`,
      userCode: 'ABCD-1234',
    }
  )
}

export function testBot(id: string, name = `Bot ${id}`): { bot: Bot; conversation: Conversation } {
  return {
    bot: {
      id,
      name,
      appearance: { emoji: '🤖', role: 'Helper' },
      orchestrator: false,
      chain: [],
      effort: null,
      permission: null,
      allowlist: [],
      device: null,
      createdAt: AT,
      checkIn: null,
    },
    conversation: {
      id: `${id}-main`,
      bot: id,
      kind: 'main',
      title: null,
      model: null,
      effort: null,
      permission: null,
      lastSeq: 0,
      readSeq: 0,
      unread: 0,
      lastAt: null,
      preview: null,
    },
  }
}

export const SONNET: ModelInfo = {
  id: 'claude-sonnet',
  label: 'Claude Sonnet',
  efforts: ['low', 'high'],
  contextWindow: null,
  images: true,
}

export function testApiAccount(
  id: string,
  label: string,
  status: Extract<Account, { kind: 'api-key' }>['status'] = 'ok',
): Account {
  return {
    kind: 'api-key',
    id,
    label,
    status,
    provider: 'anthropic',
    baseUrl: null,
    skipUntil: null,
    error: null,
  }
}

export function testWorker(id: string, bot: string, change: Partial<Worker> = {}): Worker {
  return {
    id,
    bot,
    conversation: `${bot}-main`,
    turn: null,
    kind: 'local-agent',
    engine: 'claude',
    prompt: `Work on ${id}`,
    status: 'running',
    title: `Worker ${id}`,
    progress: null,
    activity: null,
    stopRequested: false,
    seen: true,
    device: null,
    folder: null,
    placement: null,
    tmux: null,
    transcript: null,
    capabilities: ['steer', 'stop', 'rerun', 'terminal'],
    links: null,
    startedAt: AT,
    updatedAt: AT,
    ...change,
  }
}

export function testTool(name: string, change: Partial<ConnectionTool> = {}): ConnectionTool {
  return {
    name,
    title: name.replace(/_/g, ' '),
    description: `Synthetic ${name} tool`,
    inputSchema: { type: 'object' },
    effect: 'read',
    definitionHash: createHash('sha256').update(name).digest('hex'),
    ...change,
  }
}

export function testConnection(
  connector: string,
  label: string,
  change: Partial<Connection> = {},
): Connection {
  return {
    id: `${connector}-${label}`,
    connector,
    label,
    state: 'connected',
    detail: null,
    issuer: null,
    clientId: null,
    scopes: [],
    settings: [],
    notes: '',
    tools: [testTool('search'), testTool('send_message', { effect: 'send' })],
    toolsFetchedAt: AT,
    lastError: null,
    createdAt: AT,
    ...change,
  }
}

export function testCatalogPlugin(id: string, change: Partial<CatalogPlugin> = {}): CatalogPlugin {
  const summary = change.summary ?? id
  return {
    id,
    title: change.title ?? id,
    summary,
    version: change.version ?? '1.0.0',
    installed: change.installed ?? false,
    icon: change.icon ?? id,
    category: change.category ?? 'more',
    developer: change.developer ?? '',
    website: change.website ?? '',
    description: change.description ?? summary,
    recommended: change.recommended ?? false,
    skills: change.skills ?? [],
    connectors: change.connectors ?? [],
  }
}

export function testConnector(id: string, change: Partial<Connector> = {}): Connector {
  return {
    id,
    title: id.charAt(0).toUpperCase() + id.slice(1),
    plugin: null,
    target: { transport: 'http', url: `https://${id}.example.com/mcp` },
    auth: 'oauth',
    keyFields: [],
    guidelines: '',
    toolRules: [],
    trustReadOnly: false,
    defaultConnection: change.connections?.[0]?.id ?? null,
    enabled: true,
    connections: [],
    ...change,
  }
}

function prepareWorkerStartRequest(value: unknown): { value: unknown; withoutPstack?: boolean } {
  if (typeof value !== 'object' || value === null) return { value }
  const frame = value as { method?: unknown; params?: unknown }
  if (frame.method !== 'worker.start') return { value }
  if (typeof frame.params !== 'object' || frame.params === null) return { value }
  const params = frame.params as Record<string, unknown>
  if (typeof params.withoutPstack !== 'boolean') return { value }
  const { withoutPstack, ...rest } = params
  return { value: { ...frame, params: rest }, withoutPstack }
}

type FakeCatalogEntry = { plugin: CatalogPlugin; connectors: readonly Connector[] }

type Live = { socket: WebSocket; device: string; sent: number[] }

type Pending = { socket: WebSocket; nonce: string }

type StepStatus = Extract<Message, { kind: 'step' }>['status']

type ConnectRow = Extract<Message, { kind: 'connect' }>

type NewRow = Message extends infer M
  ? M extends Message
    ? Omit<M, 'seq' | 'createdAt' | 'replaced'>
    : never
  : never

function teamSeatOf(conversation: Conversation): TeamSeat {
  return {
    bot: conversation.bot,
    conversation: conversation.id,
    ...(conversation.model ? { model: conversation.model } : {}),
    ...(conversation.effort ? { effort: conversation.effort } : {}),
  }
}

const TERMINAL = new Set<Turn['state']>(['done', 'error', 'stopped', 'interrupted'])

function nextRun(schedule: Schedule): string | null {
  if (schedule.kind === 'once') return schedule.at
  return new Date(Date.parse(AT) + 3_600_000).toISOString()
}

export class FakeClassifyServer {
  readonly url: string
  readonly hellos: { device: string; lastSeq: number | null }[] = []
  readonly upgradeHeaders: Record<string, string | undefined>[] = []
  readonly requests: RequestFrame[] = []
  readonly codes = new Map<string, string>()
  connectInfo: ConnectInfo | null = null
  #pairingSeq = 0
  pairRequests = 0
  readonly #http: Server
  readonly #wss: WebSocketServer
  readonly #keys = new Map<string, KeyObject>()
  readonly #revoked = new Set<string>()
  readonly #bots = new Map<string, Bot>()
  readonly #conversations = new Map<string, Conversation>()
  readonly #accounts = new Map<string, Account>()
  readonly #devices = new Map<string, Device>()
  readonly #machineIds = new Map<string, string>()
  #agents: Agent[] = []
  readonly #log: EventFrame[] = []
  readonly #live = new Set<Live>()
  readonly #challenged = new Map<WebSocket, Pending>()
  readonly #asks = new Map<
    number,
    (
      answer:
        | { readonly ok: true; readonly result: unknown }
        | {
            readonly ok: false
            readonly error: { readonly code: ErrorCode; readonly message: string }
          },
    ) => void
  >()
  #nextAsk = 1
  readonly asked: {
    readonly device: string
    readonly name: DeviceRequestName
    readonly params: unknown
  }[] = []
  #seq = 0
  #trimmedThrough = 0
  dropNext = 0
  moveCheck: Result<'primary.check'> = {
    blockers: [],
    notes: [],
    signIns: [],
    secrets: { carry: true, lost: [] },
  }
  readonly moveRequests: Params<'primary.move'>[] = []
  #move: Move | null = null
  #movedTo: MovedTo | null = null
  failHello: ErrorCode | null = null
  peer: { version: string; minDesktop: string } | 'missing' | null = null
  features: readonly string[] | null = null
  pstack: unknown = null
  readonly withoutMethods = new Set<string>()
  readonly answers = new Map<string, (params: unknown) => object>()
  webSearch: WebSearchProvider[] = []
  voiceEngines: VoiceEngineState[] = [
    { engine: 'cohere-nano', backend: 'builtin', remote: false, ready: true, reason: null },
  ]
  voiceTranscript = 'Hello there'
  readonly voiceHeard: { session: string; audio: Buffer }[] = []
  readonly #voiceSessions = new Map<string, Buffer[]>()
  #voiceOpened = 0
  ttsEngines: VoiceEngineState[] = [
    { engine: 'canora-korean', backend: 'builtin', remote: false, ready: true, reason: null },
  ]
  ttsVoice: VoiceTtsVoice = 'seoyeon'
  ttsPieces: { audio: Buffer; rate: number }[] = [
    { audio: Buffer.from([1, 0, 255, 127]), rate: 44_100 },
    { audio: Buffer.from([0, 128]), rate: 44_100 },
  ]
  readonly ttsTexts: string[] = []
  readonly #ttsSessions = new Map<string, { audio: Buffer; rate: number }[]>()
  #ttsOpened = 0
  voiceExternal: { url: string; apiKey: string | null } | null = null
  voiceInstalls = 0
  ignoreHello = false
  beforeReadAnswer: (() => void) | null = null
  holdEvents = false
  readonly #heldFrames: EventFrame[] = []
  failNext: string | null = null
  failNextCode: ErrorCode = 'unavailable'
  readonly #documents = new FakeDocuments()
  #caller: WebSocket | null = null
  readonly #held = new Map<string, (() => void)[]>()
  beforeCall: ((request: RequestFrame) => void) | null = null
  onSend: ((turn: Turn) => void) | null = null
  readonly #messages = new Map<string, Message[]>()
  readonly #turns = new Map<string, Turn>()
  readonly #deleteKeys = new Map<string, string>()
  readonly #prefsKeys = new Set<string>()
  #pins: string[] = []
  #hidden: string[] = []
  #teams: BotTeam[] = []
  readonly #appearance = new Map<string, BotAppearance>()
  readonly #settingsKeys = new Map<string, Settings>()
  readonly #modelApplyKeys = new Map<string, unknown>()
  readonly #suggestionKeys = new Set<string>()
  readonly #botKeys = new Map<string, Bot>()
  readonly #teamKeys = new Map<string, string>()
  readonly #profileKeys = new Map<string, { text: string; modifiedAt: string }>()
  readonly #files = new Map<string, Map<string, { text: string; modifiedAt: string }>>()
  readonly #fileKeys = new Map<string, BotFile>()
  readonly #deviceKeys = new Map<string, Device>()
  readonly probeFailures = new Map<string, string>()
  #settings: Settings = {
    permission: 'guarded',
    effort: null,
    device: null,
    folder: null,
    resume: true,
    replySuggest: true,
    replyStyle: null,
    cleanup: {
      cacheMaxAgeDays: 7,
      cacheMaxBytes: 524_288_000,
      logsMaxAgeDays: 14,
      logsMaxBytes: 209_715_200,
      episodicRetentionDays: null,
    },
  }
  #profile: { text: string; modifiedAt: string | null } = { text: '', modifiedAt: null }
  #clock = 0
  readonly #models = new Map<string, ModelList>()
  readonly #conversationKeys = new Map<string, Conversation>()
  readonly #turnKeys = new Map<string, string>()
  readonly #reactKeys = new Set<string>()
  readonly #approvals = new Map<string, Approval>()
  readonly #elicitations = new Map<string, Elicitation>()
  readonly #approvalKeys = new Map<string, Approval>()
  readonly #approvalEditKeys = new Map<string, object>()
  readonly #draftArguments = new Map<string, Record<string, unknown>>()
  readonly #draftMappings = new Map<string, FakeDraftMapping>()
  readonly #draftEditHooks = new Map<string, FakeDraftEditHook>()
  readonly #secretValues = new Map<string, string>()
  onModelRefresh: (() => void) | null = null
  readonly #workers = new Map<string, Worker>()
  readonly #workerDefaults = new Map<string, WorkerDefault>()
  readonly #routines = new Map<string, Routine>()
  readonly #routineKeys = new Map<string, unknown>()
  readonly steers: { id: string; text: string }[] = []
  readonly terminalOpens: { workerId: string; mode: 'watch' | 'control' }[] = []
  readonly terminalStateOpens: { workerId: string; mode: 'watch' | 'control' }[] = []
  readonly terminalInputs: { workerId: string; mode: 'watch' | 'control'; data: string }[] = []
  readonly terminalResizes: { workerId: string; cols: number; rows: number }[] = []
  readonly terminalScrolls: { workerId: string; lines: number }[] = []
  terminalBanner = 'worker terminal ready\r\n'
  readonly #terminalTickets = new Map<
    string,
    { workerId: string; mode: 'watch' | 'control'; state: boolean }
  >()
  readonly #terminalSockets = new Set<WebSocket>()
  readonly voiceCallTicketsIssued: string[] = []
  readonly voiceCallOpens: { conversation: string; language: string | null }[] = []
  readonly voiceCallBots: { call: string; conversation: string; bot: string }[] = []
  readonly voiceCallInterrupts: { call: string; turn: number }[] = []
  readonly voiceCallCloses: { call: string }[] = []
  readonly voiceCallFrames: { call: string; frame: VoiceCallClientFrame }[] = []
  readonly voiceCallAudio: { call: string; frame: VoiceCallAudioFrame }[] = []
  voiceCallAutoReady = true
  voiceCallReadyError: { code: VoiceCallErrorCode; message: string } | null = null
  voiceCallRefuseTicket = false
  voiceCallConflictNext = 0
  voiceCallLegacyTeamRefusal = false
  readonly #voiceCallTickets = new Map<string, { call: string }>()
  readonly #voiceCalls = new Map<string, { call: string; conversation: string; ended: boolean }>()
  readonly #voiceCallSockets = new Map<string, WebSocket>()
  #activeVoiceCall: string | null = null
  readonly #media = new Map<string, { attachment: Attachment; bytes: Buffer }>()
  readonly #connectors = new Map<string, Connector>()
  readonly #catalog = new Map<string, FakeCatalogEntry>()
  readonly #connectorKeys = new Map<string, object>()
  readonly connectionAdds: Params<'connection.add'>[] = []
  connectionAddDetail: string | null = null
  readonly testOutcomes = new Map<string, Result<'connection.test'>>()
  readonly claudeSignIns = new Map<string, string>()
  claudeSignInCode = 'good-code#fake-state'
  signInUserCode: string | null = null
  readonly codexSignIns = new Map<string, { url: string; userCode: string }>()
  codexVerificationUrl = 'https://auth.openai.com/codex/device'
  codexUserCode = 'ABCD-1234'
  codexWaitQueue: Result<'account.signIn.wait'>[] = []
  codexKeyResult: Result<'account.signIn.key'> = { outcome: 'ok' }
  codexSignInEmitAgent = true
  readonly engineSignIns = new Map<string, { url: string; userCode?: string; signIn?: string }>()
  readonly engineWaitQueues = new Map<string, Result<'account.signIn.wait'>[]>()
  readonly engineKeyResults = new Map<string, Result<'account.signIn.key'>>()
  readonly engineSignInErrors = new Map<string, { code: ErrorCode; message: string }>()
  readonly engineEmitAgent = new Map<string, boolean>()
  antigravitySignInUrl = `https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=test-antigravity-client.apps.googleusercontent.com&code_challenge=${'a'.repeat(43)}&code_challenge_method=S256&prompt=consent&redirect_uri=https%3A%2F%2Fantigravity.example.test%2Foauth%2Fcallback&response_type=code&scope=${encodeURIComponent('openid email profile https://www.googleapis.com/auth/cloud-platform https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile')}&state=${'s'.repeat(260)}`
  antigravitySignInCode = '4/0test-antigravity-auth-code-12345'
  auggieSignInUrl =
    'https://auth.augmentcode.com/authorize?response_type=code&client_id=auggie-cli-json-paste&code_challenge=test-challenge&code_challenge_method=S256&state=test-state'
  auggieSignInCode = 'test-auggie-auth-code-12345'
  #signInSeq = 0
  readonly mediaRequests: { method: string; pathname: string }[] = []
  readonly #uploads = new Map<
    string,
    { name: string; type: string; size: number; next: number; chunks: Buffer[]; received: number }
  >()
  mediaLimit = 100 * 1024 * 1024
  partLimit = MEDIA_PART_BYTES
  failMedia: { status: number; code: ErrorCode; message: string } | null = null

  private constructor(http: Server, port: number) {
    this.#http = http
    this.url = `ws://127.0.0.1:${String(port)}`
    this.#wss = new WebSocketServer({ server: http })
    this.#wss.on('connection', (socket, request) => this.#connected(socket, request))
  }

  static async start(): Promise<FakeClassifyServer> {
    let server: FakeClassifyServer | null = null
    const http = createServer((request, response) => {
      if (server) server.#serve(request, response).catch(() => response.destroy())
    })
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
    const address = http.address()
    if (address === null || typeof address === 'string') throw new Error('no port')
    server = new FakeClassifyServer(http, address.port)
    return server
  }

  get documents(): FakeDocuments {
    return this.#documents
  }

  enableVoiceCall(): void {
    this.features = [
      VOICE_CALL_FEATURE,
      VOICE_CALL_TEAM_FEATURE,
      'voice.status',
      'voice.stt.open',
      'voice.stt.push',
      'voice.stt.close',
      'voice.stt.cancel',
      'voice.tts.open',
      'voice.tts.read',
      'voice.tts.cancel',
      'voice.call.open',
      'voice.call.interrupt',
      'voice.call.close',
    ]
  }

  pauseVoiceCallSocket(call: string): () => void {
    const socket = this.#voiceCallSockets.get(call) as
      (WebSocket & { _socket?: { pause(): void; resume(): void } }) | undefined
    const raw = socket?._socket
    raw?.pause()
    return () => {
      raw?.resume()
    }
  }

  activeVoiceCall(): string | null {
    return this.#activeVoiceCall
  }

  voiceCallSocketOpen(call: string): boolean {
    return this.#voiceCallSockets.has(call)
  }

  sendVoiceCallFrame(call: string, frame: VoiceCallServerFrame): boolean {
    const socket = this.#voiceCallSockets.get(call)
    if (!socket || socket.readyState !== WebSocket.OPEN) return false
    socket.send(JSON.stringify(frame))
    return true
  }

  sendVoiceCallAudio(call: string, turn: number, seq: number, audio: Uint8Array): boolean {
    const socket = this.#voiceCallSockets.get(call)
    if (!socket || socket.readyState !== WebSocket.OPEN) return false
    const bytes = encodeVoiceCallAudioFrame({
      kind: VOICE_CALL_AUDIO_KIND_SPEECH,
      turn,
      seq,
      audio,
    })
    socket.send(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), { binary: true })
    return true
  }

  closeVoiceCallSocket(call: string, code = 1000, reason = 'closed'): void {
    const socket = this.#voiceCallSockets.get(call)
    if (socket && socket.readyState === WebSocket.OPEN) socket.close(code, reason)
  }

  issueCode(name = 'test-box'): string {
    const code = randomBytes(6).toString('hex').toUpperCase()
    this.codes.set(code, name)
    return code
  }

  addDevice(publicKey: string, device: string = randomUUID()): string {
    this.#keys.set(
      device,
      createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: publicKey }, format: 'jwk' }),
    )
    return device
  }

  async #serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname
    const answer = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(body))
    }
    if (!pathname.startsWith('/media')) {
      const { status, body } = await this.pair(request)
      answer(status, body)
      return
    }
    this.mediaRequests.push({ method: request.method ?? '', pathname })
    const refuse = (status: number, code: ErrorCode, message: string) =>
      answer(status, { ok: false, error: { code, message } })
    const method: MediaSignedMethod =
      request.method === 'PUT' ? 'PUT' : request.method === 'DELETE' ? 'DELETE' : 'GET'
    if (!this.#mediaSigned(request, method, pathname)) {
      request.resume()
      refuse(401, 'unauthorized', 'unknown device or bad signature')
      return
    }
    if (this.failMedia) {
      request.resume()
      refuse(this.failMedia.status, this.failMedia.code, this.failMedia.message)
      return
    }
    if (pathname.startsWith(`${MEDIA_UPLOADS_PATH}/`)) {
      await this.#serveUpload(request, method, pathname, answer, refuse)
      return
    }
    if (method === 'PUT' && pathname === '/media') {
      const name = nfc(decodeMediaName(String(request.headers[MEDIA_NAME_HEADER] ?? '')).trim())
      const type = String(request.headers['content-type'] ?? '')
        .split(';')[0]
        ?.trim()
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of request) {
        size += (chunk as Buffer).byteLength
        if (size > this.mediaLimit) {
          refuse(413, 'bad_frame', 'upload is over the limit')
          request.destroy()
          return
        }
        chunks.push(chunk as Buffer)
      }
      if (!name || !type) {
        refuse(400, 'invalid_params', 'name must be 1 to 200 characters')
        return
      }
      const stored = this.#keepMedia(Buffer.concat(chunks), name, type)
      answer(stored.status, stored.body)
      return
    }
    const stored = this.#media.get(pathname.slice('/media/'.length))
    if (method !== 'GET' || !stored) {
      refuse(404, 'not_found', 'no media')
      return
    }
    response.writeHead(200, {
      'content-type': stored.attachment.type,
      'content-length': String(stored.bytes.byteLength),
      'content-disposition': contentDispositionInline(stored.attachment.name),
    })
    response.end(stored.bytes)
  }

  #keepMedia(
    bytes: Buffer,
    name: string,
    type: string,
  ): { status: number; body: { id: string; name: string; type: string; size: number } } {
    const id = createHash('sha256').update(bytes).digest('hex')
    const known = this.#media.get(id)
    const attachment = known?.attachment ?? { media: id, name, type, size: bytes.byteLength }
    if (!known) this.#media.set(id, { attachment, bytes })
    return {
      status: known ? 200 : 201,
      body: { id, name: attachment.name, type: attachment.type, size: attachment.size },
    }
  }

  async #serveUpload(
    request: IncomingMessage,
    method: MediaSignedMethod,
    pathname: string,
    answer: (status: number, body: unknown) => void,
    refuse: (status: number, code: ErrorCode, message: string) => void,
  ): Promise<void> {
    const [upload = '', partText] = pathname.slice(MEDIA_UPLOADS_PATH.length + 1).split('/')
    if (method === 'DELETE' && partText === undefined) {
      request.resume()
      this.#uploads.delete(upload)
      answer(200, { ok: true })
      return
    }
    const part = Number(partText)
    const length = Number(request.headers['content-length'])
    if (method !== 'PUT' || !Number.isSafeInteger(part) || !Number.isSafeInteger(length)) {
      request.resume()
      refuse(400, 'invalid_params', 'bad upload part')
      return
    }
    if (length > this.partLimit) {
      request.resume()
      refuse(413, 'bad_frame', 'part is over the limit')
      return
    }
    if (part === 0) {
      const size = Number(request.headers[MEDIA_SIZE_HEADER])
      if (size > this.mediaLimit) {
        request.resume()
        refuse(413, 'bad_frame', 'upload is over the limit')
        return
      }
      this.#uploads.set(upload, {
        name: nfc(decodeMediaName(String(request.headers[MEDIA_NAME_HEADER] ?? '')).trim()),
        type:
          String(request.headers['content-type'] ?? '')
            .split(';')[0]
            ?.trim() ?? '',
        size,
        next: 0,
        chunks: [],
        received: 0,
      })
    }
    const entry = this.#uploads.get(upload)
    if (!entry || entry.next !== part) {
      request.resume()
      refuse(409, 'invalid_params', 'upload part out of order')
      return
    }
    for await (const chunk of request) {
      entry.chunks.push(chunk as Buffer)
      entry.received += (chunk as Buffer).byteLength
    }
    entry.next += 1
    if (entry.received < entry.size) {
      answer(202, { received: entry.received })
      return
    }
    this.#uploads.delete(upload)
    const stored = this.#keepMedia(Buffer.concat(entry.chunks), entry.name, entry.type)
    answer(stored.status, stored.body)
  }

  openUploads(): string[] {
    return [...this.#uploads.keys()]
  }

  #mediaSigned(request: IncomingMessage, method: MediaSignedMethod, pathname: string): boolean {
    const device = request.headers[MEDIA_DEVICE_HEADER]
    const expires = Number(request.headers[MEDIA_EXPIRES_HEADER])
    const signature = request.headers[MEDIA_SIGNATURE_HEADER]
    if (typeof device !== 'string' || typeof signature !== 'string') return false
    const key = this.#keys.get(device)
    const now = Math.floor(Date.now() / 1000)
    if (!key || this.#revoked.has(device)) return false
    if (!(expires > now && expires <= now + MEDIA_URL_TTL_SECONDS)) return false
    return verify(
      null,
      Buffer.from(mediaSignedText({ method, pathname, expires, device }), 'utf8'),
      key,
      Buffer.from(signature, 'base64url'),
    )
  }

  addMedia(bytes: Uint8Array, name: string, type: string): Attachment {
    const data = Buffer.from(bytes)
    const id = createHash('sha256').update(data).digest('hex')
    const attachment = { media: id, name, type, size: data.byteLength }
    this.#media.set(id, { attachment, bytes: data })
    return attachment
  }

  media(id: string): Attachment | undefined {
    return this.#media.get(id)?.attachment
  }

  async pair(request: IncomingMessage): Promise<{ status: number; body: unknown }> {
    if (request.method !== 'POST' || request.url !== '/pair') return { status: 404, body: {} }
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    const json = parseJson(Buffer.concat(chunks).toString('utf8'))
    const parsed = json.ok ? parse(pairRequest, json.value) : json
    this.pairRequests += 1
    if (!parsed.ok) return { status: 400, body: {} }
    if (!this.codes.delete(parsed.value.code)) return { status: 401, body: {} }
    return { status: 200, body: { device: this.addDevice(parsed.value.publicKey) } }
  }

  bots(): Bot[] {
    return [...this.#bots.values()]
  }

  createBot(id: string, name?: string): void {
    this.#addBot(testBot(id, name).bot)
  }

  #addBot(bot: Bot, conversationId?: string): void {
    const conversation = {
      ...testBot(bot.id).conversation,
      ...(conversationId ? { id: conversationId } : {}),
    }
    this.#bots.set(bot.id, bot)
    this.#conversations.set(conversation.id, conversation)
    this.#store({ event: 'bot', seq: 0, data: { change: 'upsert', bot } })
    this.#store({ event: 'conversation', seq: 0, data: conversation })
  }

  deleteBot(id: string): void {
    for (const conversation of [...this.#conversations.values()]) {
      if (conversation.bot !== id) continue
      this.#messages.delete(conversation.id)
      this.#conversations.delete(conversation.id)
    }
    this.#bots.delete(id)
    if (this.#hidden.includes(id)) {
      this.#hidden = this.#hidden.filter((candidate) => candidate !== id)
      this.#store({
        event: 'prefs',
        seq: 0,
        data: { change: 'hidden', hidden: [...this.#hidden] },
      })
    }
    this.#store({ event: 'bot', seq: 0, data: { change: 'delete', id } })
  }

  workers(): Worker[] {
    return [...this.#workers.values()]
  }

  workerDefaults(): WorkerDefault[] {
    return [...this.#workerDefaults.values()].sort(
      (left, right) =>
        left.scope.localeCompare(right.scope) || left.target.localeCompare(right.target),
    )
  }

  setWorkerDefault(entry: WorkerDefault): void {
    this.#workerDefaults.set(`${entry.scope}:${entry.target}`, entry)
  }

  setWorker(worker: Worker): Worker {
    this.#workers.set(worker.id, worker)
    this.#store({ event: 'worker', seq: 0, data: worker })
    return worker
  }

  updateWorker(id: string, change: Partial<Worker>): Worker {
    const worker = this.#workers.get(id)
    if (!worker) throw new Error(`no worker ${id}`)
    const ended = ['done', 'failed', 'cancelled', 'stale'].includes(change.status ?? '')
    return this.setWorker({
      ...worker,
      ...(ended && change.status !== worker.status ? { seen: false } : {}),
      ...change,
      updatedAt: this.#at(),
    })
  }

  accounts(): Account[] {
    return [...this.#accounts.values()]
  }

  setAccount(account: Account): void {
    this.#accounts.set(account.id, account)
    this.#store({ event: 'account', seq: 0, data: { change: 'upsert', account } })
  }

  removeAccount(id: string): void {
    const existing = this.#accounts.get(id)
    if (!existing) return
    if (existing.kind === 'chatgpt') {
      const signedOut: Account = { ...existing, status: 'signed-out', error: null, skipUntil: null }
      this.#accounts.set(id, signedOut)
      this.#store({ event: 'account', seq: 0, data: { change: 'upsert', account: signedOut } })
      return
    }
    this.#accounts.delete(id)
    this.#store({ event: 'account', seq: 0, data: { change: 'delete', id } })
  }

  modelLists(): ModelList[] {
    return [...this.#models.values()]
  }

  setModelList(list: ModelList): void {
    this.#models.set(list.account, list)
    this.#store({ event: 'model', seq: 0, data: list })
  }

  conversation(id: string): Conversation {
    const conversation = this.#conversations.get(id)
    if (!conversation) throw new Error(`no conversation ${id}`)
    return conversation
  }

  updateConversation(id: string, change: Partial<Conversation>): Conversation {
    const next = { ...this.conversation(id), ...change }
    if (next.replySuggest === undefined) delete next.replySuggest
    this.#conversations.set(id, next)
    if (next.kind === 'seat' && next.team) {
      this.#syncTeamSeat(next)
    } else {
      this.#store({ event: 'conversation', seq: 0, data: next })
    }
    return next
  }

  #syncTeamSeat(seat: Conversation): void {
    const teamId = seat.team
    if (!teamId) return
    const team = this.#conversations.get(teamId)
    if (!team || team.kind !== 'team') return
    const seats = team.seats ?? []
    const meta = teamSeatOf(seat)
    const nextSeats = seats.some((entry) => entry.conversation === seat.id)
      ? seats.map((entry) => (entry.conversation === seat.id ? meta : entry))
      : [...seats, meta]
    const next = { ...team, seats: nextSeats }
    this.#conversations.set(teamId, next)
    this.#store({ event: 'conversation', seq: 0, data: next })
  }

  react(message: string, emoji: string, bot: string | null, removed = false): void {
    const row = [...this.#messages.values()].flat().find((candidate) => candidate.id === message)
    if (!row) throw new Error(`no message ${message}`)
    this.#store({
      event: 'reaction',
      seq: 0,
      data: { message, conversation: row.conversation, bot, emoji, removed },
    })
  }

  requestApproval(input: {
    id: string
    bot: string
    tool: string
    summary: string
    detail?: string
    conversation?: string | null
  }): Approval {
    const approval: Approval = {
      kind: 'ask',
      id: input.id,
      bot: input.bot,
      conversation: input.conversation === undefined ? `${input.bot}-main` : input.conversation,
      tool: input.tool,
      summary: input.summary,
      detail: input.detail ?? '',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      state: 'pending',
      decidedBy: null,
      decidedAt: null,
    }
    this.#approvals.set(approval.id, approval)
    this.#store({ event: 'approval', seq: 0, data: approval })
    return approval
  }

  requestDraft(input: {
    id: string
    bot: string
    summary: string
    preview: DraftPreview
    conversation?: string
    createdAt?: string
    expiresAt?: string
    state?: Approval['state']
    previewOnly?: boolean
    arguments?: Record<string, unknown>
    detail?: string
    edited?: boolean
    observed?: unknown
    onEdit?: FakeDraftEditHook
  }): Approval {
    const arguments_ = input.arguments ?? derivedDraftArguments(input.preview)
    const approval: Approval = {
      kind: 'draft',
      id: input.id,
      bot: input.bot,
      conversation: input.conversation ?? `${input.bot}-main`,
      tool: 'connector_call',
      summary: input.summary,
      detail: input.detail ?? JSON.stringify(arguments_),
      createdAt: input.createdAt ?? new Date().toISOString(),
      expiresAt: input.expiresAt ?? new Date(Date.now() + 10 * 60_000).toISOString(),
      state: input.state ?? 'pending',
      decidedBy: null,
      decidedAt: null,
      preview: input.preview,
      ...(input.previewOnly === true ? { previewOnly: true } : {}),
      ...(input.edited === true ? { edited: true } : {}),
      ...(input.observed === undefined ? {} : { observed: input.observed }),
    }
    this.#approvals.set(approval.id, approval)
    this.#draftArguments.set(approval.id, { ...arguments_ })
    this.#draftMappings.set(approval.id, inferMappedMapping(input.preview, arguments_))
    if (input.onEdit !== undefined) this.#draftEditHooks.set(approval.id, input.onEdit)
    this.#store({ event: 'approval', seq: 0, data: approval })
    return approval
  }

  requestRun(input: {
    id: string
    bot: string
    command: string
    reason: string
    binding: string
    conversation?: string | null
  }): Approval {
    const approval: Approval = {
      kind: 'run',
      id: input.id,
      bot: input.bot,
      conversation: input.conversation === undefined ? `${input.bot}-main` : input.conversation,
      tool: input.command.slice(0, 200),
      summary: input.reason,
      detail: input.command,
      command: input.command,
      binding: input.binding,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      state: 'pending',
      decidedBy: null,
      decidedAt: null,
    }
    this.#approvals.set(approval.id, approval)
    this.#store({ event: 'approval', seq: 0, data: approval })
    return approval
  }

  requestSecret(input: {
    id: string
    conversation: string
    label: string
    reason: string
    target: string
    expiresAt?: string
  }): Message {
    return this.addRow({
      kind: 'assistant',
      id: input.id,
      conversation: input.conversation,
      turn: null,
      text: `${input.label}\n\n${input.reason}\n\nSaves to ${input.target}`,
      post: 'reply',
      attachments: [],
      model: null,
      secret: {
        label: input.label,
        reason: input.reason,
        target: input.target,
        expiresAt: input.expiresAt ?? new Date(Date.now() + 10 * 60_000).toISOString(),
      },
    })
  }

  secretValue(target: string): string | undefined {
    return this.#secretValues.get(target)
  }

  approval(id: string): Approval | undefined {
    return this.#approvals.get(id)
  }

  decideApproval(id: string, state: 'allowed' | 'denied' | 'expired', by: string | null): Approval {
    const current = this.#approvals.get(id)
    if (!current) throw new Error(`no approval ${id}`)
    const decided: Approval = { ...current, state, decidedBy: by, decidedAt: this.#at() }
    this.#approvals.set(id, decided)
    this.#store({ event: 'approval', seq: 0, data: decided })
    return decided
  }

  requestElicitation(input: {
    id: string
    bot: string
    conversation?: string | null
    turn?: string
    step?: string
    connectionId?: string
    connector?: string
    label?: string
    address?: string
    tool: string
    message: string
    requestedSchema: Record<string, unknown>
    createdAt?: string
    expiresAt?: string
  }): Elicitation {
    const connector = input.connector ?? 'drive-mcp'
    const label = input.label ?? 'work'
    const elicitation: Elicitation = {
      id: input.id,
      bot: input.bot,
      conversation:
        input.conversation === undefined
          ? `${input.bot}-main`
          : (input.conversation ?? `${input.bot}-main`),
      turn: input.turn ?? 'turn-elicitation',
      step: input.step ?? 'step-1',
      connectionId: input.connectionId ?? 'drive-work',
      connector,
      label,
      address: input.address ?? `${connector}/${label}`,
      tool: input.tool,
      message: input.message,
      requestedSchema: input.requestedSchema,
      state: 'pending',
      createdAt: input.createdAt ?? new Date().toISOString(),
      expiresAt: input.expiresAt ?? new Date(Date.now() + 10 * 60_000).toISOString(),
      decidedBy: null,
      decidedAt: null,
    }
    this.#elicitations.set(elicitation.id, elicitation)
    this.#store({ event: 'elicitation', seq: 0, data: elicitation })
    return elicitation
  }

  elicitation(id: string): Elicitation | undefined {
    return this.#elicitations.get(id)
  }

  decideElicitation(
    id: string,
    state: Exclude<ElicitationState, 'pending'>,
    by: string | null,
  ): Elicitation {
    const current = this.#elicitations.get(id)
    if (!current) throw new Error(`no elicitation ${id}`)
    const decided: Elicitation = {
      ...current,
      state,
      decidedBy: by,
      decidedAt: new Date().toISOString(),
    }
    this.#elicitations.set(id, decided)
    this.#store({ event: 'elicitation', seq: 0, data: decided })
    return decided
  }

  editMessage(
    conversation: string,
    message: string,
    text: string,
    turnId: string,
    comments?: MessageComment[],
  ): Turn {
    const rows = this.messages(conversation)
    const at = rows.findIndex((row) => row.id === message)
    const row = rows[at]
    if (!row || row.kind !== 'user' || row.replaced) throw new Error(`cannot edit ${message}`)
    this.updateRow(message, {
      text,
      ...(comments === undefined ? {} : { comments: comments.length > 0 ? comments : undefined }),
    })
    for (const later of rows.slice(at + 1)) {
      if (!later.replaced) this.updateRow(later.id, { replaced: true })
    }
    const turn: Turn = {
      id: turnId,
      conversation,
      trigger: 'user',
      state: 'running',
      status: null,
      attempts: [],
      partial: null,
      startedAt: this.#at(),
      endedAt: null,
    }
    this.#setTurn(turn)
    return turn
  }

  #findCommentSource(
    conversation: string,
    teamId: string | null,
    id: string,
  ): { row: Message; conversation: string } | null {
    const own = this.messages(conversation).find((row) => row.id === id)
    if (own) return { row: own, conversation }
    if (!teamId) return null
    for (const [key, entry] of this.#conversations) {
      if (entry.kind !== 'seat' || entry.team !== teamId) continue
      const row = this.messages(key).find((candidate) => candidate.id === id)
      if (row) return { row, conversation: key }
    }
    return null
  }

  #botNameOf(conversation: string): string | null {
    const entry = this.#conversations.get(conversation)
    if (!entry) return null
    return this.#bots.get(entry.bot)?.name ?? null
  }

  #resolveComments(
    conversation: string,
    text: string,
    inputs: readonly CommentInput[] | undefined,
    existing: readonly MessageComment[],
  ): { ok: true; comments: MessageComment[] } | { ok: false; code: ErrorCode; message: string } {
    if (inputs === undefined) {
      if (
        existing.length > 0 &&
        text.trim() === '' &&
        !existing.some((item) => item.comment !== undefined)
      ) {
        return { ok: false, code: 'invalid_params', message: 'a message needs text or a comment' }
      }
      return { ok: true, comments: [...existing] }
    }
    if (inputs.length > MESSAGE_COMMENTS_MAX) {
      return { ok: false, code: 'invalid_params', message: 'too many comments' }
    }
    const teamId = this.#conversations.get(conversation)?.kind === 'team' ? conversation : null
    const resolved: MessageComment[] = []
    for (const input of inputs) {
      const quote = input.quote.trim()
      if (!quote || quote.length > COMMENT_QUOTE_MAX) {
        return { ok: false, code: 'invalid_params', message: 'invalid quote' }
      }
      const comment = input.comment?.trim() ?? ''
      if (comment.length > COMMENT_TEXT_MAX) {
        return { ok: false, code: 'invalid_params', message: 'invalid comment' }
      }
      const occurrence = input.occurrence ?? 0
      if (!Number.isInteger(occurrence) || occurrence < 0) {
        return { ok: false, code: 'invalid_params', message: 'invalid occurrence' }
      }
      const found = this.#findCommentSource(conversation, teamId, input.source)
      if (!found) {
        return { ok: false, code: 'not_found', message: `no source ${input.source}` }
      }
      if (found.row.kind !== 'user' && found.row.kind !== 'assistant') {
        return {
          ok: false,
          code: 'invalid_params',
          message: 'a comment source must be a user or assistant message',
        }
      }
      if (found.row.text.trim() === '') {
        return { ok: false, code: 'invalid_params', message: 'a comment source needs text' }
      }
      const author = found.row.kind === 'assistant' ? this.#botNameOf(found.conversation) : null
      resolved.push({
        source: input.source,
        quote,
        ...(comment ? { comment } : {}),
        occurrence,
        ...(author ? { author } : {}),
      })
    }
    if (text.trim() === '' && !resolved.some((item) => item.comment !== undefined)) {
      return { ok: false, code: 'invalid_params', message: 'a message needs text or a comment' }
    }
    return { ok: true, comments: resolved }
  }

  setPrimaryDevice(name: string, id = 'primary'): void {
    const device: Device = {
      id,
      name,
      kind: 'primary',
      pairedAt: AT,
      lastSeenAt: AT,
      revoked: false,
    }
    this.#devices.set(id, device)
    this.#store({ event: 'device', seq: 0, data: device })
  }

  devices(): Device[] {
    return [...this.#devices.values()]
  }

  setMachineId(device: string, machineId: string): void {
    this.#machineIds.set(device, machineId)
    const row = this.#devices.get(device)
    if (row) this.#store({ event: 'device', seq: 0, data: row })
  }

  #machineMembers(key: string): Device[] {
    return [...this.#devices.values()].filter(
      (device) => device.id === key || this.#machineIds.get(device.id) === key,
    )
  }

  #machines(): Machine[] {
    const groups = new Map<string, Device[]>()
    for (const device of this.#devices.values()) {
      if (device.revoked) continue
      const key = this.#machineIds.get(device.id) ?? device.id
      groups.set(key, [...(groups.get(key) ?? []), device])
    }
    const connected = (id: string) => [...this.#live].some((live) => live.device === id)
    const part = (device: Device): MachinePart => {
      const state =
        device.kind === 'primary'
          ? 'online'
          : device.kind === 'client'
            ? (device.state ?? (connected(device.id) ? 'online' : 'offline'))
            : device.state
      return {
        id: device.id,
        kind: device.kind,
        lastSeenAt: device.lastSeenAt,
        ...(state === undefined ? {} : { state }),
        ...(device.version === undefined ? {} : { version: device.version }),
        ...(device.kind === 'ssh' ? { sshAlias: device.sshAlias } : {}),
      }
    }
    return [...groups].map(([key, members]) => {
      const app = members.find((device) => device.kind === 'client') ?? null
      const daemon = members.find((device) => device.kind !== 'client') ?? null
      const appPart = app === null ? null : part(app)
      const daemonPart = daemon === null ? null : part(daemon)
      const named = daemon ?? app
      if (named === null) throw new Error('machine without a device')
      const states = [daemonPart?.state, appPart?.state].filter((s) => s !== undefined)
      const state = states.includes('online') ? 'online' : states.length > 0 ? 'offline' : undefined
      const version = daemonPart?.version ?? appPart?.version
      return {
        id: key,
        name: named.name,
        merged: this.#machineIds.has(named.id) && app !== null && daemon !== null,
        app: appPart,
        daemon: daemonPart,
        ...(state === undefined ? {} : { state }),
        ...(version === undefined ? {} : { version }),
      }
    })
  }

  agents(): Agent[] {
    return [...this.#agents]
  }

  setAgents(agents: readonly Agent[]): void {
    this.#agents = [...agents]
    this.#store({ event: 'agent', seq: 0, data: { agents: [...this.#agents] } })
  }

  setAgent(
    deviceId: string,
    name: string,
    signedIn: boolean | null,
    version = '0.1.0',
    connected = true,
    identity?: string,
  ): Agent {
    const next: Agent = {
      device: deviceId,
      name,
      version,
      signedIn,
      connected,
      checkedAt: AT,
      ...(identity ? { identity } : {}),
    }
    const index = this.#agents.findIndex(
      (agent) => agent.device === deviceId && agent.name === name,
    )
    if (index >= 0) this.#agents[index] = next
    else this.#agents.push(next)
    this.#store({ event: 'agent', seq: 0, data: { agents: [...this.#agents] } })
    return next
  }

  setCodexAgent(deviceId: string, signedIn: boolean | null, version = '0.1.0'): Agent {
    return this.setAgent(deviceId, 'codex', signedIn, version)
  }

  emitSignIn(data: Extract<EventFrame, { event: 'account.signIn' }>['data']): void {
    const frame: EventFrame = { event: 'account.signIn', seq: this.#seq, data }
    for (const live of this.#live) live.socket.send(JSON.stringify(frame))
  }

  emitTeamClassifying(data: Extract<EventFrame, { event: 'team.classifying' }>['data']): void {
    this.#store({ event: 'team.classifying', seq: 0, data })
  }

  move(): Move | null {
    return this.#move
  }

  setMovePhase(phase: Move['phase'], change: Partial<Move> = {}): Move {
    if (!this.#move) throw new Error('no move in the fake')
    this.#move = { ...this.#move, ...change, phase }
    const frame: EventFrame = { event: 'move', seq: this.#seq, data: this.#move }
    for (const live of this.#live) live.socket.send(JSON.stringify(frame))
    return this.#move
  }

  retire(moved: MovedTo): void {
    this.#movedTo = moved
    for (const live of this.#live) live.socket.terminate()
    this.#live.clear()
  }

  setDevice(device: Device): void {
    this.#devices.set(device.id, device)
    this.#store({ event: 'device', seq: 0, data: device })
  }

  addSshDevice(name: string, host: string, id: string = randomUUID()): Device {
    const device: Device = {
      id,
      name,
      kind: 'ssh',
      sshAlias: host,
      pairedAt: AT,
      lastSeenAt: null,
      revoked: false,
    }
    this.setDevice(device)
    return device
  }

  prefs(): ClientPrefs {
    const olderServer = this.withoutMethods.has('prefs.teams.set')
    const olderHidden =
      this.withoutMethods.has('prefs.hidden.set') ||
      (this.features !== null && !this.features.includes('prefs.hidden.set'))
    return {
      pins: [...this.#pins],
      ...(olderHidden ? {} : { hidden: [...this.#hidden] }),
      ...(olderServer ? {} : { teams: [...this.#teams] }),
      groups: [...this.#teams],
      appearance: [...this.#appearance.values()].sort((a, b) => a.bot.localeCompare(b.bot)),
    }
  }

  setPins(pins: readonly string[]): void {
    const nextPins = [...pins]
    const nextHidden = this.#hidden.filter((id) => !nextPins.includes(id))
    const pinsChanged = JSON.stringify(nextPins) !== JSON.stringify(this.#pins)
    const hiddenChanged = JSON.stringify(nextHidden) !== JSON.stringify(this.#hidden)
    if (!pinsChanged && !hiddenChanged) return
    this.#pins = nextPins
    if (pinsChanged)
      this.#store({ event: 'prefs', seq: 0, data: { change: 'pins', pins: this.#pins } })
    if (hiddenChanged) {
      this.#hidden = nextHidden
      this.#store({
        event: 'prefs',
        seq: 0,
        data: { change: 'hidden', hidden: [...this.#hidden] },
      })
    }
  }

  setHidden(hidden: readonly string[]): void {
    const nextHidden = [...hidden]
    const nextPins = this.#pins.filter((id) => !nextHidden.includes(id))
    const hiddenChanged = JSON.stringify(nextHidden) !== JSON.stringify(this.#hidden)
    const pinsChanged = JSON.stringify(nextPins) !== JSON.stringify(this.#pins)
    if (!hiddenChanged && !pinsChanged) return
    this.#hidden = nextHidden
    this.#pins = nextPins
    if (hiddenChanged)
      this.#store({
        event: 'prefs',
        seq: 0,
        data: { change: 'hidden', hidden: [...this.#hidden] },
      })
    if (pinsChanged)
      this.#store({ event: 'prefs', seq: 0, data: { change: 'pins', pins: [...this.#pins] } })
  }

  setTeams(teams: readonly BotTeam[]): void {
    if (JSON.stringify(teams) === JSON.stringify(this.#teams)) return
    this.#teams = [...teams]
    this.#store({
      event: 'prefs',
      seq: 0,
      data: { change: 'groups', groups: this.#teams, teams: this.#teams },
    })
  }

  setAppearance(appearance: BotAppearance): void {
    const { bot, ...fields } = appearance
    const next: BotAppearance = {
      bot,
      ...(fields.avatarId === undefined ? {} : { avatarId: fields.avatarId }),
      ...(fields.colorSlot === undefined ? {} : { colorSlot: fields.colorSlot }),
      ...(fields.displayName === undefined ? {} : { displayName: fields.displayName.trim() }),
    }
    const before = this.#appearance.get(bot) ?? { bot }
    if (JSON.stringify(before) === JSON.stringify(next)) return
    if (Object.keys(next).length === 1) this.#appearance.delete(bot)
    else this.#appearance.set(bot, next)
    this.#store({ event: 'prefs', seq: 0, data: { change: 'appearance', ...next } })
  }

  settings(): Settings {
    return { ...this.#settings }
  }

  setSettings(change: Partial<Settings>): void {
    const next = { ...this.#settings, ...change }
    if (JSON.stringify(next) === JSON.stringify(this.#settings)) return
    this.#settings = next
    this.#store({ event: 'settings', seq: 0, data: { ...next } })
  }

  updateBot(
    id: string,
    change: Partial<
      Pick<Bot, 'name' | 'appearance' | 'chain' | 'effort' | 'permission' | 'checkIn' | 'tier'>
    >,
  ): Bot {
    const bot = this.#bots.get(id)
    if (!bot) throw new Error(`no bot ${id}`)
    const { appearance, chain, tier, ...rest } = change
    const { tier: _tier, ...botFields } = bot
    let nextChain = chain === undefined ? [...bot.chain] : [...chain]
    let nextTier: Bot['tier'] = tier === undefined ? (bot.tier ?? null) : tier
    if (tier !== undefined && tier !== null && chain === undefined) nextChain = []
    if (chain !== undefined && (chain.length > 0 || tier === undefined)) nextTier = null
    const next: Bot = {
      ...botFields,
      ...Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined)),
      chain: nextChain,
      appearance: { ...bot.appearance, ...appearance },
      ...(nextTier === null || nextTier === undefined ? {} : { tier: nextTier }),
    }
    if (JSON.stringify(next) === JSON.stringify(bot)) return bot
    this.#bots.set(id, next)
    this.#store({ event: 'bot', seq: 0, data: { change: 'upsert', bot: next } })
    return next
  }

  profile(): { text: string; modifiedAt: string | null } {
    return { ...this.#profile }
  }

  writeProfile(text: string): { text: string; modifiedAt: string } {
    if (text === this.#profile.text && this.#profile.modifiedAt !== null) {
      return { text, modifiedAt: this.#profile.modifiedAt }
    }
    const written = { text, modifiedAt: this.#at() }
    this.#profile = written
    return written
  }

  botFile(bot: string, path: string): { text: string; modifiedAt: string } | undefined {
    return this.#files.get(bot)?.get(path)
  }

  writeBotFile(bot: string, path: string, text: string): BotFile {
    const files = this.#files.get(bot) ?? new Map<string, { text: string; modifiedAt: string }>()
    this.#files.set(bot, files)
    const existing = files.get(path)
    const modifiedAt = existing?.text === text ? existing.modifiedAt : this.#at()
    files.set(path, { text, modifiedAt })
    return { path, size: Buffer.byteLength(text), modifiedAt }
  }

  messages(conversation: string): Message[] {
    return this.#messages.get(conversation) ?? []
  }

  turn(id: string): Turn {
    const turn = this.#turns.get(id)
    if (!turn) throw new Error(`no turn ${id}`)
    return turn
  }

  #at(): string {
    this.#clock += 1
    return new Date(Date.parse(AT) + this.#clock * 1000).toISOString()
  }

  addRow(row: NewRow): Message {
    const rows = this.#messages.get(row.conversation) ?? []
    const stored = {
      replaced: false,
      ...row,
      seq: (rows.at(-1)?.seq ?? 0) + 1,
      createdAt: this.#at(),
    } as Message
    rows.push(stored)
    this.#messages.set(row.conversation, rows)
    const conversation = this.#conversations.get(row.conversation)
    if (conversation && stored.kind !== 'step') {
      const firstComment = stored.kind === 'user' ? stored.comments?.[0] : undefined
      const line =
        stored.text
          .split('\n')
          .find((part) => part.trim().length > 0)
          ?.trim() ||
        firstComment?.comment ||
        firstComment?.quote ||
        ''
      const preview = line.length <= 200 ? line : `${line.slice(0, 199)}…`
      const next = {
        ...conversation,
        lastAt: stored.createdAt,
        preview,
        lastSeq: stored.seq,
        unread: this.#unreadAfter(conversation.id, conversation.readSeq),
      }
      this.#conversations.set(next.id, next)
      if (next.kind === 'seat' && next.team) this.#syncTeamSeat(next)
      else this.#store({ event: 'conversation', seq: 0, data: next })
    }
    this.#store({ event: 'message', seq: 0, data: stored })
    return stored
  }

  updateRow(id: string, change: Partial<Message>): void {
    for (const rows of this.#messages.values()) {
      const at = rows.findIndex((row) => row.id === id)
      const row = rows[at]
      if (!row) continue
      let next = { ...row, ...change } as Message
      if (next.kind === 'user' && 'comments' in change && change.comments === undefined) {
        const { comments: _comments, ...rest } = next
        next = rest
      }
      rows[at] = next
      this.#store({ event: 'message', seq: 0, data: rows[at] })
      return
    }
    throw new Error(`no message ${id}`)
  }

  #setTurn(turn: Turn): void {
    const { position, ...rest } = turn
    const stored: Turn = turn.state === 'queued' && position !== undefined ? turn : rest
    this.#turns.set(stored.id, stored)
    this.#store({ event: 'turn', seq: 0, data: stored })
  }

  userMessage(
    conversation: string,
    id: string,
    text: string,
    options: {
      replyTo?: string
      interrupt?: true
      attachments?: Attachment[]
      comments?: MessageComment[]
    } = {},
  ): Turn {
    const sent = this.#turns.get(`turn-${id}`)
    if (sent) return sent
    const running = [...this.#turns.values()].find(
      (turn) => turn.conversation === conversation && turn.state === 'running',
    )
    if (running && options.interrupt && running.trigger !== 'routine') {
      this.endTurn(running.id, 'interrupted', false)
    }
    const busy = [...this.#turns.values()].some(
      (turn) => turn.conversation === conversation && turn.state === 'running',
    )
    const turn: Turn = {
      id: `turn-${id}`,
      conversation,
      trigger: 'user',
      state: busy ? 'queued' : 'running',
      status: null,
      attempts: [],
      partial: null,
      startedAt: this.#at(),
      endedAt: null,
    }
    this.#turns.set(turn.id, turn)
    this.addRow({
      kind: 'user',
      id,
      conversation,
      turn: turn.id,
      text,
      attachments: options.attachments ?? [],
      ...(options.replyTo ? { replyTo: options.replyTo } : {}),
      ...(options.comments && options.comments.length > 0 ? { comments: options.comments } : {}),
    })
    this.#store({ event: 'turn', seq: 0, data: turn })
    if (busy) this.#emitQueue(conversation)
    return turn
  }

  startTurn(conversation: string, trigger: Turn['trigger']): Turn {
    const turn: Turn = {
      id: `turn-${randomUUID()}`,
      conversation,
      trigger,
      state: 'running',
      status: null,
      attempts: [],
      partial: null,
      startedAt: this.#at(),
      endedAt: null,
    }
    this.#setTurn(turn)
    return turn
  }

  queue(conversation: string): QueuedItem[] {
    return this.#waiting(conversation)
      .flatMap((turn) => {
        if (turn.trigger !== 'user') return []
        const row = this.messages(conversation).find(
          (candidate) =>
            candidate.turn === turn.id && candidate.kind === 'user' && !candidate.replaced,
        )
        if (!row || row.kind !== 'user') return []
        return [
          {
            turn: turn.id,
            message: row.id,
            text: row.text,
            attachments: row.attachments,
            createdAt: row.createdAt,
            editedAt: null,
          },
        ]
      })
      .map((item, position) => ({ ...item, position }))
  }

  #emitQueue(conversation: string): void {
    this.#store({
      event: 'conversation.queue',
      seq: 0,
      data: { conversation, items: this.queue(conversation) },
    })
  }

  #queued(conversation: string, turnId: string): Turn | null {
    const turn = this.#turns.get(turnId)
    return turn?.conversation === conversation && turn.state === 'queued' && turn.trigger === 'user'
      ? turn
      : null
  }

  emitSendLatency(data: Extract<EventFrame, { event: 'send.latency' }>['data']): void {
    const frame = { event: 'send.latency', seq: this.#seq, data }
    for (const live of this.#live) live.socket.send(JSON.stringify(frame))
  }

  delta(turnId: string, message: string, text: string): void {
    const turn = this.turn(turnId)
    const sofar = turn.partial?.message === message ? turn.partial.text : ''
    this.#turns.set(turnId, { ...turn, partial: { message, text: sofar + text } })
    const frame = {
      event: 'message.delta',
      seq: this.#seq,
      data: { conversation: turn.conversation, turn: turnId, message, text },
    }
    for (const live of this.#live) live.socket.send(JSON.stringify(frame))
  }

  step(
    turnId: string,
    id: string,
    tool: string,
    summary: string,
    status: StepStatus = 'running',
  ): void {
    const turn = this.turn(turnId)
    this.#turns.set(turnId, { ...turn, partial: null })
    this.addRow({
      kind: 'step',
      id,
      conversation: turn.conversation,
      turn: turnId,
      tool,
      status,
      summary,
      narration: turn.partial?.text ?? null,
    })
  }

  reply(turnId: string, text?: string): void {
    const turn = this.turn(turnId)
    const id = turn.partial?.message ?? `reply-${turnId}`
    this.addRow({
      kind: 'assistant',
      id,
      conversation: turn.conversation,
      turn: turnId,
      text: text ?? turn.partial?.text ?? '',
      post: 'reply',
      attachments: [],
      model: null,
    })
    this.endTurn(turnId, 'done')
  }

  failTurn(turnId: string, attempts: Turn['attempts']): void {
    this.#turns.set(turnId, { ...this.turn(turnId), attempts })
    const failed = attempts.filter((attempt) => attempt.outcome !== 'answered')
    const text =
      failed.length === 1
        ? (failed[0]?.error ?? 'the turn failed')
        : failed
            .map((attempt) => `${attempt.accountLabel} / ${attempt.model}: ${attempt.error ?? ''}`)
            .join('\n')
    this.endTurn(turnId, 'error', true, text)
  }

  endTurn(
    turnId: string,
    state: 'done' | 'error' | 'stopped' | 'interrupted',
    claim = true,
    failure = 'The model failed.',
  ): void {
    const turn = this.turn(turnId)
    if (state !== 'done') {
      const text = {
        error: failure,
        stopped: 'Stopped.',
        interrupted: claim
          ? 'Interrupted. Retry to run this turn again.'
          : 'Interrupted by a new message.',
      }[state]
      this.addRow({
        kind: 'event',
        id: `end-${turnId}`,
        conversation: turn.conversation,
        turn: turnId,
        type: state === 'error' ? 'turn-failed' : `turn-${state}`,
        text,
      })
    }
    this.#setTurn({ ...turn, state, partial: null, endedAt: this.#at() })
    if (turn.state === 'queued') this.#emitQueue(turn.conversation)
    if (!claim) return
    const [next, ...rest] = this.#waiting(turn.conversation)
    if (!next) return
    this.#setTurn({ ...next, state: 'running', startedAt: this.#at() })
    rest.forEach((waiting, index) => this.#setTurn({ ...waiting, position: index + 1 }))
    this.#emitQueue(turn.conversation)
  }

  connectors(): Connector[] {
    return [...this.#connectors.values()]
  }

  connector(id: string): Connector | undefined {
    return this.#connectors.get(id)
  }

  setConnector(connector: Connector): Connector {
    this.#connectors.set(connector.id, connector)
    this.#store({ event: 'connector', seq: 0, data: { change: 'upsert', connector } })
    return connector
  }

  removeConnector(id: string): void {
    const current = this.#connectors.get(id)
    if (!current) return
    this.#connectors.delete(id)
    for (const connection of current.connections) {
      this.#store({ event: 'connection', seq: 0, data: { change: 'delete', id: connection.id } })
    }
    this.#store({ event: 'connector', seq: 0, data: { change: 'delete', id } })
  }

  setConnection(connection: Connection): Connection {
    const owner = this.#connectors.get(connection.connector)
    if (!owner) throw new Error(`no connector ${connection.connector}`)
    const known = owner.connections.some((item) => item.id === connection.id)
    const connections = known
      ? owner.connections.map((item) => (item.id === connection.id ? connection : item))
      : [...owner.connections, connection]
    const next = {
      ...owner,
      connections,
      defaultConnection: owner.defaultConnection ?? connection.id,
    }
    this.#connectors.set(owner.id, next)
    this.#store({ event: 'connection', seq: 0, data: { change: 'upsert', connection } })
    if (owner.defaultConnection !== next.defaultConnection) {
      this.#store({ event: 'connector', seq: 0, data: { change: 'upsert', connector: next } })
    }
    return connection
  }

  removeConnection(id: string): void {
    for (const owner of this.#connectors.values()) {
      if (!owner.connections.some((item) => item.id === id)) continue
      const connections = owner.connections.filter((item) => item.id !== id)
      const wasDefault = owner.defaultConnection === id
      const next = {
        ...owner,
        connections,
        defaultConnection: wasDefault ? (connections[0]?.id ?? null) : owner.defaultConnection,
      }
      this.#connectors.set(owner.id, next)
      this.#store({ event: 'connection', seq: 0, data: { change: 'delete', id } })
      if (wasDefault)
        this.#store({ event: 'connector', seq: 0, data: { change: 'upsert', connector: next } })
      return
    }
  }

  connectCard(
    conversation: string,
    card: Pick<ConnectRow, 'plugin' | 'connector' | 'label' | 'reason' | 'text'> & {
      id?: string
      turn?: string | null
    },
  ): Message {
    return this.addRow({
      kind: 'connect',
      id: card.id ?? `connect-${randomUUID()}`,
      conversation,
      turn: card.turn ?? null,
      text: card.text,
      plugin: card.plugin,
      connector: card.connector,
      label: card.label,
      reason: card.reason,
      state: card.reason === 'permission' ? 'needs_permission' : 'needs_auth',
    })
  }

  #resolveConnectCards(added: Connection): void {
    const plugin = this.#connectors.get(added.connector)?.plugin ?? null
    for (const rows of this.#messages.values()) {
      for (const row of rows) {
        if (row.kind !== 'connect' || row.state === 'connected') continue
        if (row.label !== null && row.label !== added.label) continue
        const same =
          row.connector === added.connector ||
          (row.connector === null && row.plugin !== null && row.plugin === plugin)
        if (same) this.updateRow(row.id, { text: 'Connected', state: 'connected' })
      }
    }
  }

  setCatalog(entries: readonly FakeCatalogEntry[]): void {
    this.#catalog.clear()
    for (const entry of entries) this.#catalog.set(entry.plugin.id, entry)
  }

  #findConnection(id: string): Connection | undefined {
    for (const owner of this.#connectors.values()) {
      const found = owner.connections.find((item) => item.id === id)
      if (found) return found
    }
    return undefined
  }

  #connectorCall(request: RequestFrame): object | null {
    const fail = (code: ErrorCode, message: string) => ({ ok: false, error: { code, message } })
    const once = (key: string, answer: () => object): object => {
      const known = this.#connectorKeys.get(key)
      if (known) return known
      const result = answer()
      if ((result as { ok: boolean }).ok) this.#connectorKeys.set(key, result)
      return result
    }
    const ok = (result: object) => ({ ok: true, result })
    switch (request.method) {
      case 'connector.list':
        return ok({ connectors: this.connectors() })
      case 'connector.add': {
        const params = request.params
        if (this.#connectors.has(params.id)) return fail('conflict', 'that connector id is taken')
        return ok(
          this.setConnector(
            testConnector(params.id, {
              title: params.title,
              target: params.target,
              auth: params.auth,
              keyFields: params.keyFields ?? [],
              trustReadOnly: params.trustReadOnly ?? false,
            }),
          ),
        )
      }
      case 'connector.update': {
        const params = request.params
        return once(params.key, () => {
          const current = this.#connectors.get(params.id)
          if (!current) return fail('not_found', `no connector ${params.id}`)
          const enabled = params.enabled ?? current.enabled
          const connections = current.connections.map((connection) =>
            enabled === current.enabled
              ? connection
              : { ...connection, state: enabled ? ('loading' as const) : ('disabled' as const) },
          )
          const next = {
            ...current,
            enabled,
            connections,
            toolRules: params.toolRules ?? current.toolRules,
            guidelines: params.guidelines ?? current.guidelines,
            trustReadOnly: params.trustReadOnly ?? current.trustReadOnly,
          }
          for (const connection of connections) {
            if (current.connections.find((item) => item.id === connection.id) !== connection) {
              this.#store({ event: 'connection', seq: 0, data: { change: 'upsert', connection } })
            }
          }
          return ok(this.setConnector(next))
        })
      }
      case 'connector.remove':
        this.removeConnector(request.params.id)
        return ok({})
      case 'connection.add': {
        const params = request.params
        this.connectionAdds.push(params)
        const owner = this.#connectors.get(params.connector)
        if (!owner) return fail('not_found', `no connector ${params.connector}`)
        if (owner.auth === 'oauth' && !params.oauth) {
          return fail('invalid_params', 'an oauth connection needs a credential')
        }
        if (owner.auth !== 'oauth' && params.oauth) {
          return fail('invalid_params', 'this connector does not take an oauth credential')
        }
        const existing = owner.connections.find((item) => item.id === params.id)
        if (!existing && owner.connections.some((item) => item.label === params.label)) {
          return fail('conflict', 'that label is already used')
        }
        const oauth = params.oauth
        const base =
          existing ??
          testConnection(owner.id, params.label, { id: params.id, tools: [], toolsFetchedAt: null })
        const connection: Connection = oauth
          ? {
              ...base,
              state: 'connected',
              detail: this.connectionAddDetail,
              lastError: null,
              issuer: oauth.issuer,
              clientId: oauth.clientId,
              scopes: [...oauth.scopes],
              ...(typeof oauth.account === 'string' ? { account: oauth.account } : {}),
              tools: [testTool('search'), testTool('send_message', { effect: 'send' })],
              toolsFetchedAt: this.#at(),
            }
          : { ...base, state: owner.auth === 'none' ? 'loading' : 'needs_auth' }
        const added = this.setConnection(connection)
        this.#resolveConnectCards(added)
        return ok(added)
      }
      case 'connection.update': {
        const params = request.params
        return once(params.key, () => {
          const current = this.#findConnection(params.id)
          if (!current) return fail('not_found', `no connection ${params.id}`)
          const next = this.setConnection({
            ...current,
            label: params.label ?? current.label,
            notes: params.notes ?? current.notes,
            settings: params.settings ?? current.settings,
          })
          if (params.default) {
            const owner = this.#connectors.get(next.connector)
            if (owner) this.setConnector({ ...owner, defaultConnection: next.id })
          }
          return ok(next)
        })
      }
      case 'connection.remove':
        this.removeConnection(request.params.id)
        return ok({})
      case 'connection.test': {
        const current = this.#findConnection(request.params.id)
        if (!current) return fail('not_found', `no connection ${request.params.id}`)
        const outcome = this.testOutcomes.get(current.id)
        if (outcome?.outcome === 'failed') {
          this.setConnection({ ...current, state: 'error', lastError: outcome.error })
          return ok(outcome)
        }
        const tools = current.tools.length > 0 ? current.tools : [testTool('search')]
        this.setConnection({
          ...current,
          state: 'connected',
          detail: null,
          lastError: null,
          tools,
          toolsFetchedAt: this.#at(),
        })
        return ok(outcome ?? { outcome: 'ok', tools: tools.length })
      }
      case 'plugin.catalog': {
        const query = request.params.query?.toLowerCase() ?? ''
        const plugins = [...this.#catalog.values()]
          .map((entry) => entry.plugin)
          .filter((plugin) => {
            if (query === '') return true
            const skills = plugin.skills.flatMap((skill) => [skill.name, skill.description])
            return [plugin.title, plugin.summary, plugin.description, ...skills]
              .join('\n')
              .toLowerCase()
              .includes(query)
          })
        return ok({ plugins })
      }
      case 'plugin.install': {
        const params = request.params
        return once(params.key, () => {
          const entry = params.catalog ? this.#catalog.get(params.catalog) : undefined
          if (!entry) return fail('not_found', `no plugin ${params.catalog ?? params.folder ?? ''}`)
          for (const connector of entry.connectors)
            this.setConnector({ ...connector, plugin: entry.plugin.id })
          this.#catalog.set(entry.plugin.id, {
            ...entry,
            plugin: { ...entry.plugin, installed: true },
          })
          return ok({
            plugin: {
              id: entry.plugin.id,
              version: entry.plugin.version,
              title: entry.plugin.title,
              source: 'catalog',
              hash: createHash('sha256').update(entry.plugin.id).digest('hex'),
              installedAt: this.#at(),
              skills: [],
            },
            skipped: [],
          })
        })
      }
      case 'plugin.remove': {
        const params = request.params
        for (const connector of this.connectors()) {
          if (connector.plugin === params.id) this.removeConnector(connector.id)
        }
        const entry = this.#catalog.get(params.id)
        if (entry)
          this.#catalog.set(params.id, { ...entry, plugin: { ...entry.plugin, installed: false } })
        return ok({})
      }
      default:
        return null
    }
  }

  routines(): Routine[] {
    return [...this.#routines.values()]
  }

  setRoutine(routine: Routine): Routine {
    this.#routines.set(routine.id, routine)
    this.#store({ event: 'routine', seq: 0, data: { change: 'upsert', routine } })
    return routine
  }

  #routineEvent(routine: Routine, text: string): void {
    this.addRow({
      kind: 'event',
      id: `routine-event-${randomUUID()}`,
      conversation: `${routine.bot}-main`,
      turn: null,
      type: 'routine',
      text,
    })
  }

  runRoutine(
    id: string,
    run: {
      turn?: string
      steps?: { id: string; tool: string; summary: string; status?: StepStatus }[]
      progress?: string[]
      sends?: { id: string; text: string }[]
      text?: string
      error?: string
      quiet?: true
    } = {},
  ): { turn: Turn; card: Message; run: RoutineRun } {
    const routine = this.#routines.get(id)
    if (!routine) throw new Error(`no routine ${id}`)
    const conversation = `${routine.bot}-main`
    const turn: Turn = {
      id: run.turn ?? `routine-turn-${randomUUID()}`,
      conversation,
      trigger: 'routine',
      state: 'running',
      status: null,
      attempts: [],
      partial: null,
      startedAt: this.#at(),
      endedAt: null,
    }
    const record: RoutineRun = {
      id: `run-${turn.id}`,
      routine: id,
      status: 'running',
      card: null,
      startedAt: turn.startedAt,
      endedAt: null,
    }
    this.#setTurn(turn)
    this.#store({ event: 'routine.run', seq: 0, data: record })
    for (const step of run.steps ?? []) {
      this.step(turn.id, step.id, step.tool, step.summary, step.status ?? 'done')
    }
    for (const line of run.progress ?? []) this.#setTurn({ ...this.turn(turn.id), status: line })
    const sent = (run.sends ?? []).map((send) =>
      this.addRow({
        kind: 'assistant',
        id: send.id,
        conversation,
        turn: turn.id,
        text: send.text,
        post: 'progress',
        attachments: [],
        model: null,
      }),
    )
    const failed = run.error !== undefined
    const text = run.error ?? run.text ?? ''
    const card =
      sent.at(-1) ??
      (run.quiet
        ? this.addRow({
            kind: 'event',
            id: `quiet-${turn.id}`,
            conversation,
            turn: turn.id,
            type: 'routine-quiet',
            text: 'Routine: nothing new',
            routine: id,
            routineName: routine.name,
          })
        : failed
          ? this.addRow({
              kind: 'card',
              id: `card-${turn.id}`,
              conversation,
              turn: turn.id,
              text,
              routine: id,
            })
          : this.addRow({
              kind: 'assistant',
              id: `card-${turn.id}`,
              conversation,
              turn: turn.id,
              text,
              post: 'reply',
              attachments: [],
              model: null,
              routine: id,
            }))
    const noticeText = run.sends?.at(-1)?.text ?? text
    if (!run.quiet) {
      this.notice(failed ? 'failed' : 'reply', conversation, noticeText.split('\n')[0] ?? '')
    }
    const endedAt = this.#at()
    this.#setTurn({
      ...this.turn(turn.id),
      state: failed ? 'error' : 'done',
      status: null,
      endedAt,
    })
    const ended: RoutineRun = {
      ...record,
      status: run.quiet ? 'quiet' : failed ? 'error' : 'done',
      card: run.quiet ? null : card.id,
      endedAt,
    }
    this.#store({ event: 'routine.run', seq: 0, data: ended })
    this.setRoutine({ ...routine, lastRunAt: endedAt })
    return { turn: this.turn(turn.id), card, run: ended }
  }

  #routineCall(request: RequestFrame): object | null {
    const fail = (code: ErrorCode, message: string) => ({ ok: false, error: { code, message } })
    const replay = (key: string, answer: () => object): object => {
      const known = this.#routineKeys.get(key)
      if (known) return known
      const result = answer()
      if ((result as { ok: boolean }).ok) this.#routineKeys.set(key, result)
      return result
    }
    switch (request.method) {
      case 'routine.list': {
        const { bot } = request.params
        const routines = this.routines().filter((row) => bot === undefined || row.bot === bot)
        return { ok: true, result: { routines } }
      }
      case 'routine.create': {
        const params = request.params
        const existing = this.#routines.get(params.id)
        if (existing) return { ok: true, result: existing }
        if (!this.#bots.has(params.bot)) return fail('not_found', `no bot ${params.bot}`)
        const routine = this.setRoutine({
          id: params.id,
          bot: params.bot,
          name: params.name,
          prompt: params.prompt,
          schedule: params.schedule,
          enabled: params.enabled ?? true,
          lastRunAt: null,
          nextRunAt: nextRun(params.schedule),
        })
        this.#routineEvent(routine, `Created routine ${routine.name}`)
        return { ok: true, result: routine }
      }
      case 'routine.update': {
        const { id, key, ...change } = request.params
        return replay(key, () => {
          const current = this.#routines.get(id)
          if (!current) return fail('not_found', `no routine ${id}`)
          if (change.schedule && change.schedule.kind !== current.schedule.kind) {
            return fail('invalid_params', 'an edit keeps the schedule kind')
          }
          const next: Routine = {
            ...current,
            ...Object.fromEntries(
              Object.entries(change).filter(([, value]) => value !== undefined),
            ),
          }
          const routine = this.setRoutine({ ...next, nextRunAt: nextRun(next.schedule) })
          this.#routineEvent(routine, `Changed routine ${routine.name}`)
          return { ok: true, result: routine }
        })
      }
      case 'routine.delete': {
        const { id, key } = request.params
        return replay(key, () => {
          const current = this.#routines.get(id)
          if (!current) return fail('not_found', `no routine ${id}`)
          this.#routines.delete(id)
          this.#store({ event: 'routine', seq: 0, data: { change: 'delete', id } })
          this.#routineEvent(current, `Deleted routine ${current.name}`)
          return { ok: true, result: {} }
        })
      }
      case 'routine.run': {
        const { id, key } = request.params
        return replay(key, () => {
          if (!this.#routines.has(id)) return fail('not_found', `no routine ${id}`)
          return { ok: true, result: this.runRoutine(id, { text: 'Ran now.' }).run }
        })
      }
      default:
        return null
    }
  }

  #read(conversation: string, before: number | undefined, limit = 50) {
    const rows = this.messages(conversation).filter(
      (row) => before === undefined || row.seq < before,
    )
    const messages = rows.slice(-limit)
    const ids = new Set(messages.flatMap((row) => (row.turn ? [row.turn] : [])))
    const turns = [...this.#turns.values()].filter(
      (turn) =>
        turn.conversation === conversation && (ids.has(turn.id) || !TERMINAL.has(turn.state)),
    )
    return { eventSeq: this.#seq, messages, turns, more: rows.length > messages.length }
  }

  hold(method: string): void {
    if (!this.#held.has(method)) this.#held.set(method, [])
  }

  release(method: string): void {
    const held = this.#held.get(method) ?? []
    this.#held.delete(method)
    for (const answer of held) answer()
  }

  #voiceStatus(): Result<'voice.status'> {
    return {
      stt: this.voiceEngines,
      tts: this.ttsEngines,
      gpuServer: this.voiceExternal?.url ?? null,
      builtin:
        this.voiceInstalls > 0
          ? { phase: 'installing', done: 0, total: 1 }
          : { phase: 'installed' },
      external:
        this.voiceExternal === null
          ? null
          : { url: this.voiceExternal.url, keySaved: this.voiceExternal.apiKey !== null },
      ttsVoice: this.ttsVoice,
    }
  }

  #call(request: RequestFrame): object {
    const fail = (code: ErrorCode, message: string) => ({ ok: false, error: { code, message } })
    this.beforeCall?.(request)
    if (this.failNext === request.method) {
      this.failNext = null
      return fail(this.failNextCode, `${request.method} failed`)
    }
    if (this.withoutMethods.has(request.method)) {
      return fail('unknown_method', `unknown method ${request.method}`)
    }
    const answer = this.answers.get(request.method)
    if (answer) return { ok: true, result: answer(request.params) }
    const documentsAnswer = this.#documents.answer(request, {
      now: () => this.#at(),
      eventSeq: () => this.#seq,
      store: (frame) => {
        this.#store(frame)
        return this.#seq
      },
      deliver: (socket, frame) => {
        socket.send(JSON.stringify(frame))
      },
      device: () => {
        for (const live of this.#live) if (live.socket === this.#caller) return live.device
        return 'desktop'
      },
      socket: this.#caller,
    })
    if (documentsAnswer) return documentsAnswer
    const routineAnswer = this.#routineCall(request) ?? this.#connectorCall(request)
    if (routineAnswer) return routineAnswer
    switch (request.method) {
      case 'bot.list':
        return {
          ok: true,
          result: {
            bots: this.bots(),
            conversations: [...this.#conversations.values()].filter(
              (conversation) => conversation.kind !== 'seat',
            ),
          },
        }
      case 'bot.create': {
        const { id, name, appearance, conversation } = request.params
        const existing = this.#bots.get(id)
        if (existing) return { ok: true, result: existing }
        if (conversation && this.#conversations.has(conversation)) {
          return fail('conflict', 'that conversation id is taken')
        }
        const bot = { ...testBot(id, name).bot, ...(appearance ? { appearance } : {}) }
        this.#addBot(bot, conversation)
        return { ok: true, result: bot }
      }
      case 'bot.delete': {
        const { id, key } = request.params
        if (this.#deleteKeys.get(key) === id) return { ok: true, result: {} }
        if (!this.#bots.has(id)) return fail('not_found', 'no such bot')
        this.#deleteKeys.set(key, id)
        this.deleteBot(id)
        return { ok: true, result: {} }
      }
      case 'conversation.read': {
        const { conversation, before, limit } = request.params
        if (!this.#conversations.has(conversation)) return fail('not_found', 'no conversation')
        return { ok: true, result: this.#read(conversation, before, limit) }
      }
      case 'message.search': {
        const { query, bot, from, to, limit } = request.params
        const words = query.toLowerCase().split(/\s+/u).filter(Boolean)
        const hits = [...this.#conversations.values()]
          .filter((c) => (c.kind === 'main' || c.kind === 'team') && (!bot || c.bot === bot))
          .flatMap((c) =>
            this.messages(c.id).flatMap((row) =>
              (row.kind === 'user' || row.kind === 'assistant') &&
              !row.replaced &&
              (!from || row.createdAt >= from) &&
              (!to || row.createdAt <= to) &&
              words.every((word) => row.text.toLowerCase().includes(word))
                ? [
                    {
                      message: row.id,
                      conversation: c.id,
                      bot: c.bot,
                      seq: row.seq,
                      createdAt: row.createdAt,
                      snippet: row.text.slice(0, 120),
                    },
                  ]
                : [],
            ),
          )
          .sort((x, y) => (x.createdAt < y.createdAt ? 1 : -1))
          .slice(0, limit ?? 20)
        return { ok: true, result: { hits } }
      }
      case 'conversation.send': {
        const params = request.params as Params<'conversation.send'>
        const { conversation, id, text, replyTo, interrupt, attachments, comments } = params
        if (!this.#conversations.has(conversation)) return fail('not_found', 'no conversation')
        for (const attachment of attachments ?? []) {
          const stored = this.#media.get(attachment.media)?.attachment
          if (!stored) return fail('not_found', `no media ${attachment.media}`)
          if (
            stored.name !== attachment.name ||
            stored.type !== attachment.type ||
            stored.size !== attachment.size
          ) {
            return fail('invalid_params', 'attachment does not match the stored media')
          }
        }
        if (replyTo && !this.messages(conversation).some((row) => row.id === replyTo)) {
          return fail('not_found', 'no such message to reply to')
        }
        const checked = this.#resolveComments(conversation, text, comments, [])
        if (!checked.ok) return fail(checked.code, checked.message)
        const [first, ...rest] = this.sendTo(conversation, text)
        const turn = this.userMessage(first ?? conversation, id, text, {
          ...(replyTo ? { replyTo } : {}),
          ...(interrupt ? { interrupt } : {}),
          ...(attachments ? { attachments: [...attachments] } : {}),
          ...(checked.comments.length > 0 ? { comments: checked.comments } : {}),
        })
        this.onSend?.(turn)
        for (const destination of rest) {
          this.onSend?.(this.userMessage(destination, `${id}-${destination}`, text))
        }
        return { ok: true, result: { message: id, turn: turn.id } }
      }
      case 'team.create': {
        const { id, title, coordinator, members } = request.params
        const existing = this.#conversations.get(id)
        if (existing) return { ok: true, result: existing }
        const ids = new Set([coordinator, ...members])
        if (ids.size < 2 || ids.size > TEAM_MEMBER_LIMIT)
          return fail('invalid_params', `a team has 2 to ${String(TEAM_MEMBER_LIMIT)} bots`)
        if ([...ids].some((bot) => !this.#bots.has(bot))) return fail('not_found', 'no such bot')
        return { ok: true, result: this.createTeam(id, title, coordinator, members) }
      }
      case 'team.update': {
        const { id, key, title, coordinator, members } = request.params
        const replay = this.#teamKeys.get(key)
        const remembered = replay === undefined ? undefined : this.#conversations.get(replay)
        if (remembered) return { ok: true, result: remembered }
        const current = this.#conversations.get(id)
        if (current?.kind !== 'team') return fail('not_found', `no team ${id}`)
        const lead = coordinator ?? current.bot
        const ids = members ?? (current.members ?? []).map((member) => member.bot)
        const count = new Set([lead, ...ids]).size
        if (count < 2 || count > TEAM_MEMBER_LIMIT)
          return fail('invalid_params', `a team has 2 to ${String(TEAM_MEMBER_LIMIT)} bots`)
        if ([lead, ...ids].some((bot) => !this.#bots.has(bot)))
          return fail('not_found', 'no such bot')
        const team = this.createTeam(id, title ?? current.title ?? 'Team', lead, ids)
        this.#teamKeys.set(key, id)
        return { ok: true, result: team }
      }
      case 'team.delete': {
        const current = this.#conversations.get(request.params.id)
        if (current?.kind !== 'team') return fail('not_found', `no team ${request.params.id}`)
        this.deleteTeam(request.params.id)
        return { ok: true, result: {} }
      }
      case 'conversation.queue.list': {
        const { conversation } = request.params
        if (!this.#conversations.has(conversation)) return fail('not_found', 'no conversation')
        return { ok: true, result: { items: this.queue(conversation) } }
      }
      case 'conversation.queue.edit': {
        const { conversation, turn, text } = request.params
        if (!this.#queued(conversation, turn)) return fail('conflict', `turn ${turn} is not queued`)
        const row = this.messages(conversation).find(
          (candidate) => candidate.turn === turn && candidate.kind === 'user',
        )
        if (row) this.updateRow(row.id, { text })
        this.#emitQueue(conversation)
        const item = this.queue(conversation).find((candidate) => candidate.turn === turn)
        if (!item) return fail('conflict', `turn ${turn} left the queue`)
        return { ok: true, result: item }
      }
      case 'conversation.queue.remove': {
        const { conversation, turn } = request.params
        if (!this.#queued(conversation, turn)) return fail('conflict', `turn ${turn} is not queued`)
        this.#setTurn({ ...this.turn(turn), state: 'stopped', endedAt: this.#at() })
        this.#emitQueue(conversation)
        return { ok: true, result: {} }
      }
      case 'conversation.queue.move': {
        const { conversation, turn, index } = request.params
        const moved = this.#queued(conversation, turn)
        if (!moved) return fail('conflict', `turn ${turn} is not queued`)
        const waiting = this.#waiting(conversation).filter((candidate) => candidate.id !== turn)
        waiting.splice(Math.min(index, waiting.length), 0, moved)
        for (const candidate of waiting) {
          this.#turns.delete(candidate.id)
          this.#turns.set(candidate.id, candidate)
        }
        this.#emitQueue(conversation)
        return { ok: true, result: { items: this.queue(conversation) } }
      }
      case 'conversation.queue.sendNow': {
        const { conversation, turn } = request.params
        const waiting = this.#queued(conversation, turn)
        if (!waiting) return fail('conflict', `turn ${turn} is not queued`)
        for (const running of [...this.#turns.values()]) {
          if (
            running.conversation === conversation &&
            running.state === 'running' &&
            running.trigger !== 'routine'
          ) {
            this.endTurn(running.id, 'interrupted', false)
          }
        }
        this.#setTurn({ ...waiting, state: 'running', startedAt: this.#at() })
        this.#emitQueue(conversation)
        return { ok: true, result: { turn } }
      }
      case 'conversation.stop':
        for (const turn of [...this.#turns.values()]) {
          if (turn.conversation === request.params.conversation && !TERMINAL.has(turn.state)) {
            this.endTurn(turn.id, 'stopped')
          }
        }
        return { ok: true, result: {} }
      case 'account.list':
        return { ok: true, result: { accounts: this.accounts() } }
      case 'websearch.get':
        return { ok: true, result: { providers: this.webSearch } }
      case 'websearch.set': {
        const params = request.params
        const wrong =
          ('apiKey' in params && params.apiKey === FAKE_WRONG_SEARCH_KEY) ||
          ('token' in params && params.token === FAKE_WRONG_SEARCH_KEY)
        if (wrong) {
          return fail(
            'invalid_params',
            `${params.provider} check failed: 401 Unauthorized. Nothing was saved.`,
          )
        }
        if (params.provider === 'google') {
          const account = this.accounts().find((item) => item.id === params.account)
          if (account?.kind !== 'api-key' || account.provider !== 'google') {
            return fail(
              'invalid_params',
              `${params.account} is not a Google API-key account; add one in Models first`,
            )
          }
        }
        const saved: WebSearchProvider = {
          provider: params.provider,
          ready: true,
          month: 0,
          today: 0,
          ...WEB_SEARCH_FREE[params.provider],
          ...('apiKey' in params ? { last4: params.apiKey.slice(-4) } : {}),
          ...('baseUrl' in params ? { baseUrl: params.baseUrl } : {}),
          ...('account' in params ? { account: params.account } : {}),
        }
        const at = this.webSearch.findIndex((item) => item.provider === params.provider)
        this.webSearch =
          at === -1
            ? [...this.webSearch, saved]
            : this.webSearch.map((item, index) => (index === at ? saved : item))
        return { ok: true, result: { providers: this.webSearch } }
      }
      case 'websearch.remove':
        this.webSearch = this.webSearch.filter((item) => item.provider !== request.params.provider)
        return { ok: true, result: { providers: this.webSearch } }
      case 'websearch.order': {
        const named = request.params.providers
        const missing = named.find((name) => !this.webSearch.some((item) => item.provider === name))
        if (missing) return fail('invalid_params', `${missing} is not set up`)
        this.webSearch = [
          ...named.flatMap((name) => this.webSearch.filter((item) => item.provider === name)),
          ...this.webSearch.filter((item) => !named.includes(item.provider)),
        ]
        return { ok: true, result: { providers: this.webSearch } }
      }
      case 'voice.status':
        return { ok: true, result: this.#voiceStatus() }
      case 'voice.stt.open': {
        if (!this.voiceEngines.some((engine) => engine.ready)) {
          return fail('unavailable', 'no speech-to-text engine is ready')
        }
        const session = `stt-${String(++this.#voiceOpened)}`
        this.#voiceSessions.set(session, [])
        return { ok: true, result: { session } }
      }
      case 'voice.stt.push': {
        const chunks = this.#voiceSessions.get(request.params.session)
        if (!chunks) return fail('not_found', 'no such voice session')
        chunks.push(Buffer.from(request.params.audio, 'base64'))
        return { ok: true, result: {} }
      }
      case 'voice.stt.close': {
        const { session } = request.params
        const chunks = this.#voiceSessions.get(session)
        if (!chunks) return fail('not_found', 'no such voice session')
        this.#voiceSessions.delete(session)
        this.voiceHeard.push({ session, audio: Buffer.concat(chunks) })
        return { ok: true, result: { text: this.voiceTranscript, engine: 'cohere-nano' } }
      }
      case 'voice.stt.cancel':
        this.#voiceSessions.delete(request.params.session)
        return { ok: true, result: {} }
      case 'voice.tts.open': {
        if (!this.ttsEngines.some((engine) => engine.ready)) {
          return fail('unavailable', 'no text-to-speech engine is ready')
        }
        if (!/[\p{L}\p{N}]/u.test(request.params.text)) {
          return fail('invalid_params', 'nothing in the text can be spoken')
        }
        const session = `tts-${String(++this.#ttsOpened)}`
        this.#ttsSessions.clear()
        this.#ttsSessions.set(session, [...this.ttsPieces])
        this.ttsTexts.push(request.params.text)
        return { ok: true, result: { session } }
      }
      case 'voice.tts.read': {
        const { session } = request.params
        const pieces = this.#ttsSessions.get(session)
        if (!pieces) return fail('not_found', 'no such text-to-speech session')
        const piece = pieces.shift()
        if (pieces.length === 0) this.#ttsSessions.delete(session)
        return {
          ok: true,
          result: {
            audio: piece?.audio.toString('base64') ?? '',
            rate: piece?.rate ?? 44_100,
            done: pieces.length === 0,
          },
        }
      }
      case 'voice.tts.cancel':
        this.#ttsSessions.delete(request.params.session)
        return { ok: true, result: {} }
      case 'voice.gpu.set':
        this.voiceExternal =
          request.params.url === null ? null : { url: request.params.url, apiKey: null }
        return { ok: true, result: this.#voiceStatus() }
      case 'voice.external.set': {
        const { url, apiKey } = request.params
        this.voiceExternal =
          url === null
            ? null
            : {
                url,
                apiKey:
                  apiKey !== undefined
                    ? apiKey
                    : this.voiceExternal?.url === url
                      ? this.voiceExternal.apiKey
                      : null,
              }
        return { ok: true, result: this.#voiceStatus() }
      }
      case 'voice.install':
        this.voiceInstalls += 1
        return { ok: true, result: this.#voiceStatus() }
      case 'voice.tts.voice.set':
        this.ttsVoice = request.params.voice
        return { ok: true, result: this.#voiceStatus() }
      case 'account.add': {
        const params = request.params
        let created: Account
        if (params.kind === 'chatgpt') {
          created = {
            kind: 'chatgpt',
            id: params.id,
            label: params.label,
            status: 'signed-in',
            skipUntil: null,
            error: null,
            clientId: params.clientId,
          }
        } else if (params.kind === 'subscription') {
          created = {
            kind: 'subscription',
            id: params.id,
            label: params.label,
            status: params.engine === 'antigravity' ? 'signed-out' : 'signed-in',
            skipUntil: null,
            error: null,
            engine: params.engine,
          }
        } else {
          created = {
            kind: 'api-key',
            id: params.id,
            label: params.label,
            status: 'unknown',
            skipUntil: null,
            error: null,
            provider: params.provider,
            baseUrl: params.baseUrl ?? null,
          }
        }
        this.setAccount(created)
        return { ok: true, result: created }
      }
      case 'account.rename': {
        const existing = this.#accounts.get(request.params.id)
        if (!existing) return fail('not_found', `no account ${request.params.id}`)
        const renamed: Account = { ...existing, label: request.params.label }
        this.setAccount(renamed)
        return { ok: true, result: renamed }
      }
      case 'account.remove':
        this.removeAccount(request.params.id)
        return { ok: true, result: {} }
      case 'account.signIn': {
        const engine = request.params.engine && engineName(request.params.engine)
        if (engine !== undefined && engine !== 'claude') {
          const override = this.engineSignInErrors.get(engine)
          if (override) return fail(override.code, override.message)
          const device = this.#devices.get(request.params.id)
          if (!device) return fail('not_found', `no device ${request.params.id}`)
          const onDevice = FAKE_ON_DEVICE_ENGINES[engine]
          if (onDevice) {
            return fail(
              'unavailable',
              `${onDevice.label} has no sign-in that Classify Server can run; run ${onDevice.command} on ${device.name}`,
            )
          }
          if (engine === 'antigravity' || engine === 'auggie') {
            const paste = FAKE_PASTE_ENGINES[engine]
            if (device.kind !== 'primary') {
              return fail(
                'unavailable',
                `${paste.label} signs in through Classify Server on the main device only; run ${paste.command} on ${device.name}`,
              )
            }
            const requestedAccount = engine === 'antigravity' ? request.params.account : undefined
            if (requestedAccount !== undefined) {
              const account = this.#accounts.get(requestedAccount)
              if (!account && requestedAccount !== 'engine:antigravity') {
                return fail('not_found', `no account ${requestedAccount}`)
              }
              if (
                account !== undefined &&
                (account.kind !== 'subscription' || account.engine !== 'antigravity')
              ) {
                return fail('invalid_params', `${requestedAccount} is not an Antigravity account`)
              }
            }
            const target = requestedAccount ?? device.id
            this.#signInSeq += 1
            const signIn = `sgn-test-${String(this.#signInSeq)}`
            const session = {
              url: engine === 'auggie' ? this.auggieSignInUrl : this.antigravitySignInUrl,
              signIn,
            }
            this.engineSignIns.set(`${engine}:${target}`, session)
            this.emitSignIn({ signIn, account: target, engine, phase: 'preparing' })
            this.emitSignIn({
              signIn,
              account: target,
              engine,
              phase: 'waiting-for-code',
              url: session.url,
            })
            return { ok: true, result: session }
          }
          const meta = fakeDeviceEngineMeta(engine)
          if (device.kind !== 'primary') {
            return fail(
              'unavailable',
              `${meta.label} signs in through Classify Server on the main device only; run ${meta.bin} login on ${device.name}`,
            )
          }
          this.#signInSeq += 1
          const signIn = `sgn-test-${String(this.#signInSeq)}`
          const session =
            engine === 'codex'
              ? { url: this.codexVerificationUrl, userCode: this.codexUserCode }
              : engine === 'grok'
                ? { url: meta.url, userCode: meta.userCode, signIn }
                : { url: meta.url, userCode: meta.userCode }
          this.engineSignIns.set(`${engine}:${device.id}`, session)
          if (engine === 'codex') this.codexSignIns.set(device.id, session)
          if (engine === 'grok') {
            this.emitSignIn({ signIn, account: device.id, engine, phase: 'preparing' })
            this.emitSignIn({
              signIn,
              account: device.id,
              engine,
              phase: 'waiting-for-browser',
              url: session.url,
              userCode: session.userCode,
            })
          }
          return { ok: true, result: session }
        }
        const existing = this.#accounts.get(request.params.id)
        if (!existing) return fail('not_found', `no account ${request.params.id}`)
        if (existing.kind !== 'subscription') {
          return fail('invalid_params', 'only a Claude subscription signs in this way')
        }
        const url = `https://claude.ai/oauth/authorize?code=true&client_id=fake&state=${existing.id}`
        this.claudeSignIns.set(existing.id, url)
        return {
          ok: true,
          result: this.signInUserCode === null ? { url } : { url, userCode: this.signInUserCode },
        }
      }
      case 'account.signIn.code': {
        const engine = request.params.engine && engineName(request.params.engine)
        if (engine === 'antigravity' || engine === 'auggie') {
          const paste = FAKE_PASTE_ENGINES[engine]
          const device = this.#devices.get(request.params.id)
          if (!device) return fail('not_found', `no device ${request.params.id}`)
          if (device.kind !== 'primary') {
            return fail(
              'unavailable',
              `${paste.label} signs in through Classify Server on the main device only; run ${paste.command} on ${device.name}`,
            )
          }
          const target =
            engine === 'antigravity' ? (request.params.account ?? device.id) : device.id
          const key = `${engine}:${target}`
          const open = this.engineSignIns.get(key)
          if (!open) {
            return {
              ok: true,
              result: {
                outcome: 'failed',
                error: `no ${paste.label} sign-in is open for this device; start again`,
              },
            }
          }
          if (engine === 'auggie') {
            let reply: unknown = null
            try {
              reply = JSON.parse(request.params.code)
            } catch {
              reply = null
            }
            if (reply === null || typeof reply !== 'object' || Array.isArray(reply)) {
              return {
                ok: true,
                result: {
                  outcome: 'failed',
                  error: 'that is not the sign-in JSON; copy the entire JSON response',
                },
              }
            }
            const signIn = open.signIn ?? 'sgn-test-auggie'
            this.emitSignIn({ signIn, account: target, engine, phase: 'verifying' })
            this.engineSignIns.delete(key)
            if ((reply as { code?: unknown }).code === this.auggieSignInCode) {
              this.emitSignIn({ signIn, account: target, engine, phase: 'done' })
              return { ok: true, result: { outcome: 'ok' } }
            }
            const error = 'Authentication failed: the code [redacted] was not accepted'
            this.emitSignIn({ signIn, account: target, engine, phase: 'failed', reason: error })
            return { ok: true, result: { outcome: 'failed', error } }
          }
          const raw = request.params.code.trim()
          if (!/^[!-~]{8,2048}$/.test(raw)) {
            return { ok: true, result: { outcome: 'failed', error: 'that is not a sign-in code' } }
          }
          const signIn = open.signIn ?? 'sgn-test-antigravity'
          this.emitSignIn({ signIn, account: target, engine, phase: 'verifying' })
          this.engineSignIns.delete(key)
          let extracted: string | null = null
          try {
            extracted = new URL(raw).searchParams.get('code')
          } catch {
            extracted = null
          }
          if (raw === this.antigravitySignInCode || extracted === this.antigravitySignInCode) {
            const targetAccount = this.#accounts.get(target)
            if (
              request.params.account !== undefined &&
              targetAccount?.kind === 'subscription' &&
              targetAccount.engine === 'antigravity'
            ) {
              this.setAccount({
                ...targetAccount,
                status: 'signed-in',
                error: null,
                skipUntil: null,
                identity: targetAccount.identity ?? 'person@example.com',
              })
            } else if (request.params.account === undefined || targetAccount === undefined) {
              this.setAgent(device.id, 'antigravity', true, '0.1.0', true, 'person@example.com')
            }
            this.emitSignIn({ signIn, account: target, engine, phase: 'done' })
            return { ok: true, result: { outcome: 'ok' } }
          }
          const error = 'login failed: the authorization code [redacted] was not accepted'
          this.emitSignIn({ signIn, account: target, engine, phase: 'failed', reason: error })
          return { ok: true, result: { outcome: 'failed', error } }
        }
        if (engine !== undefined && engine !== 'claude') {
          const label = fakeDeviceEngineMeta(engine).label
          return fail(
            'invalid_params',
            `the ${label} device sign-in takes no code; wait for it with account.signIn.wait`,
          )
        }
        const existing = this.#accounts.get(request.params.id)
        if (!existing) return fail('not_found', `no account ${request.params.id}`)
        if (existing.kind !== 'subscription' || !this.claudeSignIns.delete(existing.id)) {
          return {
            ok: true,
            result: {
              outcome: 'failed',
              error: 'no sign-in is open for this account; start again',
            },
          }
        }
        if (request.params.code !== this.claudeSignInCode) {
          return {
            ok: true,
            result: {
              outcome: 'failed',
              error: "Couldn't log in: That code wasn't accepted.",
            },
          }
        }
        this.setAccount({ ...existing, status: 'signed-in', error: null, skipUntil: null })
        return { ok: true, result: { outcome: 'ok' } }
      }
      case 'account.signIn.wait': {
        const engine = request.params.engine && engineName(request.params.engine)
        if (engine === 'claude') {
          return fail('invalid_params', 'a Claude Code sign-in finishes with account.signIn.code')
        }
        if (engine === 'antigravity' || engine === 'auggie') {
          return fail(
            'invalid_params',
            `the ${FAKE_PASTE_ENGINES[engine].label} sign-in finishes with account.signIn.code`,
          )
        }
        const device = this.#devices.get(request.params.id)
        if (!device) return fail('not_found', `no device ${request.params.id}`)
        const meta = fakeDeviceEngineMeta(engine)
        if (device.kind !== 'primary') {
          return fail(
            'unavailable',
            `${meta.label} signs in through Classify Server on the main device only; run ${meta.bin} login on ${device.name}`,
          )
        }
        const key = `${engine}:${device.id}`
        const open = this.engineSignIns.get(key)
        if (!open) {
          return {
            ok: true,
            result: {
              outcome: 'failed',
              error: `no ${meta.label} sign-in is open for this device; start again`,
            },
          }
        }
        const queue = engine === 'codex' ? this.codexWaitQueue : this.engineWaitQueues.get(engine)
        const next = queue?.shift() ?? { outcome: 'ok' as const }
        const shouldEmit =
          engine === 'codex'
            ? this.codexSignInEmitAgent
            : (this.engineEmitAgent.get(engine) ?? false)
        if (next.outcome === 'ok') {
          this.engineSignIns.delete(key)
          if (engine === 'codex') this.codexSignIns.delete(device.id)
          if (shouldEmit) this.setAgent(device.id, engine, true)
          if (engine === 'grok') {
            const signIn = open.signIn ?? `sgn-test-${engine}`
            this.emitSignIn({ signIn, account: device.id, engine, phase: 'verifying' })
            this.emitSignIn({ signIn, account: device.id, engine, phase: 'done' })
          }
        } else if (next.outcome === 'failed') {
          this.engineSignIns.delete(key)
          if (engine === 'codex') this.codexSignIns.delete(device.id)
          if (engine === 'grok') {
            const signIn = open.signIn ?? `sgn-test-${engine}`
            this.emitSignIn({
              signIn,
              account: device.id,
              engine,
              phase: 'failed',
              reason: next.error,
            })
          }
        }
        return { ok: true, result: next }
      }
      case 'account.signIn.key': {
        const engine = request.params.engine && engineName(request.params.engine)
        if (engine === 'claude') {
          return fail(
            'invalid_params',
            'only Codex, GitHub Copilot, Auggie, Kiro and Grok Build sign in with a key',
          )
        }
        if (engine === 'antigravity') {
          return fail(
            'invalid_params',
            'Antigravity takes no key in Classify Server; start its sign-in with account.signIn and paste the code with account.signIn.code',
          )
        }
        const device = this.#devices.get(request.params.id)
        if (!device) return fail('not_found', `no device ${request.params.id}`)
        const meta = fakeDeviceEngineMeta(engine)
        const label = engine === 'auggie' ? FAKE_PASTE_ENGINES.auggie.label : meta.label
        const command =
          engine === 'auggie' ? FAKE_PASTE_ENGINES.auggie.command : `${meta.bin} login`
        if (device.kind !== 'primary') {
          return fail(
            'unavailable',
            `${label} signs in through Classify Server on the main device only; run ${command} on ${device.name}`,
          )
        }
        if (engine === 'auggie') {
          try {
            const parsed: unknown = JSON.parse(request.params.apiKey)
            if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
              return fail(
                'invalid_params',
                'the Auggie token is the session JSON from a signed-in machine',
              )
            }
          } catch {
            return fail(
              'invalid_params',
              'the Auggie token is the session JSON from a signed-in machine',
            )
          }
        }
        this.engineSignIns.delete(`${engine}:${device.id}`)
        if (engine === 'codex') this.codexSignIns.delete(device.id)
        const result =
          engine === 'codex'
            ? this.codexKeyResult
            : (this.engineKeyResults.get(engine) ?? { outcome: 'ok' as const })
        const shouldEmit =
          engine === 'codex'
            ? this.codexSignInEmitAgent
            : (this.engineEmitAgent.get(engine) ?? false)
        if (result.outcome === 'ok' && shouldEmit) {
          this.setAgent(device.id, engine, true)
        }
        return { ok: true, result }
      }
      case 'account.signIn.cancel': {
        const engine = request.params.engine && engineName(request.params.engine)
        if (engine !== undefined && engine !== 'claude') {
          const target =
            engine === 'antigravity'
              ? (request.params.account ?? request.params.id)
              : request.params.id
          const key = `${engine}:${target}`
          const open = this.engineSignIns.get(key)
          this.engineSignIns.delete(key)
          if (engine === 'codex') this.codexSignIns.delete(request.params.id)
          if (open?.signIn) {
            this.emitSignIn({
              signIn: open.signIn,
              account: target,
              engine,
              phase: 'failed',
              reason: 'the sign-in was cancelled',
            })
          }
        } else {
          this.claudeSignIns.delete(request.params.id)
        }
        return { ok: true, result: {} }
      }
      case 'account.test': {
        const existing = this.#accounts.get(request.params.id)
        if (!existing) return fail('not_found', `no account ${request.params.id}`)
        if (existing.kind === 'api-key') {
          const updated: Account = { ...existing, status: 'ok', error: null }
          this.setAccount(updated)
          return { ok: true, result: { outcome: 'ok' } }
        }
        if (existing.status === 'signed-out') {
          return { ok: true, result: { outcome: 'failed', error: 'signed out' } }
        }
        const updated: Account = { ...existing, status: 'signed-in', error: null, skipUntil: null }
        this.setAccount(updated)
        return { ok: true, result: { outcome: 'ok' } }
      }
      case 'prefs.get':
        return { ok: true, result: { ...this.prefs(), eventSeq: this.#seq } }
      case 'prefs.pins.set': {
        const { pins, key } = request.params
        if (this.#prefsKeys.has(key)) return { ok: true, result: { pins: this.#pins } }
        if (new Set(pins).size !== pins.length) return fail('invalid_params', 'pin listed twice')
        this.#prefsKeys.add(key)
        this.setPins(pins)
        return { ok: true, result: { pins: this.#pins } }
      }
      case 'prefs.hidden.set': {
        const { hidden, key } = request.params
        if (this.#prefsKeys.has(key)) return { ok: true, result: { hidden: [...this.#hidden] } }
        if (new Set(hidden).size !== hidden.length)
          return fail('invalid_params', 'hidden listed twice')
        this.#prefsKeys.add(key)
        this.setHidden(hidden)
        return { ok: true, result: { hidden: [...this.#hidden] } }
      }
      case 'prefs.teams.set':
      case 'prefs.groups.set': {
        const teams =
          request.method === 'prefs.teams.set' ? request.params.teams : request.params.groups
        const { key } = request.params
        const answer = () =>
          request.method === 'prefs.teams.set'
            ? { ok: true, result: { teams: this.#teams } }
            : { ok: true, result: { groups: this.#teams } }
        if (this.#prefsKeys.has(key)) return answer()
        if (new Set(teams.map((team) => team.id)).size !== teams.length) {
          return fail('invalid_params', 'team listed twice')
        }
        if (teams.some((team) => !team.memberIds.includes(team.coordinatorId))) {
          return fail('invalid_params', 'coordinator missing from members')
        }
        this.#prefsKeys.add(key)
        this.setTeams(teams)
        return answer()
      }
      case 'prefs.appearance.set': {
        const { key, ...appearance } = request.params
        if (!this.#prefsKeys.has(key)) {
          this.#prefsKeys.add(key)
          this.setAppearance(appearance)
        }
        return {
          ok: true,
          result: this.#appearance.get(appearance.bot) ?? { bot: appearance.bot },
        }
      }
      case 'settings.get':
        return { ok: true, result: { ...this.settings(), eventSeq: this.#seq } }
      case 'conversation.suggestReply.reset': {
        const { key } = request.params
        if (!this.#suggestionKeys.has(key)) {
          this.#suggestionKeys.add(key)
          this.setSettings({ replyStyle: null })
        }
        return { ok: true, result: {} }
      }
      case 'settings.update': {
        const { key, confirm, ...change } = request.params
        const replay = this.#settingsKeys.get(key)
        if (replay) return { ok: true, result: replay }
        if (change.permission === 'full' && confirm !== 'full-access') {
          return fail('invalid_params', 'full access needs confirm: full-access')
        }
        const { handoff, cleanup, memorySync, voiceDuplex, ...plain } = change
        this.setSettings({
          ...plain,
          ...(voiceDuplex
            ? {
                voiceDuplex: {
                  acquire: voiceDuplex.acquire ?? null,
                  health: voiceDuplex.health ?? null,
                  release: voiceDuplex.release ?? null,
                },
              }
            : {}),
          ...(cleanup
            ? {
                cleanup: {
                  cacheMaxAgeDays: 7,
                  cacheMaxBytes: 524_288_000,
                  logsMaxAgeDays: 14,
                  logsMaxBytes: 209_715_200,
                  episodicRetentionDays: null,
                  ...this.#settings.cleanup,
                  ...cleanup,
                },
              }
            : {}),
          ...(memorySync
            ? {
                memorySync: {
                  asideSync: false,
                  dailyConsolidation: false,
                  ...this.#settings.memorySync,
                  ...memorySync,
                },
              }
            : {}),
          ...(handoff
            ? { handoff: { default: 'ask', ...this.#settings.handoff, ...handoff } }
            : {}),
        })
        this.#settingsKeys.set(key, this.settings())
        return { ok: true, result: this.settings() }
      }
      case 'bot.update': {
        const { id, key, name, appearance, chain, effort, permission, confirm, checkIn, tier } =
          request.params
        const replay = this.#botKeys.get(key)
        if (replay) return { ok: true, result: replay }
        if (!this.#bots.has(id)) return fail('not_found', 'no such bot')
        if (permission === 'full' && confirm !== 'full-access') {
          return fail('invalid_params', 'full access needs confirm: full-access')
        }
        const bot = this.updateBot(id, {
          name,
          appearance,
          chain,
          effort,
          permission,
          checkIn,
          tier,
        })
        this.#botKeys.set(key, bot)
        return { ok: true, result: bot }
      }
      case 'profile.read':
        return { ok: true, result: this.profile() }
      case 'profile.write': {
        const { text, key, baseModifiedAt } = request.params
        const replay = this.#profileKeys.get(key)
        if (replay) return { ok: true, result: replay }
        if (baseModifiedAt !== undefined && baseModifiedAt !== this.#profile.modifiedAt) {
          return fail('conflict', 'the file changed')
        }
        const written = this.writeProfile(text)
        this.#profileKeys.set(key, written)
        return { ok: true, result: written }
      }
      case 'bot.files.list': {
        const { bot, dir } = request.params
        if (!this.#bots.has(bot)) return fail('not_found', 'no such bot')
        const prefix = dir === undefined || dir === '' ? '' : `${dir}/`
        const files = [
          ...(this.#files.get(bot) ?? new Map<string, { text: string; modifiedAt: string }>()),
        ]
          .filter(([path]) => path.startsWith(prefix))
          .map(([path, file]) => ({
            path,
            size: Buffer.byteLength(file.text),
            modifiedAt: file.modifiedAt,
          }))
          .sort((left, right) => left.path.localeCompare(right.path))
        if (prefix !== '' && files.length === 0) return fail('not_found', 'no such directory')
        return { ok: true, result: { files } }
      }
      case 'bot.files.read': {
        const { bot, path } = request.params
        const file = this.botFile(bot, path)
        if (!file) return fail('not_found', 'no such file')
        return { ok: true, result: { path, ...file } }
      }
      case 'bot.files.write': {
        const { bot, path, text, key, baseModifiedAt } = request.params
        const replay = this.#fileKeys.get(key)
        if (replay) return { ok: true, result: replay }
        if (!this.#bots.has(bot)) return fail('not_found', 'no such bot')
        const existing = this.botFile(bot, path)
        if (existing?.text !== text && baseModifiedAt !== undefined) {
          if (existing?.modifiedAt !== baseModifiedAt) return fail('conflict', 'the file changed')
        }
        const written = this.writeBotFile(bot, path, text)
        this.#fileKeys.set(key, written)
        return { ok: true, result: written }
      }
      case 'bot.files.delete': {
        const { bot, path } = request.params
        if (!this.#files.get(bot)?.delete(path)) return fail('not_found', 'no such file')
        return { ok: true, result: {} }
      }
      case 'model.list':
        return { ok: true, result: { accounts: this.modelLists(), eventSeq: this.#seq } }
      case 'model.refresh':
        if (this.onModelRefresh) this.onModelRefresh()
        else {
          for (const list of this.modelLists()) {
            this.setModelList({
              state: 'fresh',
              account: list.account,
              models: list.models,
              builtIn: list.builtIn,
              fetchedAt: this.#at(),
            })
          }
        }
        return { ok: true, result: {} }
      case 'model.apply': {
        const params = request.params
        const replay = this.#modelApplyKeys.get(params.key)
        if (replay !== undefined) return { ok: true, result: replay }
        if (params.scope === 'bots') {
          const ids = params.ids
          if (new Set(ids).size !== ids.length) return fail('invalid_params', 'listed twice')
          if (ids.some((id) => !this.#bots.has(id))) return fail('not_found', 'no such bot')
          let changed = 0
          let tierCleared = 0
          const bots = ids.map((id) => {
            const current = this.#bots.get(id)
            if (!current) throw new Error(`no bot ${id}`)
            const tail = params.keepFallbacks
              ? current.chain
                  .slice(1)
                  .filter(
                    (entry) =>
                      entry.account !== params.model.account || entry.model !== params.model.model,
                  )
              : []
            const nextChain = [params.model, ...tail]
            const nextEffort = params.effort === undefined ? current.effort : params.effort
            const hadTier = current.tier !== undefined && current.tier !== null
            const chainChanged = JSON.stringify(current.chain) !== JSON.stringify(nextChain)
            if (chainChanged || hadTier || current.effort !== nextEffort) changed += 1
            if (hadTier) tierCleared += 1
            return this.updateBot(id, {
              chain: nextChain,
              ...(params.effort === undefined ? {} : { effort: params.effort }),
            })
          })
          if (params.includesNewBotDefault && this.#settings.tasks !== undefined) {
            const tasks = this.#settings.tasks
            this.setSettings({
              tasks: {
                ...tasks,
                default: {
                  ...tasks.default,
                  model: params.model,
                  effort: params.effort === undefined ? tasks.default.effort : params.effort,
                  source: 'manual',
                  change: null,
                },
              },
            })
          }
          const result = { scope: 'bots' as const, bots, changed, tierCleared }
          this.#modelApplyKeys.set(params.key, result)
          return { ok: true, result }
        }
        const conversations = params.conversations
        if (new Set(conversations).size !== conversations.length) {
          return fail('invalid_params', 'listed twice')
        }
        if (conversations.some((id) => !this.#conversations.has(id))) {
          return fail('not_found', 'no conversation')
        }
        let changed = 0
        const updated = conversations.map((id) => {
          const current = this.conversation(id)
          const nextModel = params.model
          const nextEffort = params.effort === undefined ? current.effort : params.effort
          const modelChanged = JSON.stringify(current.model ?? null) !== JSON.stringify(nextModel)
          if (modelChanged || (current.effort ?? null) !== nextEffort) changed += 1
          return this.updateConversation(id, {
            model: nextModel,
            ...(params.effort === undefined ? {} : { effort: params.effort }),
          })
        })
        const result = { scope: 'overrides' as const, conversations: updated, changed }
        this.#modelApplyKeys.set(params.key, result)
        return { ok: true, result }
      }
      case 'conversation.settings': {
        const { conversation, key, confirm, model, effort, permission, replySuggest } =
          request.params
        const replay = this.#conversationKeys.get(key)
        if (replay) return { ok: true, result: replay }
        if (!this.#conversations.has(conversation)) return fail('not_found', 'no conversation')
        if (permission === 'full' && confirm !== 'full-access') {
          return fail('invalid_params', 'full access needs confirm: full-access')
        }
        if (replySuggest !== undefined && replySuggest !== null && replySuggest !== false) {
          return fail('invalid_params', 'replySuggest must be false or null')
        }
        if (model) {
          if (model.account === undefined) {
            const listed = [...this.#models.values()].some((list) =>
              list.models.some((m) => m.id === model.model),
            )
            if (!listed) return fail('not_found', `no model ${model.model}`)
          } else if (!this.#models.get(model.account)?.models.some((m) => m.id === model.model)) {
            return fail('not_found', `no model ${model.model} on ${model.account}`)
          }
        }
        const updated = this.updateConversation(conversation, {
          ...(model === undefined ? {} : { model }),
          ...(effort === undefined ? {} : { effort }),
          ...(permission === undefined ? {} : { permission }),
          ...(replySuggest === undefined
            ? {}
            : { replySuggest: replySuggest === false ? (false as const) : undefined }),
        })
        this.#conversationKeys.set(key, updated)
        return { ok: true, result: updated }
      }
      case 'conversation.retry': {
        const { conversation, turn, key } = request.params
        const replay = this.#turnKeys.get(key)
        if (replay) return { ok: true, result: { turn: replay } }
        const newest = [...this.#turns.values()].findLast(
          (candidate) => candidate.conversation === conversation,
        )
        if (newest?.id !== turn) return fail('conflict', 'retry is offered on the newest turn only')
        if (newest.state !== 'error' && newest.state !== 'interrupted') {
          return fail('conflict', 'retry is offered on an error or interrupted turn')
        }
        const retried: Turn = {
          ...newest,
          id: `turn-${key}`,
          trigger: 'retry',
          state: 'running',
          attempts: [],
          partial: null,
          startedAt: this.#at(),
          endedAt: null,
        }
        this.#setTurn(retried)
        this.#turnKeys.set(key, retried.id)
        this.onSend?.(retried)
        return { ok: true, result: { turn: retried.id } }
      }
      case 'conversation.edit': {
        const params = request.params as Params<'conversation.edit'>
        const { conversation, message, text, key, comments } = params
        const replay = this.#turnKeys.get(key)
        if (replay) return { ok: true, result: { turn: replay } }
        const row = this.messages(conversation).find((candidate) => candidate.id === message)
        if (!row) return fail('not_found', `no message ${message}`)
        if (row.kind !== 'user' || row.replaced)
          return fail('conflict', 'that message cannot be edited')
        const existing = row.comments ?? []
        const checked = this.#resolveComments(conversation, text, comments, existing)
        if (!checked.ok) return fail(checked.code, checked.message)
        const turn = this.editMessage(
          conversation,
          message,
          text,
          `turn-${key}`,
          comments === undefined ? undefined : checked.comments,
        )
        this.#turnKeys.set(key, turn.id)
        this.onSend?.(turn)
        return { ok: true, result: { turn: turn.id } }
      }
      case 'conversation.markRead': {
        const { conversation, seq } = request.params
        if (!this.#conversations.has(conversation))
          return fail('not_found', `no conversation ${conversation}`)
        return { ok: true, result: this.markRead(conversation, seq) }
      }
      case 'message.react': {
        const { message, emoji, key, remove } = request.params
        if (this.#reactKeys.has(key)) return { ok: true, result: {} }
        if (![...this.#messages.values()].flat().some((row) => row.id === message)) {
          return fail('not_found', `no message ${message}`)
        }
        this.#reactKeys.add(key)
        this.react(message, emoji, null, remove === true)
        return { ok: true, result: {} }
      }
      case 'approval.list':
        return {
          ok: true,
          result: {
            approvals: [...this.#approvals.values()],
          },
        }
      case 'approval.resolve': {
        const { id, decision, key } = request.params
        const replay = this.#approvalKeys.get(key)
        if (replay) return { ok: true, result: replay }
        const current = this.#approvals.get(id)
        if (!current) return fail('not_found', `no approval ${id}`)
        if (current.state !== 'pending')
          return fail('conflict', 'that approval was already answered')
        const draftDecision = decision === 'send' || decision === 'discard'
        if (draftDecision !== (current.kind === 'draft'))
          return fail('invalid_params', `${decision} does not answer a ${current.kind} approval`)
        const allowed = decision === 'allow-once' || decision === 'send'
        const decided = this.decideApproval(id, allowed ? 'allowed' : 'denied', 'device')
        this.#approvalKeys.set(key, decided)
        return { ok: true, result: decided }
      }
      case 'elicitation.list':
        return {
          ok: true,
          result: {
            elicitations: [...this.#elicitations.values()],
          },
        }
      case 'elicitation.answer': {
        const { id, connection, tool, step, action, content } = request.params
        const current = this.#elicitations.get(id)
        if (!current) return fail('not_found', `no elicitation ${id}`)
        if (current.address !== connection || current.tool !== tool || current.step !== step) {
          return fail('conflict', 'this answer does not match the pending request')
        }
        if (current.state !== 'pending')
          return fail('conflict', 'that elicitation was already answered')
        let next: Exclude<ElicitationState, 'pending'>
        if (action === 'accept') {
          const problem = fakeElicitationContentProblem(current.requestedSchema, content ?? {})
          if (problem !== null) return fail('invalid_params', problem)
          next = 'accepted'
        } else if (action === 'decline') {
          next = 'declined'
        } else {
          next = 'cancelled'
        }
        const decided = this.decideElicitation(id, next, 'device')
        return { ok: true, result: decided }
      }
      case 'approval.edit': {
        const { id, arguments: editedArguments, key } = request.params
        const current = this.#approvals.get(id)
        if (!current) return fail('not_found', `no approval ${id}`)
        const replay = this.#approvalEditKeys.get(key)
        if (replay !== undefined) return { ok: true, result: replay }
        if (current.kind !== 'draft') {
          return fail('invalid_params', 'only a draft approval can be edited')
        }
        if (current.state !== 'pending') {
          return fail('conflict', 'that approval is already answered')
        }
        const base = this.#draftArguments.get(id) ?? derivedDraftArguments(current.preview)
        const mapping = this.#draftMappings.get(id) ?? inferMappedMapping(current.preview, base)
        const changes: Record<string, string> = {}
        for (const [name, value] of Object.entries(editedArguments)) {
          if (!Object.hasOwn(base, name)) {
            return fail('invalid_params', `unknown argument "${name}"`)
          }
          if (JSON.stringify(base[name]) === JSON.stringify(value)) continue
          if (
            !fakeEditableArgument(name, mapping) ||
            typeof base[name] !== 'string' ||
            typeof value !== 'string'
          ) {
            return fail('invalid_params', `argument "${name}" cannot be edited`)
          }
          changes[name] = value
        }
        const existingObserved =
          current.observed ??
          (current.preview.form === 'table' ? (current.preview.observed ?? null) : null)
        if (Object.keys(changes).length === 0) {
          const result = {
            arguments: base,
            observed: existingObserved,
            preview: current.preview,
            recipientChanged: false,
          }
          this.#approvalEditKeys.set(key, result)
          return { ok: true, result }
        }
        const nextArguments = { ...base, ...changes }
        const hook = this.#draftEditHooks.get(id)
        const override = hook?.(nextArguments)
        let preview: DraftPreview
        if (override?.preview !== undefined) {
          preview = override.preview
        } else if (current.preview.form === 'mapped') {
          preview = {
            form: 'mapped',
            address: current.preview.address,
            to: mappedText(nextArguments, mapping.to),
            subject: mappedText(nextArguments, mapping.subject),
            body: mappedText(nextArguments, mapping.body),
            attachments: [...current.preview.attachments],
          }
        } else {
          const tableObserved =
            override !== undefined && Object.hasOwn(override, 'observed')
              ? observedText(override.observed)
              : current.preview.observed
          preview = {
            form: 'table',
            address: current.preview.address,
            rows: fakeTableRows(nextArguments),
            ...(tableObserved === undefined ? {} : { observed: tableObserved }),
          }
        }
        const observed =
          override !== undefined && Object.hasOwn(override, 'observed')
            ? override.observed
            : existingObserved
        const recipientChanged = override?.recipientChanged === true
        const updated: Approval = {
          ...current,
          detail: JSON.stringify(nextArguments),
          preview,
          edited: true,
          ...(observed === undefined ? {} : { observed }),
        }
        const result = {
          arguments: nextArguments,
          observed: observed ?? null,
          preview,
          recipientChanged,
        }
        this.#approvals.set(id, updated)
        this.#draftArguments.set(id, nextArguments)
        this.#approvalEditKeys.set(key, result)
        this.#store({ event: 'approval', seq: 0, data: updated })
        return { ok: true, result }
      }
      case 'secret.answer': {
        const answer = request.params
        const row = [...this.#messages.values()].flat().find((each) => each.id === answer.message)
        if (row?.kind !== 'assistant' || !row.secret)
          return fail('not_found', `no secret card ${answer.message}`)
        if (row.secret.outcome) return { ok: true, result: row.secret }
        if (Date.parse(row.secret.expiresAt) <= Date.now()) {
          this.updateRow(row.id, { secret: { ...row.secret, outcome: { by: 'expired' } } })
          return fail('conflict', 'that card has expired')
        }
        if (answer.by === 'save') this.#secretValues.set(row.secret.target, answer.value)
        const card: SecretCard = {
          ...row.secret,
          outcome:
            answer.by === 'save'
              ? { by: 'saved', last4: answer.value.length >= 12 ? answer.value.slice(-4) : '' }
              : { by: 'cancelled' },
        }
        this.updateRow(row.id, {
          text: `${row.secret.label}\n\n${row.secret.reason}\n\n${
            card.outcome?.by === 'saved'
              ? 'Stored in'
              : card.outcome === undefined
                ? 'Saves to'
                : 'Not stored:'
          } ${row.secret.target}`,
          secret: card,
        })
        return { ok: true, result: card }
      }
      case 'worker.list': {
        const { bot, team } = request.params
        if (bot !== undefined && team !== undefined) {
          return fail('invalid_params', 'worker.list takes bot or team, not both')
        }
        if (team !== undefined) {
          const conversation = this.#conversations.get(team)
          if (conversation?.kind !== 'team') return fail('not_found', `no team ${team}`)
          const members = new Set((conversation.members ?? []).map((member) => member.bot))
          return {
            ok: true,
            result: { workers: this.workers().filter((row) => members.has(row.bot)) },
          }
        }
        if (bot === undefined) return fail('invalid_params', 'worker.list needs a bot')
        return { ok: true, result: { workers: this.workers().filter((row) => row.bot === bot) } }
      }
      case 'worker.default.list':
        return { ok: true, result: { defaults: this.workerDefaults() } }
      case 'worker.start': {
        const params = request.params
        const existing = this.#workers.get(params.id)
        if (existing) return { ok: true, result: existing }
        if (!params.bot) return fail('invalid_params', 'a start needs a bot')
        if (!this.#bots.has(params.bot)) return fail('not_found', `no bot ${params.bot}`)
        const allDevices = [...this.#devices.values()]
        const folder = params.folder ?? this.#settings.folder ?? '~'
        let deviceId: string | null = null
        let placement: string | null = null
        let status: Worker['status'] = params.status ?? 'running'
        let progress: string | null = null
        let tmux: string | null = `maru-runs:${params.id}`
        let capabilities: Worker['capabilities'] = ['steer', 'stop', 'rerun', 'terminal']
        if (params.device !== undefined) {
          const picked = this.#devices.get(params.device)
          if (!picked) return fail('not_found', `no device ${params.device}`)
          deviceId = picked.id
          if (picked.revoked) {
            status = 'needs-input'
            placement = `pinned for this job, but the device ${picked.name} is revoked`
            progress = placement
            tmux = null
            capabilities = []
          } else if (picked.kind !== 'primary' && picked.kind !== 'ssh') {
            status = 'needs-input'
            placement = `pinned for this job, but the device ${picked.name} cannot run Workers`
            progress = placement
            tmux = null
            capabilities = []
          } else {
            placement = 'pinned for this job'
          }
        } else if (allDevices.length > 0) {
          const runnable = allDevices.filter(
            (device) => !device.revoked && (device.kind === 'primary' || device.kind === 'ssh'),
          )
          const preferred =
            (this.#settings.device
              ? runnable.find((device) => device.id === this.#settings.device)
              : undefined) ?? runnable.find((device) => device.kind === 'primary')
          if (preferred) {
            deviceId = preferred.id
            placement =
              preferred.id === this.#settings.device ? 'the default device' : 'the main device'
          } else {
            status = 'needs-input'
            placement = 'no device can run this job'
            progress = placement
            tmux = null
            capabilities = []
          }
        }
        const now = this.#at()
        const created = this.setWorker({
          id: params.id,
          bot: params.bot,
          conversation: params.conversation ?? `${params.bot}-main`,
          turn: null,
          kind: params.kind,
          engine: params.engine ?? null,
          prompt: params.prompt ?? `Run command: ${params.command ?? ''}`,
          status,
          title: params.title,
          progress,
          activity: null,
          stopRequested: false,
          seen: !['done', 'failed', 'cancelled', 'stale'].includes(status),
          device: deviceId,
          folder,
          placement,
          tmux,
          transcript: null,
          capabilities,
          links: params.links ?? null,
          ...(params.model === undefined ? {} : { model: params.model }),
          ...(params.account === undefined ? {} : { account: params.account }),
          ...(params.command === undefined ? {} : { command: params.command }),
          ...(params.progressFile === undefined ? {} : { progressFile: params.progressFile }),
          ...(params.progressEverySeconds === undefined
            ? {}
            : { progressEverySeconds: params.progressEverySeconds }),
          startedAt: now,
          updatedAt: now,
        })
        return { ok: true, result: created }
      }
      case 'voice.call.open': {
        if (this.voiceCallConflictNext > 0) {
          this.voiceCallConflictNext -= 1
          return fail('conflict', 'this device already has an open call')
        }
        if (this.#activeVoiceCall !== null) {
          return fail('conflict', 'this device already has an open call')
        }
        const { conversation, language } = request.params
        const row = [...this.#conversations.values()].find((item) => item.id === conversation)
        if (!row) return fail('not_found', `no conversation ${conversation}`)
        if (row.kind !== 'main' && row.kind !== 'team') {
          return fail('invalid_params', 'voice calls support direct chats only')
        }
        let bot = row.bot
        if (row.kind === 'team') {
          if (this.voiceCallLegacyTeamRefusal) {
            return fail('invalid_params', 'voice calls support direct chats only')
          }
          const leaders = (row.members ?? [])
            .filter((member) => member.role === 'leader')
            .map((member) => member.bot)
          if (leaders.length === 0) return fail('invalid_params', 'this team has no leader')
          bot = leaders.includes(row.bot) ? row.bot : (leaders[0] as string)
        }
        const call = `call-${randomBytes(8).toString('hex')}`
        const ticket = randomBytes(12).toString('hex')
        this.voiceCallTicketsIssued.push(ticket)
        this.#voiceCallTickets.set(ticket, { call })
        this.#voiceCalls.set(call, { call, conversation, ended: false })
        this.#activeVoiceCall = call
        this.voiceCallOpens.push({ conversation, language })
        this.voiceCallBots.push({ call, conversation, bot })
        return {
          ok: true,
          result: {
            call,
            ticket,
            path: `/voice/call/${ticket}`,
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
          },
        }
      }
      case 'voice.call.interrupt': {
        this.voiceCallInterrupts.push({ call: request.params.call, turn: request.params.turn })
        return { ok: true, result: {} }
      }
      case 'voice.call.close': {
        const { call } = request.params
        this.voiceCallCloses.push({ call })
        const row = this.#voiceCalls.get(call)
        if (row) row.ended = true
        if (this.#activeVoiceCall === call) this.#activeVoiceCall = null
        const socket = this.#voiceCallSockets.get(call)
        if (socket && socket.readyState === WebSocket.OPEN) socket.close(1000, 'closed')
        return { ok: true, result: {} }
      }
      case 'terminal.open':
      case 'terminal.openState': {
        const state = request.method === 'terminal.openState'
        const { target, mode } = request.params
        if (target.kind === 'exec') return this.#openExecTerminal(target.id, mode, state)
        if (target.kind !== 'worker') return fail('not_found', 'run terminals are not in the fake')
        const worker = this.#workers.get(target.id)
        if (!worker) return fail('not_found', `no worker ${target.id}`)
        if (worker.tmux === null || !worker.capabilities.includes('terminal')) {
          return fail('forbidden', 'this worker has no terminal')
        }
        const ticket = randomBytes(12).toString('hex')
        this.#terminalTickets.set(ticket, { workerId: worker.id, mode, state })
        const record = { workerId: worker.id, mode }
        if (state) this.terminalStateOpens.push(record)
        else this.terminalOpens.push(record)
        return {
          ok: true,
          result: {
            ticket,
            path: `/terminal/${ticket}`,
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
          },
        }
      }
      case 'device.exec.skip':
        return { ok: true, result: {} }
      case 'worker.steer':
      case 'worker.stop':
      case 'worker.rerun':
      case 'worker.dismiss': {
        const { id } = request.params
        const worker = this.#workers.get(id)
        if (!worker) return fail('not_found', 'no such worker')
        const action = request.method.slice('worker.'.length) as
          'steer' | 'stop' | 'rerun' | 'dismiss'
        if (action !== 'dismiss' && !worker.capabilities.includes(action)) {
          return fail('forbidden', `this worker cannot ${action}`)
        }
        if (request.method === 'worker.steer') {
          this.steers.push({ id, text: request.params.text })
          return { ok: true, result: {} }
        }
        if (action === 'stop') {
          this.updateWorker(id, { stopRequested: true })
          return { ok: true, result: {} }
        }
        if (action === 'rerun') {
          return {
            ok: true,
            result: this.updateWorker(id, { status: 'running', stopRequested: false, seen: true }),
          }
        }
        return {
          ok: true,
          result: worker.seen ? worker : this.updateWorker(id, { seen: true }),
        }
      }
      case 'worker.switch': {
        const { id, account } = request.params
        const worker = this.#workers.get(id)
        if (!worker) return fail('not_found', 'no such worker')
        if (worker.account === account) return fail('conflict', 'this Worker already runs on it')
        return { ok: true, result: this.updateWorker(id, { account, status: 'running' }) }
      }
      case 'agent.install':
        return { ok: true, result: { outcome: 'ok' } }
      case 'agent.list': {
        const device = request.params.device
        const agents =
          device === undefined
            ? [...this.#agents]
            : this.#agents.filter((agent) => agent.device === device)
        return { ok: true, result: { agents, eventSeq: this.#seq } }
      }
      case 'agent.connect': {
        const { device, name } = request.params
        const existing = this.#agents.find(
          (agent) => agent.device === device && agent.name === name,
        )
        if (!existing) return fail('not_found', `the device ${device} reported no agent ${name}`)
        const updated = this.setAgent(device, name, existing.signedIn, existing.version, true)
        return { ok: true, result: updated }
      }
      case 'agent.disconnect': {
        const { device, name } = request.params
        const existing = this.#agents.find(
          (agent) => agent.device === device && agent.name === name,
        )
        if (!existing) return fail('not_found', `the device ${device} reported no agent ${name}`)
        const updated = this.setAgent(device, name, existing.signedIn, existing.version, false)
        return { ok: true, result: updated }
      }
      case 'connect.info':
        if (this.connectInfo === null) return fail('not_found', 'connect.info is not in the fake')
        return { ok: true, result: this.connectInfo }
      case 'device.list':
        if (this.#devices.size === 0) return fail('not_found', 'device.list is not in the fake')
        return { ok: true, result: { devices: [...this.#devices.values()] } }
      case 'device.add': {
        const params = request.params
        if (params.kind !== 'ssh') {
          this.#pairingSeq += 1
          return {
            ok: true,
            result: {
              kind: params.kind,
              code: fakePairingCode(this.#pairingSeq),
              expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
            },
          }
        }
        const replay = this.#deviceKeys.get(params.key)
        if (replay) return { ok: true, result: { kind: 'ssh', device: replay } }
        const taken = [...this.#devices.values()].some(
          (device) => device.kind === 'ssh' && !device.revoked && device.sshAlias === params.host,
        )
        if (taken) return fail('conflict', 'an ssh device for this host already exists')
        const problem = this.probeFailures.get(params.host)
        if (problem !== undefined) return fail('unavailable', problem)
        const device = this.addSshDevice(params.name, params.host)
        this.#deviceKeys.set(params.key, device)
        return { ok: true, result: { kind: 'ssh', device } }
      }
      case 'device.rename': {
        const { id, name, key } = request.params
        const replay = this.#deviceKeys.get(key)
        if (replay) return { ok: true, result: replay }
        const existing = this.#devices.get(id)
        if (!existing) return fail('not_found', `no device ${id}`)
        const device = { ...existing, name }
        this.setDevice(device)
        this.#deviceKeys.set(key, device)
        return { ok: true, result: device }
      }
      case 'device.revoke': {
        const existing = this.#devices.get(request.params.id)
        if (!existing) return fail('not_found', `no device ${request.params.id}`)
        if (existing.kind === 'primary') {
          return fail('forbidden', 'the main device cannot be revoked')
        }
        if (!existing.revoked) {
          this.setDevice({ ...existing, revoked: true })
          this.revoke(existing.id)
        }
        return { ok: true, result: {} }
      }
      case 'machine.list':
        return { ok: true, result: { machines: this.#machines() } }
      case 'machine.report': {
        const caller = [...this.#live].find((live) => live.socket === this.#caller)
        if (caller) {
          this.#machineIds.set(caller.device, request.params.machineId)
          const row = this.#devices.get(caller.device)
          if (row) {
            this.setDevice({
              ...row,
              ...(request.params.version === undefined ? {} : { version: request.params.version }),
            })
          }
        }
        return { ok: true, result: {} }
      }
      case 'machine.revoke':
      case 'machine.daemon.stop': {
        const members = this.#machineMembers(request.params.id)
        if (members.length === 0) return fail('not_found', `no machine ${request.params.id}`)
        if (members.some((device) => device.kind === 'primary')) {
          return fail('forbidden', 'the main device cannot be revoked')
        }
        const only = request.method === 'machine.daemon.stop' ? 'joined' : null
        for (const device of members) {
          if (device.revoked || (only !== null && device.kind !== only)) continue
          this.setDevice({ ...device, revoked: true })
          this.revoke(device.id)
        }
        return { ok: true, result: {} }
      }
      case 'skill.list':
        return { ok: true, result: { skills: [] } }
      case 'primary.check':
        if (!this.#devices.has(request.params.target)) {
          return fail('not_found', `no device ${request.params.target}`)
        }
        return { ok: true, result: this.moveCheck }
      case 'primary.status':
        return { ok: true, result: { move: this.#move } }
      case 'primary.move': {
        const params = request.params
        if (this.#move?.id === params.id) return { ok: true, result: { move: this.#move } }
        const target = this.#devices.get(params.target)
        if (!target) return fail('not_found', `no device ${params.target}`)
        const blockers = this.moveCheck.blockers.map((blocker) => blocker.text)
        if (blockers.length > 0) return fail('conflict', blockers.join(' '))
        if (!this.moveCheck.secrets.carry && params.withoutSecrets !== true) {
          return fail('confirmation_required', 'the secrets do not carry; send withoutSecrets')
        }
        this.moveRequests.push(params)
        this.#move = {
          id: params.id,
          target: { device: target.id, name: target.name },
          reach: params.reach,
          phase: 'locked',
          startedAt: AT,
          handedOverAt: null,
          keepUntil: null,
          reason: null,
        }
        return { ok: true, result: { move: this.#move } }
      }
      case 'features.report':
        return { ok: true, result: {} }
      case 'app.version':
        if (this.peer === 'missing') return fail('unknown_method', 'app.version is not available')
        return {
          ok: true,
          result: {
            ...(this.peer ?? { version: '0.1.0', minDesktop: '0.1.0' }),
            ...(this.features === null ? {} : { features: this.features }),
            ...(this.pstack === null ? {} : { pstack: this.pstack }),
          },
        }
      default:
        return fail('not_found', `${request.method} is not in the fake`)
    }
  }

  createTeam(
    id: string,
    title: string,
    coordinator: string,
    members: readonly string[],
  ): Conversation {
    const ids = [coordinator, ...members.filter((member) => member !== coordinator)]
    const previous = this.#conversations.get(id)
    const seats = new Map<string, TeamSeat>()
    for (const seat of previous?.kind === 'team' ? (previous.seats ?? []) : []) {
      const conversation = this.#conversations.get(seat.conversation)
      seats.set(seat.bot, conversation ? teamSeatOf(conversation) : seat)
    }
    for (const bot of ids) {
      if (seats.has(bot)) continue
      const conversationId = randomUUID()
      const seat: Conversation = {
        ...testBot(bot).conversation,
        id: conversationId,
        kind: 'seat',
        team: id,
      }
      this.#conversations.set(conversationId, seat)
      seats.set(bot, teamSeatOf(seat))
    }
    const team: Conversation = {
      ...testBot(coordinator).conversation,
      id,
      kind: 'team',
      title,
      members: ids.map((bot) => ({ bot, role: bot === coordinator ? 'leader' : 'member' })),
      seats: [...seats.values()].sort((a, b) => a.bot.localeCompare(b.bot)),
    }
    this.#conversations.set(id, team)
    this.#store({ event: 'conversation', seq: 0, data: team })
    return team
  }

  importTeam(id: string, title: string, leader: string): Conversation {
    const team: Conversation = { ...testBot(leader).conversation, id, kind: 'team', title }
    this.#conversations.set(id, team)
    this.#store({ event: 'conversation', seq: 0, data: team })
    return team
  }

  createWorkerConversation(id: string, bot: string, title: string): Conversation {
    const conversation: Conversation = {
      ...testBot(bot).conversation,
      id,
      kind: 'worker',
      title,
    }
    this.#conversations.set(id, conversation)
    this.#store({ event: 'conversation', seq: 0, data: conversation })
    return conversation
  }

  deleteTeam(id: string): void {
    const team = this.#conversations.get(id)
    const seatIds = new Set((team?.seats ?? []).map((seat) => seat.conversation))
    for (const conversation of this.#conversations.values()) {
      if (conversation.kind === 'seat' && conversation.team === id) seatIds.add(conversation.id)
    }
    for (const seatId of seatIds) {
      this.#conversations.delete(seatId)
      this.#messages.delete(seatId)
    }
    this.#conversations.delete(id)
    this.#messages.delete(id)
  }

  sendTo(conversation: string, text: string): string[] {
    const team = this.#conversations.get(conversation)
    if (team?.kind !== 'team' || !team.members) return [conversation]
    const lower = text.toLowerCase()
    const named = team.members.flatMap((member) => {
      const bot = this.#bots.get(member.bot)
      if (!bot) return []
      const at = Math.min(
        ...[bot.id, bot.name].map((label) => {
          const index = lower.indexOf(`@${label.toLowerCase()}`)
          return index < 0 ? Number.POSITIVE_INFINITY : index
        }),
      )
      const leading = [`${bot.name.toLowerCase()},`, `${bot.name.toLowerCase()}:`].some((start) =>
        lower.startsWith(start),
      )
      return leading
        ? [{ bot: bot.id, at: -1 }]
        : at === Number.POSITIVE_INFINITY
          ? []
          : [{ bot: bot.id, at }]
    })
    if (named.length === 0) return [conversation]
    return named.sort((a, b) => a.at - b.at).map((entry) => `${entry.bot}-main`)
  }

  botMessage(
    from: string,
    to: string,
    text: string,
    id = `bot-${randomUUID()}`,
    options: { queued?: true } = {},
  ): Message {
    const sender = this.#bots.get(from)
    const conversation = `${to}-main`
    return this.addRow({
      kind: 'event',
      id,
      conversation,
      turn: options.queued ? this.#queueBotTurn(conversation, id) : null,
      type: 'bot-message',
      text: `Message from ${botDisplayName(sender?.name)}\n${text}`,
    })
  }

  #queueBotTurn(conversation: string, id: string): string {
    const position = this.#waiting(conversation).length + 1
    this.#setTurn({
      id: `turn-${id}`,
      conversation,
      trigger: 'bot',
      state: 'queued',
      status: null,
      attempts: [],
      partial: null,
      startedAt: this.#at(),
      endedAt: null,
      position,
    })
    return `turn-${id}`
  }

  #waiting(conversation: string): Turn[] {
    return [...this.#turns.values()].filter(
      (turn) => turn.conversation === conversation && turn.state === 'queued',
    )
  }

  #unreadAfter(conversationId: string, readSeq: number): number {
    return this.messages(conversationId).filter(
      (row) =>
        !row.replaced &&
        row.seq > readSeq &&
        ((row.kind === 'assistant' && row.post !== 'progress') || row.kind === 'card'),
    ).length
  }

  markRead(conversationId: string, seq: number): { readSeq: number; unread: number } {
    const conversation = this.#conversations.get(conversationId)
    if (!conversation) throw new Error(`no conversation ${conversationId}`)
    if (seq <= conversation.readSeq) {
      return { readSeq: conversation.readSeq, unread: conversation.unread }
    }
    const unread = this.#unreadAfter(conversationId, seq)
    this.#conversations.set(conversationId, { ...conversation, readSeq: seq, unread })
    this.#store({
      event: 'read',
      seq: 0,
      data: { conversation: conversationId, readSeq: seq, unread },
    })
    return { readSeq: seq, unread }
  }

  notice(
    kind: 'reply' | 'failed' | 'worker' | 'input' | 'approval',
    conversationId: string,
    text: string,
  ): void {
    const seat = [...this.#conversations.values()]
      .flatMap((team) => team.seats ?? [])
      .find((entry) => entry.conversation === conversationId)
    const conversation = seat ?? this.conversation(conversationId)
    const bot = this.#bots.get(conversation.bot)
    const seq = this.messages(conversationId).at(-1)?.seq ?? 0
    this.#store({
      event: 'notice',
      seq: 0,
      data: {
        kind,
        bot: conversation.bot,
        conversation: conversationId,
        seq,
        title: bot?.name ?? conversation.bot,
        text,
      },
    })
  }

  setUnread(conversationId: string, unread: number): void {
    const conversation = this.#conversations.get(conversationId)
    if (!conversation) throw new Error(`no conversation ${conversationId}`)
    const readSeq = conversation.readSeq
    this.#conversations.set(conversationId, { ...conversation, unread })
    this.#store({ event: 'read', seq: 0, data: { conversation: conversationId, readSeq, unread } })
  }

  trim(): void {
    this.#trimmedThrough = this.#seq
    this.#log.length = 0
  }

  newestSeq(): number {
    return this.#seq
  }

  sentSeqs(): number[] {
    return this.#sentHistory.flat()
  }

  readonly #sentHistory: number[][] = []

  ask(
    device: string,
    name: DeviceRequestName,
    params: unknown,
  ): Promise<
    | { readonly ok: true; readonly result: unknown }
    | { readonly ok: false; readonly error: { readonly code: ErrorCode; readonly message: string } }
  > {
    const live = [...this.#live].find((entry) => entry.device === device)
    if (live === undefined) return Promise.reject(new Error(`device ${device} is not connected`))
    const ask = this.#nextAsk
    this.#nextAsk += 1
    this.asked.push({ device, name, params })
    return new Promise((resolve) => {
      this.#asks.set(ask, resolve)
      live.socket.send(JSON.stringify({ ask, name, params }))
    })
  }

  #answer(value: unknown): boolean {
    if (typeof value !== 'object' || value === null || !('answer' in value)) return false
    const raw = value as {
      answer?: unknown
      ok?: unknown
      result?: unknown
      error?: { code?: unknown; message?: unknown }
    }
    if (typeof raw.answer !== 'number' || typeof raw.ok !== 'boolean') return false
    const pending = this.#asks.get(raw.answer)
    this.#asks.delete(raw.answer)
    if (pending === undefined) return true
    if (raw.ok) {
      pending({ ok: true, result: raw.result })
    } else {
      const code = (typeof raw.error?.code === 'string' ? raw.error.code : 'internal') as ErrorCode
      const message = typeof raw.error?.message === 'string' ? raw.error.message : 'error'
      pending({ ok: false, error: { code, message } })
    }
    return true
  }

  liveCount(): number {
    return this.#live.size
  }

  cut(): void {
    for (const live of this.#live) live.socket.terminate()
    for (const socket of this.#challenged.keys()) socket.terminate()
    this.#live.clear()
    this.#challenged.clear()
  }

  revoke(device: string): void {
    this.#revoked.add(device)
    for (const live of this.#live) if (live.device === device) live.socket.close(4403, 'revoked')
  }

  sendRaw(text: string): void {
    for (const live of this.#live) live.socket.send(text)
  }

  async close(): Promise<void> {
    for (const socket of this.#wss.clients) socket.terminate()
    await new Promise<void>((resolve) => this.#wss.close(() => resolve()))
    await new Promise<void>((resolve) => this.#http.close(() => resolve()))
  }

  #openExecTerminal(id: string, mode: 'watch' | 'control', state = false) {
    const ticket = randomBytes(12).toString('hex')
    this.#terminalTickets.set(ticket, { workerId: `exec:${id}`, mode, state })
    const record = { workerId: `exec:${id}`, mode }
    if (state) this.terminalStateOpens.push(record)
    else this.terminalOpens.push(record)
    return {
      ok: true as const,
      result: {
        ticket,
        path: `/terminal/${ticket}`,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
    }
  }

  #store(frame: EventFrame): void {
    this.#seq += 1
    const stored = { ...frame, seq: this.#seq } as EventFrame
    this.#log.push(stored)
    if (this.holdEvents) this.#heldFrames.push(stored)
    else for (const live of this.#live) this.#sendEvent(live, stored)
  }

  dropHeld(): void {
    this.holdEvents = false
    this.#heldFrames.length = 0
  }

  flushHeld(): void {
    this.holdEvents = false
    for (const frame of this.#heldFrames.splice(0)) {
      for (const live of this.#live) this.#sendEvent(live, frame)
    }
  }

  #sendEvent(live: Live, frame: EventFrame): void {
    live.sent.push(frame.seq)
    live.socket.send(JSON.stringify(frame))
  }

  #stateTerminal(socket: WebSocket, grant: { workerId: string; mode: 'watch' | 'control' }): void {
    let text = this.terminalBanner
    let cols = 80
    let rows = 24
    let screen = fakeScreen(text, cols, rows)
    let stateNo = 1
    const send = (base: number, echoAck: number) => {
      socket.send(
        Buffer.from(
          encodeFrame({
            kind: 'screen',
            stream: 0,
            state: stateNo,
            base,
            echoAck,
            ops: diffScreens(null, screen),
          }),
        ),
        { binary: true },
      )
    }
    send(0, 0)
    socket.on('message', (data, isBinary) => {
      const bytes = Buffer.isBuffer(data)
        ? data
        : Array.isArray(data)
          ? Buffer.concat(data)
          : Buffer.from(data)
      if (isBinary) {
        if (grant.mode !== 'control') return
        let frame
        try {
          frame = decodeFrame(bytes)
        } catch {
          return
        }
        if (frame.kind !== 'input') return
        const input = Buffer.from(frame.bytes).toString('utf8')
        this.terminalInputs.push({ workerId: grant.workerId, mode: grant.mode, data: input })
        text += `echo:${input}\r\n`
        const previous = screen
        screen = fakeScreen(text, cols, rows)
        stateNo += 1
        socket.send(
          Buffer.from(
            encodeFrame({
              kind: 'screen',
              stream: 0,
              state: stateNo,
              base: stateNo - 1,
              echoAck: frame.seq,
              ops: diffScreens(previous, screen),
            }),
          ),
          { binary: true },
        )
        return
      }
      const parsed = parseJson(bytes.toString('utf8'))
      if (!parsed.ok || typeof parsed.value !== 'object' || parsed.value === null) return
      const msg = parsed.value as {
        type?: unknown
        cols?: unknown
        rows?: unknown
        lines?: unknown
      }
      if (msg.type === 'scroll' && typeof msg.lines === 'number') {
        this.terminalScrolls.push({ workerId: grant.workerId, lines: msg.lines })
      }
      if (msg.type === 'resize' && typeof msg.cols === 'number' && typeof msg.rows === 'number') {
        this.terminalResizes.push({ workerId: grant.workerId, cols: msg.cols, rows: msg.rows })
        cols = msg.cols
        rows = msg.rows
        const previous = screen
        screen = applyOps(screen, [{ kind: 'size', cols, rows }])
        stateNo += 1
        socket.send(
          Buffer.from(
            encodeFrame({
              kind: 'screen',
              stream: 0,
              state: stateNo,
              base: stateNo - 1,
              echoAck: 0,
              ops: diffScreens(previous, screen),
            }),
          ),
          { binary: true },
        )
      }
    })
    socket.on('close', () => {
      this.#terminalSockets.delete(socket)
    })
  }

  #connected(
    socket: WebSocket,
    request: { url?: string; headers: Record<string, string | undefined> },
  ): void {
    this.upgradeHeaders.push(request.headers)
    if (request.url?.startsWith('/voice/call/')) {
      const ticket = request.url.slice('/voice/call/'.length).split('?')[0] ?? ''
      const grant = this.#voiceCallTickets.get(ticket)
      this.#voiceCallTickets.delete(ticket)
      if (this.voiceCallRefuseTicket || !grant) {
        socket.close(1008, 'bad ticket')
        return
      }
      const call = this.#voiceCalls.get(grant.call)
      if (!call || call.ended) {
        socket.close(1008, 'call ended')
        return
      }
      this.#voiceCallSockets.set(grant.call, socket)
      socket.on('message', (data, isBinary) => {
        const bytes = Buffer.isBuffer(data)
          ? data
          : Array.isArray(data)
            ? Buffer.concat(data)
            : Buffer.from(data)
        if (isBinary) {
          const parsed = decodeVoiceCallAudioFrame(new Uint8Array(bytes))
          if (parsed.ok) this.voiceCallAudio.push({ call: grant.call, frame: parsed.value })
          return
        }
        const json = parseJson(bytes.toString('utf8'))
        if (!json.ok) return
        const frame = parseVoiceCallClientFrame(json.value)
        if (frame.ok) this.voiceCallFrames.push({ call: grant.call, frame: frame.value })
      })
      socket.on('close', () => {
        this.#voiceCallSockets.delete(grant.call)
        const row = this.#voiceCalls.get(grant.call)
        if (row && !row.ended) {
          row.ended = true
          if (this.#activeVoiceCall === grant.call) this.#activeVoiceCall = null
        }
      })
      if (this.voiceCallReadyError) {
        socket.send(
          JSON.stringify({
            type: 'error',
            turn: null,
            code: this.voiceCallReadyError.code,
            message: this.voiceCallReadyError.message,
            fatal: true,
          }),
        )
        return
      }
      if (this.voiceCallAutoReady) {
        socket.send(JSON.stringify({ type: 'ready', call: grant.call }))
        socket.send(JSON.stringify({ type: 'state', turn: 0, phase: 'listening' }))
      }
      return
    }
    if (request.url?.startsWith('/terminal/')) {
      const ticket = request.url.slice('/terminal/'.length).split('?')[0] ?? ''
      const grant = this.#terminalTickets.get(ticket)
      this.#terminalTickets.delete(ticket)
      if (!grant) {
        socket.close(1008, 'bad ticket')
        return
      }
      this.#terminalSockets.add(socket)
      if (grant.state) {
        this.#stateTerminal(socket, grant)
        return
      }
      if (this.terminalBanner) {
        socket.send(Buffer.from(this.terminalBanner, 'utf8'), { binary: true })
      }
      socket.on('message', (data, isBinary) => {
        const bytes = Buffer.isBuffer(data)
          ? data
          : Array.isArray(data)
            ? Buffer.concat(data)
            : Buffer.from(data)
        if (isBinary) {
          if (grant.mode !== 'control') return
          const text = bytes.toString('utf8')
          this.terminalInputs.push({ workerId: grant.workerId, mode: grant.mode, data: text })
          socket.send(Buffer.from(`echo:${text}`, 'utf8'), { binary: true })
          return
        }
        const parsed = parseJson(bytes.toString('utf8'))
        if (parsed.ok && typeof parsed.value === 'object' && parsed.value !== null) {
          const msg = parsed.value as {
            type?: unknown
            cols?: unknown
            rows?: unknown
            lines?: unknown
          }
          if (msg.type === 'scroll' && typeof msg.lines === 'number') {
            this.terminalScrolls.push({ workerId: grant.workerId, lines: msg.lines })
          }
          if (
            msg.type === 'resize' &&
            typeof msg.cols === 'number' &&
            typeof msg.rows === 'number'
          ) {
            this.terminalResizes.push({
              workerId: grant.workerId,
              cols: msg.cols,
              rows: msg.rows,
            })
          }
        }
      })
      socket.on('close', () => {
        this.#terminalSockets.delete(socket)
      })
      return
    }
    if (this.dropNext > 0) {
      this.dropNext -= 1
      socket.terminate()
      return
    }
    const nonce = randomBytes(32).toString('base64url')
    this.#challenged.set(socket, { socket, nonce })
    socket.send(
      JSON.stringify({
        event: 'challenge',
        seq: this.#seq,
        data: { nonce, protocol: PROTOCOL_VERSION },
      }),
    )
    socket.on('message', (data) => {
      const json = parseJson(String(data))
      if (!json.ok) throw new Error('client sent non-JSON')
      if (this.#answer(json.value)) return
      const prepared = prepareWorkerStartRequest(json.value)
      const parsed = parseRequestFrame(prepared.value)
      if (!parsed.ok)
        throw new Error(`client sent an invalid frame: ${JSON.stringify(parsed.issues)}`)
      if (prepared.withoutPstack !== undefined) {
        ;(parsed.value.params as Record<string, unknown>).withoutPstack = prepared.withoutPstack
      }
      this.requests.push(parsed.value)
      this.#receive(socket, parsed.value)
    })
    socket.on('close', () => {
      this.#challenged.delete(socket)
      for (const live of this.#live) if (live.socket === socket) this.#live.delete(live)
      this.#documents.drop(socket)
    })
  }

  #receive(socket: WebSocket, request: RequestFrame): void {
    const respond = (body: object) => socket.send(JSON.stringify({ id: request.id, ...body }))
    const pending = this.#challenged.get(socket)
    if (pending) {
      if (request.method !== 'hello') {
        respond({ ok: false, error: { code: 'hello_required', message: 'send hello first' } })
        return
      }
      this.#challenged.delete(socket)
      const { device, signature, lastSeq } = request.params
      this.hellos.push({ device, lastSeq })
      if (this.ignoreHello) {
        this.ignoreHello = false
        return
      }
      const refuse = (code: ErrorCode) => {
        respond({ ok: false, error: { code, message: code } })
        socket.close(4401, code)
      }
      if (this.failHello) {
        const code = this.failHello
        this.failHello = null
        refuse(code)
        return
      }
      if (request.params.protocol !== PROTOCOL_VERSION) return refuse('version_mismatch')
      if (this.#movedTo) {
        const moved = this.#movedTo
        respond({ ok: false, error: { code: 'moved', message: `moved to ${moved.name}`, moved } })
        socket.close(4401, 'moved')
        return
      }
      if (this.#revoked.has(device)) return refuse('revoked')
      const key = this.#keys.get(device)
      const signed = Buffer.from(helloSignedText(pending.nonce), 'utf8')
      if (!key || !verify(null, signed, key, Buffer.from(signature, 'base64url'))) {
        return refuse('unauthorized')
      }
      respond({
        ok: true,
        result: { device, eventSeq: this.#seq, dataId: this.#documents.dataId },
      })
      const live: Live = { socket, device, sent: [] }
      this.#sentHistory.push(live.sent)
      if (lastSeq !== null) {
        if (lastSeq < this.#trimmedThrough || lastSeq > this.#seq) {
          socket.send(JSON.stringify({ event: 'reset', seq: this.#seq, data: {} }))
        } else {
          for (const frame of this.#log) if (frame.seq > lastSeq) this.#sendEvent(live, frame)
        }
      }
      this.#live.add(live)
      return
    }
    const held = this.#held.get(request.method)
    if (held) {
      held.push(() => {
        this.#caller = socket
        try {
          respond(this.#call(request))
        } finally {
          this.#caller = null
        }
      })
      return
    }
    this.#caller = socket
    try {
      const answer = this.#call(request)
      if (request.method === 'conversation.read') this.beforeReadAnswer?.()
      respond(answer)
      if (request.method === 'conversation.read' && this.holdEvents) this.flushHeld()
    } finally {
      this.#caller = null
    }
  }
}

const PAIR_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'

function fakePairingCode(seq: number): string {
  let value = seq
  let raw = ''
  for (let index = 0; index < 10; index += 1) {
    raw = PAIR_ALPHABET[value % PAIR_ALPHABET.length] + raw
    value = Math.floor(value / PAIR_ALPHABET.length)
  }
  return `${raw.slice(0, 5)}-${raw.slice(5)}`
}

function fakeScreen(text: string, cols: number, rows: number): ScreenState {
  const base = createScreen(cols, rows)
  const cells = base.cells.slice()
  const lines = text.split('\n')
  for (let y = 0; y < rows && y < lines.length; y++) {
    const line = (lines[y] ?? '').replace(/\r$/, '')
    for (let x = 0; x < cols && x < line.length; x++) {
      cells[y * cols + x] = { ...DEFAULT_CELL, char: line[x] ?? ' ' }
    }
  }
  return { ...base, cells }
}

function fakeElicitationContentProblem(
  schema: Record<string, unknown>,
  content: Record<string, unknown>,
): string | null {
  const fields = isRecord(schema['properties']) ? schema['properties'] : null
  if (fields === null) return 'The tool sent a form this server cannot show.'
  const required = Array.isArray(schema['required']) ? schema['required'] : []
  for (const key of required) {
    if (typeof key !== 'string') continue
    if (!Object.hasOwn(content, key) || content[key] === undefined) return `${key} is required`
  }
  for (const [key, value] of Object.entries(content)) {
    const field = fields[key]
    if (!isRecord(field)) return `${key} is not part of this form`
    const problem = fakeElicitationFieldProblem(key, field, value)
    if (problem !== null) return problem
  }
  return null
}

function fakeElicitationFieldProblem(
  name: string,
  field: Record<string, unknown>,
  value: unknown,
): string | null {
  const read = field['type']
  const type =
    typeof read === 'string'
      ? read
      : Array.isArray(read)
        ? (read.find((item) => item === 'string') ??
          read.find((item) => item === 'number') ??
          read.find((item) => item === 'boolean') ??
          read.find((item) => item === 'integer') ??
          read.find((item) => item === 'array'))
        : undefined
  const choices = Array.isArray(field['enum'])
    ? field['enum']
    : Array.isArray(field['oneOf'])
      ? field['oneOf'].flatMap((entry) =>
          isRecord(entry) && Object.hasOwn(entry, 'const') ? [entry['const']] : [],
        )
      : null
  if (choices !== null) {
    if (!choices.some((choice) => JSON.stringify(choice) === JSON.stringify(value))) {
      return `${name} must be one of ${choices.map((choice) => String(choice)).join(', ')}`
    }
    return null
  }
  if (type === 'string') {
    if (typeof value !== 'string') return `${name} must be a string`
    if (typeof field['minLength'] === 'number' && value.length < field['minLength']) {
      return `${name} must be at least ${String(field['minLength'])} characters`
    }
    if (typeof field['maxLength'] === 'number' && value.length > field['maxLength']) {
      return `${name} must be at most ${String(field['maxLength'])} characters`
    }
    return null
  }
  if (type === 'number' || type === 'integer') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return type === 'integer' ? `${name} must be an integer` : `${name} must be a number`
    }
    if (type === 'integer' && !Number.isSafeInteger(value)) return `${name} must be an integer`
    if (typeof field['minimum'] === 'number' && value < field['minimum']) {
      return `${name} must be at least ${String(field['minimum'])}`
    }
    if (typeof field['maximum'] === 'number' && value > field['maximum']) {
      return `${name} must be at most ${String(field['maximum'])}`
    }
    return null
  }
  if (type === 'boolean') return typeof value === 'boolean' ? null : `${name} must be true or false`
  return null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
