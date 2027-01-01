import { createHash } from 'node:crypto'
import { id as protocolId, parse, type Bot, type Params } from '@chaeyn/classify-protocol'
import { avatarColor, type BotAppearanceMap } from '../../shared/bot-appearance'
import type { LocalClientPrefs } from '../../shared/client-prefs'
import { classifyServerReachUrl } from '../../shared/connection'
import type { BotTeam } from '../../shared/teamModel'
import { isServerTeam } from '../../shared/teams'
import type { SettingsFile } from '../connection/config'
import type { ServerRoster } from './client'
import type { ServerPrefsSource } from './prefs'
import type { ClassifyServerService } from './service'

type ServerHandoverSource = ServerPrefsSource & {
  roster(): ServerRoster
  onRoster(listener: (roster: ServerRoster) => void): () => void
}

export type ServerHandoverStatus = 'off' | 'waiting' | 'running' | 'pending' | 'failed' | 'done'

export type ServerHandover = {
  status(): ServerHandoverStatus
  offerLocal(local: LocalClientPrefs): void
  idle(): Promise<void>
  stop(): void
}

type ServerHandoverDeps = {
  source: ServerHandoverSource
  records: SettingsFile
  appearance: () => Promise<BotAppearanceMap>
  log?: (message: string) => void
}

type Handed = { sent: string[]; done: boolean }

type Records = { version: 1; servers: { [server: string]: Handed } }

type Item =
  | { ref: string; method: 'team.update'; params: Omit<Params<'team.update'>, 'key'> }
  | { ref: string; method: 'team.create'; params: Params<'team.create'> }
  | { ref: string; method: 'bot.update'; params: Omit<Params<'bot.update'>, 'key'> }

export function classifyServerHandoverSource(
  service: Pick<
    ClassifyServerService,
    'view' | 'paired' | 'call' | 'onEvent' | 'onView' | 'roster' | 'onRoster' | 'hello'
  >,
): ServerHandoverSource {
  return {
    url: () => {
      const reach = service.view().reach
      return reach ? classifyServerReachUrl(reach) : null
    },
    serverKey: () => service.paired()?.device ?? null,
    isConnected: () => service.view().status.kind === 'connected',
    call: (method, params, answered) => service.call(method, params, answered),
    onEvent: (listener) => service.onEvent(listener),
    onStatusChange: (listener) => service.onView(() => listener()),
    roster: () => service.roster(),
    onRoster: (listener) => service.onRoster(listener),
  }
}

function readRecords(file: SettingsFile): Records {
  const text = file.read()
  if (text === null) return { version: 1, servers: {} }
  try {
    const stored = JSON.parse(text) as Partial<Records>
    const servers: Records['servers'] = {}
    for (const [server, value] of Object.entries(stored.servers ?? {})) {
      const sent = Array.isArray(value?.sent)
        ? value.sent.filter((ref): ref is string => typeof ref === 'string')
        : []
      servers[server] = { sent, done: value?.done === true }
    }
    return { version: 1, servers }
  } catch {
    return { version: 1, servers: {} }
  }
}

function writeRecord(file: SettingsFile, server: string, record: Handed): void {
  const records = readRecords(file)
  records.servers[server] = record
  file.write(`${JSON.stringify(records, null, 2)}\n`)
}

function validId(value: string): boolean {
  return parse(protocolId, value).ok
}

function teamItem(group: BotTeam, roster: ServerRoster): Item | null {
  if (!validId(group.sessionKey)) return null
  const onServer = new Set(roster.bots.map((bot) => bot.id))
  if (!onServer.has(group.coordinatorId)) return null
  const members = [
    group.coordinatorId,
    ...group.memberIds.filter((member) => member !== group.coordinatorId && onServer.has(member)),
  ]
  if (members.length < 2) return null
  const ref = `team:${group.sessionKey}`
  const title = group.name.trim() === '' ? 'Team' : group.name.trim()
  const existing = roster.conversations.find((conversation) => conversation.id === group.sessionKey)
  if (existing === undefined) {
    return {
      ref,
      method: 'team.create',
      params: { id: group.sessionKey, title, coordinator: group.coordinatorId, members },
    }
  }
  if (existing.kind !== 'team') return null
  return {
    ref,
    method: 'team.update',
    params: { id: group.sessionKey, title, coordinator: group.coordinatorId, members },
  }
}

