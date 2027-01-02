import { demoWorkers } from './fakeDemo'
import { DSH_WORKER } from '../../shared/dsh-worker'
import type {
  WorkerEngineInstallState,
  WorkerStartModels,
  WorkerStartOptions,
  WorkerTerminalStatus,
  WorkerView,
  WorkersApi,
  WorkersSnapshot,
} from '../../shared/jobs'

const FAKE_EXEC_OUTPUT =
  '! First copy your one-time code: 1A2B-3C4D\r\n' +
  'Open this page to sign in: https://github.example.com/login/device?client_id=fake-client-0123456789&scope=repo%20read%3Aorg&state=fake-state-abcdef\r\n'

const sampleWorker: WorkerView = {
  version: 1,
  id: '20261117-demo',
  title: 'Demo local agent',
  kind: 'local-agent',
  where: { kind: 'node', label: 'this computer' },
  status: 'running',
  startedAt: new Date(Date.now() - 120_000).toISOString(),
  updatedAt: new Date().toISOString(),
  progress: 'Installing deps',
  instruction: 'Install dependencies, then run the unit tests and report failures.',
  engine: 'claude',
  output: 'Installing deps…\nadded 412 packages in 9s',
  attach: { kind: 'tmux', target: 'jobs:20261117-demo' },
  parentSessionKey: 'agent:chief:main',
  agentId: 'chief',
  stoppable: true,
  source: 'record',
  stale: false,
  capabilities: ['steer', 'takeControl', 'release', 'stop'],
  control: { kind: 'file', path: 'work/jobs/20261117-demo.control.json' },
  links: { logPath: 'work/jobs/20261117-demo.log' },
}

