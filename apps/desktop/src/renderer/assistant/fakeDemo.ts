import type { Agent, DraftCard, Message, RunStep } from '../../shared/assistant'
import { buildTeamSessionKey } from '../../shared/teamModel'
import type { WorkerView } from '../../shared/jobs'

export const demoAgents: Agent[] = [
  ['chief', 'Chief of Staff', '🧭', 'Coordinator', true, 'working'],
  ['research', 'Research', '🔎', 'Market research', false, 'working'],
  ['dev', 'Dev', '💻', 'Code and reviews', false, 'working'],
  ['ops', 'Ops', '🛠️', 'Runs on Classify Server', false, 'idle'],
  ['design', 'Design', '🎨', 'Product design', false, 'idle'],
].map(([id, name, emoji, title, isDefault, status]) => ({
  id: String(id),
  name: String(name),
  emoji: String(emoji),
  title: String(title),
  isDefault: isDefault === true,
  status: status as Agent['status'],
  unread: 0,
  activity: null,
}))

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()

const base = {
  version: 1,
  kind: 'local-agent',
  source: 'record',
  stale: false,
  seen: true,
  stopRequested: false,
  agentId: 'dev',
} as const

export const demoWorkers: readonly WorkerView[] = [
  {
    ...base,
    id: 'demo-worker-tests',
    title: 'Fix the flaky checkout test',
    where: { kind: 'unknown', label: 'GPU box' },
    status: 'running',
    startedAt: minutesAgo(14),
    updatedAt: minutesAgo(0),
    progress: 'Re-running the suite 20 times · 17 of 20 passed',
    instruction: 'Find why checkout.spec.ts fails one run in ten and fix it.',
    engine: 'claude',
    output: 'Reading tests/checkout.spec.ts\nRun 17/20 passed',
    attach: { kind: 'tmux', target: 'maru-runs:demo-worker-tests' },
    serverTerminal: true,
    deviceId: 'dev-gpu',
    deviceName: 'GPU box',
    placement: 'pinned for this job: the test suite needs the GPU box',
    capabilities: ['steer', 'stop', 'rerun', 'takeControl', 'release'],
  },
  {
    ...base,
    id: 'demo-worker-brief',
    title: 'Build the Linux package',
    where: { kind: 'unknown', label: 'Home server' },
    status: 'running',
    startedAt: minutesAgo(9),
    updatedAt: minutesAgo(0),
    progress: 'Packaging the AppImage · step 3 of 5',
    instruction: 'Build the Linux AppImage from the release branch and run the smoke test.',
    engine: 'claude',
    output: 'Compiled 218 modules\nPackaging the AppImage…',
    attach: { kind: 'tmux', target: 'maru-runs:demo-worker-brief' },
    serverTerminal: true,
    deviceId: 'home-primary',
    deviceName: 'Home server',
    devicePrimary: true,
    placement: 'the main device',
    capabilities: ['steer', 'stop', 'rerun', 'takeControl', 'release'],
  },
  {
    ...base,
    id: 'demo-worker-ui',
    title: 'Check the onboarding screens on macOS',
    where: { kind: 'unknown', label: 'Mac' },
    status: 'running',
    startedAt: minutesAgo(5),
    updatedAt: minutesAgo(0),
    progress: 'Capturing screen 4 of 9',
    instruction: 'Open the app on the Mac, walk the onboarding, and screenshot each step.',
    engine: 'claude',
    output: 'Launched the app\nCaptured 3 screens',
    attach: { kind: 'tmux', target: 'maru-runs:demo-worker-ui' },
    serverTerminal: true,
    deviceId: 'dev-mac',
    deviceName: 'Mac',
    placement: 'pinned for this job: needs a macOS desktop',
    capabilities: ['steer', 'stop', 'rerun', 'takeControl', 'release'],
  },
  {
    ...base,
    id: 'demo-worker-review',
    title: 'Review the pull request for the export feature',
    where: { kind: 'unknown', label: 'Home server' },
    status: 'done',
    startedAt: minutesAgo(32),
    updatedAt: minutesAgo(3),
    progress: 'Opened PR #128 with 2 fixes and 4 review comments.',
    instruction: 'Review the export feature branch and fix anything small.',
    engine: 'claude',
    deviceId: 'home-primary',
    deviceName: 'Home server',
    devicePrimary: true,
    placement: 'the main device',
    seen: false,
    links: { prUrl: 'https://github.com/example/app/pull/128' },
    capabilities: ['rerun'],
  },
]