function appearanceItem(bot: Bot, override: BotAppearanceMap[string]): Item | 'same' | null {
  const appearance = {
    ...(override.avatarId === undefined ? {} : { avatar: override.avatarId }),
    ...(override.colorSlot === undefined ? {} : { color: avatarColor(override.colorSlot).body }),
  }
  const name = override.displayName?.trim()
  const named = name !== undefined && name !== ''
  if (!named && Object.keys(appearance).length === 0) return null
  const same =
    (!named || bot.name === name) &&
    (appearance.avatar === undefined || bot.appearance.avatar === appearance.avatar) &&
    (appearance.color === undefined ||
      bot.appearance.color?.toLowerCase() === appearance.color.toLowerCase())
  if (same) return 'same'
  return {
    ref: `bot:${bot.id}`,
    method: 'bot.update',
    params: {
      id: bot.id,
      ...(named ? { name } : {}),
      ...(Object.keys(appearance).length === 0 ? {} : { appearance }),
    },
  }
}

function keyOf(server: string, item: Item): string {
  const digest = createHash('sha256')
    .update(JSON.stringify([server, item.method, item.params]))
    .digest('hex')
  return `handover-${digest.slice(0, 40)}`
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function createServerHandover(deps: ServerHandoverDeps): ServerHandover {
  const { source } = deps
  let local: LocalClientPrefs | null = null
  let connected = false
  let failed = false
  let running: Promise<void> | null = null
  let again = false
  let state: ServerHandoverStatus = 'off'
  let stopped = false

  const recordOf = (server: string): Handed =>
    readRecords(deps.records).servers[server] ?? { sent: [], done: false }

  const plan = async (sent: readonly string[]) => {
    const roster = source.roster()
    const items: Item[] = []
    const settled: string[] = []
    let waiting = 0
    const teams = (local?.teams ?? []).filter((group) => !isServerTeam(group))
    for (const group of teams) {
      if (sent.includes(`team:${group.sessionKey}`)) continue
      const item = teamItem(group, roster)
      if (item) items.push(item)
      else waiting += 1
    }
    for (const [botId, override] of Object.entries(await deps.appearance())) {
      if (sent.includes(`bot:${botId}`)) continue
      const bot = roster.bots.find((candidate) => candidate.id === botId)
      const item = bot ? appearanceItem(bot, override) : null
      if (item === 'same') settled.push(`bot:${botId}`)
      else if (item) items.push(item)
      else if (!bot) waiting += 1
    }
    return { items, settled, waiting }
  }

  const send = async (server: string, item: Item) => {
    const key = keyOf(server, item)
    if (item.method === 'team.create') await source.call('team.create', item.params)
    else if (item.method === 'team.update')
      await source.call('team.update', { ...item.params, key })
    else await source.call('bot.update', { ...item.params, key })
  }

  const run = async () => {
    const server = source.url() === null ? null : source.serverKey()
    if (server === null || !connected || local === null || failed) return
    let record = recordOf(server)
    if (record.done) {
      state = 'done'
      return
    }
    state = 'running'
    const { items, settled, waiting } = await plan(record.sent)
    const sent = [...record.sent, ...settled]
    for (const item of items) {
      if (stopped || !source.isConnected() || source.serverKey() !== server) {
        state = 'pending'
        return
      }
      try {
        await send(server, item)
      } catch (error) {
        failed = true
        state = 'failed'
        writeRecord(deps.records, server, { sent, done: false })
        deps.log?.(`handover ${item.method} ${item.ref} failed: ${errorText(error)}`)
        return
      }
      sent.push(item.ref)
      writeRecord(deps.records, server, { sent, done: false })
    }
    record = { sent, done: waiting === 0 }
    writeRecord(deps.records, server, record)
    state = record.done ? 'done' : 'pending'
    if (items.length > 0) deps.log?.(`handed over ${String(items.length)} items to Classify Server`)
  }

  const attempt = () => {
    if (stopped) return
    if (running) {
      again = true
      return
    }
    running = run()
      .catch((error: unknown) => {
        state = 'failed'
        failed = true
        deps.log?.(`handover failed: ${errorText(error)}`)
      })
      .finally(() => {
        running = null
        if (again) {
          again = false
          attempt()
        }
      })
  }

  const handleStatus = () => {
    if (source.url() === null || source.serverKey() === null) {
      connected = false
      state = 'off'
      return
    }
    const now = source.isConnected()
    if (now && !connected) {
      failed = false
      if (state === 'off' || state === 'failed') state = 'waiting'
    }
    connected = now
    if (now) attempt()
  }

  const offStatus = source.onStatusChange(handleStatus)
  const offRoster = source.onRoster(() => {
    if (connected) attempt()
  })
  handleStatus()

  return {
    status: () => state,
    offerLocal(offered) {
      local = offered
      if (connected) attempt()
    },
    async idle() {
      for (let current = running; current !== null; current = running) await current
    },
    stop() {
      stopped = true
      offStatus()
      offRoster()
    },
  }
}
