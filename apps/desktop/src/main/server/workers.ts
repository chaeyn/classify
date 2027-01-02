import { randomUUID } from 'node:crypto'
import { DSH_WORKER_FEATURE, engineName, HTTP_PROVIDERS } from '@chaeyn/classify-protocol'
import type {
  Account,
  Device,
  EventFrame,
  MethodName,
  ModelList,
  Params,
  Result,
  Settings,
  Worker,
} from '@chaeyn/classify-protocol'
import type {
  WorkerAccountOption,
  WorkerApiKeyAccountOption,
  WorkerCapability,
  WorkerDefaultsResult,
  WorkerEngineInstallState,
  WorkerEngineOption,
  WorkerModelAccount,
  WorkerModelDefault,
  WorkerModelsResult,
  WorkerPstackMetadata,
  WorkerSettingsResult,
  WorkerStartModels,
  WorkerStartOptions,
  WorkerStatus,
  WorkerTaskTables,
  WorkerTerminalAttachInput,
  WorkerTerminalAttachResult,
  WorkerView,
  WorkersControlResult,
  WorkersSnapshot,
  WorkersStartInput,
  WorkersStartResult,
  WorkersTakeControlResult,
} from '../../shared/jobs'
import { parseWorkerPstack, WORKER_PSTACK_FEATURE } from '../../shared/jobs'
import { DSH_WORKER } from '../../shared/dsh-worker'
import { deviceChoices, machineChoices } from '../../shared/server-devices'
import {
  createServerWorkerTerminals,
  type ServerWorkerTerminals,
  type WorkerTerminalSink,
} from './worker-terminal'
import { ClassifyServerCallError, type ServerRoster } from './client'
import { toServerMachine } from './devices'

type ServerWorkersDeps = {
  call<M extends MethodName>(method: M, params: Params<M>): Promise<Result<M>>
  connected(): boolean
  hasFeature?: (method: string) => boolean
  pstackMetadata?: () => WorkerPstackMetadata | null
  roster?: () => ServerRoster
  self?: () => string | null
  serverUrl?: () => string | null
  headers?: (url: string) => Record<string, string> | undefined
  log?: (message: string) => void
  newId?: () => string
}

type Target = { agentId: string; workerId: string }

type WorkerStartParams = Params<'worker.start'> & { readonly withoutPstack?: boolean }

type WorkersWatchTarget = {
  readonly agentId: string
  readonly sessionKey: string | null
  readonly teamId?: string | null
  readonly memberIds?: readonly string[]
}

export type ServerWorkers = {
  snapshot(target: WorkersWatchTarget): WorkersSnapshot
  watch(target: WorkersWatchTarget, listener: (snapshot: WorkersSnapshot) => void): () => void
  apply(frame: EventFrame): void
  resume(): void
  start(input: WorkersStartInput): Promise<WorkersStartResult>
  startOptions(): Promise<WorkerStartOptions>
  startModels(): Promise<WorkerStartModels>
  dshInstall(): Promise<WorkerEngineInstallState>
  steer(input: Target & { text: string }): Promise<WorkersControlResult>
  stop(input: Target): Promise<WorkersControlResult>
  rerun(input: Target): Promise<WorkersControlResult>
  switchAccount(input: Target & { account: string }): Promise<WorkersControlResult>
  dismiss(input: Target): Promise<WorkersControlResult>
  skipExec(execId: string): Promise<WorkersControlResult>
  takeControl(input: Target): Promise<WorkersTakeControlResult>
  release(input: Target): Promise<WorkersControlResult>
  terminalAttach(
    input: WorkerTerminalAttachInput,
    sink: WorkerTerminalSink,
  ): Promise<WorkerTerminalAttachResult>
  terminalInput(sessionId: string, data: string): void
  terminalResize(sessionId: string, cols: number, rows: number): void
  terminalScroll(sessionId: string, lines: number): void
  terminalDetach(sessionId: string): void
  dispose(): void
}

const STATUSES: Record<Worker['status'], WorkerStatus> = {
  queued: 'queued',
  running: 'running',
  waiting: 'waiting',
  blocked: 'blocked',
  done: 'done',
  failed: 'failed',
  cancelled: 'cancelled',
  stale: 'stale',
  'needs-input': 'waiting',
}