const serverWorkers: readonly WorkerView[] = [
  {
    version: 1,
    id: 'srv-worker-command',
    title: 'Train baseline model',
    kind: 'command',
    where: { kind: 'node', label: 'GPU box' },
    status: 'running',
    startedAt: new Date(Date.now() - 10_000).toISOString(),
    updatedAt: new Date().toISOString(),
    progress: [
      '## Training report',
      '',
      '`[██████░░░░░░░░] 47%` step 470/1000',
      '',
      '| Metric | Value |',
      '| --- | --- |',
      '| loss | 0.41 |',
      '| lr | 3e-4 |',
      '',
      '- [x] Load data',
      '- [ ] Train',
    ].join('\n'),
    activity: 'Training epoch 3',
    instruction: 'Run command: python train.py --config configs/base.yaml',
    links: { logPath: 'work/jobs/srv-worker-command/output.log' },
    attach: { kind: 'tmux', target: 'maru-runs:srv-worker-command' },
    serverTerminal: true,
    deviceId: 'dev-gpu',
    deviceName: 'GPU box',
    placement: 'pinned for this job',
    agentId: 'ops',
    source: 'record',
    stale: false,
    capabilities: ['stop', 'rerun', 'takeControl', 'release'],
    seen: true,
    stopRequested: false,
  },
  {
    version: 1,
    id: 'srv-worker-1',
    title: 'Migrate deploy scripts',
    kind: 'local-agent',
    where: { kind: 'node', label: 'GPU box' },
    status: 'running',
    startedAt: new Date(Date.now() - 95_000).toISOString(),
    updatedAt: new Date().toISOString(),
    progress: 'Editing deploy/release.sh',
    instruction: 'Migrate the deploy scripts to use the new health check endpoint.',
    engine: 'claude',
    output: [
      '## Deploy check',
      '',
      '**4 scripts** migrated:',
      '',
      '- `deploy/release.sh`',
      '- `deploy/health.sh`',
      '',
      '| Check | Result |',
      '| --- | --- |',
      '| Lint | pass |',
      '| Tests | pass |',
      '',
      'See the [run log](https://example.com/run/1).',
    ].join('\n'),
    links: { url: 'https://example.com/run/1', prUrl: 'https://example.com/pull/2' },
    attach: { kind: 'tmux', target: 'maru-runs:srv-worker-1' },
    serverTerminal: true,
    deviceId: 'dev-gpu',
    deviceName: 'GPU box',
    placement: 'pinned for this job',
    agentId: 'ops',
    source: 'record',
    stale: false,
    capabilities: ['steer', 'stop', 'rerun', 'takeControl', 'release', 'open'],
    seen: true,
    stopRequested: false,
  },
  {
    version: 1,
    id: 'srv-worker-report',
    title: 'Evaluate classifier checkpoints',
    kind: 'local-agent',
    where: { kind: 'node', label: 'GPU box' },
    status: 'running',
    startedAt: new Date(Date.now() - 75_000).toISOString(),
    updatedAt: new Date().toISOString(),
    progress: [
      '## Evaluation report',
      '',
      'Compared **three** checkpoints on the validation split:',
      '',
      '모델 | F1 | Recall',
      'checkpoint-40 | 0.883 | 0.91',
      'checkpoint-32 | 0.871 | 0.90',
      'baseline | 0.812 | 0.84',
      '',
      'Full metrics: [results](https://example.com/eval/report) and https://example.com/eval/raw',
    ].join('\n'),
    activity: 'Writing eval/report.md',
    instruction: 'Evaluate the latest classifier checkpoints and summarize the metrics.',
    engine: 'claude',
    links: { url: 'https://example.com/eval/report' },
    attach: { kind: 'tmux', target: 'maru-runs:srv-worker-report' },
    serverTerminal: true,
    deviceId: 'dev-gpu',
    deviceName: 'GPU box',
    placement: 'pinned for this job',
    agentId: 'ops',
    source: 'record',
    stale: false,
    capabilities: ['steer', 'stop', 'rerun', 'takeControl', 'release'],
    seen: true,
    stopRequested: false,
  },
  {
    version: 1,
    id: 'srv-worker-2',
    title: 'Verify backup archive',
    kind: 'local-agent',
    where: { kind: 'unknown', label: 'Home server' },
    status: 'waiting',
    startedAt: new Date(Date.now() - 45_000).toISOString(),
    updatedAt: new Date().toISOString(),
    progress: 'pinned to the workspace, but the device Laptop is revoked',
    instruction: 'Verify the nightly backup checksum on the pinned device.',
    engine: 'codex',
    deviceId: 'dev-laptop',
    deviceName: 'Laptop',
    placement: 'pinned to the workspace, but the device Laptop is revoked',
    agentId: 'ops',
    source: 'record',
    stale: false,
    capabilities: [],
    seen: true,
    stopRequested: false,
  },
  {
    version: 1,
    id: 'srv-worker-codex',
    title: 'Fix the flaky login test',
    kind: 'local-agent',
    where: { kind: 'unknown', label: 'Home server' },
    status: 'waiting',
    startedAt: new Date(Date.now() - 30_000).toISOString(),
    updatedAt: new Date().toISOString(),
    progress:
      'Codex is not signed in on Home server. Sign in to Codex on Home server, and the Worker starts.',
    instruction: 'Find why the login test fails one run in ten and fix it.',
    engine: 'codex',
    deviceId: 'home-primary',
    deviceName: 'Home server',
    devicePrimary: true,
    placement: 'the main device',
    agentId: 'ops',
    source: 'record',
    stale: false,
    codexSignIn: true,
    capabilities: ['rerun'],
    seen: true,
    stopRequested: false,
  },
  {
    version: 1,
    id: 'srv-worker-3',
    title: 'Audit container logs',
    kind: 'local-agent',
    where: { kind: 'unknown', label: 'Home server' },
    status: 'done',
    startedAt: new Date(Date.now() - 600_000).toISOString(),
    updatedAt: new Date(Date.now() - 300_000).toISOString(),
    progress: 'No crash loops found in the last 24 hours.',
    instruction: 'Check container logs for crash loops.',
    engine: 'claude',
    account: 'claude',
    deviceId: 'dev-primary',
    deviceName: 'Home server',
    devicePrimary: true,
    placement: 'the main device',
    agentId: 'ops',
    source: 'record',
    stale: false,
    capabilities: ['rerun'],
    seen: false,
    stopRequested: false,
  },
  {
    version: 1,
    id: 'srv-worker-stream',
    title: 'Stream the release notes',
    kind: 'local-agent',
    where: { kind: 'unknown', label: 'Home server' },
    status: 'running',
    startedAt: new Date(Date.now() - 20_000).toISOString(),
    updatedAt: new Date().toISOString(),
    progress: 'Writing the notes',
    instruction: 'Draft the release notes for this version.',
    engine: 'grok',
    transcript: [{ kind: 'user', text: 'Draft the release notes for this version.' }],
    liveDraft: 'Drafting the notes',
    deviceId: 'dev-primary',
    deviceName: 'Home server',
    devicePrimary: true,
    placement: 'the main device',
    agentId: 'ops',
    source: 'record',
    stale: false,
    capabilities: ['steer', 'stop', 'rerun'],
    seen: true,
    stopRequested: false,
  },
  {
    version: 1,
    id: 'srv-worker-claude-stream',
    title: 'Summarize the training logs',
    kind: 'local-agent',
    where: { kind: 'unknown', label: 'GPU box' },
    status: 'running',
    startedAt: new Date(Date.now() - 90_000).toISOString(),
    updatedAt: new Date().toISOString(),
    progress: 'Reading the training logs',
    instruction: 'Summarize the last training run from its logs.',
    engine: 'claude',
    transcript: [
      { kind: 'user', text: 'Summarize the last training run from its logs.' },
      { kind: 'tool', tool: 'Bash', title: 'tail -n 200 logs/train.log', status: 'done' },
    ],
    liveDraft:
      'The loss falls steadily until step 1,200 and then flattens near 0.41. Validation accuracy peaks at step 1,150, so the',
    deviceId: 'dev-gpu',
    deviceName: 'GPU box',
    placement: 'pinned to the GPU box',
    agentId: 'ops',
    source: 'record',
    stale: false,
    serverTerminal: true,
    capabilities: ['steer', 'stop', 'rerun'],
    seen: true,
    stopRequested: false,
  },
]

