import { testDevice } from './test-device'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  parseWorkerPstackMetadata,
  WORKER_PSTACK_FEATURE,
  type WorkersSnapshot,
} from '../../shared/jobs'
import { createWorkersApi } from '../../preload/workersApi'
import { ipcPair } from '../assistant/fakeIpc'
import { registerWorkersIpc } from '../assistant/workersIpc'
import { connectClassifyServer } from './client'
import { FakeClassifyServer, testWorker } from './fake-server'
import { createServerWorkers, toWorkerView } from './workers'
import {
  DSH_WORKER_FEATURE,
  featureMissingText,
  METHOD_NAMES,
  type Device,
  type TaskModels,
  type Worker,
} from '@chaeyn/classify-protocol'
import { DSH_WORKER } from '../../shared/dsh-worker'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const PSTACK_METADATA = {
  engines: ['claude', 'claude-code', 'claude-sdk'],
  primaryOnly: true,
  version: '0.15.51',
}

function taskTier(model: TaskModels['fast']['model'] = null): TaskModels['fast'] {
  return { model, effort: null, chain: [], source: 'auto', change: null, followChat: false }
}

function taskModels(
  change: Partial<
    Record<'default' | 'fast' | 'standard' | 'deep' | 'visual', TaskModels['fast']['model']>
  > = {},
): TaskModels {
  return {
    default: taskTier(change.default ?? null),
    fast: taskTier(change.fast ?? null),
    standard: taskTier(change.standard ?? null),
    deep: taskTier(change.deep ?? null),
    visual: taskTier(change.visual ?? null),
    imageTool: false,
  }
}

async function startModelsOf(h: Awaited<ReturnType<typeof setup>>) {
  const result = await h.api.startModels?.()
  if (!result) throw new Error('expected startModels')
  return result
}

function workerWithPstack(worker: Worker, pstack: unknown): Worker {
  const row = { ...worker, pstack } as Worker
  return row
}

async function setup(features: readonly string[] | null = null, pstack: unknown = null) {
  const server = await FakeClassifyServer.start()
  cleanups.push(() => server.close())
  server.features = features
  server.pstack = pstack
  server.createBot('chief', 'Chief')
  server.createBot('writer', 'Writer')
  server.setWorker(testWorker('fix', 'chief', { title: 'Fix login test' }))
  server.setWorker(
    testWorker('outline', 'writer', { title: 'Draft outline', status: 'done', seen: false }),
  )
  const keys = testDevice()
  const device = server.addDevice(keys.publicKey)
  let ids = 0
  let connected = false
  const workers = createServerWorkers({
    call: (method, params) => client.call(method, params),
    connected: () => connected,
    hasFeature: (method) => features?.includes(method) ?? false,
    pstackMetadata: () => client.pstackMetadata(),
    roster: () => client.roster(),
    self: () => device,
    serverUrl: () => server.url,
    newId: () => `key-${String(++ids)}`,
  })
  cleanups.push(() => workers.dispose())
  const client = connectClassifyServer({
    url: server.url,
    device,
    sign: keys.sign,
    headers: () => undefined,
    onStatus: (status) => {
      const was = connected
      connected = status.kind === 'connected'
      if (connected && !was) workers.resume()
    },
    onRoster: () => undefined,
    onEvent: (frame) => workers.apply(frame),
    delay: () => 5,
  })
  cleanups.push(() => client.stop())
  const ipc = ipcPair()
  registerWorkersIpc(ipc.ipcMain, workers)
  const api = createWorkersApi(ipc.ipcRenderer)
  await vi.waitFor(() => expect(client.roster().bots).toHaveLength(2))
  const lists = () => server.requests.filter((request) => request.method === 'worker.list')
  const watch = (agentId: string) => {
    const seen: WorkersSnapshot[] = []
    const stop = api.watch({ agentId }, (snapshot) => seen.push(snapshot))
    cleanups.push(stop)
    const last = () => seen.at(-1)?.workers ?? []
    return { seen, last, stop }
  }
  return { server, client, api, lists, watch, device }
}

function placeMachines(server: FakeClassifyServer, app: string) {
  const mac = 'a'.repeat(64)
  const row = { pairedAt: null, lastSeenAt: null, revoked: false }
  server.setDevice({ id: 'dev-primary', kind: 'primary', name: 'Home server', ...row })
  server.setDevice({ id: app, kind: 'client', name: 'Maru (desktop)', ...row })
  server.setDevice({ id: 'dev-studio', kind: 'joined', name: 'Studio', ...row })
  server.setDevice({ id: 'dev-phone', kind: 'client', name: 'Phone', ...row })
  server.setMachineId(app, mac)
  server.setMachineId('dev-studio', mac)
}