const CAPABILITIES: Partial<Record<Worker['capabilities'][number], WorkerCapability>> = {
  steer: 'steer',
  stop: 'stop',
  rerun: 'rerun',
}

const WORKER_ENGINES = [
  { id: 'claude', label: 'Claude Code' },
  { id: 'codex', label: 'Codex' },
  { id: 'grok', label: 'Grok Build' },
] as const

const DSH_INSTALL_CHECK_MS = 10_000
const DSH_PROVIDERS: ReadonlySet<string> = new Set(HTTP_PROVIDERS)

const DEVICE_RETRY_MS = 5_000

function hasLiveTerminal(worker: Worker): boolean {
  return worker.tmux !== null && worker.capabilities.includes('terminal')
}

function awaitsCodexSignIn(worker: Worker, device: Device | undefined): boolean {
  return (
    worker.status === 'needs-input' &&
    worker.engine === 'codex' &&
    worker.tmux === null &&
    worker.capabilities.includes('rerun') &&
    device?.kind === 'primary'
  )
}

function mapCapabilities(worker: Worker): WorkerCapability[] {
  const mapped: WorkerCapability[] = []
  for (const capability of worker.capabilities) {
    const basic = CAPABILITIES[capability]
    if (basic) mapped.push(basic)
  }
  if (hasLiveTerminal(worker)) {
    mapped.push('takeControl', 'release')
  }
  return mapped
}