const defaultStartOptions: WorkerStartOptions = {
  devices: [
    { id: 'dev-primary', name: 'Home server', kind: 'primary', self: false },
    { id: 'dev-gpu', name: 'GPU box', kind: 'ssh', self: false },
  ],
  engines: [
    { id: 'claude', label: 'Claude Code', status: 'ready' },
    { id: 'codex', label: 'Codex', status: 'signed-out', reason: 'Signed out on Classify Server' },
    { id: 'grok', label: 'Grok Build', status: 'unavailable', reason: 'Not installed' },
  ],
  accounts: [
    { id: 'claude', label: 'Claude', signedIn: true },
    { id: 'claude-claude-2', label: 'Claude 2', signedIn: true },
  ],
  defaultDevice: 'dev-primary',
  defaultFolder: '~/work',
}

type FakeDshState = 'ready' | 'missing' | 'no-account' | 'default' | 'no-models'

const FAKE_DSH_MODELS = [
  { id: 'deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash' },
  { id: 'deepseek-v4.1-pro', label: 'DeepSeek V4.1 Pro' },
  { id: 'deepseek-v4.1-reasoner', label: 'DeepSeek V4.1 Reasoner' },
]

const FAKE_DSH_MANY_MODELS = [
  ...FAKE_DSH_MODELS,
  ...Array.from({ length: 40 }, (_, index) => ({
    id: `gateway/sample-model-${String(index + 1)}`,
    label: `Sample Model ${String(index + 1)}`,
  })),
]

