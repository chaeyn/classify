declare const runIdBrand: unique symbol

export type RunId = string & { readonly [runIdBrand]: true }

const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const DATED = /^\d{8}-\d{4}-(.+)$/

export function parseRunId(raw: unknown): RunId | null {
  return typeof raw === 'string' && RUN_ID.test(raw) ? (raw as RunId) : null
}

export function runName(id: RunId): string {
  return DATED.exec(id)?.[1] ?? id
}

export type RunEngine = 'claude-code' | 'cursor'

export type LaunchEngine = RunEngine | 'codex'

export type RunState = 'running' | 'succeeded' | 'failed' | 'stopped' | 'interrupted'

export interface RunSummary {
  readonly id: RunId
  readonly name: string
  readonly state: RunState
  readonly startedAt: number
  readonly endedAt: number | null

  readonly lastActivityAt: number | null

  readonly lastLine: string | null
  readonly resultFirstLine: string | null
  readonly reported: boolean

  readonly live: boolean

  readonly engine: RunEngine | null

  readonly ownerSession: string | null

  readonly notifyComplete: boolean
}

export type LocationKind = 'local' | 'ssh'

declare const locationIdBrand: unique symbol

export type LocationId = string & { readonly [locationIdBrand]: true }

export const LOCAL_LOCATION = 'local' as LocationId

const SSH_HOST = /^(?:[A-Za-z0-9._-]+@)?[A-Za-z0-9._-]{1,253}$/

export function isSshHost(host: string): boolean {
  return SSH_HOST.test(host) && !host.startsWith('-')
}

export function sshLocation(host: string): LocationId {
  return `ssh:${host}` as LocationId
}

export function parseLocationId(raw: unknown): LocationId | null {
  if (raw === LOCAL_LOCATION) return LOCAL_LOCATION
  if (typeof raw !== 'string' || !raw.startsWith('ssh:')) return null
  return isSshHost(raw.slice(4)) ? (raw as LocationId) : null
}

export interface LocationView {
  readonly id: LocationId
  readonly kind: LocationKind
  
  readonly label: string
}

export type SessionKind = 'run' | 'term'

declare const sessionKeyBrand: unique symbol






export type SessionKey = string & { readonly [sessionKeyBrand]: true }

export interface SessionRef {
  readonly kind: SessionKind
  readonly location: LocationId
  readonly id: RunId
}

export function sessionKey(ref: SessionRef): SessionKey {
  return `${ref.kind}/${ref.location}/${ref.id}` as SessionKey
}

export function parseSessionKey(raw: unknown): SessionRef | null {
  if (typeof raw !== 'string') return null
  const parts = raw.split('/')
  if (parts.length !== 3) return null
  const [kind, rawLocation, rawId] = parts
  if (kind !== 'run' && kind !== 'term') return null
  const location = parseLocationId(rawLocation)
  const id = parseRunId(rawId)
  return location && id ? { kind, location, id } : null
}

export interface LocatedRun extends RunSummary {
  readonly key: SessionKey
  readonly location: LocationId
}

export interface TerminalEnded {
  readonly code: number | null
  readonly output: string
}

export interface TerminalSummary {
  readonly key: SessionKey
  readonly location: LocationId
  readonly name: string
  
  readonly cwd: string | null
  
  readonly persistent: boolean
  readonly ended?: TerminalEnded
}

export interface LocationListing extends LocationView {
  
  readonly problem: string | null
  readonly terminalsUnread?: boolean
}

export interface RunsListing {
  readonly locations: readonly LocationListing[]
  
  readonly runs: readonly LocatedRun[]
  readonly terminals: readonly TerminalSummary[]
}





export type RunControl = 'watching' | 'control'

export type AttachResult =
  | { readonly kind: 'live'; readonly control: RunControl }
  
  | { readonly kind: 'log'; readonly text: string }
  | { readonly kind: 'error'; readonly reason: string }

export type ConnectionStatus = 'connected' | 'reconnecting' | 'disconnected'


export interface PlaceSettings {
  readonly session: string
  
  readonly root: string
}

export interface RemoteSettings extends PlaceSettings {
  
  readonly host: string
}

export interface WorkspacesSettings {
  
  readonly local: PlaceSettings
  readonly remotes: readonly RemoteSettings[]
  
  readonly defaultLocation: LocationId
  



  readonly notifyRunComplete: boolean
  



  readonly defaultNotifyBotId: string | null
}


export const NOTIFY_DEFAULTS = {
  notifyRunComplete: true,
  defaultNotifyBotId: null as string | null,
} as const