export function toWorkerView(
  worker: Worker,
  devices?: ReadonlyMap<string, Device>,
  teamsByConversation?: ReadonlyMap<string, string>,
): WorkerView {
  const progress = worker.progress || worker.activity || null
  const cloud = worker.kind === 'cloud-agent' || worker.kind === 'ci' || worker.kind === 'pr'
  const device = worker.device ? devices?.get(worker.device) : undefined
  const deviceName = device?.name
  const whereKind = cloud ? 'cloud' : device?.kind === 'ssh' ? 'node' : 'unknown'
  const whereLabel = deviceName ?? (worker.device ? 'Device' : 'Classify Server')
  const terminal = hasLiveTerminal(worker)
  const teamId = teamsByConversation?.get(worker.conversation)
  const pstack = parseWorkerPstack((worker as Worker & { pstack?: unknown }).pstack)
  return {
    version: 1,
    id: worker.id,
    title: worker.title,
    kind: worker.kind,
    where: { kind: whereKind, label: whereLabel },
    status: STATUSES[worker.status],
    startedAt: worker.startedAt,
    updatedAt: worker.updatedAt,
    ...(progress ? { progress } : {}),
    ...(worker.activity ? { activity: worker.activity } : {}),
    instruction: worker.prompt,
    ...(worker.engine ? { engine: engineName(worker.engine) } : {}),
    ...(worker.links ? { links: worker.links } : {}),
    ...(terminal && worker.tmux ? { attach: { kind: 'tmux' as const, target: worker.tmux } } : {}),
    ...(terminal ? { serverTerminal: true } : {}),
    conversationId: worker.conversation,
    ...(teamId ? { teamId } : {}),
    ...(worker.device ? { deviceId: worker.device } : {}),
    ...(deviceName ? { deviceName } : {}),
    ...(device?.kind === 'primary' ? { devicePrimary: true } : {}),
    ...(worker.placement ? { placement: worker.placement } : {}),
    ...(awaitsCodexSignIn(worker, device) ? { codexSignIn: true } : {}),
    ...(worker.transcript ? { transcriptConversation: worker.transcript } : {}),
    ...(worker.account ? { account: worker.account } : {}),
    ...(worker.model ? { model: worker.model } : {}),
    ...(pstack ? { pstack } : {}),
    agentId: worker.bot,
    source: 'record',
    stale: worker.status === 'stale',
    capabilities: mapCapabilities(worker),
    seen: worker.seen,
    stopRequested: worker.stopRequested,
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function failure(error: unknown): WorkersControlResult {
  return { ok: false, error: errorText(error) }
}

function titleFromPrompt(prompt: string): string {
  const first = prompt
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0)
  return (first ?? prompt.trim()).slice(0, 80)
}

function claudeAccounts(accounts: readonly Account[]): WorkerAccountOption[] {
  return accounts
    .filter((account) => account.kind === 'subscription' && account.engine === 'claude')
    .map((account) => ({
      id: account.id,
      label: account.label,
      signedIn: account.status === 'signed-in' || account.status === 'usage-limit-reached',
    }))
}

function dshAccounts(accounts: readonly Account[]): WorkerApiKeyAccountOption[] {
  return accounts.flatMap((account) => {
    if (account.kind !== 'api-key') return []
    if (!DSH_PROVIDERS.has(account.provider)) return []
    if (account.baseUrl !== null && account.baseUrl.trim().length === 0) return []
    if (account.baseUrl === null && account.provider === 'openai-compatible') return []
    return [{ id: account.id, label: account.label }]
  })
}

function workerEngines(includeDsh: boolean): readonly WorkerEngineOption[] {
  const engines: WorkerEngineOption[] = WORKER_ENGINES.map((engine) => ({
    id: engine.id,
    label: engine.label,
    status: 'ready',
  }))
  if (includeDsh) engines.push({ id: DSH_WORKER.id, label: DSH_WORKER.label, status: 'ready' })
  return engines
}

function engineOptionsFromAccounts(
  accounts: readonly Account[],
  includeDsh: boolean,
): WorkerEngineOption[] {
  return workerEngines(includeDsh).map((engine) => {
    const subs = accounts.filter(
      (account): account is Extract<Account, { kind: 'subscription' }> =>
        account.kind === 'subscription' && account.engine === engine.id,
    )
    if (subs.length === 0 || subs.some((account) => account.status === 'signed-in')) {
      return { id: engine.id, label: engine.label, status: 'ready' }
    }
    const detail = subs.find((account) => account.error)?.error ?? null
    const unavailable = detail !== null && /not installed|unavailable|missing/i.test(detail)
    return {
      id: engine.id,
      label: engine.label,
      status: unavailable ? 'unavailable' : 'signed-out',
      reason: detail ?? 'Signed out on Classify Server',
    }
  })
}

const WORKER_TASK_TIERS = ['default', 'fast', 'standard', 'deep', 'visual'] as const

function toWorkerModelAccount(list: ModelList): WorkerModelAccount {
  const models = list.models.map((model) => ({ id: model.id, label: model.label }))
  if (list.state === 'stale') {
    return { account: list.account, state: list.state, models, reason: list.reason }
  }
  if (list.state === 'failed') {
    return { account: list.account, state: list.state, models, error: list.error }
  }
  return { account: list.account, state: list.state, models }
}

function toWorkerModelDefault(entry: WorkerModelDefault): WorkerModelDefault {
  return {
    scope: entry.scope,
    target: entry.target,
    ...(entry.engine === undefined ? {} : { engine: entry.engine }),
    ...(entry.model === undefined ? {} : { model: entry.model }),
  }
}

function toWorkerTaskTables(tasks: Settings['tasks'] | undefined): WorkerTaskTables | null {
  if (tasks === undefined) return null
  const table = {} as WorkerTaskTables
  for (const tier of WORKER_TASK_TIERS) {
    const entry = tasks[tier]?.model ?? null
    table[tier] =
      entry === null
        ? { model: null }
        : {
            model: {
              model: entry.model,
              ...(entry.account === undefined ? {} : { account: entry.account }),
            },
          }
  }
  return table
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (value: T) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    const timer = setTimeout(() => finish(fallback), ms)
    promise.then(
      (value) => finish(value),
      () => finish(fallback),
    )
  })
}

function teamsByConversationOf(roster: ServerRoster | undefined): Map<string, string> {
  const map = new Map<string, string>()
  if (!roster) return map
  for (const conversation of roster.conversations) {
    if (conversation.kind === 'team') {
      map.set(conversation.id, conversation.id)
      for (const seat of conversation.seats ?? []) {
        map.set(seat.conversation, conversation.id)
      }
    } else if (conversation.kind === 'seat' && conversation.team) {
      map.set(conversation.id, conversation.team)
    }
  }
  return map
}