function fakeStartOptions(dsh: FakeDshState | undefined): WorkerStartOptions {
  if (dsh === undefined) return defaultStartOptions
  return {
    ...defaultStartOptions,
    engines: [
      ...defaultStartOptions.engines,
      { id: DSH_WORKER.id, label: DSH_WORKER.label, status: 'ready' },
    ],
    dshAccounts: dsh === 'no-account' ? [] : [{ id: 'dsh-key', label: 'OpenGateway' }],
    pstack: {
      engines: ['claude', 'claude-code', 'claude-sdk', DSH_WORKER.id],
      primaryOnly: true,
      version: '0.15.51',
    },
  }
}

function fakeStartModels(dsh: FakeDshState): WorkerStartModels {
  return {
    models: {
      ok: true,
      accounts: [
        dsh === 'no-models'
          ? {
              account: 'dsh-key',
              state: 'failed',
              models: [],
              error: 'the provider returned no models',
            }
          : {
              account: 'dsh-key',
              state: 'fresh',
              models: dsh === 'default' ? FAKE_DSH_MANY_MODELS : FAKE_DSH_MODELS,
            },
      ],
    },
    defaults: {
      ok: true,
      defaults:
        dsh === 'default'
          ? [{ scope: 'workspace', target: '~/work', model: 'deepseek-v4.1-pro' }]
          : [],
    },
    settings: {
      ok: true,
      folder: '~/work',
      tasks: {
        default: { model: null },
        fast: { model: null },
        standard: { model: null },
        deep: { model: null },
        visual: { model: null },
      },
    },
  }
}

const teamWorkersFixture: readonly WorkerView[] = [
  {
    version: 1,
    id: 'team-wrk-chief',
    title: 'Audit layout contrast across themes',
    kind: 'local-agent',
    where: { kind: 'node', label: 'Home server' },
    status: 'running',
    startedAt: new Date(Date.now() - 180_000).toISOString(),
    updatedAt: new Date().toISOString(),
    progress: 'Checking WCAG 4.5:1 tokens',
    instruction: 'Verify contrast for light and dark tokens in DESIGN.md.',
    engine: 'claude',
    model: 'Opus 5.5',
    teamId: 'design-review',
    agentId: 'chief',
    source: 'record',
    stale: false,
    capabilities: ['steer', 'stop', 'rerun'],
    seen: true,
    stopRequested: false,
  },
  {
    version: 1,
    id: 'team-wrk-research',
    title: 'Compare reference panel spacing',
    kind: 'local-agent',
    where: { kind: 'node', label: 'GPU box' },
    status: 'running',
    startedAt: new Date(Date.now() - 90_000).toISOString(),
    updatedAt: new Date().toISOString(),
    progress: 'Reading workers.css spacing rules',
    instruction: 'Compare worker dock and pane padding against DESIGN.md.',
    engine: 'codex',
    teamId: 'design-review',
    agentId: 'research',
    source: 'record',
    stale: false,
    capabilities: ['steer', 'stop', 'rerun'],
    seen: true,
    stopRequested: false,
  },
  {
    version: 1,
    id: 'team-wrk-writing',
    title: 'Draft Korean copy for filters',
    kind: 'local-agent',
    where: { kind: 'node', label: 'Home server' },
    status: 'running',
    startedAt: new Date(Date.now() - 40_000).toISOString(),
    updatedAt: new Date().toISOString(),
    progress: 'Editing work.ts glossary entries',
    instruction: 'Update Korean copy for team Workers filters.',
    engine: 'grok',
    agentId: 'writing',
    source: 'record',
    stale: false,
    capabilities: ['steer', 'stop'],
    seen: true,
    stopRequested: false,
  },
  {
    version: 1,
    id: 'team-wrk-research-done',
    title: 'Benchmark theme transition frames',
    kind: 'local-agent',
    where: { kind: 'node', label: 'Home server' },
    status: 'done',
    startedAt: new Date(Date.now() - 900_000).toISOString(),
    updatedAt: new Date(Date.now() - 240_000).toISOString(),
    progress: '60 fps steady in both themes',
    instruction: 'Measure light/dark switch frame times.',
    engine: 'claude',
    teamId: 'design-review',
    agentId: 'research',
    source: 'record',
    stale: false,
    capabilities: ['rerun'],
    seen: false,
    stopRequested: false,
  },
]

