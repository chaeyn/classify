import {
  id,
  parse,
  parseJson,
  parsePairingLink,
  type EventFrame,
  type MethodName,
  type Params,
  type Result,
} from '@chaeyn/classify-protocol'
import { type ConnectSession, type NoiseKeypair } from '@chaeyn/classify-protocol/connect'
import type { KeyObject } from 'node:crypto'
import { dialKeyReach } from '../connect/dial'
import {
  classifyServerMovedText,
  classifyServerReachError,
  classifyServerReachLabel,
  parseClassifyServerReach,
  sameReach,
  type ClassifyServerPairInput,
  type ClassifyServerPairResult,
  type ClassifyServerReach,
  type ClassifyServerView,
} from '../../shared/connection'
import { parseHandover, type MainDeviceHandover } from '../../shared/server-devices'
import type { WorkerPstackMetadata } from '../../shared/jobs'
import type { SettingsFile } from '../connection/config'
import {
  EMPTY_ROSTER,
  ClassifyServerCallError,
  type ClassifyServerClient,
  type ClassifyServerClientOptions,
  type ServerRoster,
} from './client'
import { startSshForward } from '@chaeyn/classify-runner'
import { openReachLink, type ReachLink, type ReachLinkOptions } from './link'
import { pairWithServer, type PairInput } from './pair'
import { cachedRosterFromLive, type CachedRosterView, type RosterCache } from './roster-cache'

type PairedServer = { reach: ClassifyServerReach; device: string }

export type StoredServer = PairedServer & {
  reaches: readonly ClassifyServerReach[]
  previous: ClassifyServerReach | null
  handover: MainDeviceHandover | null
}

type StoredFile = { version: 3; server: StoredServer | null }

export function readPairedServer(file: SettingsFile): StoredServer | null {
  const text = file.read()
  if (text === null) return null
  try {
    const stored = JSON.parse(text) as {
      version?: unknown
      server?: Record<string, unknown> | null
    }
    const server = stored.server
    if (!server || !parse(id, server['device']).ok) return null
    const device = server['device'] as string
    if (stored.version === 1) {
      const reach = parseClassifyServerReach({ kind: 'address', url: server['url'] })
      return reach ? { reach, reaches: [reach], device, previous: null, handover: null } : null
    }
    if (stored.version === 3 && Array.isArray(server['reaches'])) {
      const reaches = server['reaches']
        .map((entry) => parseClassifyServerReach(entry))
        .filter((entry): entry is ClassifyServerReach => entry !== null)
      const first = reaches[0]
      if (first === undefined) return null
      return {
        reach: first,
        reaches,
        device,
        previous: parseClassifyServerReach(server['previous']),
        handover: parseHandover(server['handover']),
      }
    }
    const reach = parseClassifyServerReach(server['reach'])
    return reach
      ? {
          reach,
          reaches: [reach],
          device,
          previous: parseClassifyServerReach(server['previous']),
          handover: parseHandover(server['handover']),
        }
      : null
  } catch {
    return null
  }
}

function writePairedServer(file: SettingsFile, server: StoredServer | null): void {
  const stored: StoredFile = { version: 3, server }
  file.write(`${JSON.stringify(stored, null, 2)}\n`)
}

const REACH_CHECK_MS = 20_000

type Verdict = { ok: true } | { ok: false; error: string }

function verdictOf(link: ReachLink, reach: ClassifyServerReach): Verdict | null {
  const status = link.status()
  switch (status.kind) {
    case 'connected':
      return { ok: true }
    case 'refused':
      return { ok: false, error: status.reason }
    case 'moved':
      return { ok: false, error: classifyServerMovedText(status.moved) }
    case 'reconnecting':
      if (reach.kind === 'address' || reach.kind === 'key') {
        return {
          ok: false,
          error: `Could not reach ${classifyServerReachLabel(reach)}: ${status.reason}`,
        }
      }
      return link.client()
        ? {
            ok: false,
            error: `Classify Server did not answer through ssh to ${reach.host}: ${status.reason}`,
          }
        : { ok: false, error: status.reason }
    default:
      return null
  }
}