const BOT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

export function parseBotId(raw: unknown): string | null {
  const id = typeof raw === 'string' ? raw.trim() : ''
  return BOT_ID.test(id) ? id : null
}





export function parseGatewaySessionKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const key = raw.trim()
  if (!key.startsWith('agent:') || key.length < 8 || key.length > 256) return null
  if (/[\0\n\r\s]/.test(key)) return null
  return key
}


export function mainSessionForBot(botId: string): string {
  return `agent:${botId}:main`
}

export const PLACE_DEFAULTS: Record<LocationKind, PlaceSettings> = {
  local: { session: 'maru-runs', root: '~/.maru/runs' },
  ssh: { session: 'maru-runs', root: '~/.maru/runs' },
}


export const TERMINAL_SESSION = 'maru-term'
export const REMOTES_MAX = 8
export const RECENT_FOLDERS_MAX = 8


const SESSION = /^[A-Za-z0-9_-]{1,128}$/
const PATH_MAX = 1024

export function parseAbsolutePath(raw: unknown): string | null {
  const path = typeof raw === 'string' ? raw.trim() : ''
  return path !== '' &&
    path.length <= PATH_MAX &&
    !/[\0\n\r]/.test(path) &&
    (path === '~' || path.startsWith('/') || path.startsWith('~/'))
    ? path
    : null
}

function parsePlace(raw: unknown, where: string): PlaceSettings | string {
  if (typeof raw !== 'object' || raw === null) return `Settings for ${where} are missing.`
  const { session, root } = raw as Record<string, unknown>
  const name = typeof session === 'string' ? session.trim() : ''
  if (!SESSION.test(name) || name.startsWith('-')) {
    return `The tmux session for ${where} can use letters, digits, dash, and underscore.`
  }
  const folder = parseAbsolutePath(root)
  if (!folder || folder === '~') {
    return `The runs folder for ${where} must be an absolute path or start with ~/.`
  }
  return { session: name, root: folder }
}


export function parseWorkspacesSettings(raw: unknown): WorkspacesSettings | string {
  if (typeof raw !== 'object' || raw === null) return 'Settings are missing.'
  const value = raw as Record<string, unknown>
  const local = parsePlace(value.local, 'this computer')
  if (typeof local === 'string') return local
  if (!Array.isArray(value.remotes)) return 'Remote hosts are missing.'
  if (value.remotes.length > REMOTES_MAX) {
    return `Classify keeps at most ${String(REMOTES_MAX)} remote hosts.`
  }
  const remotes: RemoteSettings[] = []
  for (const entry of value.remotes as unknown[]) {
    const rawHost = (entry as Record<string, unknown> | null)?.host
    const host = typeof rawHost === 'string' ? rawHost.trim() : ''
    if (!isSshHost(host)) {
      return 'Enter an ssh host or alias, such as home-server or me@home-server.'
    }
    if (remotes.some((remote) => remote.host === host)) return `${host} is listed twice.`
    const place = parsePlace(entry, host)
    if (typeof place === 'string') return place
    remotes.push({ host, ...place })
  }
  const wanted = parseLocationId(value.defaultLocation)
  const known = wanted === LOCAL_LOCATION || remotes.some((r) => sshLocation(r.host) === wanted)
  if (
    value.notifyRunComplete !== undefined &&
    value.notifyRunComplete !== null &&
    typeof value.notifyRunComplete !== 'boolean'
  ) {
    return 'Notify when a run finishes must be on or off.'
  }
  const notifyRunComplete =
    typeof value.notifyRunComplete === 'boolean'
      ? value.notifyRunComplete
      : NOTIFY_DEFAULTS.notifyRunComplete
  const rawBot = value.defaultNotifyBotId
  if (rawBot !== undefined && rawBot !== null && rawBot !== '' && !parseBotId(rawBot)) {
    return 'The default bot id can use letters, digits, dash, and underscore.'
  }
  return {
    local,
    remotes,
    defaultLocation: known && wanted ? wanted : LOCAL_LOCATION,
    notifyRunComplete,
    defaultNotifyBotId: parseBotId(rawBot) ?? NOTIFY_DEFAULTS.defaultNotifyBotId,
  }
}

export type StopResult = { readonly ok: true } | { readonly ok: false; readonly reason: string }

export const TERMINAL_SIZE = { min: 2, max: 500 } as const
export const INPUT_MAX_BYTES = 64 * 1024
export const SCROLL_MAX_LINES = 1000