type WatchEntry = {
  readonly agentId: string
  readonly sessionKey: string | null
  readonly teamId: string | null
  readonly memberIds: readonly string[]
  readonly listener: (snapshot: WorkersSnapshot) => void
}

export function createServerWorkers(deps: ServerWorkersDeps): ServerWorkers {
  const newId = deps.newId ?? randomUUID
  const rows = new Map<string, Worker>()
  const devices = new Map<string, Device>()
  const loaded = new Set<string>()
  const loading = new Map<string, number>()
  const teamLoaded = new Set<string>()
  const teamLoading = new Map<string, number>()
  let devicesLoaded = false
  let devicesLoading = false
  let devicesRetry: ReturnType<typeof setTimeout> | null = null
  let tickets = 0
  const watchers = new Set<WatchEntry>()

  const pstackCapability = (): WorkerPstackMetadata | null =>
    deps.hasFeature?.(WORKER_PSTACK_FEATURE) === true ? (deps.pstackMetadata?.() ?? null) : null

  const membersFor = (target: WorkersWatchTarget): readonly string[] => {
    if (!target.teamId) return [target.agentId]
    const list =
      target.memberIds && target.memberIds.length > 0 ? target.memberIds : [target.agentId]
    return [...new Set(list)]
  }

  const snapshot = (target: WorkersWatchTarget): WorkersSnapshot => {
    const teamId = target.teamId ?? null
    const allowed = new Set(membersFor(target))
    const teams = teamsByConversationOf(deps.roster?.())
    return {
      agentId: target.agentId,
      sessionKey: target.sessionKey,
      ...(teamId ? { teamId } : {}),
      workers: [...rows.values()]
        .filter((worker) => allowed.has(worker.bot))
        .map((worker) => toWorkerView(worker, devices, teams)),
      gaps: [],
      fetchedAt: Date.now(),
    }
  }

  const emitBots = (bots: ReadonlySet<string>) => {
    for (const entry of watchers) {
      if (entry.teamId === null) {
        if (bots.has(entry.agentId)) entry.listener(snapshot(entry))
      } else if (entry.memberIds.some((id) => bots.has(id))) {
        entry.listener(snapshot(entry))
      }
    }
  }

  const emit = (bot: string) => {
    emitBots(new Set([bot]))
  }

  const emitTeam = (teamId: string, bots: ReadonlySet<string>) => {
    for (const entry of watchers) {
      if (entry.teamId === teamId) {
        entry.listener(snapshot(entry))
      } else if (entry.teamId === null && bots.has(entry.agentId)) {
        entry.listener(snapshot(entry))
      } else if (entry.teamId !== null && entry.memberIds.some((id) => bots.has(id))) {
        entry.listener(snapshot(entry))
      }
    }
  }

  const emitAll = () => {
    for (const entry of watchers) entry.listener(snapshot(entry))
  }

  const refreshDevices = async (): Promise<void> => {
    if (!deps.connected() || devicesLoading) return
    devicesLoading = true
    try {
      const result = await deps.call('device.list', {})
      devices.clear()
      for (const device of result.devices) devices.set(device.id, device)
      devicesLoaded = true
      emitAll()
    } catch (error) {
      deps.log?.(`device.list failed: ${errorText(error)}`)
      devicesRetry ??= setTimeout(() => {
        devicesRetry = null
        if (watchers.size > 0) loadDevices()
      }, DEVICE_RETRY_MS)
    } finally {
      devicesLoading = false
    }
  }

  const loadDevices = () => {
    if (!devicesLoaded && !devicesLoading) void refreshDevices()
  }

  const load = (bot: string) => {
    if (!deps.connected()) return
    loadDevices()
    tickets += 1
    const ticket = tickets
    loading.set(bot, ticket)
    deps.call('worker.list', { bot }).then(
      (result) => {
        if (loading.get(bot) !== ticket) return
        loading.delete(bot)
        for (const [id, worker] of rows) if (worker.bot === bot) rows.delete(id)
        for (const worker of result.workers) rows.set(worker.id, worker)
        loaded.add(bot)
        emit(bot)
      },
      (error: unknown) => {
        if (loading.get(bot) === ticket) loading.delete(bot)
        deps.log?.(`worker.list for ${bot} failed: ${errorText(error)}`)
      },
    )
  }

  const loadTeam = (teamId: string, memberIds: readonly string[]) => {
    if (!deps.connected()) return
    loadDevices()
    tickets += 1
    const ticket = tickets
    teamLoading.set(teamId, ticket)
    deps.call('worker.list', { team: teamId }).then(
      (result) => {
        if (teamLoading.get(teamId) !== ticket) return
        teamLoading.delete(teamId)
        const bots = new Set([...memberIds, ...result.workers.map((worker) => worker.bot)])
        for (const [id, worker] of rows) if (bots.has(worker.bot)) rows.delete(id)
        for (const worker of result.workers) rows.set(worker.id, worker)
        teamLoaded.add(teamId)
        for (const bot of bots) loaded.add(bot)
        emitTeam(teamId, bots)
      },
      (error: unknown) => {
        if (teamLoading.get(teamId) !== ticket) return
        teamLoading.delete(teamId)
        if (
          error instanceof ClassifyServerCallError &&
          (error.code === 'invalid_params' || error.code === 'not_found')
        ) {
          for (const bot of memberIds) {
            if (!loaded.has(bot) && !loading.has(bot)) load(bot)
          }
          if (memberIds.every((bot) => loaded.has(bot))) {
            emitTeam(teamId, new Set(memberIds))
          }
          return
        }
        deps.log?.(`worker.list for team ${teamId} failed: ${errorText(error)}`)
      },
    )
  }

  const upsert = (worker: Worker) => {
    rows.set(worker.id, worker)
    emit(worker.bot)
  }

  const control = async (run: () => Promise<unknown>): Promise<WorkersControlResult> => {
    try {
      await run()
      return { ok: true }
    } catch (error) {
      return failure(error)
    }
  }

  const owned = (target: Target): Worker | null => {
    const worker = rows.get(target.workerId)
    return worker && worker.bot === target.agentId ? worker : null
  }

  const act = (
    target: Target,
    run: (worker: Worker) => Promise<unknown>,
  ): Promise<WorkersControlResult> => {
    const worker = owned(target)
    if (!worker) {
      return Promise.resolve({ ok: false, error: 'This Worker is not listed for this bot.' })
    }
    return control(() => run(worker))
  }

  const terminals: ServerWorkerTerminals = createServerWorkerTerminals({
    call: (method, params) => deps.call(method, params),
    hasFeature: (method) => deps.hasFeature?.(method) ?? false,
    serverUrl: () => deps.serverUrl?.() ?? null,
    headers: deps.headers,
    newId,
    log: deps.log,
    canOpen(target) {
      const worker = owned(target)
      if (!worker) return { ok: false, error: 'This Worker is not listed for this bot.' }
      if (!hasLiveTerminal(worker)) {
        return { ok: false, error: 'This Worker has no live terminal.' }
      }
      return { ok: true }
    },
  })

  const resume = () => {
    loaded.clear()
    teamLoaded.clear()
    devicesLoaded = false
    if (watchers.size > 0) void refreshDevices()
    const teams = new Map<string, readonly string[]>()
    const bots = new Set<string>()
    for (const entry of watchers) {
      if (entry.teamId) {
        if (!teams.has(entry.teamId)) teams.set(entry.teamId, entry.memberIds)
      } else {
        bots.add(entry.agentId)
      }
    }
    for (const [teamId, memberIds] of teams) loadTeam(teamId, memberIds)
    for (const bot of bots) load(bot)
  }

  return {
    snapshot,
    watch(target, listener) {
      const teamId = target.teamId ?? null
      const memberIds = membersFor(target)
      const entry: WatchEntry = {
        agentId: target.agentId,
        sessionKey: target.sessionKey,
        teamId,
        memberIds,
        listener,
      }
      watchers.add(entry)
      if (teamId) {
        if (teamLoaded.has(teamId) || memberIds.every((bot) => loaded.has(bot))) {
          listener(snapshot(entry))
        }
        if (!teamLoaded.has(teamId) && !teamLoading.has(teamId)) {
          loadTeam(teamId, memberIds)
        }
      } else if (loaded.has(target.agentId)) {
        listener(snapshot(entry))
      } else if (!loading.has(target.agentId)) {
        load(target.agentId)
      }
      return () => {
        watchers.delete(entry)
      }
    },
    apply(frame) {
      if (frame.event === 'worker') upsert(frame.data)
      else if (frame.event === 'device') {
        devices.set(frame.data.id, frame.data)
        emitAll()
      } else if (frame.event === 'reset') resume()
      else if (frame.event === 'bot' && frame.data.change === 'delete') {
        for (const [id, worker] of rows) if (worker.bot === frame.data.id) rows.delete(id)
        loaded.delete(frame.data.id)
        emit(frame.data.id)
      }
    },
    resume,
    async start(input) {
      if (!deps.connected()) return { ok: false, error: 'Classify Server is not connected.' }
      const prompt = input.prompt.trim()
      if (!prompt) return { ok: false, error: 'Enter a prompt for the Worker.' }
      const engine = input.engine.trim()
      if (!engine) return { ok: false, error: 'Choose an engine for the Worker.' }
      const model = input.model?.trim()
      if (engine === DSH_WORKER.id && (model === undefined || model === '')) {
        return { ok: false, error: 'Choose a model for the DeepSeek Harness Worker.' }
      }
      const title = input.title?.trim() || titleFromPrompt(prompt)
      const folder = input.folder?.trim()
      const device = input.device?.trim()
      try {
        const pstack = pstackCapability()
        const params: WorkerStartParams = {
          id: newId(),
          bot: input.agentId,
          title,
          kind: 'local-agent',
          prompt,
          engine,
          ...(device ? { device } : {}),
          ...(folder ? { folder } : {}),
          ...(input.account ? { account: input.account } : {}),
          ...(engine === DSH_WORKER.id && model ? { model } : {}),
          ...(input.withoutPstack === true && pstack ? { withoutPstack: true } : {}),
        }
        const created = await deps.call('worker.start', params)
        upsert(created)
        return { ok: true, worker: toWorkerView(created, devices) }
      } catch (error) {
        return { ok: false, error: errorText(error) }
      }
    },
    async startOptions() {
      const pstack = pstackCapability()
      const includeDsh = deps.hasFeature?.(DSH_WORKER_FEATURE) === true
      if (!deps.connected()) {
        return {
          devices: deviceChoices([...devices.values()]),
          engines: workerEngines(includeDsh).map((engine) => ({
            id: engine.id,
            label: engine.label,
            status: 'unavailable',
            reason: 'Classify Server is offline',
          })),
          accounts: [],
          ...(includeDsh ? { dshAccounts: [] } : {}),
          defaultDevice: null,
          defaultFolder: null,
          ...(pstack ? { pstack } : {}),
        }
      }
      const [deviceList, machineList, accountList, serverSettings] = await Promise.all([
        deps.call('device.list', {}).catch(() => null),
        deps.call('machine.list', {}).catch(() => null),
        deps.call('account.list', {}).catch(() => null),
        deps.call('settings.get', {}).catch(() => null),
      ])
      if (deviceList) {
        devices.clear()
        for (const device of deviceList.devices) devices.set(device.id, device)
        devicesLoaded = true
        emitAll()
      }
      const self = deps.self?.() ?? null
      const accounts = accountList?.accounts ?? []
      return {
        devices: machineList
          ? machineChoices(machineList.machines.map((machine) => toServerMachine(machine, self)))
          : deviceChoices([...devices.values()]),
        engines: engineOptionsFromAccounts(accounts, includeDsh),
        accounts: claudeAccounts(accounts),
        ...(includeDsh ? { dshAccounts: dshAccounts(accounts) } : {}),
        defaultDevice: serverSettings?.device ?? null,
        defaultFolder: serverSettings?.folder ?? null,
        ...(pstack ? { pstack } : {}),
      }
    },
    async startModels() {
      if (deps.hasFeature?.(DSH_WORKER_FEATURE) !== true) {
        const error = 'DeepSeek Harness is not supported by Classify Server.'
        return {
          models: { ok: false, error },
          defaults: { ok: false, error },
          settings: { ok: false, error },
        }
      }
      const [models, defaults, settings] = await Promise.all([
        deps.call('model.list', {}).then(
          (result): WorkerModelsResult => ({
            ok: true,
            accounts: result.accounts.map(toWorkerModelAccount),
          }),
          (error: unknown): WorkerModelsResult => ({ ok: false, error: errorText(error) }),
        ),
        deps.call('worker.default.list', {}).then(
          (result): WorkerDefaultsResult => ({
            ok: true,
            defaults: result.defaults.map(toWorkerModelDefault),
          }),
          (error: unknown): WorkerDefaultsResult => ({ ok: false, error: errorText(error) }),
        ),
        deps.call('settings.get', {}).then(
          (result): WorkerSettingsResult => ({
            ok: true,
            folder: result.folder,
            tasks: toWorkerTaskTables(result.tasks),
          }),
          (error: unknown): WorkerSettingsResult => ({ ok: false, error: errorText(error) }),
        ),
      ])
      return { models, defaults, settings }
    },
    async dshInstall() {
      if (deps.hasFeature?.(DSH_WORKER_FEATURE) !== true || !deps.connected()) {
        return { state: 'unknown' }
      }
      const check = async (): Promise<WorkerEngineInstallState> => {
        const deviceList = await deps.call('device.list', {})
        const primary = deviceList.devices.find(
          (device) => device.kind === 'primary' && !device.revoked,
        )
        if (!primary) return { state: 'unknown' }
        const result = await deps.call('agent.list', { device: primary.id, refresh: true })
        const row = result.agents.find(
          (agent) => agent.device === primary.id && agent.name === DSH_WORKER.id,
        )
        if (!row) return { state: 'missing' }
        return { state: 'installed', version: row.version }
      }
      return withTimeout(check(), DSH_INSTALL_CHECK_MS, { state: 'unknown' })
    },
    steer: (input) =>
      act(input, (worker) =>
        deps.call('worker.steer', { id: worker.id, key: newId(), text: input.text }),
      ),
    stop: (input) =>
      act(input, (worker) => deps.call('worker.stop', { id: worker.id, key: newId() })),
    rerun: (input) =>
      act(input, async (worker) =>
        upsert(await deps.call('worker.rerun', { id: worker.id, key: newId() })),
      ),
    switchAccount: (input) =>
      act(input, async (worker) =>
        upsert(
          await deps.call('worker.switch', {
            id: worker.id,
            key: newId(),
            account: input.account,
          }),
        ),
      ),
    dismiss: (input) =>
      act(input, async (worker) =>
        upsert(await deps.call('worker.dismiss', { id: worker.id, key: newId() })),
      ),
    skipExec: (execId) =>
      control(() => deps.call('device.exec.skip', { exec: execId, key: newId() })),
    async takeControl(input) {
      const worker = owned(input)
      if (!worker) return { ok: false, error: 'This Worker is not listed for this bot.' }
      if (!hasLiveTerminal(worker) || !worker.tmux) {
        return { ok: false, error: 'This Worker has no live terminal.' }
      }
      const view = toWorkerView(worker, devices)
      return { ok: true, attach: { kind: 'tmux', target: worker.tmux }, where: view.where }
    },
    async release(input) {
      const worker = owned(input)
      if (!worker) return { ok: false, error: 'This Worker is not listed for this bot.' }
      return { ok: true }
    },
    terminalAttach: (input, sink) => terminals.attach(input, sink),
    terminalInput: (sessionId, data) => terminals.input(sessionId, data),
    terminalResize: (sessionId, cols, rows) => terminals.resize(sessionId, cols, rows),
    terminalScroll: (sessionId, lines) => terminals.scroll(sessionId, lines),
    terminalDetach: (sessionId) => terminals.detach(sessionId),
    dispose: () => {
      if (devicesRetry) clearTimeout(devicesRetry)
      devicesRetry = null
      terminals.detachAll()
    },
  }
}