let counter = 0

function m(
  role: Message['role'],
  text: string,
  timestamp: number,
  extra: Partial<Message> = {},
): Message {
  counter += 1
  return {
    id: `demo-${counter}`,
    role,
    text,
    timestamp,
    attachments: [],
    error: false,
    tool: null,
    ...extra,
  }
}

function sent(from: string, text: string, timestamp: number): Message {
  return m(
    'user',
    `[Inter-session message] sourceSession=agent:${from}:main sourceTool=sessions_send\n${text}`,
    timestamp,
    {
      provenance: {
        kind: 'inter_session',
        sourceSessionKey: `agent:${from}:main`,
        sourceTool: 'sessions_send',
      },
    },
  )
}

function handoff(to: string, message: string, timestamp: number): Message {
  const input = JSON.stringify({
    agentId: to,
    sessionKey: `agent:${to}:main`,
    message,
    timeoutSeconds: 90,
  })
  const title = `Session Send session agent:${to}:main, agent ${to}, timeout 90`
  return m('tool', title, timestamp, {
    tool: { tool: 'sessions_send', title, input, output: 'done' },
  })
}

const DEMO_TEAM_ID = 'launch-week'
const DEMO_TEAM_SESSION = buildTeamSessionKey('chief', DEMO_TEAM_ID)

export const demoTeams = (now: number) => [
  {
    id: DEMO_TEAM_ID,
    name: 'Launch week',
    coordinatorId: 'chief',
    memberIds: ['chief', 'research', 'design'],
    sessionKey: DEMO_TEAM_SESSION,
    createdAt: now - 3 * 3_600_000,
    updatedAt: now - 4 * 60_000,
  },
]