export const RUNS_CHANNEL = {
  list: 'runs:list',
  attach: 'runs:attach',
  detach: 'runs:detach',
  input: 'runs:input',
  resize: 'runs:resize',
  scroll: 'runs:scroll',
  stop: 'runs:stop',
  control: 'runs:control',
  settings: 'runs:settings',
  saveSettings: 'runs:save-settings',
  copy: 'runs:copy',
  readClipboard: 'runs:read-clipboard',
  data: 'runs:data',
  status: 'runs:status',
  capabilities: 'runs:capabilities',
  openTerminal: 'runs:open-terminal',
  closeTerminal: 'runs:close-terminal',
  requestedTerminal: 'runs:requested-terminal',
  testHost: 'runs:test-host',
  
  changed: 'runs:changed',
} as const

export interface WorkspacesSettingsView {
  readonly settings: WorkspacesSettings
  readonly locations: readonly LocationView[]
  
  readonly recentFolders: Readonly<Record<string, readonly string[]>>
  
  readonly fromEnv: readonly string[]
}

export type SaveSettingsResult =
  | { readonly ok: true; readonly view: WorkspacesSettingsView }
  | { readonly ok: false; readonly reason: string }


export interface LocationCapabilities {
  readonly location: LocationId
  readonly tmux: boolean
  
  readonly problem: string | null
}

export interface OpenTerminalInput {
  readonly location: LocationId
  
  readonly folder: string
}

export type OpenTerminalResult =
  | { readonly ok: true; readonly terminal: TerminalSummary; readonly shellMs: number }
  | { readonly ok: false; readonly reason: string }

export interface LaunchInput {
  readonly location: LocationId
  readonly engine: LaunchEngine
  readonly folder: string
  readonly prompt: string
  



  readonly ownerSession?: string | null
  
  readonly notify?: boolean
  readonly env?: Readonly<Record<string, string>>
  readonly envUnset?: readonly string[]
  readonly bin?: string
  readonly args?: readonly string[]
}






export type SshProblem =
  | 'no-ssh'
  | 'unknown-host'
  | 'host-key-unknown'
  | 'host-key-changed'
  | 'no-key'
  | 'unreachable'
  | 'timeout'
  | 'other'


export function sshFixHint(problem: SshProblem, host: string): string {
  switch (problem) {
    case 'no-key':
      return 'Load a key into your ssh agent (ssh-add) or set IdentityFile for this host in ~/.ssh/config. Classify never asks for or stores a password.'
    case 'host-key-unknown':
      return `Run ssh ${host} once in a terminal and accept its host key, then test again.`
    case 'host-key-changed':
      return 'Make sure the machine is the one you expect, then update ~/.ssh/known_hosts.'
    case 'unknown-host':
      return 'Use a name this computer can resolve, or a Host alias from ~/.ssh/config.'
    case 'unreachable':
    case 'timeout':
      return 'Check that the machine is on, sshd runs there, and this computer can reach it (VPN, firewall).'
    case 'no-ssh':
      return 'Install the OpenSSH client on this computer.'
    case 'other':
      return `Try ssh ${host} in a terminal to see what it needs.`
  }
}

export type HostTestResult =
  | {
      readonly ok: true
      
      readonly tmux: boolean
    }
  | { readonly ok: false; readonly problem: SshProblem; readonly reason: string }

export interface RunsApi {
  list(): Promise<RunsListing>
  attach(key: SessionKey, cols: number, rows: number): Promise<AttachResult>
  detach(key: SessionKey): void
  input(key: SessionKey, data: string): void
  resize(key: SessionKey, cols: number, rows: number): void
  
  scroll(key: SessionKey, lines: number): void
  stop(key: SessionKey): Promise<StopResult>
  
  setControl(key: SessionKey, control: RunControl): Promise<RunControl>
  settings(): Promise<WorkspacesSettingsView>
  saveSettings(settings: WorkspacesSettings): Promise<SaveSettingsResult>
  capabilities(location: LocationId): Promise<LocationCapabilities>
  openTerminal(input: OpenTerminalInput): Promise<OpenTerminalResult>
  
  closeTerminal(key: SessionKey): Promise<StopResult>
  testHost(host: string): Promise<HostTestResult>
  copy(text: string): Promise<void>
  readClipboard(): Promise<string>
  onData(key: SessionKey, callback: (data: string) => void): () => void
  onStatus(key: SessionKey, callback: (status: ConnectionStatus) => void): () => void
  onChanged(callback: () => void): () => void
  onRequestedTerminal(callback: (key: SessionKey) => void): () => void
}