function checkLink(link: ReachLink, reach: ClassifyServerReach, ms: number): Promise<Verdict> {
  const now = verdictOf(link, reach)
  if (now) return Promise.resolve(now)
  return new Promise((resolve) => {
    const timer = setTimeout(
      () =>
        resolve({
          ok: false,
          error: `${classifyServerReachLabel(reach)} did not answer within ${String(Math.round(ms / 1000))} s.`,
        }),
      ms,
    )
    link.attach({
      status() {
        const verdict = verdictOf(link, reach)
        if (!verdict) return
        clearTimeout(timer)
        resolve(verdict)
      },
      rtt: () => undefined,
      roster: () => undefined,
      event: () => undefined,
    })
  })
}

type PairingWay = { ok: true; url: string; stop: () => void } | { ok: false; error: string }

function pairingWay(
  reach: ClassifyServerReach,
  forward: NonNullable<ReachLinkOptions['forward']>,
  ms: number,
): Promise<PairingWay> {
  if (reach.kind === 'key') {
    return Promise.resolve({ ok: false, error: 'Use a pairing link for this server.' })
  }
  if (reach.kind === 'address') {
    return Promise.resolve({ ok: true, url: reach.url, stop: () => undefined })
  }
  return new Promise((resolve) => {
    let result: PairingWay | null = null
    const settle = (way: PairingWay) => {
      if (result) return
      result = way
      clearTimeout(timer)
      resolve(way)
    }
    const timer = setTimeout(() => {
      handle.stop()
      settle({
        ok: false,
        error: `ssh to ${reach.host} did not open within ${String(Math.round(ms / 1000))} s.`,
      })
    }, ms)
    const handle = forward({
      host: reach.host,
      port: reach.port,
      onStatus: (status) => {
        if (status.kind === 'up') {
          settle({ ok: true, url: `ws://127.0.0.1:${String(status.port)}`, stop: stopForward })
        } else if (status.kind === 'down') {
          settle({ ok: false, error: status.reason })
          queueMicrotask(stopForward)
        }
      },
    })
    function stopForward() {
      handle.stop()
    }
  })
}

type ClassifyServerServiceDeps = {
  file: SettingsFile
  identity: {
    publicKey: string
    sign(text: string): string
    privateKey?: KeyObject
    noise?: NoiseKeypair
  }
  headers: (url: string) => Record<string, string> | undefined
  fetch: PairInput['fetch']
  deviceName: string
  log: (message: string) => void
  logError?: (message: string) => void
  client?: Pick<
    ClassifyServerClientOptions,
    'delay' | 'silenceMs' | 'appVersion' | 'minServer' | 'onAsk' | 'sendLatency'
  >
  onAsk?: ClassifyServerClientOptions['onAsk']
  appVersion?: string
  forward?: ReachLinkOptions['forward']
  checkMs?: number
  rosterCache?: RosterCache
}

export type ClassifyServerService = {
  view(): ClassifyServerView
  paired(): PairedServer | null
  target(): { url: string; device: string } | null
  roster(): ServerRoster
  cachedRoster(): CachedRosterView | null
  onCachedRoster(listener: () => void): () => void
  pair(input: ClassifyServerPairInput): Promise<ClassifyServerPairResult>
  pairAt(reach: ClassifyServerReach, code: string): Promise<ClassifyServerPairResult>
  pairLink(link: string): Promise<ClassifyServerPairResult>
  stored(): StoredServer | null
  remove(): ClassifyServerView
  move(
    reach: ClassifyServerReach,
    handover?: MainDeviceHandover | null,
  ): Promise<ClassifyServerPairResult>
  forgetHandover(): void
  wake(): void
  stop(): void
  hello(): Result<'hello'> | null
  pstackMetadata(): WorkerPstackMetadata | null
  onView(listener: (view: ClassifyServerView) => void): () => void
  onRtt(listener: (rtt: number | null) => void): () => void
  onRoster(listener: (roster: ServerRoster) => void): () => void
  onEvent(listener: (frame: EventFrame) => void): () => void
  call<M extends MethodName>(
    method: M,
    params: Params<M>,
    answered?: (result: Result<M>) => void,
  ): Promise<Result<M>>
}