export function demoFixture(now: number) {
  const ago = (minutes: number) => now - minutes * 60_000
  const draft: DraftCard = {
    approval: 'demo-approval-gmail',
    state: 'pending',
    address: 'gmail/work',
    tool: 'send_message',
    review: 'Matches your request to send Dana the Q3 report.',
    expiresAt: now + 20 * 60_000,
    preview: {
      form: 'mapped',
      to: 'dana.lee@example.com',
      subject: 'Q3 report and summary',
      body: 'Hi Dana,\n\nHere is the Q3 report with a one-page summary. Revenue is up 12% on the quarter, and the three open risks are listed on page 2.\n\nBest,\nAlex',
      attachments: ['q3-report.pdf', 'q3-summary.md'],
    },
  }
  const transcripts: Record<string, Message[]> = {
    'agent:chief:main': [
      m('user', 'Send Dana the Q3 report with the summary attached.', ago(6)),
      m(
        'assistant',
        'I drafted the email to Dana with both files attached. It needs your approval before it goes out.',
        ago(5),
      ),
      m('system', '', ago(5), { id: 'draft:demo-approval-gmail', draft }),
    ],
    'agent:research:main': [
      m('user', 'Draft a two-page brief on the mid-size logistics software market.', ago(40)),
      m(
        'assistant',
        'The brief is in your notes: **Logistics market brief**. The market grows about 9% a year, and buyers rank integrations above price.',
        ago(12),
      ),
    ],
    'agent:dev:main': [
      m('user', 'Review the export feature branch and fix anything small.', ago(32)),
      m(
        'assistant',
        'Opened a pull request with 2 fixes and 4 review comments: https://github.com/example/app/pull/128',
        ago(3),
      ),
    ],
    'agent:ops:main': [
      m('user', "Verify last night's backup finished.", ago(180)),
      m(
        'assistant',
        'The nightly backup finished at 03:12 and the archive checksum matches.',
        ago(178),
      ),
    ],
    'agent:design:main': [
      m('user', 'Refresh the pricing page mock for the launch.', ago(70)),
      m(
        'assistant',
        'The new pricing page mock has three tiers and a monthly or yearly switch. Contrast passes in both themes.',
        ago(30),
      ),
    ],
    [DEMO_TEAM_SESSION]: [
      m(
        'user',
        "Get ready for Friday's launch: check how competitors price, and refresh the pricing page.",
        ago(20),
      ),
      m(
        'assistant',
        'I will split this. Research checks competitor pricing, and Design refreshes the pricing page mock.',
        ago(19),
      ),
      handoff('research', 'Summarize how three competitors price their mid-size plans.', ago(19)),
      handoff('design', 'Refresh the pricing page mock for the launch.', ago(19)),
      sent(
        'research',
        'Two of three competitors charge per seat. The third bills by shipments, from $0.40 each.',
        ago(9),
      ),
      sent(
        'design',
        'The new mock has three tiers and a monthly or yearly switch. Contrast passes in light and dark.',
        ago(6),
      ),
      m(
        'assistant',
        'Both are back. Competitors split between per-seat and per-shipment pricing, and the new mock offers three tiers with a yearly switch. I can send the summary to the team channel.',
        ago(4),
      ),
    ],
  }
  const sessions: [string, string, string, number][] = [
    [
      'agent:chief:main',
      'Chief of Staff',
      'The email to Dana is waiting for your approval.',
      ago(5),
    ],
    [
      DEMO_TEAM_SESSION,
      'Launch week',
      'Both are back. Competitors split between per-seat and per-shipment pricing.',
      ago(4),
    ],
    ['agent:dev:main', 'Dev', 'Opened a pull request with 2 fixes and 4 review comments.', ago(3)],
    [
      'agent:research:main',
      'Research',
      'The brief is in your notes: Logistics market brief.',
      ago(12),
    ],
    ['agent:design:main', 'Design', 'The new pricing page mock has three tiers.', ago(30)],
    ['agent:ops:main', 'Ops', 'The nightly backup finished at 03:12.', ago(178)],
  ]
  return { transcripts, sessions }
}

export const DEMO_STEP_MS = 900

const demoTurnSteps: [string, string, Record<string, string>, string][] = [
  [
    'read',
    'tests/checkout.spec.ts',
    { path: 'tests/checkout.spec.ts' },
    'beforeEach calls seedCart()',
  ],
  [
    'shell',
    'npm test -- checkout.spec.ts --repeat-each 20',
    { command: 'npm test -- checkout.spec.ts --repeat-each 20' },
    '18 passed, 2 failed: cart total is 0',
  ],
  ['search', 'seedCart', { query: 'seedCart(' }, 'tests/fixtures/cart.ts:12'],
  [
    'read',
    'tests/fixtures/cart.ts',
    { path: 'tests/fixtures/cart.ts' },
    'seedCart() is not awaited',
  ],
]

export const DEMO_TURN = {
  reply:
    'It is a race in the cart fixture. `seedCart()` in `tests/fixtures/cart.ts` is not awaited, so about one run in ten opens checkout before the cart is saved and the total reads 0.\n\nAwaiting it passed 20 of 20 runs. I can open a pull request with the one-line fix.',
  preview: 'It is a race in the cart fixture.',
  stepCount: demoTurnSteps.length,
}

export function demoSteps(startedAt: number, count: number, running: boolean): RunStep[] {
  return demoTurnSteps.slice(0, count).map(([tool, title, input, output], index) => {
    const live = running && index === count - 1
    const at = startedAt + (index + 1) * DEMO_STEP_MS
    return {
      id: `demo-step-${index}`,
      tool,
      title,
      status: live ? 'running' : 'done',
      startedAt: at,
      endedAt: live ? null : at + DEMO_STEP_MS,
      input: JSON.stringify(input),
      output: live ? null : output,
    }
  })
}