export function createFakeJobs(
  options: {
    serverBot?: boolean
    demo?: boolean
    empty?: boolean
    teamWorkers?: boolean
    dsh?: FakeDshState
  } = {},
): WorkersApi {
  const dshState = options.dsh
  const byAgent =
    options.serverBot === true || options.demo === true || options.teamWorkers === true
  let rows: WorkerView[] = options.empty
    ? []
    : options.teamWorkers
      ? [...teamWorkersFixture]
      : options.demo
        ? [...demoWorkers]
        : options.serverBot
          ? [...serverWorkers]
          : [sampleWorker]
  let seq = 0
  const listeners = new Map<
    (next: WorkersSnapshot) => void,
    {
      agentId: string
      sessionKey: string | null
      teamId: string | null
      memberIds: readonly string[] | null
    }
  >()
  const terminalDataListeners = new Map<string, Set<(data: string) => void>>()
  const terminalStatusListeners = new Map<string, Set<(status: WorkerTerminalStatus) => void>>()

  const snapshotFor = (target: {
    agentId: string
    sessionKey: string | null
    teamId: string | null
    memberIds: readonly string[] | null
  }): WorkersSnapshot => ({
    agentId: target.agentId,
    sessionKey: target.sessionKey,
    ...(target.teamId ? { teamId: target.teamId } : {}),
    fetchedAt: Date.now(),
    gaps: [],
    workers: byAgent
      ? target.teamId && target.memberIds
        ? rows.filter(
            (worker) =>
              worker.agentId !== undefined && (target.memberIds?.includes(worker.agentId) ?? false),
          )
        : rows.filter((worker) => worker.agentId === target.agentId)
      : rows,
  })

  const pushAll = () => {
    for (const [listener, target] of listeners) {
      listener(snapshotFor(target))
    }
  }

  return {
    list: async (input) =>
      snapshotFor({
        agentId: input.agentId,
        sessionKey: input.sessionKey ?? null,
        teamId: input.teamId ?? null,
        memberIds: input.memberIds ?? null,
      }),
    watch: (input, callback) => {
      const target = {
        agentId: input.agentId,
        sessionKey: input.sessionKey ?? null,
        teamId: input.teamId ?? null,
        memberIds: input.memberIds ?? null,
      }
      listeners.set(callback, target)
      callback(snapshotFor(target))
      return () => {
        listeners.delete(callback)
      }
    },
    dismiss: async (input) => {
      rows =
        options.serverBot || options.teamWorkers
          ? rows.map((worker) =>
              worker.id === input.workerId && worker.agentId === input.agentId
                ? { ...worker, seen: true }
                : worker,
            )
          : rows.filter((worker) => worker.id !== input.workerId)
      pushAll()
      return { ok: true }
    },
    skipExec: async () => ({ ok: true }),
    steer: async (input) => {
      if (!input.text.trim()) return { ok: false, error: 'Steer needs a message.' }
      rows = rows.map((worker) =>
        worker.id === input.workerId
          ? {
              ...worker,
              progress: `Steered: ${input.text.slice(0, 80)}`,
              output: `${worker.output ?? ''}\n${input.text}`,
              updatedAt: new Date().toISOString(),
            }
          : worker,
      )
      pushAll()
      return { ok: true }
    },
    stop: async (input) => {
      rows = rows.map((worker) =>
        worker.id === input.workerId
          ? {
              ...worker,
              status: 'cancelled' as const,
              progress: 'Stopped',
              updatedAt: new Date().toISOString(),
            }
          : worker,
      )
      pushAll()
      return { ok: true }
    },
    takeControl: async (input) => {
      const worker = rows.find((row) => row.id === input.workerId)
      if (!worker) return { ok: false, error: 'Worker not found.' }
      if (!worker.capabilities.includes('takeControl') || !worker.attach) {
        return { ok: false, error: 'This worker has no terminal to take control of.' }
      }
      return { ok: true, attach: worker.attach, where: worker.where }
    },
    release: async () => ({ ok: true }),
    rerun: async (input) => {
      rows = rows.map((worker) =>
        worker.id === input.workerId && worker.codexSignIn
          ? {
              ...worker,
              status: 'running',
              progress: 'Reading the login test',
              codexSignIn: false,
              capabilities: ['steer', 'stop', 'rerun'],
            }
          : worker,
      )
      pushAll()
      return { ok: true }
    },
    switchAccount: async (input) => {
      rows = rows.map((worker) =>
        worker.id === input.workerId
          ? {
              ...worker,
              account: input.account,
              status: 'running',
              updatedAt: new Date().toISOString(),
            }
          : worker,
      )
      pushAll()
      return { ok: true }
    },
    startOptions: async () => fakeStartOptions(dshState),
    ...(dshState === undefined
      ? {}
      : {
          startModels: async () => fakeStartModels(dshState),
          dshInstall: async (): Promise<WorkerEngineInstallState> =>
            dshState === 'missing'
              ? { state: 'missing' }
              : { state: 'installed', version: '0.4.0-rc.2' },
        }),
    start: async (input) => {
      seq += 1
      const id = `fake-worker-${String(seq)}`
      const picked = defaultStartOptions.devices.find((candidate) => candidate.id === input.device)
      const chosen = picked ?? defaultStartOptions.devices[0]
      const now = new Date().toISOString()
      const created: WorkerView = {
        version: 1,
        id,
        title: input.title?.trim() || input.prompt.trim().slice(0, 80),
        kind: 'local-agent',
        where: {
          kind: chosen?.kind === 'ssh' ? 'node' : 'unknown',
          label: chosen?.name ?? 'Classify Server',
        },
        status: 'running',
        startedAt: now,
        updatedAt: now,
        instruction: input.prompt.trim(),
        engine: input.engine,
        ...(input.model ? { model: input.model } : {}),
        attach: { kind: 'tmux', target: `maru-runs:${id}` },
        serverTerminal: true,
        ...(chosen ? { deviceId: chosen.id, deviceName: chosen.name } : {}),
        ...(chosen?.kind === 'primary' ? { devicePrimary: true } : {}),
        placement: picked ? 'pinned for this job' : 'the main device',
        agentId: input.agentId,
        source: 'record',
        stale: false,
        capabilities: ['steer', 'stop', 'rerun', 'takeControl', 'release'],
        seen: true,
        stopRequested: false,
      }
      rows = [created, ...rows]
      pushAll()
      return { ok: true, worker: created }
    },
    terminalAttach: async (input) => {
      seq += 1
      const sessionId = `fake-term-${String(seq)}`
      setTimeout(() => {
        for (const cb of terminalDataListeners.get(sessionId) ?? []) {
          cb(`Connected (${input.mode}) to ${input.workerId}\r\n`)
          if (input.execId) cb(FAKE_EXEC_OUTPUT)
        }
      }, 0)
      return { ok: true, sessionId, mode: input.mode }
    },
    terminalInput: (sessionId, data) => {
      for (const cb of terminalDataListeners.get(sessionId) ?? []) cb(data)
    },
    terminalResize: () => undefined,
    terminalScroll: () => undefined,
    terminalDetach: (sessionId) => {
      for (const cb of terminalStatusListeners.get(sessionId) ?? []) cb('disconnected')
      terminalDataListeners.delete(sessionId)
      terminalStatusListeners.delete(sessionId)
    },
    onTerminalData: (sessionId, callback) => {
      const set = terminalDataListeners.get(sessionId) ?? new Set()
      set.add(callback)
      terminalDataListeners.set(sessionId, set)
      return () => {
        set.delete(callback)
      }
    },
    onTerminalStatus: (sessionId, callback) => {
      const set = terminalStatusListeners.get(sessionId) ?? new Set()
      set.add(callback)
      terminalStatusListeners.set(sessionId, set)
      return () => {
        set.delete(callback)
      }
    },
  }
}