describe('Workers from Classify Server', () => {
  it('marks a Codex Worker that waits for a sign-in on the main device', () => {
    const device = (kind: 'primary' | 'joined'): Device =>
      ({
        id: 'dev-primary',
        kind,
        name: 'Home server',
        pairedAt: null,
        lastSeenAt: null,
        revoked: false,
      }) as Device
    const waiting = testWorker('codex-wait', 'chief', {
      engine: 'codex',
      status: 'needs-input',
      progress: 'Codex is not signed in on Home server.',
      device: 'dev-primary',
      tmux: null,
      capabilities: ['rerun'],
    })
    const on = (kind: 'primary' | 'joined') => new Map([['dev-primary', device(kind)]])
    expect(toWorkerView(waiting, on('primary'))).toMatchObject({
      status: 'waiting',
      codexSignIn: true,
      deviceId: 'dev-primary',
      deviceName: 'Home server',
    })
    expect(toWorkerView(waiting, on('joined')).codexSignIn).toBeUndefined()
    expect(toWorkerView(waiting, on('primary')).model).toBeUndefined()
    expect(toWorkerView({ ...waiting, model: 'model-a' }, on('primary')).model).toBe('model-a')
    expect(
      toWorkerView({ ...waiting, capabilities: [] }, on('primary')).codexSignIn,
    ).toBeUndefined()
    expect(
      toWorkerView({ ...waiting, engine: 'claude' }, on('primary')).codexSignIn,
    ).toBeUndefined()
  })

  it('keeps the full progress report while a live Worker reports activity', () => {
    const report = '## Report\n\nModel | F1\nY5 | 0.9'
    const worker = testWorker('report', 'chief', { progress: report, activity: 'Writing eval.md' })
    expect(toWorkerView(worker, new Map())).toMatchObject({
      progress: report,
      activity: 'Writing eval.md',
    })
    expect(toWorkerView({ ...worker, progress: null }, new Map())).toMatchObject({
      progress: 'Writing eval.md',
      activity: 'Writing eval.md',
    })
    expect(toWorkerView({ ...worker, status: 'done' }, new Map())).toMatchObject({
      progress: report,
      activity: 'Writing eval.md',
    })
  })

  it('shows a Cursor CLI Worker from an older server as Grok Build', () => {
    const worker = testWorker('older', 'chief', { engine: 'cursor' })
    expect(toWorkerView(worker, new Map()).engine).toBe('grok')
  })

  it('maps Worker pstack states defensively and drops unknown payloads', () => {
    const base = testWorker('pstack', 'chief')
    const seen = (pstack: unknown) => toWorkerView(workerWithPstack(base, pstack), new Map()).pstack
    expect(seen({ state: 'active', version: '0.15.51', entry: 'default' })).toEqual({
      state: 'active',
      version: '0.15.51',
      entry: 'default',
    })
    expect(seen({ state: 'active', version: '0.15.51', entry: 'explicit' })).toEqual({
      state: 'active',
      version: '0.15.51',
      entry: 'explicit',
    })
    expect(seen({ state: 'loaded', version: '0.15.51' })).toEqual({
      state: 'loaded',
      version: '0.15.51',
    })
    expect(seen({ state: 'missing', reason: 'plugin not installed' })).toEqual({
      state: 'missing',
      reason: 'plugin not installed',
    })
    expect(seen({ state: 'unsupported', reason: 'engine codex' })).toEqual({
      state: 'unsupported',
      reason: 'engine codex',
    })
    expect(seen({ state: 'disabled', reason: 'withoutPstack' })).toEqual({
      state: 'disabled',
      reason: 'withoutPstack',
    })
    expect(toWorkerView(base, new Map()).pstack).toBeUndefined()
    expect(seen({ state: 'paused' })).toBeUndefined()
    expect(seen('loaded')).toBeUndefined()
    expect(seen({ state: 'active', version: 7, entry: 'other', reason: '' })).toEqual({
      state: 'active',
    })
  })

  it('offers pstack metadata only when the server advertises the feature and metadata', async () => {
    const both = await setup([...METHOD_NAMES, WORKER_PSTACK_FEATURE], PSTACK_METADATA)
    expect((await both.api.startOptions?.())?.pstack).toEqual(PSTACK_METADATA)

    const featureOnly = await setup([...METHOD_NAMES, WORKER_PSTACK_FEATURE], null)
    expect((await featureOnly.api.startOptions?.())?.pstack).toBeUndefined()

    const metadataOnly = await setup(METHOD_NAMES, PSTACK_METADATA)
    expect((await metadataOnly.api.startOptions?.())?.pstack).toBeUndefined()

    expect(
      parseWorkerPstackMetadata({ engines: 'claude', primaryOnly: true, version: '0.15.51' }),
    ).toBeNull()

    const old = await setup()
    expect((await old.api.startOptions?.())?.pstack).toBeUndefined()
  })

  it('sends withoutPstack only when asked on a server with pstack capability', async () => {
    const start = async (h: Awaited<ReturnType<typeof setup>>, withoutPstack?: boolean) => {
      await h.api.start?.({
        agentId: 'chief',
        prompt: 'Run checks',
        engine: 'claude',
        ...(withoutPstack === undefined ? {} : { withoutPstack }),
      })
      return h.server.requests.findLast((request) => request.method === 'worker.start')?.params
    }
    const enabled = await setup([...METHOD_NAMES, WORKER_PSTACK_FEATURE], PSTACK_METADATA)
    await enabled.api.startOptions?.()
    expect(await start(enabled, true)).toMatchObject({ withoutPstack: true })
    expect(await start(enabled)).not.toHaveProperty('withoutPstack')
    expect(await start(enabled, false)).not.toHaveProperty('withoutPstack')

    const featureOnly = await setup([...METHOD_NAMES, WORKER_PSTACK_FEATURE], null)
    expect(await start(featureOnly, true)).not.toHaveProperty('withoutPstack')

    const old = await setup()
    expect(await start(old, true)).not.toHaveProperty('withoutPstack')
  })

  it('updates the mapped pstack state when a rerun event replaces the Worker', async () => {
    const h = await setup()
    h.server.setWorker(
      workerWithPstack(testWorker('pstacked', 'chief'), {
        state: 'loaded',
        version: '0.15.51',
      }),
    )
    const chief = h.watch('chief')
    await vi.waitFor(() =>
      expect(chief.last().find((row) => row.id === 'pstacked')?.pstack).toEqual({
        state: 'loaded',
        version: '0.15.51',
      }),
    )
    h.server.updateWorker('pstacked', {
      pstack: { state: 'active', version: '0.15.51', entry: 'explicit' },
    } as unknown as Partial<Worker>)
    await vi.waitFor(() =>
      expect(chief.last().find((row) => row.id === 'pstacked')?.pstack).toEqual({
        state: 'active',
        version: '0.15.51',
        entry: 'explicit',
      }),
    )
  })

  it("lists the bot's Workers from worker.list when watched", async () => {
    const h = await setup()
    const chief = h.watch('chief')
    await vi.waitFor(() => expect(chief.last().map((row) => row.id)).toEqual(['fix']))
    expect(chief.last()[0]).toMatchObject({
      title: 'Fix login test',
      status: 'running',
      agentId: 'chief',
      engine: 'claude',
      instruction: 'Work on fix',
      capabilities: ['steer', 'stop', 'rerun'],
      seen: true,
      stopRequested: false,
    })
    expect(h.lists().map((request) => request.params)).toEqual([{ bot: 'chief' }])
  })

  it('lists a bot once for watches that start together', async () => {
    const h = await setup()
    const first = h.watch('chief')
    const second = h.watch('chief')
    const third = h.watch('chief')
    for (const watch of [first, second, third]) {
      await vi.waitFor(() => expect(watch.last().map((row) => row.id)).toEqual(['fix']))
    }
    expect(h.lists()).toHaveLength(1)
  })

  it('shows a Worker only under its owner bot', async () => {
    const h = await setup()
    const chief = h.watch('chief')
    const writer = h.watch('writer')
    await vi.waitFor(() => expect(writer.last().map((row) => row.id)).toEqual(['outline']))
    await vi.waitFor(() => expect(chief.last().map((row) => row.id)).toEqual(['fix']))
    h.server.setWorker(testWorker('review', 'writer', { title: 'Review draft' }))
    await vi.waitFor(() =>
      expect(writer.last().map((row) => row.id)).toEqual(['outline', 'review']),
    )
    expect(chief.last().map((row) => row.id)).toEqual(['fix'])
  })

  it('adds, updates and finishes a Worker from worker events, with no polling', async () => {
    const h = await setup()
    const chief = h.watch('chief')
    await vi.waitFor(() => expect(chief.last()).toHaveLength(1))
    h.server.setWorker(testWorker('docs', 'chief', { title: 'Write docs' }))
    await vi.waitFor(() => expect(chief.last().map((row) => row.id)).toEqual(['fix', 'docs']))
    h.server.updateWorker('docs', { activity: 'Editing README.md' })
    await vi.waitFor(() =>
      expect(chief.last().find((row) => row.id === 'docs')?.progress).toBe('Editing README.md'),
    )
    h.server.updateWorker('docs', { status: 'done', progress: 'Docs written' })
    await vi.waitFor(() =>
      expect(chief.last().find((row) => row.id === 'docs')).toMatchObject({
        status: 'done',
        progress: 'Docs written',
        seen: false,
      }),
    )
    h.server.updateWorker('fix', { status: 'needs-input' })
    await vi.waitFor(() =>
      expect(chief.last().find((row) => row.id === 'fix')?.status).toBe('waiting'),
    )
    await new Promise((resolve) => setTimeout(resolve, 3500))
    expect(h.lists()).toHaveLength(1)
  })

  it('counts finished Workers from the seen flag and dismisses them on the server', async () => {
    const h = await setup()
    const writer = h.watch('writer')
    await vi.waitFor(() => expect(writer.last()[0]?.seen).toBe(false))
    await expect(h.api.dismiss({ agentId: 'writer', workerId: 'outline' })).resolves.toEqual({
      ok: true,
    })
    await vi.waitFor(() => expect(writer.last()[0]?.seen).toBe(true))
    expect(
      h.server.requests.find((request) => request.method === 'worker.dismiss')?.params,
    ).toEqual({ id: 'outline', key: 'key-1' })
  })

  it('skips a command that waits in a terminal through the server', async () => {
    const h = await setup()
    await expect(h.api.skipExec?.('exec-9')).resolves.toEqual({ ok: true })
    expect(
      h.server.requests.find((request) => request.method === 'device.exec.skip')?.params,
    ).toEqual({ exec: 'exec-9', key: 'key-1' })
  })

  it('steers, stops and re-runs a Worker through the server', async () => {
    const h = await setup()
    const chief = h.watch('chief')
    await vi.waitFor(() => expect(chief.last()).toHaveLength(1))
    await expect(
      h.api.steer({ agentId: 'chief', workerId: 'fix', text: 'Also run lint' }),
    ).resolves.toEqual({ ok: true })
    expect(h.server.steers).toEqual([{ id: 'fix', text: 'Also run lint' }])

    await expect(h.api.stop({ agentId: 'chief', workerId: 'fix' })).resolves.toEqual({ ok: true })
    await vi.waitFor(() => expect(chief.last()[0]?.stopRequested).toBe(true))
    h.server.updateWorker('fix', { status: 'cancelled' })
    await vi.waitFor(() => expect(chief.last()[0]?.status).toBe('cancelled'))

    await expect(h.api.rerun({ agentId: 'chief', workerId: 'fix' })).resolves.toEqual({ ok: true })
    await vi.waitFor(() =>
      expect(chief.last()[0]).toMatchObject({ status: 'running', stopRequested: false }),
    )
    expect(
      h.server.requests
        .filter(
          (request) => request.method.startsWith('worker.') && request.method !== 'worker.list',
        )
        .map((request) => request.method),
    ).toEqual(['worker.steer', 'worker.stop', 'worker.rerun'])
  })

  it('moves a Claude Worker to another account and lists the Claude accounts to pick from', async () => {
    const h = await setup()
    h.server.setAccount({
      kind: 'subscription',
      id: 'claude-a',
      label: 'Claude',
      engine: 'claude',
      status: 'signed-in',
      skipUntil: null,
      error: null,
    })
    h.server.setAccount({
      kind: 'subscription',
      id: 'claude-b',
      label: 'Claude 2',
      engine: 'claude',
      status: 'signed-out',
      skipUntil: null,
      error: null,
    })
    h.server.setWorker(testWorker('claude-run', 'chief', { engine: 'claude', account: 'claude-a' }))
    const chief = h.watch('chief')
    await vi.waitFor(() =>
      expect(chief.last().find((w) => w.id === 'claude-run')?.account).toBe('claude-a'),
    )
    const options = await h.api.startOptions?.()
    expect(options?.accounts).toEqual([
      { id: 'claude-a', label: 'Claude', signedIn: true },
      { id: 'claude-b', label: 'Claude 2', signedIn: false },
    ])
    await expect(
      h.api.switchAccount?.({ agentId: 'chief', workerId: 'claude-run', account: 'claude-b' }),
    ).resolves.toEqual({ ok: true })
    await vi.waitFor(() =>
      expect(chief.last().find((w) => w.id === 'claude-run')?.account).toBe('claude-b'),
    )
    expect(
      h.server.requests
        .filter((request) => request.method === 'worker.switch')
        .map((request) => request.params),
    ).toEqual([{ id: 'claude-run', key: expect.any(String), account: 'claude-b' }])
  })

  it('tells the person to update a server that cannot switch accounts, without calling it', async () => {
    const h = await setup(METHOD_NAMES.filter((method) => method !== 'worker.switch'))
    h.server.setWorker(testWorker('claude-run', 'chief', { engine: 'claude', account: 'claude-a' }))
    const chief = h.watch('chief')
    await vi.waitFor(() => expect(chief.last()).toHaveLength(2))
    await expect(
      h.api.switchAccount?.({ agentId: 'chief', workerId: 'claude-run', account: 'claude-b' }),
    ).resolves.toEqual({
      ok: false,
      error: 'This needs a newer Classify Server. Update Classify Server.',
    })
    expect(h.server.requests.some((request) => request.method === 'worker.switch')).toBe(false)
  })

  it("returns the server error and refuses another bot's Worker", async () => {
    const h = await setup()
    h.server.setWorker(testWorker('note', 'chief', { kind: 'other', capabilities: ['stop'] }))
    const chief = h.watch('chief')
    await vi.waitFor(() => expect(chief.last()).toHaveLength(2))
    await expect(h.api.rerun({ agentId: 'chief', workerId: 'note' })).resolves.toEqual({
      ok: false,
      error: 'this worker cannot rerun',
    })
    await expect(h.api.stop({ agentId: 'writer', workerId: 'fix' })).resolves.toEqual({
      ok: false,
      error: 'This Worker is not listed for this bot.',
    })
    expect(h.server.requests.some((request) => request.method === 'worker.stop')).toBe(false)
  })

  it('lists the watched bots again after a reconnect', async () => {
    const h = await setup()
    const chief = h.watch('chief')
    await vi.waitFor(() => expect(chief.last()).toHaveLength(1))
    h.server.cut()
    h.server.trim()
    await vi.waitFor(() => expect(h.lists().length).toBeGreaterThanOrEqual(2))
    expect(h.lists().every((request) => JSON.stringify(request.params) === '{"bot":"chief"}')).toBe(
      true,
    )
  })

  it('starts a Worker naming the bot, device and engine, and surfaces placement on the owner bot only', async () => {
    const h = await setup()
    h.server.setDevice({
      id: 'dev-primary',
      kind: 'primary',
      name: 'Home server',
      pairedAt: null,
      lastSeenAt: null,
      revoked: false,
    })
    h.server.setDevice({
      id: 'dev-gpu',
      kind: 'ssh',
      name: 'GPU box',
      sshAlias: 'gpu-box',
      pairedAt: null,
      lastSeenAt: null,
      revoked: false,
    })
    const chief = h.watch('chief')
    const writer = h.watch('writer')
    await vi.waitFor(() => expect(chief.last()).toHaveLength(1))
    await vi.waitFor(() => expect(writer.last()).toHaveLength(1))

    const started = await h.api.start?.({
      agentId: 'chief',
      title: 'Run test suite',
      prompt: 'Run npm run check on the GPU box',
      engine: 'codex',
      device: 'dev-gpu',
      folder: '/srv/work',
    })
    expect(started?.ok).toBe(true)
    if (!started?.ok) throw new Error('expected start to succeed')
    expect(started.worker).toMatchObject({
      title: 'Run test suite',
      agentId: 'chief',
      engine: 'codex',
      status: 'running',
      deviceId: 'dev-gpu',
      deviceName: 'GPU box',
      placement: 'pinned for this job',
      serverTerminal: true,
      capabilities: ['steer', 'stop', 'rerun', 'takeControl', 'release'],
    })
    expect(
      h.server.requests.find((request) => request.method === 'worker.start')?.params,
    ).toMatchObject({
      bot: 'chief',
      title: 'Run test suite',
      kind: 'local-agent',
      prompt: 'Run npm run check on the GPU box',
      engine: 'codex',
      device: 'dev-gpu',
      folder: '/srv/work',
    })
    await vi.waitFor(() =>
      expect(chief.last().find((row) => row.id === started.worker.id)?.deviceName).toBe('GPU box'),
    )
    expect(writer.last().some((row) => row.id === started.worker.id)).toBe(false)
  })

  it('places automatic starts on the main device and marks blocked pins as waiting with reason', async () => {
    const h = await setup()
    h.server.setDevice({
      id: 'dev-primary',
      kind: 'primary',
      name: 'Home server',
      pairedAt: null,
      lastSeenAt: null,
      revoked: false,
    })
    h.server.setDevice({
      id: 'dev-revoked',
      kind: 'ssh',
      name: 'Old box',
      sshAlias: 'old-box',
      pairedAt: null,
      lastSeenAt: null,
      revoked: true,
    })
    await h.api.startOptions?.()

    const auto = await h.api.start?.({
      agentId: 'chief',
      prompt: 'Check build logs',
      engine: 'claude',
    })
    expect(auto?.ok).toBe(true)
    if (!auto?.ok) throw new Error('expected auto start')
    expect(auto.worker).toMatchObject({
      deviceId: 'dev-primary',
      deviceName: 'Home server',
      placement: 'the main device',
      status: 'running',
    })

    const blocked = await h.api.start?.({
      agentId: 'chief',
      prompt: 'Run on revoked box',
      engine: 'claude',
      device: 'dev-revoked',
    })
    expect(blocked?.ok).toBe(true)
    if (!blocked?.ok) throw new Error('expected blocked start')
    expect(blocked.worker).toMatchObject({
      status: 'waiting',
      deviceId: 'dev-revoked',
      deviceName: 'Old box',
      placement: 'pinned for this job, but the device Old box is revoked',
      capabilities: [],
    })
    expect(blocked.worker.serverTerminal).toBeUndefined()
  })

  it('loads runnable devices and engine availability from the server and updates device names from events', async () => {
    const h = await setup()
    h.server.setDevice({
      id: 'dev-primary',
      kind: 'primary',
      name: 'Home server',
      pairedAt: null,
      lastSeenAt: null,
      revoked: false,
    })
    h.server.setDevice({
      id: 'dev-gpu',
      kind: 'ssh',
      name: 'GPU box',
      sshAlias: 'gpu-box',
      pairedAt: null,
      lastSeenAt: null,
      revoked: false,
    })
    h.server.setDevice({
      id: 'dev-client',
      kind: 'client',
      name: 'Laptop app',
      pairedAt: null,
      lastSeenAt: null,
      revoked: false,
    })
    h.server.setDevice({
      id: 'dev-gone',
      kind: 'ssh',
      name: 'Retired box',
      sshAlias: 'retired',
      pairedAt: null,
      lastSeenAt: null,
      revoked: true,
    })
    h.server.setAccount({
      kind: 'subscription',
      id: 'sub-claude',
      label: 'Claude',
      engine: 'claude',
      status: 'signed-in',
      skipUntil: null,
      error: null,
    })
    h.server.setAccount({
      kind: 'subscription',
      id: 'sub-codex',
      label: 'Codex',
      engine: 'codex',
      status: 'signed-out',
      skipUntil: null,
      error: 'Signed out on Home server',
    })

    const options = await h.api.startOptions?.()
    expect(options?.devices).toEqual([
      { id: 'dev-primary', name: 'Home server', kind: 'primary', self: false },
      { id: 'dev-gpu', name: 'GPU box', kind: 'ssh', self: false },
    ])
    expect(options?.engines).toEqual([
      { id: 'claude', label: 'Claude Code', status: 'ready' },
      {
        id: 'codex',
        label: 'Codex',
        status: 'signed-out',
        reason: 'Signed out on Home server',
      },
      { id: 'grok', label: 'Grok Build', status: 'ready' },
    ])

    h.server.setWorker(
      testWorker('placed', 'chief', {
        title: 'Placed job',
        device: 'dev-gpu',
        placement: 'most free memory',
      }),
    )
    const chief = h.watch('chief')
    await vi.waitFor(() =>
      expect(chief.last().find((row) => row.id === 'placed')?.deviceName).toBe('GPU box'),
    )
    h.server.setDevice({
      id: 'dev-gpu',
      kind: 'ssh',
      name: 'Build server',
      sshAlias: 'gpu-box',
      pairedAt: null,
      lastSeenAt: null,
      revoked: false,
    })
    await vi.waitFor(() =>
      expect(chief.last().find((row) => row.id === 'placed')?.deviceName).toBe('Build server'),
    )
  })

  it("offers one device per machine with a daemon, by its daemon id, and marks this app's machine", async () => {
    const h = await setup()
    placeMachines(h.server, h.device)

    const options = await h.api.startOptions?.()

    expect(options?.devices).toEqual([
      { id: 'dev-primary', name: 'Home server', kind: 'primary', self: false },
      { id: 'dev-studio', name: 'Studio', kind: 'joined', self: true },
    ])
  })

  it('offers device.list rows without app rows on a server without machine.list', async () => {
    const h = await setup(METHOD_NAMES.filter((method) => method !== 'machine.list'))
    placeMachines(h.server, h.device)

    const options = await h.api.startOptions?.()

    expect(options?.devices).toEqual([
      { id: 'dev-primary', name: 'Home server', kind: 'primary', self: false },
      { id: 'dev-studio', name: 'Studio', kind: 'joined', self: false },
    ])
    expect(h.server.requests.some((request) => request.method === 'machine.list')).toBe(false)
  })

  it('opens a server Worker terminal in watch and control modes through terminal.open', async () => {
    const h = await setup()
    h.server.setWorker(
      testWorker('term', 'chief', {
        title: 'Live terminal job',
        tmux: 'maru-runs:term',
        capabilities: ['steer', 'stop', 'rerun', 'terminal'],
      }),
    )
    const chief = h.watch('chief')
    await vi.waitFor(() =>
      expect(chief.last().find((row) => row.id === 'term')?.serverTerminal).toBe(true),
    )

    const watched = await h.api.terminalAttach?.({
      agentId: 'chief',
      workerId: 'term',
      mode: 'watch',
      cols: 100,
      rows: 30,
    })
    expect(watched?.ok).toBe(true)
    if (!watched?.ok) throw new Error('expected watch attach')
    const watchChunks: string[] = []
    const offWatch = h.api.onTerminalData?.(watched.sessionId, (chunk) => watchChunks.push(chunk))
    cleanups.push(() => offWatch?.())
    await vi.waitFor(() => expect(watchChunks.join('')).toContain('worker terminal ready'))
    await vi.waitFor(() =>
      expect(h.server.terminalResizes).toContainEqual({ workerId: 'term', cols: 100, rows: 30 }),
    )
    h.api.terminalScroll?.(watched.sessionId, -3)
    h.api.terminalScroll?.(watched.sessionId, 0)
    h.api.terminalScroll?.(watched.sessionId, 5000)
    await vi.waitFor(() =>
      expect(h.server.terminalScrolls).toEqual([
        { workerId: 'term', lines: -3 },
        { workerId: 'term', lines: 500 },
      ]),
    )
    h.api.terminalInput?.(watched.sessionId, 'ignored\n')
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(h.server.terminalInputs).toEqual([])
    h.api.terminalDetach?.(watched.sessionId)

    const controlled = await h.api.terminalAttach?.({
      agentId: 'chief',
      workerId: 'term',
      mode: 'control',
      cols: 120,
      rows: 40,
    })
    expect(controlled?.ok).toBe(true)
    if (!controlled?.ok) throw new Error('expected control attach')
    const controlChunks: string[] = []
    const offControl = h.api.onTerminalData?.(controlled.sessionId, (chunk) =>
      controlChunks.push(chunk),
    )
    cleanups.push(() => offControl?.())
    h.api.terminalInput?.(controlled.sessionId, 'pwd\n')
    await vi.waitFor(() =>
      expect(h.server.terminalInputs).toContainEqual({
        workerId: 'term',
        mode: 'control',
        data: 'pwd\n',
      }),
    )
    await vi.waitFor(() => expect(controlChunks.join('')).toContain('echo:pwd\n'))
    h.api.terminalDetach?.(controlled.sessionId)

    expect(h.server.terminalOpens).toEqual([
      { workerId: 'term', mode: 'watch' },
      { workerId: 'term', mode: 'control' },
    ])
    await expect(
      h.api.terminalAttach?.({
        agentId: 'writer',
        workerId: 'term',
        mode: 'control',
        cols: 80,
        rows: 24,
      }),
    ).resolves.toEqual({ ok: false, error: 'This Worker is not listed for this bot.' })
    await expect(
      h.api.terminalAttach?.({
        agentId: 'chief',
        workerId: 'fix',
        mode: 'watch',
        cols: 80,
        rows: 24,
      }),
    ).resolves.toEqual({ ok: false, error: 'This Worker has no live terminal.' })
  })

  it('syncs a Worker terminal through terminal.openState when the server lists it', async () => {
    const h = await setup(METHOD_NAMES)
    h.server.setWorker(
      testWorker('term', 'chief', {
        title: 'Live terminal job',
        tmux: 'maru-runs:term',
        capabilities: ['steer', 'stop', 'rerun', 'terminal'],
      }),
    )
    const chief = h.watch('chief')
    await vi.waitFor(() =>
      expect(chief.last().find((row) => row.id === 'term')?.serverTerminal).toBe(true),
    )

    const attached = await h.api.terminalAttach?.({
      agentId: 'chief',
      workerId: 'term',
      mode: 'control',
      cols: 100,
      rows: 30,
    })
    expect(attached?.ok).toBe(true)
    if (!attached?.ok) throw new Error('expected state attach')
    const chunks: string[] = []
    const off = h.api.onTerminalData?.(attached.sessionId, (chunk) => chunks.push(chunk))
    cleanups.push(() => off?.())
    await vi.waitFor(() => expect(chunks.join('')).toContain('worker terminal ready'))
    await vi.waitFor(() =>
      expect(h.server.terminalResizes).toContainEqual({ workerId: 'term', cols: 100, rows: 30 }),
    )
    expect(h.server.terminalStateOpens).toEqual([{ workerId: 'term', mode: 'control' }])
    expect(h.server.terminalOpens).toEqual([])

    h.api.terminalInput?.(attached.sessionId, 'pwd\n')
    await vi.waitFor(() =>
      expect(h.server.terminalInputs).toContainEqual({
        workerId: 'term',
        mode: 'control',
        data: 'pwd\n',
      }),
    )
    await vi.waitFor(() => expect(chunks.join('')).toContain('echo:pwd'))
    h.api.terminalDetach?.(attached.sessionId)
  })

  it('keeps the raw terminal on a server without terminal.openState', async () => {
    const features = METHOD_NAMES.filter((method) => method !== 'terminal.openState')
    const h = await setup(features)
    h.server.setWorker(
      testWorker('term', 'chief', {
        title: 'Live terminal job',
        tmux: 'maru-runs:term',
        capabilities: ['steer', 'stop', 'rerun', 'terminal'],
      }),
    )
    const chief = h.watch('chief')
    await vi.waitFor(() =>
      expect(chief.last().find((row) => row.id === 'term')?.serverTerminal).toBe(true),
    )
    expect(featureMissingText({ side: 'server', feature: 'terminal.openState' })).toBe(
      'This needs a newer Classify Server. Update Classify Server.',
    )

    const attached = await h.api.terminalAttach?.({
      agentId: 'chief',
      workerId: 'term',
      mode: 'control',
      cols: 80,
      rows: 24,
    })
    expect(attached?.ok).toBe(true)
    if (!attached?.ok) throw new Error('expected raw attach')
    const chunks: string[] = []
    const off = h.api.onTerminalData?.(attached.sessionId, (chunk) => chunks.push(chunk))
    cleanups.push(() => off?.())
    await vi.waitFor(() => expect(chunks.join('')).toContain('worker terminal ready'))
    expect(h.server.terminalOpens).toEqual([{ workerId: 'term', mode: 'control' }])
    expect(h.server.terminalStateOpens).toEqual([])
    h.api.terminalDetach?.(attached.sessionId)
  })

  it('opens the terminal of a device run card through terminal.open with an exec target', async () => {
    const h = await setup()
    const opened = await h.api.terminalAttach?.({
      agentId: 'chief',
      workerId: 'exec-1',
      execId: 'exec-1',
      mode: 'control',
      cols: 80,
      rows: 24,
    })
    expect(opened?.ok).toBe(true)
    if (!opened?.ok) throw new Error('expected exec attach')
    h.api.terminalInput?.(opened.sessionId, 'answer\r')
    await vi.waitFor(() =>
      expect(h.server.terminalInputs).toContainEqual({
        workerId: 'exec:exec-1',
        mode: 'control',
        data: 'answer\r',
      }),
    )
    h.api.terminalDetach?.(opened.sessionId)
    expect(h.server.terminalOpens).toEqual([{ workerId: 'exec:exec-1', mode: 'control' }])
  })

  it("watches every member's Workers in a team via worker.list { team } and tags team-started ones", async () => {
    const h = await setup()
    h.server.createBot('scout', 'Scout')
    h.server.createTeam('team-launch', 'Launch', 'chief', ['chief', 'writer', 'scout'])
    h.server.setWorker(
      testWorker('team-lead', 'chief', { title: 'Team lead job', conversation: 'team-launch' }),
    )
    h.server.setWorker(testWorker('scout-job', 'scout', { title: 'Scout job' }))
    await vi.waitFor(() =>
      expect(h.client.roster().conversations.some((c) => c.id === 'team-launch')).toBe(true),
    )

    const snapshots: WorkersSnapshot[] = []
    const stop = h.api.watch(
      {
        agentId: 'chief',
        sessionKey: 'agent:chief:group-team-launch',
        teamId: 'team-launch',
        memberIds: ['chief', 'writer', 'scout'],
      },
      (snapshot) => snapshots.push(snapshot),
    )
    cleanups.push(stop)

    await vi.waitFor(() =>
      expect(
        snapshots
          .at(-1)
          ?.workers.map((row) => row.id)
          .sort(),
      ).toEqual(['fix', 'outline', 'scout-job', 'team-lead']),
    )
    expect(h.lists().map((request) => request.params)).toEqual([{ team: 'team-launch' }])
    expect(snapshots.at(-1)?.teamId).toBe('team-launch')
    expect(snapshots.at(-1)?.workers.find((row) => row.id === 'team-lead')?.teamId).toBe(
      'team-launch',
    )
    expect(snapshots.at(-1)?.workers.find((row) => row.id === 'scout-job')?.teamId).toBeUndefined()

    h.server.setWorker(testWorker('writer-new', 'writer', { title: 'New writer job' }))
    await vi.waitFor(() =>
      expect(snapshots.at(-1)?.workers.some((row) => row.id === 'writer-new')).toBe(true),
    )

    await expect(h.api.dismiss({ agentId: 'chief', workerId: 'outline' })).resolves.toEqual({
      ok: false,
      error: 'This Worker is not listed for this bot.',
    })
    await expect(h.api.dismiss({ agentId: 'writer', workerId: 'outline' })).resolves.toEqual({
      ok: true,
    })
  })

  it('falls back to per-member worker.list when the team is not on the server', async () => {
    const h = await setup()
    const snapshots: WorkersSnapshot[] = []
    const stop = h.api.watch(
      {
        agentId: 'chief',
        sessionKey: 'agent:chief:group-local',
        teamId: 'local-only',
        memberIds: ['chief', 'writer'],
      },
      (snapshot) => snapshots.push(snapshot),
    )
    cleanups.push(stop)

    await vi.waitFor(() =>
      expect(
        snapshots
          .at(-1)
          ?.workers.map((row) => row.id)
          .sort(),
      ).toEqual(['fix', 'outline']),
    )
    expect(h.lists().map((request) => request.params)).toEqual([
      { team: 'local-only' },
      { bot: 'chief' },
      { bot: 'writer' },
    ])
  })
})