export function createClassifyServerService(
  deps: ClassifyServerServiceDeps,
): ClassifyServerService {
  let paired = readPairedServer(deps.file)
  let link: ReachLink | null = null
  const cache = deps.rosterCache
  const viewListeners = new Set<(view: ClassifyServerView) => void>()
  const rttListeners = new Set<(rtt: number | null) => void>()
  const rosterListeners = new Set<(roster: ServerRoster) => void>()
  const eventListeners = new Set<(frame: EventFrame) => void>()

  const view = (): ClassifyServerView => ({
    reach: paired?.reach ?? null,
    status: link?.status() ?? { kind: 'off' },
    path: link?.path() ?? null,
  })
  const emitView = () => {
    const next = view()
    for (const listener of viewListeners) listener(next)
  }
  const emitRtt = (rtt: number | null) => {
    for (const listener of rttListeners) listener(rtt)
  }
  const emitRoster = (roster: ServerRoster) => {
    for (const listener of rosterListeners) listener(roster)
  }

  const disconnect = () => {
    if (!link) return
    link.stop()
    link = null
    emitRtt(null)
    emitRoster(EMPTY_ROSTER)
  }

  const open = (server: PairedServer): ReachLink => {
    deps.log(
      `connecting to ${classifyServerReachLabel(server.reach)} as device ${server.device.slice(0, 8)}`,
    )
    const client: NonNullable<ReachLinkOptions['client']> = { ...deps.client }
    if (deps.onAsk !== undefined) client.onAsk = deps.onAsk
    if (deps.appVersion !== undefined) client.appVersion = deps.appVersion
    return openReachLink({
      reach: server.reach,
      device: server.device,
      sign: deps.identity.sign,
      headers: deps.headers,
      log: deps.log,
      logError: deps.logError ?? deps.log,
      ...(deps.identity.privateKey ? { privateKey: deps.identity.privateKey } : {}),
      ...(deps.identity.noise ? { noise: deps.identity.noise } : {}),
      ...(Object.keys(client).length > 0 ? { client } : {}),
      ...(deps.forward ? { forward: deps.forward } : {}),
    })
  }

  const learnKeyReach = (client: ClassifyServerClient) => {
    void client
      .call('connect.info', {})
      .then((info) => {
        const current = paired
        if (!current) return
        const reaches = current.reaches.length > 0 ? current.reaches : [current.reach]
        if (reaches.some((reach) => reach.kind === 'key' && reach.server === info.server)) return
        const key: ClassifyServerReach = {
          kind: 'key',
          server: info.server,
          publicKey: info.publicKey,
          relays: info.relays,
        }
        const next: StoredServer = { ...current, reaches: [...reaches, key] }
        if (save(next) === null) {
          paired = next
          emitView()
        }
      })
      .catch(() => undefined)
  }

  const adopt = (next: ReachLink) => {
    link = next
    let connected = false
    const confirmConnected = (learn: boolean) => {
      const client = next.client()
      const greeted = client?.hello()
      if (greeted) {
        cache?.confirmDataId(greeted.dataId ?? null)
      }
      if (client && learn) learnKeyReach(client)
    }
    next.attach({
      status(status) {
        deps.log(`status ${status.kind}${'reason' in status ? `: ${status.reason}` : ''}`)
        const wasConnected = connected
        connected = status.kind === 'connected'
        if (connected) confirmConnected(!wasConnected)
        emitView()
      },
      rtt: emitRtt,
      roster(nextRoster) {
        const ready = next.client()?.rosterReady() ?? false
        if (ready && cache) cache.setLiveRoster(cachedRosterFromLive(nextRoster))
        emitRoster(nextRoster)
      },
      event(frame) {
        for (const listener of eventListeners) listener(frame)
      },
    })
    if (next.status().kind === 'connected') {
      connected = true
      confirmConnected(true)
    }
    emitView()
    if (next.roster() !== EMPTY_ROSTER) emitRoster(next.roster())
  }

  const save = (next: StoredServer | null): string | null => {
    try {
      writePairedServer(deps.file, next)
      return null
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }

  const pairAt = async (
    input: ClassifyServerReach,
    rawCode: string,
  ): Promise<ClassifyServerPairResult> => {
    const reach = parseClassifyServerReach(input)
    if (!reach) {
      const error = classifyServerReachError(input)
      return { ok: false, error: error ?? 'Choose how this app reaches the server.' }
    }
    const code = rawCode.trim()
    if (code === '')
      return { ok: false, error: 'Enter the pairing code from classify device pair.' }
    const way = await pairingWay(
      reach,
      deps.forward ?? startSshForward,
      deps.checkMs ?? REACH_CHECK_MS,
    )
    if (!way.ok) return way
    const outcome = await pairWithServer({
      url: way.url,
      code,
      publicKey: deps.identity.publicKey,
      name: deps.deviceName,
      headers: deps.headers(way.url),
      fetch: deps.fetch,
    }).finally(way.stop)
    if (!outcome.ok) return outcome
    return pairWithReach(reach, outcome.device)
  }

  const pairWithReach = async (
    reach: ClassifyServerReach,
    device: string,
  ): Promise<ClassifyServerPairResult> => {
    const candidate = open({ reach, device })
    const verdict = await checkLink(candidate, reach, deps.checkMs ?? REACH_CHECK_MS)
    if (!verdict.ok) {
      candidate.stop()
      return { ok: false, error: `Paired, but the first connection failed: ${verdict.error}` }
    }
    const next: StoredServer = { reach, reaches: [reach], device, previous: null, handover: null }
    const failed = save(next)
    if (failed) {
      candidate.stop()
      return { ok: false, error: `Paired, but the setting could not be saved: ${failed}` }
    }
    if (paired) {
      disconnect()
      paired = null
      emitView()
    }
    cache?.clear()
    cache?.setScope({ device: next.device, reach: next.reach })
    paired = next
    adopt(candidate)
    const client = candidate.client()
    if (client) learnKeyReach(client)
    return { ok: true, view: view() }
  }

  const pairLink = async (raw: string): Promise<ClassifyServerPairResult> => {
    const link = parsePairingLink(raw)
    if (link === null) return { ok: false, error: 'Paste a valid Classify pairing link.' }
    if (link.kind === 'address') return pairAt({ kind: 'address', url: link.address }, link.code)
    const privateKey = deps.identity.privateKey
    const noise = deps.identity.noise
    if (privateKey === undefined || noise === undefined) {
      return { ok: false, error: 'This app has no key identity. Restart Classify and try again.' }
    }
    let session: ConnectSession
    try {
      session = await dialKeyReach(
        { kind: 'key', server: link.server, publicKey: link.publicKey, relays: [link.relay] },
        privateKey,
        noise,
      )
    } catch (error) {
      return {
        ok: false,
        error: `Could not reach the relay: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
    const answer = new Promise<{ device?: string; error?: string }>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('the main device did not answer the pairing'))
      }, 15_000)
      // oxlint-disable-next-line unicorn/prefer-add-event-listener
      session.onmessage = (channel, data) => {
        if (channel !== 0) return
        const json = parseJson(new TextDecoder().decode(data))
        if (!json.ok) return
        const body = json.value
        if (typeof body !== 'object' || body === null || !('pair' in body)) return
        const pair = body.pair
        if (typeof pair !== 'object' || pair === null) return
        clearTimeout(timer)
        if ('device' in pair && typeof pair.device === 'string') resolve({ device: pair.device })
        else if ('error' in pair && typeof pair.error === 'string') resolve({ error: pair.error })
        else reject(new Error('the main device answered the pairing with an unexpected body'))
      }
      // oxlint-disable-next-line unicorn/prefer-add-event-listener
      session.onclose = (code, reason) => {
        clearTimeout(timer)
        reject(new Error(`the pairing session closed (${String(code)} ${reason})`))
      }
    })
    session.send(
      0,
      new TextEncoder().encode(
        JSON.stringify({
          pair: {
            code: link.code,
            publicKey: deps.identity.publicKey,
            name: deps.deviceName,
            kind: 'client',
          },
        }),
      ),
    )
    let result: { device?: string; error?: string }
    try {
      result = await answer
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    } finally {
      session.close()
    }
    if (result.device === undefined) {
      return { ok: false, error: result.error ?? 'The main device refused the pairing code.' }
    }
    return pairWithReach(
      { kind: 'key', server: link.server, publicKey: link.publicKey, relays: [link.relay] },
      result.device,
    )
  }

  if (paired) {
    cache?.setScope({ device: paired.device, reach: paired.reach })
    adopt(open(paired))
  }

  return {
    view,
    paired: () => (paired ? { reach: paired.reach, device: paired.device } : null),
    target() {
      const url = link?.url()
      return paired && url ? { url, device: paired.device } : null
    },
    roster: () => link?.roster() ?? EMPTY_ROSTER,
    cachedRoster() {
      if (!paired) return null
      const kind = view().status.kind
      if (kind === 'off' || kind === 'refused' || kind === 'moved') return null
      return cache?.cachedRoster() ?? null
    },
    onCachedRoster(listener) {
      return cache?.onChange(listener) ?? (() => undefined)
    },
    pair: (input) => pairAt({ kind: 'address', url: input.url.trim() }, input.code),
    pairAt,
    pairLink,
    stored: () => paired,
    async move(input, handover) {
      const current = paired
      if (!current) return { ok: false, error: 'Pair a Classify Server first.' }
      const reach = parseClassifyServerReach(input)
      if (!reach) {
        const error = classifyServerReachError(input)
        return { ok: false, error: error ?? 'Choose how this app reaches the server.' }
      }
      if (sameReach(reach, current.reach) && view().status.kind !== 'moved') {
        return { ok: true, view: view() }
      }
      const candidate = open({ reach, device: current.device })
      const verdict = await checkLink(candidate, reach, deps.checkMs ?? REACH_CHECK_MS)
      if (!verdict.ok || paired !== current) {
        candidate.stop()
        return verdict.ok ? { ok: false, error: 'The pairing changed during the check.' } : verdict
      }
      const next: StoredServer = {
        reach,
        reaches: [reach],
        device: current.device,
        previous: current.reach,
        handover: handover === undefined ? current.handover : handover,
      }
      const failed = save(next)
      if (failed) {
        candidate.stop()
        return { ok: false, error: `The new address could not be saved: ${failed}` }
      }
      disconnect()
      cache?.clear()
      cache?.setScope({ device: next.device, reach: next.reach })
      paired = next
      adopt(candidate)
      return { ok: true, view: view() }
    },
    forgetHandover() {
      if (!paired?.handover) return
      const next = { ...paired, handover: null }
      if (save(next) === null) paired = next
    },
    remove() {
      disconnect()
      paired = null
      writePairedServer(deps.file, null)
      cache?.clear()
      cache?.setScope(null)
      emitView()
      return view()
    },
    wake: () => link?.wake(),
    hello: () => link?.client()?.hello() ?? null,
    pstackMetadata: () => link?.client()?.pstackMetadata() ?? null,
    stop: disconnect,
    onView(listener) {
      viewListeners.add(listener)
      return () => viewListeners.delete(listener)
    },
    onRtt(listener) {
      rttListeners.add(listener)
      return () => rttListeners.delete(listener)
    },
    onRoster(listener) {
      rosterListeners.add(listener)
      return () => rosterListeners.delete(listener)
    },
    onEvent(listener) {
      eventListeners.add(listener)
      return () => eventListeners.delete(listener)
    },
    call(method, params, answered) {
      const client = link?.client()
      if (!client) {
        const message = link ? 'Classify Server is not connected' : 'No Classify Server is paired'
        return Promise.reject(new ClassifyServerCallError('unavailable', message))
      }
      return client.call(method, params, answered)
    },
  }
}