describe('DeepSeek Harness Workers', () => {
  const primary: Device = {
    id: 'dev-primary',
    kind: 'primary',
    name: 'Home server',
    pairedAt: null,
    lastSeenAt: null,
    revoked: false,
  }
  const ssh: Device = {
    id: 'dev-ssh',
    kind: 'ssh',
    name: 'GPU box',
    sshAlias: 'gpu-box',
    pairedAt: null,
    lastSeenAt: null,
    revoked: false,
  }

  it('offers the DeepSeek Harness engine only when the server advertises dsh-worker', async () => {
    const old = await setup()
    const oldOptions = await old.api.startOptions?.()
    expect(oldOptions?.engines.map((engine) => engine.id)).toEqual(['claude', 'codex', 'grok'])
    expect(oldOptions).not.toHaveProperty('dshAccounts')
    await expect(old.api.dshInstall?.()).resolves.toEqual({ state: 'unknown' })
    expect(old.server.requests.some((request) => request.method === 'agent.list')).toBe(false)

    const enabled = await setup([...METHOD_NAMES, DSH_WORKER_FEATURE])
    const options = await enabled.api.startOptions?.()
    expect(options?.engines).toContainEqual({
      id: DSH_WORKER.id,
      label: DSH_WORKER.label,
      status: 'ready',
    })
    expect(options?.dshAccounts).toEqual([])
    expect(enabled.server.requests.some((request) => request.method === 'agent.list')).toBe(false)
  })

  it('keeps the offline engine list unchanged without dsh-worker', async () => {
    const call = vi.fn(async () => {
      throw new Error('offline')
    })
    const offline = (features: readonly string[]) =>
      createServerWorkers({
        call: call as never,
        connected: () => false,
        hasFeature: (feature) => features.includes(feature),
      })
    const oldOptions = await offline([]).startOptions()
    expect(oldOptions.engines).toEqual([
      {
        id: 'claude',
        label: 'Claude Code',
        status: 'unavailable',
        reason: 'Classify Server is offline',
      },
      { id: 'codex', label: 'Codex', status: 'unavailable', reason: 'Classify Server is offline' },
      {
        id: 'grok',
        label: 'Grok Build',
        status: 'unavailable',
        reason: 'Classify Server is offline',
      },
    ])
    expect(oldOptions).not.toHaveProperty('dshAccounts')

    const dshOptions = await offline([DSH_WORKER_FEATURE]).startOptions()
    expect(dshOptions.engines).toContainEqual({
      id: DSH_WORKER.id,
      label: DSH_WORKER.label,
      status: 'unavailable',
      reason: 'Classify Server is offline',
    })
    expect(dshOptions.dshAccounts).toEqual([])
    expect(call).not.toHaveBeenCalled()
  })

  it('offers only API-key accounts that DeepSeek Harness can use', async () => {
    const h = await setup([...METHOD_NAMES, DSH_WORKER_FEATURE])
    h.server.setAccount({
      kind: 'subscription',
      id: 'claude-sub',
      label: 'Claude',
      engine: 'claude',
      status: 'signed-in',
      skipUntil: null,
      error: null,
    })
    h.server.setAccount({
      kind: 'api-key',
      id: 'key-openai',
      label: 'OpenAI key',
      status: 'ok',
      provider: 'openai',
      baseUrl: null,
      skipUntil: null,
      error: null,
    })
    h.server.setAccount({
      kind: 'api-key',
      id: 'key-gateway',
      label: 'Gateway',
      status: 'ok',
      provider: 'openai-compatible',
      baseUrl: 'https://gateway.example.com/v1',
      skipUntil: null,
      error: null,
    })
    h.server.setAccount({
      kind: 'api-key',
      id: 'key-no-url',
      label: 'No URL',
      status: 'ok',
      provider: 'openai-compatible',
      baseUrl: null,
      skipUntil: null,
      error: null,
    })
    h.server.setAccount({
      kind: 'chatgpt',
      id: 'chatgpt-1',
      label: 'ChatGPT',
      status: 'signed-in',
      clientId: 'client-1',
      skipUntil: null,
      error: null,
    })

    const options = await h.api.startOptions?.()
    expect(options?.dshAccounts).toEqual([
      { id: 'key-openai', label: 'OpenAI key' },
      { id: 'key-gateway', label: 'Gateway' },
    ])
    expect(options?.accounts).toEqual([{ id: 'claude-sub', label: 'Claude', signedIn: true }])
  })

  it('reads the dsh install version from the primary device with a refresh', async () => {
    const h = await setup([...METHOD_NAMES, DSH_WORKER_FEATURE])
    h.server.setDevice(primary)
    h.server.setDevice(ssh)
    h.server.setAgent(primary.id, DSH_WORKER.id, null, '0.4.0-rc.2')

    await expect(h.api.dshInstall?.()).resolves.toEqual({
      state: 'installed',
      version: '0.4.0-rc.2',
    })
    expect(
      h.server.requests.findLast((request) => request.method === 'agent.list')?.params,
    ).toEqual({ device: primary.id, refresh: true })

    h.server.setAgents([])
    await expect(h.api.dshInstall?.()).resolves.toEqual({ state: 'missing' })
    h.server.setAgent(ssh.id, DSH_WORKER.id, null, '0.4.0-rc.2')
    await expect(h.api.dshInstall?.()).resolves.toEqual({ state: 'missing' })
  })

  it('reports the dsh install state as unknown when the check fails or is unsupported', async () => {
    const unsupported = await setup([...METHOD_NAMES, DSH_WORKER_FEATURE])
    unsupported.server.setDevice(primary)
    unsupported.server.withoutMethods.add('agent.list')
    await expect(unsupported.api.dshInstall?.()).resolves.toEqual({ state: 'unknown' })

    const failed = await setup([...METHOD_NAMES, DSH_WORKER_FEATURE])
    failed.server.setDevice(primary)
    failed.server.beforeCall = (request) => {
      if (request.method === 'agent.list') failed.server.failNext = 'agent.list'
    }
    await expect(failed.api.dshInstall?.()).resolves.toEqual({ state: 'unknown' })

    const noMain = await setup([...METHOD_NAMES, DSH_WORKER_FEATURE])
    await expect(noMain.api.dshInstall?.()).resolves.toEqual({ state: 'unknown' })
  })

  it('reports the dsh install state as unknown when agent.list is slow', async () => {
    vi.useFakeTimers()
    try {
      const pending = new Promise<never>(() => undefined)
      const call = vi.fn((method: string) => {
        if (method === 'device.list') return Promise.resolve({ devices: [primary] })
        if (method === 'agent.list') return pending
        return Promise.reject(new Error(`unexpected ${method}`))
      })
      const service = createServerWorkers({
        call: call as never,
        connected: () => true,
        hasFeature: (feature) => feature === DSH_WORKER_FEATURE,
      })
      const result = service.dshInstall()
      await vi.advanceTimersByTimeAsync(10_000)
      await expect(result).resolves.toEqual({ state: 'unknown' })
      expect(call).toHaveBeenCalledWith('agent.list', { device: primary.id, refresh: true })
    } finally {
      vi.useRealTimers()
    }
  })

  it('starts a DeepSeek Harness Worker with its chosen account and keeps its server model string', async () => {
    const h = await setup([...METHOD_NAMES, DSH_WORKER_FEATURE])
    h.server.setDevice(primary)

    const started = await h.api.start?.({
      agentId: 'chief',
      prompt: 'Inspect the training logs',
      engine: DSH_WORKER.id,
      account: 'key-openai',
      model: 'deepseek-chat',
    })
    expect(started?.ok).toBe(true)
    if (!started?.ok) throw new Error('expected start to succeed')
    expect(started.worker).toMatchObject({ engine: DSH_WORKER.id, deviceId: primary.id })
    expect(
      h.server.requests.find((request) => request.method === 'worker.start')?.params,
    ).toMatchObject({ engine: DSH_WORKER.id, account: 'key-openai', model: 'deepseek-chat' })

    const view = toWorkerView(
      testWorker('dsh-model', 'chief', {
        engine: DSH_WORKER.id,
        model: 'deepseek-v4',
      }),
      new Map(),
    )
    expect(view).toMatchObject({ engine: DSH_WORKER.id, model: 'deepseek-v4' })
  })

  it('returns the server launch error unchanged for a DeepSeek Harness start', async () => {
    const h = await setup([...METHOD_NAMES, DSH_WORKER_FEATURE])
    h.server.failNext = 'worker.start'
    h.server.failNextCode = 'invalid_params'
    await expect(
      h.api.start?.({
        agentId: 'chief',
        prompt: 'Inspect the training logs',
        engine: DSH_WORKER.id,
        account: 'key-openai',
        model: 'deepseek-chat',
      }),
    ).resolves.toEqual({ ok: false, error: 'worker.start failed' })
  })

  it('loads model lists, Worker defaults, task tiers, and the settings folder together', async () => {
    const h = await setup([...METHOD_NAMES, DSH_WORKER_FEATURE])
    h.server.setModelList({
      state: 'fresh',
      account: 'key-openai',
      models: [
        {
          id: 'deepseek-chat',
          label: 'DeepSeek Chat',
          efforts: ['high'],
          contextWindow: null,
          images: false,
        },
      ],
      builtIn: false,
      fetchedAt: null,
    })
    h.server.setModelList({
      state: 'stale',
      account: 'key-other',
      models: [],
      builtIn: false,
      fetchedAt: null,
      reason: 'the list is 2 days old',
    })
    h.server.setModelList({
      state: 'failed',
      account: 'key-failed',
      models: [],
      builtIn: false,
      fetchedAt: null,
      error: 'the provider returned no models',
    })
    h.server.setWorkerDefault({ scope: 'workspace', target: '~/work', model: 'fast' })
    h.server.setWorkerDefault({ scope: 'bot', target: 'chief', model: 'deepseek-chat' })
    h.server.setSettings({
      folder: '~/work',
      tasks: taskModels({ fast: { model: 'fast-model', account: 'key-openai' } }),
    })

    const result = await startModelsOf(h)

    expect(result).toEqual({
      models: {
        ok: true,
        accounts: [
          {
            account: 'key-openai',
            state: 'fresh',
            models: [{ id: 'deepseek-chat', label: 'DeepSeek Chat' }],
          },
          {
            account: 'key-other',
            state: 'stale',
            models: [],
            reason: 'the list is 2 days old',
          },
          {
            account: 'key-failed',
            state: 'failed',
            models: [],
            error: 'the provider returned no models',
          },
        ],
      },
      defaults: {
        ok: true,
        defaults: [
          { scope: 'bot', target: 'chief', model: 'deepseek-chat' },
          { scope: 'workspace', target: '~/work', model: 'fast' },
        ],
      },
      settings: {
        ok: true,
        folder: '~/work',
        tasks: {
          default: { model: null },
          fast: { model: { model: 'fast-model', account: 'key-openai' } },
          standard: { model: null },
          deep: { model: null },
          visual: { model: null },
        },
      },
    })
    const methods = h.server.requests.map((request) => request.method)
    expect(methods).toContain('model.list')
    expect(methods).toContain('worker.default.list')
    expect(methods).toContain('settings.get')
  })

  it('keeps model lists, Worker defaults, and settings independent when one request fails', async () => {
    for (const [method, key] of [
      ['model.list', 'models'],
      ['worker.default.list', 'defaults'],
      ['settings.get', 'settings'],
    ] as const) {
      const h = await setup([...METHOD_NAMES, DSH_WORKER_FEATURE])
      h.server.withoutMethods.add(method)
      const result = await startModelsOf(h)
      expect(result[key]).toEqual({ ok: false, error: expect.any(String) })
      for (const other of ['models', 'defaults', 'settings'] as const) {
        if (other !== key) expect(result[other].ok).toBe(true)
      }
    }
  })

  it('refuses a DeepSeek Harness start without a model and sends the chosen model', async () => {
    const h = await setup([...METHOD_NAMES, DSH_WORKER_FEATURE])
    h.server.setDevice(primary)
    const base = {
      agentId: 'chief',
      prompt: 'Inspect the training logs',
      engine: DSH_WORKER.id,
      account: 'key-openai',
    }
    await expect(h.api.start?.(base)).resolves.toEqual({
      ok: false,
      error: 'Choose a model for the DeepSeek Harness Worker.',
    })
    const direct = createServerWorkers({
      call: vi.fn(async () => ({
        ok: false,
        error: { code: 'unavailable', message: 'offline' },
      })) as never,
      connected: () => true,
      hasFeature: (feature) => feature === DSH_WORKER_FEATURE,
    })
    await expect(direct.start({ ...base, model: '   ' })).resolves.toEqual({
      ok: false,
      error: 'Choose a model for the DeepSeek Harness Worker.',
    })
    await expect(direct.start(base)).resolves.toEqual({
      ok: false,
      error: 'Choose a model for the DeepSeek Harness Worker.',
    })
    expect(h.server.requests.some((request) => request.method === 'worker.start')).toBe(false)

    const started = await h.api.start?.({ ...base, model: 'deepseek-chat' })
    expect(started?.ok).toBe(true)
    expect(
      h.server.requests.find((request) => request.method === 'worker.start')?.params,
    ).toMatchObject({ engine: DSH_WORKER.id, account: 'key-openai', model: 'deepseek-chat' })
  })

  it('sends no model field for other engines', async () => {
    const h = await setup([...METHOD_NAMES, DSH_WORKER_FEATURE])
    const started = await h.api.start?.({
      agentId: 'chief',
      prompt: 'Run checks',
      engine: 'claude',
      model: 'deepseek-chat',
    })
    expect(started?.ok).toBe(true)
    expect(h.server.requests.find((request) => request.method === 'worker.start')?.params).toEqual({
      id: expect.any(String),
      bot: 'chief',
      title: 'Run checks',
      kind: 'local-agent',
      prompt: 'Run checks',
      engine: 'claude',
    })
  })

  it('makes no model calls on a server without dsh-worker', async () => {
    const h = await setup()
    await h.api.startOptions?.()
    expect(
      h.server.requests.some(
        (request) => request.method === 'model.list' || request.method === 'worker.default.list',
      ),
    ).toBe(false)
  })
})
