import {
  COMMENT_QUOTE_MAX,
  COMMENT_TEXT_MAX,
  MESSAGE_COMMENTS_MAX,
  type ChainEntry,
  type CommentInput,
  type TaskModels,
} from '@chaeyn/classify-protocol'
import type {
  Agent,
  AssistantApi,
  AssistantIndex,
  AssistantPush,
  AttachmentInfo,
  ChoiceCard,
  ConnectCard,
  DesignCard,
  DesignProposal,
  DraftCard,
  RunCard,
  SecretCard,
  CommentRef,
  Message,
  QueuedMessage,
  Routine,
  Run,
  RunStep,
  SendInput,
  SendResult,
  Session,
  Subagent,
  TeamRoutingStatus,
} from '../../shared/assistant'
import type { ServerMediaUpload } from '../../shared/media-upload'
import { t } from '../i18n'
import type { ClassifyServerStatus } from '../../shared/connection'
import { buildTeamSessionKey, isTeamSessionKey } from '../../shared/teamModel'
import { withDirectTeamPreamble } from '../../shared/teamRouting'
import { SERVER_TEAM, teamSessionKey, type ServerTeam } from '../../shared/teams'
import {
  buildCronFromDraft,
  DEFAULT_ROUTINE_TZ,
  describeEvery,
  describeOnce,
  humanSchedule,
} from '../../shared/routine-schedule'
import {
  NO_OVERRIDES,
  type ControlsView,
  type ModelOption,
  type SessionSettings,
  type TaskTierName,
} from '../../shared/session-settings'
import { formatModelRef, parseModelRef } from '../../shared/model-chains'
import {
  tierChain,
  type BotModelConversation,
  type BotModelSummary,
  type BotModelsView,
  type ModelApplyInput,
  type ModelApplyResult,
} from '../../shared/bot-models'
import { emptyTaskModels } from '../../shared/task-models'
import {
  CODE_BLOCKS_REPLY,
  LONG_REPLY,
  LONG_THREAD_QUESTIONS,
  LONG_THREAD_REPLIES,
  REPLY,
  WIDE_REPLY,
  VISUALIZE_REPLY,
} from './fakeText'
import { catchUpThread, FAKE_CATCH_UP_READ_SEQ } from './fakeCatchUp'
import { seedBotTeams } from './teams'
import { applyQueueAction } from './messageQueueModel'
import { workStepsFixture } from './workStepsFixture'
import { FAKE_SUGGESTIONS_HTML } from '../websearch/fakeSuggestions'
import { usageLimitFixture } from './usageLimitFixture'
import { DEMO_STEP_MS, DEMO_TURN, demoAgents, demoFixture, demoSteps, demoTeams } from './fakeDemo'
import { FAKE_HANDOFF_ROUTES, type FakeHandoffKind } from './handoffClient'

const FAKE_UPLOAD_HOLD_PREFIX = 'uploading-'
const FAKE_UPLOAD_FAIL_PREFIX = 'failing-'
const FAKE_UPLOAD_FAIL_REASON = 'the server needs 2.9 GB of free space and has 1.2 GB'

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE

function at(daysAgo: number, hour: number, minute: number): number {
  const date = new Date()
  date.setDate(date.getDate() - daysAgo)
  date.setHours(hour, minute, 0, 0)
  return date.getTime()
}

const agents: Agent[] = [
  {
    id: 'chief',
    name: 'Chief of Staff',
    emoji: '🧭',
    title: 'Coordinator',
    isDefault: true,
    status: 'working',
    unread: 0,
    activity: null,
  },
  {
    id: 'research',
    name: 'Research',
    emoji: '🔎',
    title: null,
    isDefault: false,
    status: 'working',
    unread: 0,
    activity: null,
  },
  {
    id: 'writing',
    name: 'Writing',
    emoji: '✍️',
    title: null,
    isDefault: false,
    status: 'idle',
    unread: 0,
    activity: null,
  },
  {
    id: 'study',
    name: 'Study',
    emoji: '📚',
    title: null,
    isDefault: false,
    status: 'waiting',
    unread: 0,
    activity: null,
  },
  {
    id: 'projects',
    name: 'Projects',
    emoji: '🗂️',
    title: null,
    isDefault: false,
    status: 'idle',
    unread: 0,
    activity: null,
  },
  {
    id: 'trends',
    name: 'Trends',
    emoji: '📈',
    title: null,
    isDefault: false,
    status: 'blocked',
    unread: 0,
    activity: null,
  },
  {
    id: 'briefing',
    name: 'Briefing',
    emoji: '📰',
    title: null,
    isDefault: false,
    status: 'idle',
    unread: 0,
    activity: null,
  },
  {
    id: 'literature',
    name: 'Literature review and long-form synthesis assistant',
    emoji: '📖',
    title: 'Reads papers and writes long summaries',
    isDefault: false,
    status: 'idle',
    unread: 0,
    activity: null,
  },
  {
    id: 'ko-planner',
    name: '주간 일정 정리와 회의록 요약을 맡는 비서',
    emoji: '🗓️',
    title: null,
    isDefault: false,
    status: 'idle',
    unread: 0,
    activity: null,
  },
]

type SessionSeed = [
  key: string,
  title: string,
  preview: string,
  updatedAt: number,
  unread?: boolean,
]

const PRICES_KEY = 'agent:chief:prices'

const GROUP_THREAD_KEY = buildTeamSessionKey('chief', 'desk')
const GROUP_THREAD_DRAFT = 'I checked the shared notes. The first line stays inside the bubble.'
const WRITING_THREAD_KEY = buildTeamSessionKey('writing', 'studio')
const WRITING_THREAD_DRAFT = 'Here is the outline for the launch note.'

const seeds: SessionSeed[] = [
  [
    PRICES_KEY,
    'Parts price check',
    'Checking three shops for each part…',
    Date.now() - 20 * SECOND,
  ],
  [
    'agent:chief:main',
    'Weekly plan',
    'Reminder: the proposal draft is due Wednesday.',
    at(0, 16, 33),
    true,
  ],
  [
    'agent:research:battery',
    'Battery recycling',
    'Comparing recovery rates across methods…',
    Date.now() - 2 * MINUTE,
  ],
  [
    'agent:writing:outline',
    'Proposal outline',
    'Section 3 now leads with the pilot results.',
    at(0, 14, 5),
    true,
  ],
  [
    'agent:study:stats',
    'Statistics review',
    'Which chapter should the practice set cover?',
    at(0, 11, 20),
    true,
  ],
  [
    'agent:projects:sync',
    'Team sync notes',
    'Action items are grouped by owner role.',
    at(0, 9, 40),
  ],
  ['agent:trends:digest', 'Weekly trend digest', 'The source feed timed out twice.', at(1, 19, 2)],
  [
    'agent:chief:travel',
    'Travel checklist',
    'Packed list and a reminder for the train times.',
    at(1, 10, 15),
  ],
  [
    'agent:research:survey',
    'Survey methods',
    'Stratified sampling fits the budget best.',
    at(2, 15, 30),
  ],
  [
    'agent:writing:cover',
    'Cover letter edits',
    'Tightened the opening to two sentences.',
    at(3, 17, 45),
  ],
  ['agent:chief:gifts', 'Gift ideas', 'Three options under the budget you set.', at(4, 20, 10)],
  [
    'agent:study:exams',
    'Exam schedule',
    'Added the review sessions to your calendar.',
    at(6, 8, 0),
  ],
  ['agent:projects:board', 'Sprint board cleanup', 'Archived 14 stale cards.', at(8, 13, 25)],
  ['agent:chief:expenses', 'Expense summary', 'Totals by category for last month.', at(11, 18, 0)],
  [
    'agent:trends:formats',
    'Short-form formats',
    'Two formats are growing fastest this week.',
    at(13, 12, 0),
  ],
]

const briefingSeeds: SessionSeed[] = [
  [
    'agent:briefing:cron:morning-today',
    'Morning briefing',
    'Three meetings, one deadline, light rain after 3 PM.',
    at(0, 7, 30),
    true,
  ],
  [
    'agent:briefing:cron:evening-1',
    'Evening wrap-up',
    'Two tasks carried over to tomorrow.',
    at(1, 21, 0),
  ],
  [
    'agent:briefing:cron:morning-1',
    'Morning briefing',
    'Clear calendar until noon. Proposal review at 2 PM.',
    at(1, 7, 30),
  ],
  [
    'agent:briefing:alert-1',
    'Deadline alert',
    'The scholarship form closes in 48 hours.',
    at(2, 12, 0),
  ],
]

function toSession(
  [key, title, preview, updatedAt, unread = false]: SessionSeed,
  briefing: boolean,
): Session {
  const agentId = key.split(':')[1] ?? 'chief'
  return {
    key,
    agentId,
    title,
    preview,
    updatedAt,
    unread,
    unreadCount: unread ? 1 : 0,
    readThrough: null,
    running: false,
    briefing,
  }
}

let ids = 0
const FAKE_WORKSHEETS = [
  '국어-2-국어의변화와발전-문제.pdf',
  '국어-2-국어의변화와발전-해설.pdf',
  '국어-3-문학의갈래-문제.pdf',
  '국어-3-문학의갈래-해설.pdf',
]

function quietStep(turn: string, startedAt: number, endedAt: number): Message {
  return msg('tool', '', startedAt, {
    tool: {
      tool: 'shell',
      title: 'maru send --quiet',
      input: JSON.stringify({ command: 'maru send --quiet' }),
      output: '',
      status: 'done',
    },
    workTurn: { id: turn, state: 'done', startedAt, endedAt, background: true },
  })
}

function quietTurns(from: number): Message[] {
  return [8, 24, 5].map((seconds, index) => {
    const startedAt = from + index * 60 * SECOND
    return quietStep(`turn-quiet-${String(index + 1)}`, startedAt, startedAt + seconds * SECOND)
  })
}

function stoppedQuietSends(from: number): { steps: Message[]; runs: Run[] } {
  const turns = (
    [
      [0, 5],
      [5, 6],
      [11, 3],
      [14, 3],
      [17, 3],
    ] as const
  ).map(([offset, seconds], index) => {
    const id = `turn-worker-${String(index + 1)}`
    const startedAt = from + offset * SECOND
    const endedAt = startedAt + seconds * SECOND
    const input = JSON.stringify({ command: 'maru send --quiet' })
    const step = msg('tool', 'Stopped.', endedAt - 150, {
      error: true,
      tool: { tool: 'shell', title: 'Stopped.', input, output: 'Stopped.', status: 'error' },
      workTurn: { id, state: 'done', startedAt, endedAt, background: true },
    })
    const run: Run = {
      runId: id,
      sessionKey: LONG_THREAD_KEY,
      agentId: 'chief',
      state: 'done',
      startedAt,
      endedAt,
      progress: null,
      draft: '',
      error: null,
      background: true,
      statusLine: true,
      steps: [
        {
          id: step.id,
          seq: 1,
          tool: 'shell',
          title: 'Stopped.',
          status: 'error',
          startedAt: step.timestamp,
          endedAt: step.timestamp,
          input,
          output: 'Stopped.',
        },
      ],
    }
    return { step, run }
  })
  return { steps: turns.map(({ step }) => step), runs: turns.map(({ run }) => run) }
}

function msg(
  role: Message['role'],
  text: string,
  timestamp: number,
  extra: Partial<Message> = {},
): Message {
  return {
    id: `fake-${++ids}`,
    role,
    text,
    timestamp,
    attachments: [],
    error: false,
    tool: null,
    ...extra,
  }
}

const FAKE_BOARD_IMAGE =
  'data:image/svg+xml,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240" viewBox="0 0 320 240">
      <rect width="320" height="240" fill="#2a3340"/>
      <rect x="24" y="28" width="180" height="120" rx="10" fill="#4c8dff" opacity="0.85"/>
      <rect x="140" y="90" width="140" height="100" rx="10" fill="#7aa2ff" opacity="0.7"/>
      <text x="24" y="210" fill="#c8d2e0" font-family="system-ui,sans-serif" font-size="16">board-photo</text>
    </svg>`,
  )

const FAKE_CROP_IMAGE =
  'data:image/svg+xml,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240" viewBox="0 0 320 240">
      <rect width="320" height="240" fill="#1d242e"/>
      <rect x="40" y="36" width="200" height="140" rx="8" fill="#3a4554"/>
      <rect x="200" y="36" width="8" height="140" fill="#e9a23b"/>
      <text x="40" y="210" fill="#c8d2e0" font-family="system-ui,sans-serif" font-size="16">annotated-crop</text>
    </svg>`,
  )

function syntheticPreviewSvg(
  width: number,
  height: number,
  bg: string,
  card: string,
  accent: string,
  ink: string,
  label: string,
): string {
  return (
    'data:image/svg+xml,' +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
        <rect width="${width}" height="${height}" fill="${bg}"/>
        <rect x="36" y="36" width="${width - 72}" height="56" rx="12" fill="${card}"/>
        <circle cx="72" cy="64" r="12" fill="${accent}"/>
        <rect x="100" y="54" width="220" height="20" rx="6" fill="${ink}" opacity="0.25"/>
        <rect x="36" y="116" width="${Math.round((width - 96) * 0.58)}" height="${height - 196}" rx="12" fill="${card}"/>
        <rect x="${Math.round((width - 96) * 0.58) + 60}" y="116" width="${Math.round((width - 96) * 0.42)}" height="${height - 196}" rx="12" fill="${card}"/>
        <rect x="64" y="148" width="200" height="20" rx="6" fill="${accent}" opacity="0.85"/>
        <rect x="64" y="186" width="280" height="14" rx="5" fill="${ink}" opacity="0.2"/>
        <rect x="64" y="214" width="240" height="14" rx="5" fill="${ink}" opacity="0.16"/>
        <text x="36" y="${height - 32}" fill="${ink}" opacity="0.7" font-family="system-ui,sans-serif" font-size="22">${label}</text>
      </svg>`,
    )
  )
}

const FAKE_SINGLE_MOCK = syntheticPreviewSvg(
  880,
  540,
  '#1e2430',
  '#2b3445',
  '#38bdf8',
  '#e2e8f0',
  'layout-mock.png',
)

const FAKE_SINGLE_ANNOTATED = syntheticPreviewSvg(
  880,
  540,
  '#18202c',
  '#253042',
  '#34d399',
  '#e2e8f0',
  'layout-annotated.png',
)

const FAKE_GRID_SHOT_1 = syntheticPreviewSvg(
  800,
  520,
  '#1c1f26',
  '#2a303c',
  '#60a5fa',
  '#e5e7eb',
  'shot-dark.png',
)

const FAKE_GRID_SHOT_2 = syntheticPreviewSvg(
  800,
  520,
  '#f3f4f6',
  '#ffffff',
  '#2563eb',
  '#111827',
  'shot-light.png',
)

const FAKE_GRID_SHOT_3 = syntheticPreviewSvg(
  800,
  520,
  '#231f2e',
  '#342e45',
  '#a78bfa',
  '#f3f4f6',
  'shot-compact.png',
)

const FAKE_GROUP_PALETTES = [
  ['#1c1f26', '#2a303c', '#60a5fa', '#e5e7eb'],
  ['#f3f4f6', '#ffffff', '#2563eb', '#111827'],
  ['#231f2e', '#342e45', '#a78bfa', '#f3f4f6'],
  ['#18202c', '#253042', '#34d399', '#e2e8f0'],
] as const

function fakeImageGroup(prefix: string, count: number): AttachmentInfo[] {
  return Array.from({ length: count }, (_, index) => {
    const name = `${prefix}-${String(index + 1)}.png`
    const [bg, card, accent, ink] =
      FAKE_GROUP_PALETTES[index % FAKE_GROUP_PALETTES.length] ?? FAKE_GROUP_PALETTES[0]
    return {
      name,
      mimeType: 'image/svg+xml',
      size: 30_000 + index * 2_400,
      url: syntheticPreviewSvg(800, 520, bg, card, accent, ink, name),
      alt: `Synthetic capture ${String(index + 1)} of ${String(count)}`,
    }
  })
}

const PLAN = `Here's a plan for **tomorrow**:

| Time | Block | Notes |
| --- | --- | --- |
| 9:00–11:00 | Deep work | Draft the project proposal |
| 11:30–12:00 | Inbox | Replies only, no new threads |
| 14:00–15:30 | Deep work | Review the dataset notes |
| 16:00 | Wrap-up | Plan the next day |

I left the late afternoon open. Want me to block it as *focus time* so nothing gets booked?`

const RENAME = `Research has the battery recycling question and will report in its own chat.

For the exports, this renames each file by its modified date:

\`\`\`python
from datetime import datetime
from pathlib import Path

for path in Path("exports").glob("*.csv"):
    stamp = datetime.fromtimestamp(path.stat().st_mtime)
    path.rename(path.with_name(f"{stamp:%Y-%m-%d}-{path.name}"))
\`\`\`

Run it from the folder that contains \`exports/\`.`

function toolMsg(id: string, title: string, timestamp: number, tool: Message['tool']): Message {
  return msg('tool', '', timestamp, { id, tool: tool && { ...tool, title } })
}

function step(
  id: string,
  tool: string,
  title: string,
  startedAt: number,
  output: string | null,
  input: string | null = null,
): RunStep {
  return {
    id,
    tool,
    title,
    status: output === null ? 'running' : 'done',
    startedAt,
    endedAt: output === null ? null : startedAt + 2 * SECOND,
    input,
    output,
  }
}

type ChildSeed = {
  letter: 'a' | 'b' | 'c'
  model: string
  activity: string
  part: string
  listings: string
  reply: string
}

const CHILDREN: ChildSeed[] = [
  {
    letter: 'a',
    model: 'model-a',
    activity: 'Browsing the web',
    part: 'part A',
    listings: '1. Shop One: 42.00\n2. Shop Two: 39.50\n3. Shop Three: 44.90',
    reply: 'Lowest price for part A: **39.50** at Shop Two. Four listings checked.',
  },
  {
    letter: 'b',
    model: 'model-b',
    activity: 'Reading search results',
    part: 'part B',
    listings: '1. Shop One: 18.20\n2. Shop Four: 17.95',
    reply: 'Lowest price for part B: **17.95** at Shop Four.',
  },
  {
    letter: 'c',
    model: 'model-a',
    activity: 'Comparing shops',
    part: 'part C',
    listings: '1. Shop Two: 126.00\n2. Shop Three: 119.00\n3. Shop Five: 131.40',
    reply: 'Lowest price for part C: **119.00** at Shop Three.',
  },
]

const childKey = (letter: string) => `agent:chief:subagent:price-${letter}`

function seedPriceCheck(start: number) {
  const steps: RunStep[] = [
    step(
      'call-read',
      'read',
      'Read parts-list.md',
      start + 1 * SECOND,
      '- part A\n- part B\n- part C',
      '{"path": "parts-list.md"}',
    ),
    step(
      'call-search',
      'web_search',
      'Web search typical part prices',
      start + 3 * SECOND,
      'Typical ranges: part A 35-50, part B 15-20, part C 110-140.',
      '{"query": "typical part prices"}',
    ),
    ...CHILDREN.map((child, index) =>
      step(
        `call-spawn-${child.letter}`,
        'sessions_spawn',
        `Sub-agent Price check ${child.letter.toUpperCase()}`,
        start + (5 + index) * SECOND,
        `{"status": "accepted", "childSessionKey": "${childKey(child.letter)}"}`,
        `{"label": "Price check ${child.letter.toUpperCase()}", "task": "Find the lowest price for ${child.part}."}`,
      ),
    ),
    step('call-yield', 'sessions_yield', 'Wait for subagents', start + 8 * SECOND, null),
  ]
  const run: Run = {
    runId: 'fake-run-prices',
    sessionKey: PRICES_KEY,
    agentId: 'chief',
    state: 'running',
    startedAt: start,
    endedAt: null,
    progress: 'Waiting for subagents',
    draft: '',
    error: null,
    steps,
  }
  const saved = (id: string) => steps.find((candidate) => candidate.id === id) as RunStep
  const asTool = ({ id, tool, title, startedAt, input, output }: RunStep) =>
    toolMsg(id, title, startedAt, { tool, title, input, output })
  const transcript = [
    msg(
      'user',
      'Compare current prices for the three parts on my list and tell me which shop is cheapest for each.',
      start - 1 * SECOND,
    ),
    asTool(saved('call-read')),
    asTool(saved('call-search')),
    msg(
      'assistant',
      'I’ll check the three parts in parallel and compare the results.',
      start + 5 * SECOND,
    ),
    ...CHILDREN.map((child) => asTool(saved(`call-spawn-${child.letter}`))),
  ]
  const subagents: Subagent[] = CHILDREN.map((child, index) => ({
    sessionKey: childKey(child.letter),
    parentSessionKey: PRICES_KEY,
    label: `Price check ${child.letter.toUpperCase()}`,
    model: child.model,
    activity: child.activity,
    state: 'running',
    startedAt: start + (5 + index) * SECOND,
    endedAt: null,
  }))
  const children = CHILDREN.map((child, index) => {
    const key = childKey(child.letter)
    const began = start + (6 + index) * SECOND
    const search = step(
      `${key}:search`,
      'web_search',
      `Web search ${child.part} price`,
      began + 1 * SECOND,
      child.listings,
      `{"query": "${child.part} price"}`,
    )
    const fetch = step(
      `${key}:fetch`,
      'web_fetch',
      `Web fetch https://shop.example/${child.letter}`,
      began + 4 * SECOND,
      null,
      `{"url": "https://shop.example/${child.letter}"}`,
    )
    const childRun: Run = {
      runId: `fake-run-${key}`,
      sessionKey: key,
      agentId: 'chief',
      state: 'running',
      startedAt: began,
      endedAt: null,
      progress: child.activity,
      draft: '',
      error: null,
      steps: [search, fetch],
    }
    const history = [
      msg(
        'user',
        `Find the current price of ${child.part} at three shops. Report the lowest price and the shop name.`,
        began,
      ),
      asTool(search),
    ]
    return { key, child, run: childRun, history }
  })
  return { run, transcript, subagents, children }
}

function seedTranscripts(): Record<string, Message[]> {
  const plan = msg('assistant', PLAN, at(1, 21, 13))
  return {
    'agent:chief:main': [
      msg(
        'user',
        "Can you put together tomorrow's plan? Two deep-work blocks, and keep the afternoon light.",
        at(1, 21, 12),
      ),
      plan,
      msg('user', 'Yes, block it. Thanks!', at(1, 21, 15), {
        replyTo: { id: plan.id, text: PLAN, sender: 'Chief of Staff' },
      }),
      msg('assistant', 'Done. **16:00–18:00** is now marked as focus time.', at(1, 21, 15)),
      msg(
        'user',
        'Can you rename the exported files to use dates? Also ask Research to look into battery recycling for the report.',
        at(0, 8, 41),
        { attachments: [{ name: 'exports.zip', mimeType: 'application/zip', size: 2_457_600 }] },
      ),
      msg('tool', '', at(0, 8, 41), {
        tool: {
          tool: 'sessions_send',
          title: 'Session Send session agent:research:main',
          input: JSON.stringify({
            sessionKey: 'agent:research:main',
            message:
              'Look into battery recycling for the report: current recovery rates, the main processes, and two or three sources.',
          }),
          output: 'sent',
        },
      }),
      msg('assistant', RENAME, at(0, 8, 42)),
      msg('user', 'Perfect, that worked.', at(0, 8, 50)),
      msg('user', 'Does this board photo match the mock?', at(0, 12, 5), {
        attachments: [
          {
            name: 'board-photo.png',
            mimeType: 'image/svg+xml',
            size: 420,
            url: FAKE_BOARD_IMAGE,
            alt: 'Synthetic board photo for layout preview',
          },
        ],
      }),
      msg(
        'assistant',
        'Close. The spacing on the right edge is tighter in the mock. I annotated a crop:',
        at(0, 12, 6),
        {
          attachments: [
            {
              name: 'annotated-crop.png',
              mimeType: 'image/svg+xml',
              size: 380,
              url: FAKE_CROP_IMAGE,
              alt: 'Annotated crop highlighting the right edge',
            },
            {
              name: 'notes.txt',
              mimeType: 'text/plain',
              size: 48,
              ref: 'media://inbound/notes---fake.txt',
            },
            {
              name: 'quarterly-plan.docx',
              mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
              size: 48_213,
              ref: `media://${'f6'.repeat(32)}`,
            },
          ],
        },
      ),
      msg(
        'assistant',
        'Reminder: the proposal draft is due **Wednesday**. I moved your 3 PM review to tomorrow so you have room, and Research expects to finish its summary tonight.',
        at(0, 16, 33),
      ),
    ],
    'agent:study:main': [
      msg('user', 'Here is the updated layout mock.', at(0, 10, 10), {
        attachments: [
          {
            name: 'layout-mock.png',
            mimeType: 'image/svg+xml',
            size: 48_200,
            url: FAKE_SINGLE_MOCK,
            localPath: '/tmp/layout-mock.png',
            alt: 'Synthetic single layout mock',
          },
        ],
      }),
      msg('assistant', 'Looks balanced. Here is the annotated version:', at(0, 10, 12), {
        attachments: [
          {
            name: 'layout-annotated.png',
            mimeType: 'image/svg+xml',
            size: 52_400,
            url: FAKE_SINGLE_ANNOTATED,
            localPath: '/tmp/layout-annotated.png',
            alt: 'Synthetic annotated single preview',
          },
        ],
      }),
    ],
    'agent:projects:main': [
      msg('user', 'Can you share the three layout captures?', at(0, 11, 0)),
      msg(
        'assistant',
        'Here are the three captures across dark, light, and compact views.',
        at(0, 11, 2),
        {
          attachments: [
            {
              name: 'shot-dark.png',
              mimeType: 'image/svg+xml',
              size: 38_400,
              url: FAKE_GRID_SHOT_1,
              localPath: '/tmp/shot-dark.png',
              alt: 'Synthetic dark theme capture',
            },
            {
              name: 'shot-light.png',
              mimeType: 'image/svg+xml',
              size: 36_100,
              url: FAKE_GRID_SHOT_2,
              localPath: '/tmp/shot-light.png',
              alt: 'Synthetic light theme capture',
            },
            {
              name: 'shot-compact.png',
              mimeType: 'image/svg+xml',
              size: 41_200,
              url: FAKE_GRID_SHOT_3,
              localPath: '/tmp/shot-compact.png',
              alt: 'Synthetic compact capture',
            },
          ],
        },
      ),
    ],
    'agent:research:battery': [
      msg('system', 'Brief from Chief of Staff', at(0, 8, 41)),
      msg(
        'user',
        'Summarize current approaches to lithium-ion battery recycling for a short report section. Focus on recovery rates and cost.',
        at(0, 8, 41),
      ),
      msg(
        'assistant',
        'Starting with recent review papers and industry reports. I will post a summary here when it is ready.',
        at(0, 8, 43),
      ),
    ],
    'agent:briefing:cron:morning-today': [
      {
        ...msg(
          'user',
          '[cron:r-morning Morning briefing] This is an unattended scheduled run. Deliver the morning brief.',
          at(0, 7, 29),
        ),
        provenance: {
          kind: 'internal_system',
          sourceTool: 'cron',
          sourcePromptPrefix: '[cron:r-morning Morning briefing]',
          jobId: 'r-morning',
        },
      },
      msg(
        'assistant',
        `**Good morning.** Here is today:

- 10:00 Team sync (30 min)
- 13:30 Study group
- 15:00 Proposal review *(moved to tomorrow)*

**Deadline:** proposal draft due Wednesday.
**Weather:** light rain after 3 PM, so bring an umbrella.`,
        at(0, 7, 30),
      ),
      {
        ...msg('user', '[cron:r-evening Evening wrap-up] Check for new mail.', at(0, 21, 0), {
          id: 'fake-eve-u',
        }),
        provenance: {
          kind: 'internal_system',
          sourceTool: 'cron',
          sourcePromptPrefix: '[cron:r-evening Evening wrap-up]',
          jobId: 'r-evening',
        },
      },
      msg('assistant', 'NO_REPLY', at(0, 21, 1), { id: 'fake-eve-a' }),
    ],
    'agent:writing:main': writingTranscript(),
  }
}

export const RELEASE_DESK_SEAT = 'agent:trends:seat-conv-release-desk'

function releaseDeskFixture(withDraft = false): {
  team: ServerTeam
  session: SessionSeed
  transcripts: Record<string, Message[]>
} {
  const id = 'conv-release-desk'
  const team: ServerTeam = {
    id,
    name: 'Release desk',
    coordinatorId: 'chief',
    memberIds: ['chief', 'trends'],
    sessionKey: teamSessionKey('chief', id),
    createdAt: at(1, 9, 0),
    updatedAt: at(0, 12, 6),
    backend: SERVER_TEAM,
    seatKeys: { trends: RELEASE_DESK_SEAT },
  }
  const question = '@Trends build the launch page and tell me which PR goes first.'
  const post = msg('user', question, at(0, 12, 0))
  const tag = { conversation: id, post: post.id, turn: 'turn-release-seat' }
  const choice = choiceCard('release-seat', at(0, 12, 5), null, 'Which PR should go first?')
  const draft = draftCard('fake-draft-seat', at(0, 12, 3), {
    state: 'pending',
    address: 'mail/work',
    tool: 'send_message',
    review: 'Matches your request to send the release status.',
    expiresAt: Date.now() + 20 * 60_000,
    preview: {
      form: 'mapped',
      to: 'release@example.com',
      subject: 'Release status',
      body: 'The launch page builds and two PRs are ready for review.',
      attachments: [],
    },
    arguments: {
      to: 'release@example.com',
      subject: 'Release status',
      body: 'The launch page builds and two PRs are ready for review.',
    },
  })
  return {
    team,
    session: [team.sessionKey, team.name, choice.text, at(0, 12, 5)],
    transcripts: {
      [team.sessionKey]: [post],
      [RELEASE_DESK_SEAT]: [
        msg('user', question, at(0, 12, 0), { team: tag }),
        ...(withDraft ? [draft] : []),
        msg('assistant', 'The page builds. Two PRs are ready.', at(0, 12, 4), { team: tag }),
        { ...choice, team: tag },
      ],
    },
  }
}

function launchDeskFixture(withOrigin = false): {
  team: ServerTeam
  session: SessionSeed
  transcripts: Record<string, Message[]>
} {
  const id = 'conv-launch-desk'
  const team: ServerTeam = {
    id,
    name: 'Launch desk',
    coordinatorId: 'chief',
    memberIds: ['chief', 'trends'],
    sessionKey: teamSessionKey('chief', id),
    createdAt: at(2, 14, 0),
    updatedAt: at(0, 10, 2),
    backend: SERVER_TEAM,
  }
  const question = '@Trends which short-form format should lead the launch?'
  const post = msg('user', question, at(0, 10, 0), {
    teamRoute: {
      backend: 'jev',
      roles: [
        { bot: 'trends', role: 'answer' },
        { bot: 'chief', role: 'read' },
      ],
      done: ['trends', 'chief'],
    },
  })
  const tag = { conversation: id, post: post.id, turn: 'turn-launch-format' }
  const answer = 'Lead with a 30-second vertical explainer. It grew fastest three weeks in a row.'
  const transcripts: Record<string, Message[]> = {
    [team.sessionKey]: [
      msg('user', 'Kickoff is Friday. What is still open?', at(0, 9, 50), {
        teamRoute: {
          backend: 'leader',
          roles: [{ bot: 'chief', role: 'answer' }],
          done: ['chief'],
        },
      }),
      msg('assistant', 'The launch note is drafted. The lead format is still open.', at(0, 9, 51)),
      post,
    ],
    'agent:trends:main': [
      msg('user', '@Trends what moved in short-form video last week?', at(2, 15, 0)),
      msg(
        'assistant',
        'Vertical explainers under 40 seconds grew fastest. Live replays slowed down.',
        at(2, 15, 1),
      ),
      msg('user', question, at(0, 10, 0), { team: tag }),
      msg('assistant', answer, at(0, 10, 2), { team: tag }),
      msg('user', 'Move my Monday digest to 8 AM.', at(0, 11, 30)),
      msg('assistant', 'Done. The digest now arrives on Mondays at **8:00**.', at(0, 11, 31)),
    ],
  }
  if (withOrigin) {
    const originTag = { conversation: id, post: 'post-portfolio', turn: 'turn-portfolio' }
    const portfolioAnswer = 'Projects pulled the launch chart.'
    transcripts[team.sessionKey] = [
      ...(transcripts[team.sessionKey] ?? []),
      msg('user', '@Trends ask Projects for the launch chart.', at(0, 10, 1)),
    ]
    transcripts['agent:trends:main'] = [
      ...(transcripts['agent:trends:main'] ?? []),
      msg('user', portfolioAnswer, at(0, 10, 4), {
        id: 'fake-origin-relay',
        team: originTag,
        senderName: 'Projects',
        senderId: 'projects',
        provenance: {
          kind: 'inter_session',
          sourceTool: 'bot.message',
          sourceSessionKey: 'agent:projects:main',
        },
      }),
    ]
    transcripts['agent:projects:main'] = [
      msg('user', 'Find the launch chart.', at(0, 10, 2), {
        id: 'fake-origin-ask',
        team: originTag,
        senderName: 'Trends',
        senderId: 'trends',
        provenance: {
          kind: 'inter_session',
          sourceTool: 'bot.message',
          sourceSessionKey: 'agent:trends:main',
        },
      }),
      msg('assistant', portfolioAnswer, at(0, 10, 2), { team: originTag }),
    ]
  }
  return {
    team,
    session: [team.sessionKey, team.name, answer, at(0, 10, 2)],
    transcripts,
  }
}

function teamBotExchangeMessages(): Message[] {
  const exchange = { id: 'ex-team-mentions', bots: ['research', 'writing'] as const }
  const message = (senderName: string, senderId: string, text: string, minute: number) =>
    msg('user', text, at(0, 9, minute), {
      senderName,
      senderId,
      exchange: { id: exchange.id, bots: [...exchange.bots] },
      provenance: {
        kind: 'inter_session',
        sourceTool: 'bot.message',
        sourceSessionKey: `agent:${senderId}:main`,
      },
    })
  return [
    message('Research', 'research', 'Can you check the launch note length?', 52),
    message('Writing', 'writing', 'The intro is two sentences now. Please verify the numbers.', 53),
    message('Writing', 'writing', '@Research I tightened the intro. Can you review it?', 54),
    message('Research', 'research', 'Writing, please confirm the final page count.', 55),
  ]
}

const writingExchangeId = { id: 'ex-writing', bots: ['research', 'writing'] }

function writingExchange(when: (minute: number) => number = (minute) => at(0, 15, minute)) {
  const fromResearch = (
    text: string,
    timestamp: number,
    exchange: { id: string; bots: readonly string[] } = writingExchangeId,
    extra: Partial<Message> = {},
  ): Message =>
    msg('user', text, timestamp, {
      ...extra,
      exchange,
      provenance: {
        kind: 'inter_session',
        sourceTool: 'bot.message',
        sourceSessionKey: 'agent:research:main',
      },
    })
  const thread = [
    msg('user', 'How is the launch note going?', when(0)),
    fromResearch('Can you check the draft length?', when(2)),
    msg('tool', 'Read launch-note.md', when(2) + 20 * SECOND, {
      tool: {
        tool: 'read',
        title: 'Read launch-note.md',
        input: '{"path":"launch-note.md"}',
        output: '4 pages',
      },
    }),
    msg('assistant', 'The draft is four pages.', when(3), { exchange: writingExchangeId }),
    fromResearch('Please cut the second section.', when(4)),
    msg('assistant', 'Cut. It is three pages now.', when(5), { exchange: writingExchangeId }),
    msg('assistant', 'I shortened the draft with Research. It is three pages.', when(6)),
  ]
  return { thread, fromResearch }
}

function writingTranscript(): Message[] {
  const { thread, fromResearch } = writingExchange()
  return [
    ...thread,
    fromResearch('The figures need a caption.', at(0, 15, 7), {
      id: 'ex-writing-solo',
      bots: ['research', 'writing'],
    }),
    fromResearch(
      'Add alt text to each figure too. Describe what the chart shows, not how it looks. Keep each description under two sentences, and mention the unit on every axis. If a figure is only decorative, mark it as decorative instead of describing it. Send me the list when you are done, and tell me if any figure needs a new caption as well.',
      at(0, 15, 8),
      { id: 'ex-writing-wait', bots: ['research', 'writing'] },
      { queuePosition: 1 },
    ),
  ]
}

type FakeExchangeKind = 'live' | 'ending'

const liveExchangeId = { id: 'ex-writing-live', bots: ['research', 'writing'] }

function liveExchangeFixture(now: number) {
  const { thread, fromResearch } = writingExchange((minute) => now - (10 - minute) * MINUTE)
  const askedAt = now - 40 * SECOND
  const startedAt = askedAt + 2 * SECOND
  const reply = 'Done. The intro is two sentences now and leads with the launch date.'
  const read: RunStep = {
    id: 'fake-step-live-exchange-read',
    tool: 'read',
    title: 'Read launch-note.md',
    status: 'done',
    startedAt,
    endedAt: startedAt + 3 * SECOND,
    input: '{"path":"launch-note.md"}',
    output: '3 pages',
  }
  const edit: RunStep = {
    id: 'fake-step-live-exchange-edit',
    tool: 'edit',
    title: 'Edit launch-note.md',
    status: 'running',
    startedAt: startedAt + 4 * SECOND,
    endedAt: null,
    input: '{"path":"launch-note.md"}',
    output: null,
  }
  const run: Run = {
    runId: 'fake-run-live-exchange',
    sessionKey: 'agent:writing:main',
    agentId: 'writing',
    state: 'running',
    startedAt,
    endedAt: null,
    progress: 'Edit launch-note.md',
    draft: 'Done. The intro is two sentences now',
    error: null,
    steps: [read, edit],
  }
  return {
    messages: [...thread, fromResearch('Can you also tighten the intro?', askedAt, liveExchangeId)],
    run,
    finish: (endedAt: number) => ({
      message: msg('assistant', reply, endedAt, { exchange: liveExchangeId }),
      run: {
        ...run,
        state: 'done' as const,
        endedAt,
        progress: null,
        draft: reply,
        steps: [read, { ...edit, status: 'done' as const, endedAt, output: 'saved' }],
      },
    }),
  }
}

const routines: Routine[] = [
  {
    id: 'r-morning',
    name: 'Morning briefing',
    agentId: 'briefing',
    enabled: true,
    schedule: 'Weekdays at 7:30 AM (Asia/Seoul)',
    cronExpr: '30 7 * * 1-5',
    tz: 'Asia/Seoul',
    nextRunAt: at(-1, 7, 30),
    lastStatus: 'ok',
    sessionKey: 'agent:briefing:cron:morning-today',
  },
  {
    id: 'r-evening',
    name: 'Evening wrap-up',
    agentId: 'briefing',
    enabled: true,
    schedule: 'Every day at 9:00 PM (Asia/Seoul)',
    cronExpr: '0 21 * * *',
    tz: 'Asia/Seoul',
    nextRunAt: at(0, 21, 0),
    lastStatus: 'ok',
    sessionKey: 'agent:briefing:cron:evening-1',
  },
  {
    id: 'r-weekly',
    name: 'Weekly review',
    agentId: 'chief',
    enabled: true,
    schedule: 'Fridays at 6:00 PM (Asia/Seoul)',
    cronExpr: '0 18 * * 5',
    tz: 'Asia/Seoul',
    nextRunAt: at(-3, 18, 0),
    lastStatus: 'ok',
    sessionKey: null,
  },
  {
    id: 'r-inbox',
    name: 'Inbox triage',
    agentId: 'chief',
    enabled: false,
    schedule: 'Every day at 8:00 AM (Asia/Seoul)',
    cronExpr: '0 8 * * *',
    tz: 'Asia/Seoul',
    nextRunAt: null,
    lastStatus: 'skipped',
    sessionKey: null,
  },
  {
    id: 'r-flow-break',
    name: 'Flow break alerts',
    agentId: 'briefing',
    enabled: true,
    schedule: 'Weekdays at 10:45 AM, 1:45 PM, 6:45 PM (Asia/Seoul)',
    cronExpr: '45 10,13,18 * * 1-5',
    tz: 'Asia/Seoul',
    nextRunAt: at(0, 10, 45),
    lastStatus: 'ok',
    sessionKey: null,
  },
  {
    id: 'r-trends',
    name: 'Trend digest',
    agentId: 'trends',
    enabled: true,
    schedule: 'Every day at 9:00 AM (Asia/Seoul)',
    cronExpr: '0 9 * * *',
    tz: 'Asia/Seoul',
    nextRunAt: at(-1, 9, 0),
    lastStatus: 'error',
    sessionKey: 'agent:trends:digest',
  },
  {
    id: 'r-heartbeat',
    name: 'Heartbeat',
    agentId: 'chief',
    enabled: true,
    schedule: 'Every 30 minutes',
    cronExpr: null,
    tz: null,
    scheduleKind: 'every',
    everyMs: 30 * MINUTE,
    system: true,
    nextRunAt: Date.now() + 30 * 60_000,
    lastStatus: 'ok',
    sessionKey: null,
  },
  {
    id: 'r-poll',
    name: 'Check the build queue',
    agentId: 'projects',
    enabled: true,
    schedule: 'Every 2 hours',
    cronExpr: null,
    tz: null,
    scheduleKind: 'every',
    everyMs: 2 * HOUR,
    nextRunAt: Date.now() + 2 * HOUR,
    lastStatus: null,
    sessionKey: null,
  },
  {
    id: 'r-once',
    name: '회의 30분 전 알림 — 분기 계획 리뷰',
    agentId: 'ko-planner',
    enabled: true,
    schedule: describeOnce(at(-2, 14, 30)),
    cronExpr: null,
    tz: null,
    scheduleKind: 'at',
    atMs: at(-2, 14, 30),
    nextRunAt: at(-2, 14, 30),
    lastStatus: null,
    sessionKey: null,
  },
]

const SERVER_BOT: Agent = {
  id: 'ops',
  name: 'Operations',
  emoji: '🛠️',
  title: 'Runs on Classify Server',
  isDefault: false,
  status: 'idle',
  unread: 0,
  activity: null,
}

const SERVER_BOT_KEY = 'agent:ops:main'

function longRoutines(): Routine[] {
  const base = { enabled: true, cronExpr: null, tz: 'Asia/Seoul', lastStatus: null } as const
  const long = [
    {
      name: 'Summarize every unread thread from the partner channels and draft replies for review',
      schedule: 'Weekends at 9:00 AM and Saturdays at 5:30 PM (Asia/Seoul)',
    },
    {
      name: 'Nightly reconciliation of the invoices export against the ledger',
      schedule: 'Every weekday at 11:45 PM (Asia/Seoul)',
    },
  ]
  return ['briefing', 'chief'].flatMap((agentId) =>
    long.map((routine, index) => ({
      ...base,
      ...routine,
      id: `long-${agentId}-${String(index)}`,
      agentId,
      nextRunAt: at(-1, 9, 0),
      lastStatus: index === 0 ? null : ('ok' as const),
      sessionKey: `agent:${agentId}:cron:long-${String(index)}`,
    })),
  )
}

function serverRoutines(): Routine[] {
  const base = {
    agentId: SERVER_BOT.id,
    enabled: true,
    cronExpr: null,
    tz: null,
    lastStatus: null,
    sessionKey: SERVER_BOT_KEY,
  }
  const times = [
    { hour: 8, minute: 0 },
    { hour: 13, minute: 30 },
  ]
  const once = at(-2, 10, 0)
  return [
    {
      ...base,
      id: 'srv-digest',
      name: 'Morning digest',
      schedule: humanSchedule([1, 2, 3, 4, 5], times, 'Asia/Seoul'),
      scheduleKind: 'cron',
      tz: 'Asia/Seoul',
      weekly: { days: [1, 2, 3, 4, 5], times },
      prompt: 'Summarize overnight alerts and the open incidents.',
      nextRunAt: at(-1, 8, 0),
      lastStatus: 'ok',
    },
    {
      ...base,
      id: 'srv-deploys',
      name: 'Check the deploy queue',
      schedule: describeEvery(3 * HOUR),
      scheduleKind: 'every',
      everyMs: 3 * HOUR,
      prompt: 'List deploys stuck for more than 30 minutes.',
      nextRunAt: Date.now() + 2 * HOUR,
      lastStatus: 'error',
    },
    {
      ...base,
      id: 'srv-release',
      name: 'Release notes reminder',
      schedule: describeOnce(once),
      scheduleKind: 'at',
      atMs: once,
      prompt: 'Remind me to send the release notes to the team.',
      nextRunAt: once,
    },
  ]
}

function connectCard(
  text: string,
  timestamp: number,
  connect: Partial<ConnectCard> & Pick<ConnectCard, 'reason'>,
): Message {
  return msg('system', text, timestamp, {
    connect: { plugin: null, connector: null, label: null, connected: false, ...connect },
  })
}

function seedConnectCards(): Message[] {
  return [
    msg('user', 'Find the release checklist and mail it to the school list.', at(2, 9, 10)),
    connectCard('Connect Code hosting', at(2, 9, 11), { reason: 'install', plugin: 'code' }),
    connectCard('Sign in to Notes (personal)', at(2, 9, 12), {
      reason: 'sign-in',
      plugin: 'notes',
      connector: 'notes',
      label: 'personal',
    }),
    connectCard('Allow Mail (school)', at(2, 9, 13), {
      reason: 'permission',
      plugin: 'workspace',
      connector: 'mail',
      label: 'school',
    }),
    connectCard('Sign in to Design (studio)', at(2, 9, 14), {
      reason: 'sign-in',
      plugin: 'design',
      connector: 'design',
      label: 'studio',
    }),
    connectCard('Connected', at(2, 9, 15), {
      reason: 'sign-in',
      plugin: 'notes',
      connector: 'notes',
      label: 'work',
      connected: true,
    }),
  ]
}

const ROUTINE_PROGRESS = ['Checking 2 new mails', 'Writing the briefing']
const ROUTINE_RESULT =
  '**Today**\n\n- Two meetings: design review at 10:00, 1:1 at 15:00.\n- One mail needs a reply before noon.'

function seedServerThread(): Message[] {
  const digestAt = at(0, 8, 0)
  const deploysAt = at(0, 11, 0)
  return [
    ...seedConnectCards(),
    msg(
      'user',
      'Check the deploy queue every three hours and tell me what is stuck.',
      at(1, 17, 40),
    ),
    msg('assistant', 'Done. **Check the deploy queue** runs every 3 hours.', at(1, 17, 41)),
    msg(
      'assistant',
      '**Overnight**\n\n- Two disk alerts on the build runners, both cleared by 03:10.\n- One open incident: search latency, owner on call.\n\nNothing needs you before the 10:00 sync.',
      digestAt + 40 * SECOND,
      { routineLabel: 'Morning digest' },
    ),
    ...[9, 10].map((hour) =>
      msg('system', 'Routine: nothing new', at(0, hour, 0), {
        routineQuiet: { routine: 'srv-digest', name: 'Morning digest' },
      }),
    ),
    msg(
      'assistant',
      'The deploy service did not answer within 30 seconds.',
      deploysAt + 35 * SECOND,
      {
        card: {
          routine: 'srv-deploys',
          name: 'Check the deploy queue',
          error: true,
          steps: [
            {
              ...step('srv-deploys-1', 'web_fetch', 'Read the deploy queue', deploysAt, null),
              status: 'error',
              endedAt: deploysAt + 30 * SECOND,
              output: 'timed out after 30 s',
            },
          ],
        },
      },
    ),
    ...seedDraftCards(deploysAt + 60 * SECOND),
    ...seedChoiceCards(deploysAt + 5 * 60 * SECOND),
    ...seedRunCards(deploysAt + 8 * 60 * SECOND),
    ...seedSecretCards(deploysAt + 12 * 60 * SECOND),
  ]
}

function secretCard(
  name: string,
  timestamp: number,
  outcome: SecretCard['outcome'],
  expiresAt = Date.now() + 10 * MINUTE,
): Message {
  const secret: SecretCard = {
    label: 'Anthropic API key',
    reason: 'To answer with Claude in this chat',
    target: 'account:anthropic/work',
    expiresAt,
    outcome,
  }
  const line = outcome === null ? 'Saves to' : outcome.by === 'saved' ? 'Stored in' : 'Not stored:'
  const text = `${secret.label}\n\n${secret.reason}\n\n${line} ${secret.target}`
  return msg('assistant', text, timestamp, { id: `secret:fake-${name}`, secret })
}

function seedSecretCards(start: number): Message[] {
  return [
    msg('user', 'Use my Anthropic key for this bot.', start),
    secretCard('saved', start + SECOND, { by: 'saved', last4: '7f3a' }),
    secretCard('cancelled', start + 30 * SECOND, { by: 'cancelled' }),
    secretCard('expired', start + 60 * SECOND, null, Date.now() - MINUTE),
    secretCard('error', start + 90 * SECOND, null),
    secretCard('open', start + 120 * SECOND, null),
  ]
}

const CHOICE_OPTIONS: ChoiceCard['options'] = [
  { key: 'A', label: 'Merge #412 first' },
  { key: 'B', label: 'Merge #415 first', description: 'It touches fewer files' },
  { key: 'C', label: 'Wait for CI on both' },
]

function designProposal(
  id: string,
  name: string,
  template: string,
  job: string,
  extra: Partial<DesignProposal> = {},
): DesignProposal {
  return {
    id,
    kind: 'new',
    state: 'proposed',
    name,
    template,
    job,
    notDo: ['Sending mail without asking'],
    teamNames: [],
    projectKeys: [],
    reasons: [`${name} · 12 sessions`, `${name} · mostly bug fixes`, `${name} · CLAUDE.md`],
    skills: ['classify'],
    connectors: ['github'],
    routine: null,
    ...extra,
  }
}

function designCardMessage(): Message {
  const design: DesignCard = {
    origin: 'onboarding',
    packs: [],
    proposals: [
      designProposal('answer-coder', 'Coder', 'coder', 'Fix bugs and ship code.', {
        routine: {
          name: 'Weekly triage',
          schedule: {
            kind: 'weekly',
            days: [1],
            times: [{ hour: 9, minute: 0 }],
            tz: 'UTC',
          },
        },
      }),
      designProposal('answer-writer', 'Writer', 'writer', 'Write docs and release notes.', {
        connectors: [],
      }),
    ],
  }
  return msg(
    'assistant',
    'Designer\n\nCoder — Fix bugs and ship code.\nNot for: Sending mail without asking',
    at(0, 18, 2),
    { design },
  )
}

function updateDesign(
  transcripts: Record<string, Message[]>,
  id: string,
  update: (design: DesignCard) => DesignCard,
): DesignCard | null {
  for (const messages of Object.values(transcripts)) {
    const index = messages.findIndex((message) => message.id === id)
    const current = index < 0 ? undefined : messages[index]?.design
    if (index < 0 || current === undefined) continue
    const next = update(current)
    messages[index] = { ...messages[index], design: next } as Message
    return next
  }
  return null
}

function choiceCard(
  name: string,
  timestamp: number,
  answer: ChoiceCard['answer'],
  question = '하나 골라 주세요',
): Message {
  const choice: ChoiceCard = { question, options: CHOICE_OPTIONS, answer }
  return msg('assistant', choice.question, timestamp, { id: `choice:fake-${name}`, choice })
}

const RUN_COMMAND = 'maru profile write --text "Likes tea"'
const RUN_LONG = `maru profile write --text "${'keep this preference on one line '.repeat(8).trim()}"`

function runCard(
  name: string,
  timestamp: number,
  command: string,
  outcome: RunCard['outcome'],
  reason: string,
  device: string | null = null,
  exec: string | null = null,
): Message {
  const run: RunCard = {
    command,
    reason,
    binding: 'a'.repeat(64),
    approval: `appr-${name}`,
    outcome,
    device,
    exec,
  }
  return msg('assistant', `${reason}\n\n${command}`, timestamp, { id: `run:fake-${name}`, run })
}

const RUN_FAILED_OUTPUT = 'unknown command not-a-command\nRun maru --help to see the commands.'

function runResult(name: string, text: string, timestamp: number): Message {
  return msg('user', text, timestamp, {
    id: `run-result:fake-${name}`,
    runResult: `appr-${name}`,
    display: false,
  })
}

function seedRunCards(start: number): Message[] {
  return [
    msg('user', 'Save that I like tea.', start),
    runCard(
      'ran',
      start + SECOND,
      RUN_COMMAND,
      { by: 'ran', exitCode: 0, output: 'wrote profile', result: 'run-result:fake-ran' },
      'Save a preference',
    ),
    runResult('ran', 'wrote profile', start + 30 * SECOND),
    runCard(
      'failed',
      start + 60 * SECOND,
      'maru not-a-command',
      { by: 'failed', exitCode: 2, output: RUN_FAILED_OUTPUT, result: 'run-result:fake-failed' },
      'Try an unknown command',
    ),
    runResult('failed', RUN_FAILED_OUTPUT, start + 61 * SECOND),
    runCard(
      'pending',
      start + 75 * SECOND,
      'maru profile read',
      { by: 'ran', exitCode: 0, output: 'Likes tea', result: 'run-result:fake-pending' },
      'Read the profile',
    ),
    runCard('dismissed', start + 90 * SECOND, RUN_COMMAND, { by: 'dismissed' }, 'Skip this one'),
    runCard('open', start + 120 * SECOND, RUN_LONG, null, 'Save a long preference'),
    runCard(
      'device',
      start + 150 * SECOND,
      'gh secret set TEST_KEY --env release',
      null,
      'Store the release key',
      'dev-laptop',
    ),
    runCard(
      'running',
      start + 180 * SECOND,
      'gh auth login --web',
      null,
      'Sign in to GitHub',
      'dev-laptop',
      'fake-exec-running',
    ),
    runCard(
      'device-app',
      start + 210 * SECOND,
      'gh auth login --web',
      null,
      'Sign in to GitHub in the app',
      'dev-mac',
    ),
    runCard(
      'device-os',
      start + 240 * SECOND,
      'crontab -l',
      null,
      'List scheduled jobs',
      'dev-mac',
    ),
  ]
}

function seedChoiceCards(start: number): Message[] {
  return [
    msg('user', 'Which pull request should go in first?', start),
    choiceCard('picked', start + SECOND, { by: 'option', key: 'B' }),
    msg('user', 'Merge #415 first', start + 30 * SECOND),
    msg('user', 'And the release branch after that?', start + 60 * SECOND),
    choiceCard('text', start + 61 * SECOND, { by: 'text' }),
    msg('user', 'Hold the release until Monday.', start + 90 * SECOND),
    msg('user', 'Ask me about the three open pull requests.', start + 100 * SECOND),
    choiceCard(
      'several-first',
      start + 101 * SECOND,
      { by: 'option', key: 'A' },
      'Which goes first?',
    ),
    choiceCard('several-second', start + 102 * SECOND, null, 'Which goes second?'),
    choiceCard('several-third', start + 103 * SECOND, null, 'Which goes last?'),
    msg('user', 'One more: the hotfix order?', start + 120 * SECOND),
    choiceCard('open', start + 121 * SECOND, null),
  ]
}

function draftCard(
  approval: string,
  timestamp: number,
  draft: Omit<DraftCard, 'approval'>,
): Message {
  return msg('system', '', timestamp, { id: `draft:${approval}`, draft: { approval, ...draft } })
}

function seedDraftCards(start: number): Message[] {
  const later = Date.now() + 8 * 60_000
  const earlier = start - 60_000
  return [
    msg('user', 'Mail the release checklist to the school list.', start),
    draftCard('fake-draft-mapped', start + SECOND, {
      state: 'pending',
      address: 'mail/school',
      tool: 'send_message',
      review: 'Matches your request to mail the checklist.',
      expiresAt: later,
      arguments: {
        to: 'staff@example.com',
        subject: 'Release checklist for Friday',
        body: 'Hi all,\n\nThe release checklist for Friday is attached. Please tick your items by Thursday noon.\n\nThanks',
      },
      preview: {
        form: 'mapped',
        to: 'staff@example.com',
        subject: 'Release checklist for Friday',
        body: 'Hi all,\n\nThe release checklist for Friday is attached. Please tick your items by Thursday noon.\n\nThanks',
        attachments: ['release-checklist.pdf', 'rollback-plan.md'],
      },
    }),
    draftCard('fake-draft-table', start + 2 * SECOND, {
      state: 'pending',
      address: 'chat/work',
      tool: 'post_reply',
      review: null,
      expiresAt: later,
      preview: {
        form: 'table',
        rows: [
          { name: 'channel', value: 'release' },
          { name: 'text', value: 'The checklist went out to the school list.' },
          { name: 'thread', value: '1712.0042' },
        ],
      },
    }),
    draftCard('fake-draft-table-observed', start + 2 * SECOND + 500, {
      state: 'pending',
      address: 'chat/work',
      tool: 'flow_send_chat_message',
      review: null,
      expiresAt: later,
      preview: {
        form: 'table',
        observed: 'Release team',
        rows: [
          { name: 'roomId', value: 'room-7f3a2c' },
          { name: 'contents', value: 'The release checklist went out to the school list.' },
          { name: 'subject', value: 'Release checklist' },
        ],
      },
    }),
    draftCard('fake-draft-table-tool', start + 2 * SECOND + 800, {
      state: 'pending',
      address: 'chat/work',
      tool: 'flow_send_chat_message',
      review: null,
      expiresAt: later,
      preview: {
        form: 'table',
        rows: [
          { name: 'channelId', value: 'channel-2c9e81' },
          { name: 'text', value: 'Deploy finished at 14:20.' },
        ],
      },
    }),
    draftCard('fake-draft-sent', start + 3 * SECOND, {
      state: 'allowed',
      address: 'mail/default',
      tool: 'send_message',
      review: null,
      expiresAt: later,
      preview: {
        form: 'mapped',
        to: 'team@example.com',
        subject: 'Standup notes',
        body: 'Notes from today are in the shared folder.',
        attachments: [],
      },
    }),
    draftCard('fake-draft-discarded', start + 4 * SECOND, {
      state: 'denied',
      address: 'chat/work',
      tool: 'post_message',
      review: null,
      expiresAt: later,
      preview: { form: 'table', rows: [{ name: 'text', value: 'Deploy is stuck again.' }] },
    }),
    draftCard('fake-draft-expired', start + 5 * SECOND, {
      state: 'pending',
      address: 'mail/school',
      tool: 'send_message',
      review: null,
      expiresAt: earlier,
      preview: {
        form: 'mapped',
        to: 'parents@example.com',
        subject: null,
        body: 'The trip is moved to next week.',
        attachments: [],
      },
    }),
    draftCard('fake-draft-edited', start + 6 * SECOND, {
      state: 'pending',
      address: 'chat/work',
      tool: 'flow_send_chat_message',
      review: 'Matches your request to post the release update.',
      expiresAt: later,
      edited: true,
      arguments: {
        roomId: 'room-7f3a2c',
        contents: 'The release checklist went out to the school list at noon.',
        subject: 'Release checklist',
      },
      preview: {
        form: 'table',
        observed: 'Release team',
        rows: [
          { name: 'roomId', value: 'room-7f3a2c' },
          { name: 'contents', value: 'The release checklist went out to the school list at noon.' },
          { name: 'subject', value: 'Release checklist' },
        ],
      },
    }),
  ]
}

const LONG_THREAD_KEY = 'agent:chief:main'

const FAKE_HANDOFF_ASKS: Record<FakeHandoffKind, string> = {
  one: 'Can you check my essay outline for history class?',
  two: 'Find two recent papers on sleep and memory, and draft a short post for the team blog.',
  auto: 'Here is the feedback on my physics homework. What should I fix first?',
  counting: 'Can you check my essay outline for history class?',
  keep: 'Quick question: is a thesis statement the same as a topic sentence?',
}

const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'].map((id) => ({ id, label: id }))

function demoModel(
  ref: string,
  name: string,
  status: 'current' | 'legacy',
  isNew = false,
): ModelOption {
  return {
    ref,
    name,
    provider: 'anthropic',
    unavailable: null,
    thinkingLevels: LEVELS,
    thinkingDefault: 'medium',
    status,
    ...(isNew ? { isNew: true } : {}),
  }
}

const MODELS: ModelOption[] = [
  demoModel('anthropic/claude-opus-5-5', 'Claude Opus 5.5', 'current', true),
  demoModel('anthropic/claude-sonnet-5-5', 'Claude Sonnet 5.5', 'current'),
  demoModel('anthropic/claude-haiku-5-5', 'Claude Haiku 5.5', 'current'),
  demoModel('anthropic/claude-opus-4-6', 'Claude Opus 4.6', 'legacy'),
]

const SERVER_MODEL_METADATA: Record<string, Partial<ModelOption>> = {
  '@auto/gpt-6.2-sol': {
    contextWindow: 200000,
    images: true,
    tools: true,
    pricing: { input: 2, output: 10 },
    family: 'gpt',
    description: 'Everyday model for chats and apps.',
    releasedAt: '2026-11-15T00:00:00.000Z',
  },
  '@auto/gpt-5-mini': {
    contextWindow: 128000,
    images: false,
    tools: true,
    pricing: { input: 0.4, output: 1.6 },
    family: 'gpt',
    releasedAt: '2026-06-01T00:00:00.000Z',
  },
  '@auto/claude-sonnet': {
    contextWindow: 200000,
    images: true,
    tools: true,
    pricing: { input: 3, output: 15 },
    family: 'claude',
    description: 'Balanced model for coding and writing.',
    releasedAt: '2026-10-01T00:00:00.000Z',
  },
}

const SERVER_MODELS: ModelOption[] = (
  [
    ['@auto/gpt-6.2-sol', 'GPT-6.2 Sol', 'ChatGPT', 'chatgpt', null, 'current', true],
    ['@auto/gpt-5-mini', 'GPT-5 mini', 'ChatGPT', 'chatgpt', null, 'current', false],
    ['@auto/gpt-5', 'GPT-5', 'ChatGPT', 'chatgpt', null, 'current', false],
    ['@auto/gpt-4o', 'GPT-4o', 'ChatGPT', 'chatgpt', null, 'legacy', false],
    ['@auto/claude-opus', 'Claude Opus', 'Claude', 'claude', null, 'current', false],
    ['@auto/claude-sonnet', 'Claude Sonnet', 'Claude', 'claude', null, 'current', false],
    [
      '@auto/gemini-4-neon-high',
      'Gemini 4 Neon (High)',
      'Antigravity',
      'antigravity',
      null,
      'current',
      false,
    ],
    [
      '@auto/gemini-4-hydrogen',
      'Gemini 4 Hydrogen',
      'Antigravity',
      'antigravity',
      null,
      'current',
      false,
    ],
    ['@auto/grok-4.7', 'Grok 4.7', 'Grok Build', 'grok', null, 'current', false],
  ] as const
).map(([ref, short, group, provider, unavailable, status, isNew]) => ({
  ref,
  name: short,
  short,
  group,
  provider,
  unavailable,
  thinkingLevels: LEVELS,
  thinkingDefault: 'medium',
  status,
  ...(isNew ? { isNew: true } : {}),
  ...SERVER_MODEL_METADATA[ref],
}))

const SERVER_ADVANCED_MODELS: ModelOption[] = (
  [
    ['plan/gpt-5-mini', 'GPT-5 mini', 'ChatGPT', 'chatgpt', null, 'current', false],
    ['plan/gpt-5', 'GPT-5', 'ChatGPT', 'chatgpt', null, 'current', true],
    ['plan/gpt-4o', 'GPT-4o', 'ChatGPT', 'chatgpt', null, 'legacy', false],
    [
      'claude-pro/claude-opus',
      'Claude Opus · Claude Pro',
      'Claude subscription · Claude Pro',
      'claude',
      null,
      'current',
      false,
    ],
    [
      'claude-max/claude-sonnet',
      'Claude Sonnet · Claude Max',
      'Claude subscription · Claude Max',
      'claude',
      'Claude Max: signed out',
      'current',
      false,
    ],
    [
      'engine:antigravity/gemini-4-neon-high',
      'Gemini 4 Neon (High)',
      'Antigravity',
      'antigravity',
      null,
      'current',
      false,
    ],
    ['engine:grok/grok-4.7', 'Grok 4.7', 'Grok Build', 'grok', null, 'current', false],
    [
      'backup/claude-sonnet',
      'Claude Sonnet · Anthropic backup',
      'Anthropic API key · Anthropic backup',
      'anthropic',
      null,
      'current',
      false,
    ],
  ] as const
).map(([ref, name, group, provider, unavailable, status, isNew]) => ({
  ref,
  name,
  short: name,
  group,
  provider,
  unavailable,
  thinkingLevels: LEVELS,
  thinkingDefault: 'medium',
  status,
  ...(isNew ? { isNew: true } : {}),
}))

function longThreadHistory(count: number): Message[] {
  const start = at(1, 21, 0) - count * MINUTE
  return Array.from({ length: count }, (_, index) => {
    const pair = Math.floor(index / 2)
    const user = index % 2 === 0
    const pool = user ? LONG_THREAD_QUESTIONS : LONG_THREAD_REPLIES
    return msg(
      user ? 'user' : 'assistant',
      `${pool[pair % pool.length] ?? ''}${user ? ` (#${pair + 1})` : ''}`,
      start + index * MINUTE,
    )
  })
}

function importedChatHistory(): Message[] {
  return [
    msg('user', 'Which venues are still open for the March offsite?', at(6, 10, 2)),
    msg(
      'assistant',
      'Two venues still have the week of March 9 free: the lakeside lodge and the city loft. The lodge fits 24 people.',
      at(6, 10, 3),
    ),
    msg('user', 'Book the lodge and send me the contract.', at(6, 10, 9)),
    msg('assistant', 'Requested the contract. It should arrive by Friday.', at(6, 10, 10)),
    msg('user', 'Summarize the quarterly survey results in three bullets.', at(3, 16, 40)),
    msg(
      'assistant',
      '- Satisfaction rose to 4.3 of 5.\n- Onboarding is the top complaint.\n- Most people want fewer status meetings.',
      at(3, 16, 41),
    ),
  ]
}

export const FAKE_UUID_BOT_ID = 'f4b979ba-4c21-4b6e-8a10-111111111111'

const uuidMentionBots: Agent[] = [
  {
    id: FAKE_UUID_BOT_ID,
    name: 'Field Notes',
    emoji: '📝',
    title: null,
    isDefault: false,
    status: 'idle',
    unread: 0,
    activity: null,
  },
  {
    id: 'brief',
    name: 'Morning brief',
    emoji: '☀️',
    title: null,
    isDefault: false,
    status: 'idle',
    unread: 0,
    activity: null,
  },
]

function fakeBotTasks(serverBot: boolean): TaskModels {
  const base = emptyTaskModels()
  const entry = (account: string | undefined, model: string): ChainEntry =>
    account === undefined ? { model } : { account, model }
  const tier = (
    model: ChainEntry,
    effort: string,
    chain: ChainEntry[],
    followChat = false,
  ): TaskModels['default'] => ({
    model,
    effort,
    chain,
    source: 'auto',
    change: null,
    followChat,
  })
  if (serverBot) {
    return {
      ...base,
      default: tier(entry(undefined, 'gpt-5'), 'medium', [entry(undefined, 'claude-opus')], true),
      fast: tier(entry(undefined, 'gpt-5-mini'), 'low', []),
      standard: tier(entry(undefined, 'claude-sonnet'), 'high', [
        entry(undefined, 'gemini-4-neon-high'),
      ]),
      deep: tier(entry(undefined, 'gpt-6.2-sol'), 'high', [entry(undefined, 'claude-opus')]),
      visual: tier(entry(undefined, 'gemini-4-neon-high'), 'medium', []),
    }
  }
  return {
    ...base,
    default: tier(
      entry('anthropic', 'claude-opus-5-5'),
      'medium',
      [entry('anthropic', 'claude-sonnet-5-5')],
      true,
    ),
    fast: tier(entry('anthropic', 'claude-haiku-5-5'), 'low', []),
    standard: tier(entry('anthropic', 'claude-sonnet-5-5'), 'high', [
      entry('anthropic', 'claude-haiku-5-5'),
    ]),
    deep: tier(entry('anthropic', 'claude-opus-5-5'), 'high', []),
    visual: tier(entry('anthropic', 'claude-sonnet-5-5'), 'medium', []),
  }
}

type FakeAssistantOptions = {
  demo?: boolean
  empty?: boolean
  longThread?: number
  importedHistory?: boolean
  longRoutines?: boolean
  olderPaging?: boolean
  teamThread?: boolean
  teamBotMentions?: boolean
  teamMemoryRow?: boolean
  teamRoutingRow?: boolean
  teamCrowd?: boolean
  teamClassify?: boolean
  teamOrigin?: boolean
  teamModels?: 'mixed' | 'no-seats'
  teamDraft?: boolean
  teamPaused?: boolean
  teamImages?: boolean
  teamImageBase?: string
  teamImageDir?: string
  teamImageCount?: number
  serverBot?: boolean
  server?: ClassifyServerStatus
  rosterCached?: boolean
  workSteps?: boolean
  usageLimit?: boolean
  wideReply?: boolean
  visualizeReply?: boolean
  codeBlocks?: boolean
  lineBreaks?: boolean
  newerKind?: boolean
  filePosts?: boolean
  imageGroups?: boolean
  quietTurns?: boolean
  workerQuiet?: boolean
  fileReply?: boolean
  soulChange?: boolean
  catchUp?: boolean
  replySuggest?: boolean
  handoff?: FakeHandoffKind
  choiceAfterMessage?: boolean
  callRecap?: boolean
  teamCallRecap?: boolean
  designCard?: boolean
  uuidBots?: boolean
  queued?: boolean
  failedSend?: 'retryable' | 'fatal'
  terminalWait?: boolean
  searchSuggestions?: boolean
  exchange?: FakeExchangeKind
  comments?: boolean
  defaultModelRef?: () => string | null
  botModel?: 'tier' | 'overrides'
  serverModels?: 'signed-out' | 'failed'
}

export function createFakeAssistant(options: FakeAssistantOptions = {}): AssistantApi {
  const empty = options.empty === true
  const demoMode = !empty && options.demo === true
  const botList: Agent[] = empty ? [] : demoMode ? [...demoAgents] : [...agents]
  if (!empty && options.uuidBots === true) {
    const chiefIndex = botList.findIndex((agent) => agent.id === 'chief')
    const at = chiefIndex < 0 ? botList.length : chiefIndex + 1
    botList.splice(at, 0, ...uuidMentionBots)
  }
  let routineList: Routine[] = empty ? [] : [...routines]
  if (!empty && options.longRoutines === true) routineList = [...routineList, ...longRoutines()]
  const olderPaging = !empty && options.olderPaging === true
  const pagedCut = new Map<string, number>()
  const longThread = empty ? 0 : Math.max(0, Math.floor(options.longThread ?? 0))
  const teamThread = !empty && (options.teamThread === true || options.teamBotMentions === true)
  const teamImages = !empty && options.teamImages === true
  const serverTeams: ServerTeam[] = []
  const serverBot = !empty && options.serverBot === true
  const seedQueue = !empty && options.queued === true
  const teamRouting: TeamRoutingStatus[] = []
  const reply = longThread > 0 ? LONG_REPLY : REPLY
  const listeners = new Set<(push: AssistantPush) => void>()
  const sessions = empty
    ? []
    : [
        ...seeds.map((seed) => toSession(seed, false)),
        ...briefingSeeds.map((seed) => toSession(seed, true)),
      ]
  const demo = seedPriceCheck(Date.now() - 24 * SECOND)
  let transcripts: Record<string, Message[]> = empty
    ? {}
    : {
        ...seedTranscripts(),
        [PRICES_KEY]: demo.transcript,
        ...Object.fromEntries(demo.children.map((child) => [child.key, child.history])),
      }
  if (serverBot) {
    if (!botList.some((agent) => agent.id === SERVER_BOT.id)) botList.push(SERVER_BOT)
    routineList = [...routineList, ...serverRoutines()]
    transcripts[SERVER_BOT_KEY] = seedServerThread()
    sessions.unshift(
      toSession(
        [SERVER_BOT_KEY, 'Operations', 'The deploy service did not answer.', at(0, 11, 1)],
        false,
      ),
    )
  }
  if (!empty && options.importedHistory === true) {
    transcripts[LONG_THREAD_KEY] = [
      ...importedChatHistory(),
      ...(transcripts[LONG_THREAD_KEY] ?? []),
    ]
  }
  if (longThread > 0) {
    transcripts[LONG_THREAD_KEY] = [
      ...longThreadHistory(longThread),
      ...(transcripts[LONG_THREAD_KEY] ?? []),
    ]
  }
  if (!empty && options.comments === true) {
    const chief = transcripts['agent:chief:main'] ?? []
    const planMessage = chief.find(
      (message) => message.role === 'assistant' && message.text === PLAN,
    )
    if (planMessage) {
      transcripts['agent:chief:main'] = [
        ...chief,
        msg('user', 'Can we move the focus block?', at(0, 8, 55), {
          comments: [
            {
              source: planMessage.id,
              quote: 'Draft the project proposal',
              comment: 'Move this to 10:00',
              occurrence: 0,
              sender: 'Chief of Staff',
            },
            {
              source: planMessage.id,
              quote: 'Replies only, no new threads',
              occurrence: 0,
              sender: 'Chief of Staff',
            },
          ],
        }),
      ]
    }
  }
  if (!empty && options.wideReply === true) {
    transcripts[LONG_THREAD_KEY] = [
      msg('user', 'Can you show a long code line, a wide table, and a long link?', at(0, 18, 2)),
      msg('assistant', WIDE_REPLY, at(0, 18, 3)),
    ]
  }
  if (!empty && options.visualizeReply === true) {
    transcripts[LONG_THREAD_KEY] = [
      msg('user', 'Does the inline visualize card render cleanly?', at(0, 18, 2)),
      msg('assistant', VISUALIZE_REPLY, at(0, 18, 3)),
    ]
  }
  if (!empty && options.codeBlocks === true) {
    transcripts[LONG_THREAD_KEY] = [
      msg('user', 'How do I run the checks and commit the change?', at(0, 18, 2)),
      msg('assistant', CODE_BLOCKS_REPLY, at(0, 18, 3)),
    ]
  }
  if (!empty && options.lineBreaks === true) {
    transcripts[LONG_THREAD_KEY] = [
      msg(
        'user',
        'What: send the launch checklist\nDue: Friday 5 pm\nLink: https://example.com/launch',
        at(0, 18, 2),
      ),
      msg(
        'assistant',
        'What: launch checklist is ready\nDue: Friday 5 pm\nLink: https://example.com/launch/checklist',
        at(0, 18, 3),
      ),
    ]
  }
  if (!empty && options.filePosts === true) {
    transcripts[LONG_THREAD_KEY] = [
      msg('user', 'Send me the four Korean worksheets as PDFs.', at(0, 18, 2)),
      ...FAKE_WORKSHEETS.map((name, index) =>
        msg('assistant', '', at(0, 18, 3) + index * SECOND, {
          attachments: [{ name, mimeType: 'application/pdf', size: 180_000 + index * 12_000 }],
        }),
      ),
      ...quietTurns(at(0, 18, 4)),
    ]
  }
  if (!empty && options.imageGroups === true) {
    transcripts[LONG_THREAD_KEY] = [
      msg('user', 'Send me the screenshots of the new layout.', at(0, 18, 2)),
      msg('assistant', 'Before and after.', at(0, 18, 3), {
        attachments: fakeImageGroup('pair', 2),
      }),
      msg('assistant', 'Dark, light, and compact.', at(0, 18, 4), {
        attachments: fakeImageGroup('trio', 3),
      }),
      msg('assistant', 'All four screens of the flow.', at(0, 18, 5), {
        attachments: fakeImageGroup('group', 4),
      }),
    ]
  }
  if (!empty && options.quietTurns === true) {
    const reported = at(0, 18, 8)
    transcripts[LONG_THREAD_KEY] = [
      msg('user', 'Check the deploy queue when the worker finishes.', at(0, 18, 2)),
      msg('assistant', 'I started a worker on the deploy queue.', at(0, 18, 3)),
      ...quietTurns(at(0, 18, 4)),
      quietStep('turn-reported', reported, reported + 12 * SECOND),
      msg(
        'assistant',
        'The worker finished; two deploys are still waiting.',
        reported + 6 * SECOND,
        {
          progressNote: true,
          serverTurnId: 'turn-reported',
        },
      ),
    ]
  }
  let workerQuietRuns: Run[] = []
  if (!empty && options.workerQuiet === true) {
    const quiet = stoppedQuietSends(at(0, 18, 7) + 46 * SECOND)
    workerQuietRuns = quiet.runs
    transcripts[LONG_THREAD_KEY] = [
      msg('user', 'Merge the viewer fix once the worker is done.', at(0, 18, 3)),
      msg(
        'assistant',
        'Merged the viewer fix. The controls now sit outside the photo.',
        at(0, 18, 7) + 45 * SECOND,
      ),
      ...quiet.steps,
      msg('user', 'Thanks. What is left for the next beta?', at(0, 18, 8) + 7 * SECOND),
    ]
  }
  if (!empty && options.fileReply === true) {
    const turn = 'turn-file-reply'
    const startedAt = at(0, 18, 2)
    const endedAt = startedAt + 48 * SECOND
    transcripts[LONG_THREAD_KEY] = [
      msg('user', 'Make me a worksheet PDF on the history of Korean, with answers.', startedAt),
      msg('tool', '', startedAt + 6 * SECOND, {
        tool: {
          tool: 'shell',
          title: 'Build worksheet PDF',
          input: JSON.stringify({ command: 'python build_worksheet.py --answers' }),
          output: 'wrote 국어-2-국어의변화와발전-문제.pdf (3 pages)',
          status: 'done',
        },
        workTurn: { id: turn, state: 'done', startedAt, endedAt },
      }),
      msg('assistant', 'Building the worksheet and its answer key now.', startedAt + 12 * SECOND, {
        progressNote: true,
        serverTurnId: turn,
      }),
      msg('assistant', '', startedAt + 40 * SECOND, {
        attachments: [
          {
            name: FAKE_WORKSHEETS[0] ?? 'worksheet.pdf',
            mimeType: 'application/pdf',
            size: 184_000,
          },
        ],
        serverTurnId: turn,
      }),
      msg(
        'assistant',
        [
          'The worksheet is ready.',
          '',
          '- 12 questions on 3 pages, from old Korean to the 1933 spelling rules',
          '- Questions 1 to 4 are multiple choice, 5 to 12 ask for a short answer',
          '- The answer key is on the last page, with one line of reasoning per answer',
        ].join('\n'),
        endedAt,
        { serverTurnId: turn },
      ),
    ]
  }
  if (!empty && options.soulChange === true) {
    transcripts[LONG_THREAD_KEY] = [
      msg('user', 'From now on, put the links first in the weekly report.', at(0, 18, 2)),
      msg('system', 'Updated SOUL: How I work', at(0, 18, 3), {
        soul: { bot: 'chief', change: 'soul-2', section: 'how-i-work', status: 'applied' },
      }),
      msg('assistant', 'Got it. Links go first from this week on.', at(0, 18, 4)),
      msg('system', 'SOUL change waits for approval: Where my outputs live', at(0, 18, 5), {
        soul: { bot: 'chief', change: 'soul-3', section: 'outputs', status: 'pending' },
      }),
    ]
  }
  if (!empty && options.catchUp === true) {
    transcripts[LONG_THREAD_KEY] = catchUpThread(at(0, 8, 0))
    const index = sessions.findIndex((session) => session.key === LONG_THREAD_KEY)
    const session = sessions[index]
    if (session) {
      sessions[index] = {
        ...session,
        unread: true,
        unreadCount: 4,
        readSeq: FAKE_CATCH_UP_READ_SEQ,
      }
    }
  }
  if (!empty && options.replySuggest === true) {
    transcripts[LONG_THREAD_KEY] = [
      msg('user', 'Which release should ship first?', at(0, 18, 1), { seq: 1 }),
      msg('assistant', 'Both passed CI. Pick which one ships first.', at(0, 18, 2), { seq: 2 }),
    ]
  }
  if (!empty && options.searchSuggestions === true) {
    transcripts[LONG_THREAD_KEY] = [
      msg('user', 'Is the lakeside lodge big enough for the offsite?', at(0, 18, 2)),
      msg('tool', '', at(0, 18, 2), {
        tool: {
          tool: 'web_search',
          title: 'lakeside lodge offsite capacity',
          input: JSON.stringify({ query: 'lakeside lodge offsite capacity' }),
          output: 'Google answered: the lodge seats 24 in its main hall.',
          status: 'done',
          suggestions: { html: FAKE_SUGGESTIONS_HTML },
        },
      }),
      msg(
        'assistant',
        'Yes. The lodge seats 24 in its main hall, so the whole team fits ([example.com](https://example.com/lodge)).',
        at(0, 18, 3),
      ),
    ]
  }
  if (!empty && options.handoff) {
    const route = FAKE_HANDOFF_ROUTES[options.handoff]
    const text = route.parts.map((part) => `${part.name}: ${part.reason}`).join('\n')
    transcripts[LONG_THREAD_KEY] = [
      msg('user', FAKE_HANDOFF_ASKS[options.handoff], at(0, 18, 2), { id: route.message }),
      msg('system', text, at(0, 18, 3), { route }),
    ]
  }
  if (!empty && options.choiceAfterMessage === true) {
    transcripts[LONG_THREAD_KEY] = [
      msg('user', 'Which pull request should go in first?', at(0, 18, 1)),
      msg(
        'assistant',
        'Both pull requests passed CI. Pick which one should go in first.',
        at(0, 18, 2),
        { progressNote: true },
      ),
      choiceCard('after-message', at(0, 18, 3), null, 'Which pull request should merge first?'),
    ]
  }
  if (!empty && options.designCard === true) {
    transcripts[LONG_THREAD_KEY] = [
      msg('user', 'Design my bots', at(0, 18, 1)),
      designCardMessage(),
    ]
  }
  if (!empty && options.newerKind === true) {
    transcripts[LONG_THREAD_KEY] = [
      msg('user', 'Ask the team where to have lunch on Friday.', at(0, 18, 2)),
      msg('system', 'This needs a newer Classify app. Update Classify.', at(0, 18, 3), {
        newer: true,
      }),
      msg('assistant', 'I started a poll for Friday lunch.', at(0, 18, 4)),
    ]
  }
  const timers = new Map<string, number[]>()
  const overrides = new Map<string, SessionSettings>()
  const chains = new Map<string, { primary: string; fallbacks: string[] }>()
  const botModels = new Map<string, { model?: string; thinkingLevel?: string | null }>()
  const tiers = new Map<string, TaskTierName>()
  const tierBotId = botList.find((agent) => agent.id === 'ops')?.id ?? botList[0]?.id
  if (!empty && options.botModel === 'tier' && tierBotId !== undefined) {
    tiers.set(tierBotId, 'standard')
  }
  const overrideBotId = botList.find((agent) => agent.id === 'ops')?.id ?? botList[0]?.id
  let botOverrides: BotModelConversation[] =
    !empty && options.botModel === 'overrides' && overrideBotId !== undefined
      ? [
          {
            id: 'conv-ops-model',
            sessionKey: `agent:${overrideBotId}:main`,
            kind: 'main',
            model: '@auto/gpt-5-mini',
            effort: null,
          },
          {
            id: 'conv-ops-seat',
            sessionKey: `agent:${overrideBotId}:seat-desk`,
            kind: 'seat',
            model: null,
            effort: 'low',
          },
        ]
      : []
  let tasks = fakeBotTasks(serverBot)
  const defaultPrimaryRef = (agentId: string): string =>
    agentId === SERVER_BOT.id ? '@auto/gpt-5' : (MODELS[0]?.ref ?? '')
  const storedEffort = (agentId: string): string | null | undefined => {
    const change = botModels.get(agentId)
    return change && 'thinkingLevel' in change ? (change.thinkingLevel ?? null) : undefined
  }
  const chainRefsFor = (agentId: string): string[] => {
    const saved = chains.get(agentId)
    if (saved) return [saved.primary, ...saved.fallbacks]
    const stored = botModels.get(agentId)?.model
    if (stored) return [stored]
    if (tiers.has(agentId)) return []
    if (agentId === SERVER_BOT.id) {
      return ['@auto/gpt-5', '@auto/claude-opus', '@auto/gemini-4-neon-high']
    }
    const ref = defaultPrimaryRef(agentId)
    if (ref === '') return []
    const next = MODELS.find((option) => option.ref !== ref)?.ref
    return next === undefined ? [ref] : [ref, next]
  }
  const summaryOf = (agent: Agent): BotModelSummary => {
    const refs = chainRefsFor(agent.id)
    const tier = tiers.get(agent.id) ?? null
    const tierEntries = tier === null ? [] : tierChain(tasks, tier)
    const primary =
      refs.length > 0
        ? (refs[0] ?? null)
        : tierEntries[0] === undefined
          ? null
          : formatModelRef(tierEntries[0])
    return {
      id: agent.id,
      name: agent.name,
      tier,
      primary,
      effort: storedEffort(agent.id) ?? null,
    }
  }
  const agentOfKey = (key: string | null): string | null => {
    if (!key?.startsWith('agent:')) return null
    const end = key.indexOf(':', 6)
    return end > 6 ? key.slice(6, end) : null
  }
  const defaultsFor = (sessionKey: string | null, agentId?: string | null) => {
    const change = botModels.get(agentId ?? agentOfKey(sessionKey) ?? '')
    const base =
      sessionKey === SERVER_BOT_KEY
        ? { model: '@auto/gpt-5', thinkingLevel: 'medium' as string | null }
        : { model: MODELS[0]?.ref ?? null, thinkingLevel: 'medium' as string | null }
    return {
      model: change?.model ?? base.model,
      thinkingLevel:
        change && 'thinkingLevel' in change ? (change.thinkingLevel ?? null) : base.thinkingLevel,
      thinkingLevels: LEVELS,
      permissionMode: 'guarded' as const,
    }
  }
  const serverModelFixture = () => {
    if (options.serverModels === 'signed-out') {
      return {
        models: SERVER_MODELS.map((model) => {
          if (model.ref === '@auto/claude-opus') {
            return { ...model, unavailable: 'Claude Pro: needs sign-in' }
          }
          if (model.ref === '@auto/claude-sonnet') {
            return { ...model, unavailable: 'Claude Max: signed out' }
          }
          return model
        }),
        modelsError: null as string | null,
        modelsNotice: null as string | null,
      }
    }
    if (options.serverModels === 'failed') {
      return {
        models: SERVER_MODELS,
        modelsError: 'Work key: HTTP 401',
        modelsNotice: null as string | null,
      }
    }
    return { models: SERVER_MODELS, modelsError: null, modelsNotice: null }
  }
  const controlsView = (sessionKey: string | null, agentId?: string | null): ControlsView =>
    sessionKey === SERVER_BOT_KEY
      ? {
          ...serverModelFixture(),
          settings: overrides.get(sessionKey) ?? NO_OVERRIDES,
          defaults: defaultsFor(sessionKey, agentId),
        }
      : demoControlsView(sessionKey, agentId)
  const demoControlsView = (sessionKey: string | null, agentId?: string | null): ControlsView => ({
    models: [
      ...MODELS,
      {
        ref: 'example/offline-model',
        name: 'Offline Model',
        unavailable: 'No credentials for this model',
        thinkingLevels: [],
        thinkingDefault: null,
      },
    ],
    settings: (sessionKey && overrides.get(sessionKey)) || NO_OVERRIDES,
    defaults: defaultsFor(sessionKey, agentId),
  })
  const reactions: Record<string, Record<string, Record<string, number>>> = {}
  const chiefPlan = transcripts['agent:chief:main']?.[1]
  if (chiefPlan && options.choiceAfterMessage !== true)
    reactions['agent:chief:main'] = { [chiefPlan.id]: { '👍': 1 } }
  const summaries = (counts: Record<string, number> = {}) =>
    Object.entries(counts).map(([emoji, count]) => ({ emoji, count }))
  let subagents = empty ? [] : demo.subagents
  const researchBattery: Run = {
    runId: 'fake-run-research',
    sessionKey: 'agent:research:battery',
    agentId: 'research',
    state: 'running',
    startedAt: Date.now() - 4 * MINUTE,
    endedAt: null,
    progress: 'Reading: recovery rates by recycling method',
    draft:
      'So far, three approaches dominate: **pyrometallurgy** (smelting), **hydrometallurgy** (leaching), and **direct recycling**, which keeps the cathode structure intact.',
    error: null,
    steps: [],
  }
  let runs: Run[] = empty
    ? []
    : [
        demo.run,
        ...demo.children.map((child) => child.run),
        ...(teamThread ? [] : [researchBattery]),
        ...workerQuietRuns,
        ...(serverBot && options.terminalWait === true
          ? [
              {
                runId: 'fake-run-terminal-wait',
                sessionKey: SERVER_BOT_KEY,
                agentId: SERVER_BOT.id,
                state: 'running' as const,
                startedAt: Date.now() - MINUTE,
                endedAt: null,
                progress: 'Waiting for a terminal answer',
                draft: '',
                error: null,
                steps: [],
              },
            ]
          : []),
        {
          runId: 'fake-run-trends',
          sessionKey: 'agent:trends:digest',
          agentId: 'trends',
          state: 'error',
          startedAt: at(1, 19, 0),
          endedAt: at(1, 19, 2),
          progress: null,
          draft: '',
          error: 'Source feed timed out',
          steps: [],
        },
        {
          runId: 'fake-run-chief',
          sessionKey: 'agent:chief:main',
          agentId: 'chief',
          state: 'done',
          startedAt: at(0, 16, 31),
          endedAt: at(0, 16, 33),
          progress: null,
          draft: '',
          error: null,
          steps: [],
        },
        {
          runId: 'fake-run-brief',
          sessionKey: 'agent:briefing:cron:morning-today',
          agentId: 'briefing',
          state: 'done',
          startedAt: at(0, 7, 29),
          endedAt: at(0, 7, 30),
          progress: null,
          draft: '',
          error: null,
          steps: [],
        },
      ]
  if (teamThread) {
    const groupStartedAt = Date.now() - 3 * SECOND
    const sessionKey = buildTeamSessionKey('chief', 'design-review')
    const sendInput = JSON.stringify({
      agentId: 'research',
      sessionKey: 'agent:research:main',
      message: 'Check contrast for the new layout in light and dark themes.',
      timeoutSeconds: 90,
    })
    const sendTitle = 'Session Send session agent:research:main, agent research, timeout 90'
    const designGroup = {
      id: 'design-review',
      name: 'Design review',
      coordinatorId: 'chief',
      memberIds: ['chief', 'research', 'writing'],
      sessionKey,
      createdAt: at(0, 9, 40),
      updatedAt: at(0, 9, 48),
    }
    const groupMembers = designGroup.memberIds.map((id) => {
      const name = agents.find((candidate) => candidate.id === id)?.name ?? id
      return { id, name, displayName: name }
    })
    seedBotTeams([
      designGroup,
      {
        id: 'desk',
        name: 'Desk',
        coordinatorId: 'chief',
        memberIds: ['chief', 'research'],
        sessionKey: GROUP_THREAD_KEY,
        createdAt: groupStartedAt,
        updatedAt: groupStartedAt,
      },
      {
        id: 'studio',
        name: 'Studio',
        coordinatorId: 'writing',
        memberIds: ['writing', 'research'],
        sessionKey: WRITING_THREAD_KEY,
        createdAt: groupStartedAt - MINUTE,
        updatedAt: groupStartedAt - MINUTE,
      },
      {
        id: 'media-desk',
        name: 'Media desk',
        coordinatorId: 'chief',
        memberIds: ['chief', 'research', 'writing', 'projects', 'briefing', 'literature'],
        sessionKey: buildTeamSessionKey('chief', 'media-desk'),
        createdAt: groupStartedAt - 2 * MINUTE,
        updatedAt: groupStartedAt - 2 * MINUTE,
      },
    ])
    sessions.unshift(
      toSession([GROUP_THREAD_KEY, 'Desk', GROUP_THREAD_DRAFT, groupStartedAt], false),
      toSession(
        [WRITING_THREAD_KEY, 'Studio', WRITING_THREAD_DRAFT, groupStartedAt - MINUTE],
        false,
      ),
    )
    transcripts[WRITING_THREAD_KEY] = [
      msg('user', 'Draft the launch note from the brief.', groupStartedAt - 3 * MINUTE),
    ]
    runs.unshift({
      runId: 'fake-run-group-studio',
      sessionKey: WRITING_THREAD_KEY,
      agentId: 'writing',
      state: 'running',
      startedAt: groupStartedAt - 2 * MINUTE,
      endedAt: null,
      progress: null,
      draft: WRITING_THREAD_DRAFT,
      error: null,
      steps: [
        {
          id: 'fake-step-group-studio-1',
          tool: 'memory_search',
          title: 'Read launch brief',
          status: 'done',
          startedAt: groupStartedAt - 2 * MINUTE,
          endedAt: groupStartedAt - MINUTE,
          input: '{"query":"launch brief"}',
          output: 'brief.md',
        },
      ],
    })
    transcripts[GROUP_THREAD_KEY] = [
      msg('user', 'What did we decide about the shared notes?', groupStartedAt - 2 * MINUTE),
    ]
    runs.unshift({
      runId: 'fake-run-group-desk',
      sessionKey: GROUP_THREAD_KEY,
      agentId: 'chief',
      state: 'running',
      startedAt: groupStartedAt,
      endedAt: null,
      progress: 'Search shared notes',
      draft: GROUP_THREAD_DRAFT,
      error: null,
      steps: [
        {
          id: 'fake-step-group-desk-1',
          tool: 'memory_search',
          title: 'Search shared notes',
          status: 'running',
          startedAt: groupStartedAt,
          endedAt: null,
          input: '{"query":"shared notes decision"}',
          output: null,
        },
      ],
    })
    sessions.push(
      toSession(
        [
          sessionKey,
          'Design review',
          'Both themes clear 4.5:1 on body text and 3:1 on avatars.',
          at(0, 9, 48),
        ],
        false,
      ),
    )
    const arrivalOrder = [
      msg('user', 'Please review the layout.', at(0, 9, 40)),
      msg('assistant', 'Writing checked the structure.', at(0, 9, 45)),
      msg('tool', sendTitle, at(0, 9, 44), {
        tool: {
          tool: 'sessions_send',
          title: sendTitle,
          input: sendInput,
          output: 'done',
        },
      }),
      msg(
        'user',
        '[Inter-session message] sourceSession=agent:writing:main sourceTool=sessions_send\nStructure is clear.',
        at(0, 9, 44),
        {
          provenance: {
            kind: 'inter_session',
            sourceSessionKey: 'agent:writing:main',
            sourceTool: 'sessions_send',
          },
        },
      ),
    ]
    const pausedPlan = options.teamPaused === true
    transcripts[sessionKey] = [
      ...arrivalOrder,
      ...(pausedPlan
        ? [
            msg('user', 'Check the contrast notes and draft the follow-up.', at(0, 9, 46), {
              id: 'fake-team-paused-plan',
              team: { conversation: designGroup.id, post: 'fake-team-paused-plan', turn: null },
              teamPlan: {
                answerer: 'chief',
                state: 'paused',
                source: 'leader',
                pausedAt: new Date(at(0, 9, 46)).toISOString(),
                steps: [
                  {
                    id: 'contrast',
                    bot: 'research',
                    task: 'Check the contrast notes',
                    after: [],
                    state: 'done',
                  },
                  {
                    id: 'follow-up',
                    bot: 'writing',
                    task: 'Draft the follow-up',
                    after: ['contrast'],
                    state: 'blocked',
                    resume: 'Waiting for your reply',
                  },
                ],
              },
            }),
          ]
        : []),
      ...(options.teamBotMentions === true ? teamBotExchangeMessages() : []),
      ...(options.teamMemoryRow
        ? [
            msg(
              'system',
              'Research added a team rule: Workers commit once per step.',
              at(0, 9, 49),
              {
                teamMemory: {
                  team: designGroup.id,
                  op: 'add',
                  before: null,
                  after: 'Workers commit once per step.',
                  undone: false,
                },
              },
            ),
          ]
        : []),
      ...(options.teamRoutingRow
        ? [
            msg(
              'system',
              'Learned a routing rule: Posts like "upload a beta" are answered by Classify Release',
              at(0, 9, 50),
              {
                teamRouting: {
                  team: designGroup.id,
                  op: 'learn',
                  before: [],
                  after: [{ about: 'upload a beta', bot: 'maru-release', learned: true }],
                  undone: false,
                },
              },
            ),
            msg(
              'system',
              'Scout added a routing rule: Posts like "invoice questions" are answered by Ada',
              at(0, 9, 51),
              {
                teamRouting: {
                  team: designGroup.id,
                  op: 'add',
                  before: [],
                  after: [{ about: 'invoice questions', bot: 'ada', learned: false }],
                  undone: false,
                },
              },
            ),
          ]
        : []),
    ]
    transcripts['agent:research:main'] = [
      msg(
        'user',
        withDirectTeamPreamble(
          designGroup,
          groupMembers,
          'post-contrast',
          '@Research check contrast in light and dark themes.',
        ),
        at(0, 9, 47),
      ),
      msg('assistant', 'Both themes clear 4.5:1 on body text and 3:1 on avatars.', at(0, 9, 48)),
    ]
    if (options.comments === true) {
      const rows = transcripts[sessionKey] ?? []
      const source = rows.find(
        (message) => message.role === 'assistant' && message.text.trim() !== '',
      )
      if (source) {
        transcripts[sessionKey] = [
          ...rows,
          msg('user', 'Can you expand on the structure?', at(0, 9, 52), {
            comments: [
              {
                source: source.id,
                quote: 'Writing checked the structure.',
                comment: 'Which structure?',
                occurrence: 0,
                sender: 'Writing',
              },
            ],
          }),
        ]
      }
    }
    runs.push({
      runId: 'fake-run-group-design',
      sessionKey,
      agentId: 'chief',
      state: 'running',
      startedAt: Date.now() - 20 * SECOND,
      endedAt: null,
      progress: 'Thinking…',
      draft: '',
      error: null,
      steps: [
        {
          id: 'group-send-research',
          tool: 'sessions_send',
          title: sendTitle,
          status: 'done',
          startedAt: at(0, 9, 45),
          endedAt: at(0, 9, 45),
          input: sendInput,
          output: 'done',
        },
      ],
    })
    if (options.teamCrowd === true) {
      const desk = runs.find((run) => run.runId === 'fake-run-group-desk')
      if (desk) Object.assign(desk, { progress: null, draft: '', steps: [] })
      const member = (agentId: string, draft: string): Run => ({
        runId: `fake-run-crowd-${agentId}`,
        sessionKey: `agent:${agentId}:main`,
        agentId,
        state: 'running',
        startedAt: groupStartedAt,
        endedAt: null,
        progress: null,
        draft,
        error: null,
        steps: [],
      })
      runs.push(member('research', ''), member('writing', 'Here is a first pass at the copy.'))
    }
    const launchDesk = launchDeskFixture(options.teamOrigin === true)
    if (options.teamClassify === true) {
      teamRouting.push({
        sessionKey: launchDesk.team.sessionKey,
        post: 'classify-post',
        bot: launchDesk.team.coordinatorId,
      })
    }
    serverTeams.push(launchDesk.team)
    sessions.push({ ...toSession(launchDesk.session, true), unreadCount: 2 })
    Object.assign(transcripts, launchDesk.transcripts)
    if (options.teamCallRecap === true) {
      const endedAt = Date.now()
      const startedAt = endedAt - 18_000
      transcripts[launchDesk.team.sessionKey] = [
        ...(transcripts[launchDesk.team.sessionKey] ?? []),
        msg('assistant', '', endedAt, {
          voiceCall: {
            callId: 'call-team-synthetic-1',
            startedAt,
            endedAt,
            durationSeconds: 18,
            durationMs: 18_000,
            transcript: [
              { role: 'user', text: 'What is on the launch checklist?', at: startedAt },
              {
                role: 'assistant',
                text: 'The launch note is drafted. The lead format is still open.',
                at: startedAt + 4_000,
              },
            ],
          },
        }),
      ]
    }
    const releaseDesk = releaseDeskFixture(options.teamDraft === true)
    if (options.teamModels === 'no-seats') {
      const { seatKeys: _seatKeys, ...noSeats } = releaseDesk.team
      serverTeams.push(noSeats)
    } else {
      serverTeams.push(releaseDesk.team)
    }
    if (options.teamModels === 'mixed') {
      overrides.set(releaseDesk.team.sessionKey, {
        ...NO_OVERRIDES,
        model: 'anthropic/claude-sonnet-5-5',
        thinkingLevel: 'high',
      })
    }
    sessions.push(toSession(releaseDesk.session, true))
    Object.assign(transcripts, releaseDesk.transcripts)
  }
  if (teamImages) {
    const id = 'media-desk'
    const sessionKey = buildTeamSessionKey('chief', id)
    const memberIds = ['chief', 'research', 'writing', 'study', 'projects', 'trends']
    const startedAt = Date.now() - 70 * MINUTE
    const group = {
      id,
      name: 'Media desk',
      coordinatorId: 'chief',
      memberIds,
      sessionKey,
      createdAt: startedAt - 2 * HOUR,
      updatedAt: startedAt + 45 * MINUTE,
    }
    seedBotTeams([group])
    sessions.unshift(
      toSession(
        [sessionKey, 'Media desk', 'The latest captures from every bot.', startedAt + 45 * MINUTE],
        false,
      ),
    )
    const base = options.teamImageBase?.replace(/\/+$/, '') ?? null
    const dir = options.teamImageDir?.replace(/\/+$/, '') ?? null
    const imageLimit =
      options.teamImageCount === undefined
        ? Number.POSITIVE_INFINITY
        : Math.max(0, Math.floor(options.teamImageCount))
    let imageCount = 0
    const imageAttachment = (): AttachmentInfo => {
      imageCount += 1
      const name = `capture-${String(imageCount).padStart(2, '0')}.png`
      const [bg, card, accent, ink] =
        FAKE_GROUP_PALETTES[imageCount % FAKE_GROUP_PALETTES.length] ?? FAKE_GROUP_PALETTES[0]
      const alt = `Synthetic capture ${String(imageCount)}`
      if (base) {
        return {
          name,
          mimeType: 'image/png',
          size: 1_600_000 + imageCount * 12_000,
          url: `${base}/${name}`,
          alt,
        }
      }
      if (dir) {
        return {
          name,
          mimeType: 'image/png',
          size: 1_600_000 + imageCount * 12_000,
          localPath: `${dir}/${name}`,
          alt,
        }
      }
      return {
        name,
        mimeType: 'image/svg+xml',
        size: 30_000 + imageCount * 2_400,
        url: syntheticPreviewSvg(800, 520, bg, card, accent, ink, name),
        alt,
      }
    }
    const takeImages = (count: number): AttachmentInfo[] => {
      const take = Math.max(0, Math.min(count, imageLimit - imageCount))
      return Array.from({ length: take }, () => imageAttachment())
    }
    const groupMessages: Message[] = [
      msg('user', 'Share the latest captures from every bot in this thread.', startedAt),
      msg('assistant', 'Starting with the shared review board.', startedAt + 2 * SECOND, {
        attachments: takeImages(2),
      }),
      msg('user', 'Add the per-bot captures as they come in.', startedAt + 20 * SECOND),
      msg('assistant', 'Here is the second board from the review.', startedAt + 24 * SECOND, {
        attachments: takeImages(1),
      }),
    ]
    transcripts[sessionKey] = groupMessages
    const memberMessages: Record<string, string[]> = {
      research: ['Especially the light theme numbers.', 'And the empty state.'],
      writing: ['Here is the copy pass.', 'One more shot from the outline.'],
      study: ['The contrast table is ready.', 'Added the dark row.'],
      projects: ['Three boards from the backlog.', 'The fourth board finishes the set.'],
      trends: ['The trend chart is refreshed.', 'And the weekly summary view.'],
    }
    let atSeconds = 6
    for (const [agentId, entries] of Object.entries(memberMessages)) {
      const memberKey = `agent:${agentId}:main`
      transcripts[memberKey] = entries.map((text, index) => {
        atSeconds += 4
        return msg('assistant', text, startedAt + atSeconds * SECOND, {
          attachments: takeImages(index === 0 ? 2 : 1),
        })
      })
    }
  }
  if (!empty && options.workSteps === true) {
    const fixture = workStepsFixture(Date.now())
    botList.push(...fixture.agents)
    sessions.push(...fixture.sessions)
    Object.assign(transcripts, fixture.transcripts)
    runs.push(...fixture.runs)
    subagents = [...subagents, ...fixture.subagents]
  }
  if (!empty && options.callRecap === true) {
    const endedAt = Date.now()
    const startedAt = endedAt - 18_000
    transcripts['agent:chief:main'] = [
      ...(transcripts['agent:chief:main'] ?? []),
      msg('assistant', '', endedAt, {
        voiceCall: {
          callId: 'call-synthetic-1',
          durationMs: 18_000,
          transcript: [
            { role: 'user', text: 'What is on my calendar today?', at: startedAt },
            {
              role: 'assistant',
              text: 'You have a design review at 10 and lunch at noon.',
              at: startedAt + 4_000,
            },
            { role: 'user', text: 'Move lunch to 12:30.', at: startedAt + 8_000 },
            { role: 'assistant', text: 'Done. Lunch is at 12:30.', at: startedAt + 12_000 },
          ],
        },
      }),
    ]
  }
  const liveExchange =
    !empty && options.exchange !== undefined ? liveExchangeFixture(Date.now()) : null
  if (liveExchange) {
    transcripts['agent:writing:main'] = liveExchange.messages
    runs.push(liveExchange.run)
  }
  let endingExchange = options.exchange === 'ending' ? liveExchange : null
  if (!empty && options.usageLimit === true) {
    const fixture = usageLimitFixture(Date.now())
    botList.push(...fixture.agents)
    sessions.push(...fixture.sessions)
    Object.assign(transcripts, fixture.transcripts)
  }

  if (demoMode) {
    const fixture = demoFixture(Date.now())
    sessions.length = 0
    sessions.push(...fixture.sessions.map((seed) => toSession(seed, false)))
    transcripts = fixture.transcripts
    routineList = []
    runs = []
    seedBotTeams(demoTeams(Date.now()))
  }

  const emit = (push: AssistantPush) => {
    for (const listener of listeners) listener(push)
  }
  const index = (): AssistantIndex => ({
    agents: [...botList],
    sessions: [...sessions],
    routines: [...routineList],
    server: options.server ?? { kind: 'connected' },
    ...(serverTeams.length > 0 ? { serverTeams: [...serverTeams] } : {}),
    ...(options.rosterCached ? { rosterCached: true } : {}),
  })
  const setRun = (run: Run) => {
    runs = [...runs.filter((existing) => existing.runId !== run.runId), run]
    emit({ type: 'run', run })
  }
  const later = (sessionKey: string, delay: number, action: () => void) => {
    const timer = window.setTimeout(action, delay)
    timers.set(sessionKey, [...(timers.get(sessionKey) ?? []), timer])
  }
  const append = (sessionKey: string, message: Message) => {
    transcripts[sessionKey] = [...(transcripts[sessionKey] ?? []), message]
    emit({ type: 'message', sessionKey, message })
  }
  const setSubagent = (subagent: Subagent) => {
    subagents = subagents.map((existing) =>
      existing.sessionKey === subagent.sessionKey ? subagent : existing,
    )
    emit({ type: 'subagent', subagent })
  }
  const isChild = (sessionKey: string) =>
    subagents.some((subagent) => subagent.sessionKey === sessionKey)
  const finishChild = ({ key, child, run }: (typeof demo.children)[number]) => {
    const endedAt = Date.now()
    const steps = run.steps.map((candidate) =>
      candidate.status === 'running'
        ? { ...candidate, status: 'done' as const, endedAt, output: child.listings }
        : candidate,
    )
    append(key, msg('assistant', child.reply, endedAt))
    setRun({ ...run, state: 'done', endedAt, progress: null, steps })
    const subagent = subagents.find((candidate) => candidate.sessionKey === key)
    if (subagent) setSubagent({ ...subagent, state: 'done', activity: 'Reported back', endedAt })
  }
  const [first] = demo.children
  if (!empty && first) later(first.key, 8 * SECOND, () => finishChild(first))

  const touch = (sessionKey: string, title: string, preview: string) => {
    const position = sessions.findIndex((session) => session.key === sessionKey)
    const existing = sessions[position]
    if (existing) sessions[position] = { ...existing, preview, updatedAt: Date.now() }
    else sessions.unshift(toSession([sessionKey, title, preview, Date.now()], false))
    emit({ type: 'index', index: index() })
  }

  const abortRun = async (sessionKey: string) => {
    for (const timer of timers.get(sessionKey) ?? []) window.clearTimeout(timer)
    timers.delete(sessionKey)
    const active = runs.find((run) => run.sessionKey === sessionKey && run.state === 'running')
    if (active) {
      setRun({
        ...active,
        state: 'aborted',
        endedAt: Date.now(),
        progress: null,
        ...(!isChild(sessionKey) ? { stoppedWhileRunning: true } : {}),
      })
    }
    const subagent = subagents.find((candidate) => candidate.sessionKey === sessionKey)
    if (subagent?.state === 'running') {
      setSubagent({ ...subagent, state: 'aborted', activity: 'Stopped', endedAt: Date.now() })
    }
  }

  const heldUploads = new Map<string, (result: ServerMediaUpload) => void>()
  let fakeMedia = 0
  let fakePackReads = 0
  let fakeWeekly: { enabled: boolean; lastRunAt: string | null; nextRunAt: string | null } = {
    enabled: true,
    lastRunAt: '2026-12-08T05:00:00.000Z',
    nextRunAt: '2026-12-15T05:00:00.000Z',
  }

  const queues: Record<string, QueuedMessage[]> = seedQueue
    ? {
        'agent:research:main': [
          {
            turnId: 'fake-queued-1',
            messageId: 'fake-queued-message-1',
            text: 'Also compare the two battery papers from last week.',
          },
          {
            turnId: 'fake-queued-2',
            messageId: 'fake-queued-message-2',
            text: 'Then draft a short summary I can send to the team,\nwith the open questions at the end.',
          },
          {
            turnId: 'fake-queued-3',
            messageId: 'fake-queued-message-3',
            text: 'Skip the charts for now.',
          },
        ],
        ...(teamThread ? { [GROUP_THREAD_KEY]: seedTeamWaiting() } : {}),
      }
    : {}
  function seedTeamWaiting(): QueuedMessage[] {
    const text = '@Research can you check the contrast numbers too?'
    const messageId = 'fake-team-waiting-post'
    transcripts[GROUP_THREAD_KEY] = [
      ...(transcripts[GROUP_THREAD_KEY] ?? []),
      msg('user', text, Date.now() - SECOND, { id: messageId }),
    ]
    return [{ turnId: 'fake-team-waiting-turn', messageId, text, waitingFor: 'chief' }]
  }
  let queuedTurns = 0
  let pendingFailedSend = options.failedSend
  const emitQueue = (sessionKey: string) =>
    emit({ type: 'queue', sessionKey, items: [...(queues[sessionKey] ?? [])] })
  const working = (sessionKey: string) =>
    runs.some((run) => run.sessionKey === sessionKey && run.state === 'running' && !run.routine)
  const commentSender = (sourceSessionKey: string, message: Message): string | null => {
    if (message.role === 'user') return 'You'
    const explicit = message.senderName?.trim()
    if (explicit) return explicit
    const agentId = sourceSessionKey.split(':')[1] ?? 'chief'
    return botList.find((agent) => agent.id === agentId)?.name ?? null
  }
  const findCommentSource = (
    sessionKey: string,
    history: readonly Message[],
    id: string,
  ): { message: Message; sessionKey: string } | undefined => {
    const own = history.find((message) => message.id === id)
    if (own) return { message: own, sessionKey }
    if (!isTeamSessionKey(sessionKey)) return undefined
    for (const [key, rows] of Object.entries(transcripts)) {
      if (key === sessionKey) continue
      const found = rows.find((message) => message.id === id)
      if (found) return { message: found, sessionKey: key }
    }
    return undefined
  }
  const resolveFakeComments = (
    sessionKey: string,
    history: readonly Message[],
    inputs: readonly CommentInput[] | undefined,
    existing: readonly CommentRef[],
  ): CommentRef[] | null => {
    if (inputs === undefined) return [...existing]
    if (inputs.length > MESSAGE_COMMENTS_MAX) return null
    const resolved: CommentRef[] = []
    for (const input of inputs) {
      const quote = input.quote.trim()
      if (!quote || quote.length > COMMENT_QUOTE_MAX) return null
      const comment = input.comment?.trim() ?? ''
      if (comment.length > COMMENT_TEXT_MAX) return null
      const occurrence = input.occurrence ?? 0
      if (!Number.isInteger(occurrence) || occurrence < 0) return null
      const found = findCommentSource(sessionKey, history, input.source)
      if (!found) return null
      const { message } = found
      if ((message.role !== 'user' && message.role !== 'assistant') || message.text.trim() === '') {
        return null
      }
      resolved.push({
        source: input.source,
        quote,
        ...(comment ? { comment } : {}),
        occurrence,
        sender: commentSender(found.sessionKey, message),
      })
    }
    return resolved
  }
  const fakeQuote = (sessionKey: string, history: readonly Message[], id?: string) => {
    if (!id) return {}
    const source = findCommentSource(sessionKey, history, id)
    if (!source) return {}
    return {
      replyTo: {
        id,
        text: source.message.text,
        sender: commentSender(source.sessionKey, source.message),
      },
    }
  }
  const enqueue = (input: SendInput): SendResult => {
    const turnId = `fake-queued-turn-${String(++queuedTurns)}`
    const messageId = input.clientKey ?? `fake-queued-message-${String(queuedTurns)}`
    const history = transcripts[input.sessionKey] ?? []
    const comments = resolveFakeComments(input.sessionKey, history, input.comments, [])
    if (comments === null) return { ok: false, error: 'The comment could not be saved.' }
    if (
      input.comments !== undefined &&
      input.text.trim() === '' &&
      !comments.some((item) => item.comment)
    ) {
      return { ok: false, error: 'Add a comment or some text.' }
    }
    append(
      input.sessionKey,
      msg('user', input.text, Date.now(), {
        id: messageId,
        ...fakeQuote(input.sessionKey, history, input.replyToId),
        ...(comments.length > 0 ? { comments } : {}),
      }),
    )
    queues[input.sessionKey] = [
      ...(queues[input.sessionKey] ?? []),
      { turnId, messageId, text: input.text },
    ]
    emitQueue(input.sessionKey)
    return { ok: true, runId: turnId }
  }
  const startNext = (sessionKey: string) => {
    const [next, ...rest] = queues[sessionKey] ?? []
    if (!next) return
    queues[sessionKey] = rest
    emitQueue(sessionKey)
    void start({ sessionKey, text: next.text, attachments: [] }, true)
  }
  const start = async (
    {
      sessionKey,
      text,
      attachments,
      replyToId,
      replaceId,
      clientKey,
      comments: commentInputs,
    }: SendInput,
    queued = false,
  ): Promise<SendResult> => {
    const runId = `fake-run-${Date.now()}`
    const agentId = sessionKey.split(':')[1] ?? 'chief'
    const history = transcripts[sessionKey] ?? []
    const replaced = replaceId ? history.findIndex((message) => message.id === replaceId) : -1
    if (replaceId && replaced < 0) return { ok: false, error: 'message entry not found' }
    const existingMessage = replaced >= 0 ? history[replaced] : undefined
    const existingComments = existingMessage?.comments ?? []
    const resolvedComments = queued
      ? []
      : resolveFakeComments(sessionKey, history, commentInputs, existingComments)
    if (resolvedComments === null) return { ok: false, error: 'The comment could not be saved.' }
    if (
      !queued &&
      (commentInputs !== undefined || existingComments.length > 0) &&
      text.trim() === '' &&
      !resolvedComments.some((item) => item.comment)
    ) {
      return { ok: false, error: 'Add a comment or some text.' }
    }
    if (replaced >= 0) transcripts[sessionKey] = history.slice(0, replaced)
    if (!queued) {
      append(
        sessionKey,
        msg('user', text, Date.now(), {
          serverTurnId: runId,
          ...(clientKey ? { id: clientKey } : {}),
          attachments: attachments.map((file) => ({
            name: file.name,
            mimeType: file.type,
            size: file.size,
          })),
          ...fakeQuote(sessionKey, history, replyToId),
          ...(resolvedComments.length > 0 ? { comments: resolvedComments } : {}),
        }),
      )
    }
    const title = text.split(/\s+/).slice(0, 5).join(' ') || 'New chat'
    const child = isChild(sessionKey)
    if (!child)
      touch(
        sessionKey,
        title,
        text ||
          resolvedComments[0]?.comment ||
          resolvedComments[0]?.quote ||
          attachments[0]?.name ||
          'Attachment',
      )
    if (options.usageLimit && agentId === 'limits') {
      later(sessionKey, 300, () =>
        append(
          sessionKey,
          msg('assistant', '', Date.now(), {
            error: true,
            failure: {
              error: 'The provider request failed.',
              model: 'Test model',
              turnId: runId,
            },
          }),
        ),
      )
      return { ok: true as const, runId }
    }
    const startedAt = Date.now()
    const base: Run = {
      runId,
      sessionKey,
      agentId,
      state: 'running',
      startedAt,
      endedAt: null,
      progress: 'Thinking…',
      draft: '',
      error: null,
      steps: [],
    }
    const answer = demoMode ? DEMO_TURN.reply : reply
    const stepCount = demoMode ? DEMO_TURN.stepCount : 0
    const steps = demoSteps(startedAt, stepCount, false)
    const writeAt = 1600 + stepCount * DEMO_STEP_MS
    later(sessionKey, 300, () => setRun(base))
    if (stepCount === 0)
      later(sessionKey, 1200, () => setRun({ ...base, progress: 'Checking notes' }))
    for (let count = 1; count <= stepCount; count += 1) {
      const shown = demoSteps(startedAt, count, true)
      later(sessionKey, 300 + count * DEMO_STEP_MS, () =>
        setRun({ ...base, progress: shown.at(-1)?.title ?? null, steps: shown }),
      )
    }
    const words = answer.split(' ')
    words.forEach((_, index) => {
      later(sessionKey, writeAt + index * 45, () =>
        setRun({
          ...base,
          progress: 'Writing reply',
          draft: words.slice(0, index + 1).join(' '),
          steps,
        }),
      )
    })
    later(sessionKey, writeAt + 200 + words.length * 45, () => {
      append(sessionKey, msg('assistant', answer, Date.now()))
      setRun({ ...base, state: 'done', endedAt: Date.now(), progress: null, draft: answer, steps })
      if (!child)
        touch(sessionKey, title, demoMode ? DEMO_TURN.preview : 'Got it. This is fake mode.')
      startNext(sessionKey)
    })
    return { ok: true, runId }
  }

  return {
    async upload({ upload, source }, onProgress) {
      const name =
        source.kind === 'bytes' ? source.name : (source.path.split(/[\\/]/).pop() ?? 'file')
      const size = source.kind === 'bytes' ? source.data.byteLength : 0
      if (name.startsWith(FAKE_UPLOAD_FAIL_PREFIX)) {
        onProgress({ upload, sent: Math.floor(size / 3), total: size })
        return {
          ok: false,
          error: t('composer.upload.refused', { name, reason: FAKE_UPLOAD_FAIL_REASON }),
        }
      }
      if (name.startsWith(FAKE_UPLOAD_HOLD_PREFIX)) {
        onProgress({ upload, sent: Math.floor(size * 0.42), total: size })
        return new Promise((resolve) => heldUploads.set(upload, resolve))
      }
      onProgress({ upload, sent: size, total: size })
      fakeMedia += 1
      const media = fakeMedia.toString(16).padStart(64, '0')
      return { ok: true, attachment: { media, name, type: source.mimeType, size } }
    },
    async cancelUpload(upload) {
      const resolve = heldUploads.get(upload)
      heldUploads.delete(upload)
      resolve?.({ ok: false, error: 'cancelled' })
    },
    async snapshot() {
      return { index: index(), runs, subagents, routing: teamRouting }
    },
    async noteOpen(sessionKey) {
      if (!sessionKey) return
      const session = sessions.find((candidate) => candidate.key === sessionKey)
      if (!session?.unread) return
      sessions.splice(sessions.indexOf(session), 1, { ...session, unread: false, unreadCount: 0 })
      window.setTimeout(() => emit({ type: 'index', index: index() }), 0)
    },
    async openSession(sessionKey) {
      if (!sessionKey) return []
      if (endingExchange && sessionKey === endingExchange.run.sessionKey) {
        const ending = endingExchange
        endingExchange = null
        later(sessionKey, 2500, () => {
          const done = ending.finish(Date.now())
          append(sessionKey, done.message)
          setRun(done.run)
        })
      }
      if (queues[sessionKey]?.length) window.setTimeout(() => emitQueue(sessionKey), 0)
      const session = sessions.find((candidate) => candidate.key === sessionKey)
      if (session?.unread) {
        sessions.splice(sessions.indexOf(session), 1, { ...session, unread: false, unreadCount: 0 })
        window.setTimeout(() => emit({ type: 'index', index: index() }), 0)
      }
      if (session && !transcripts[sessionKey]) {
        const reply = msg('assistant', session.preview, session.updatedAt)
        transcripts[sessionKey] = session.briefing
          ? [reply]
          : [
              msg('user', `Can you help with “${session.title}”?`, session.updatedAt - 4 * MINUTE),
              reply,
            ]
      }
      const opened = transcripts[sessionKey] ?? []
      if (olderPaging && opened.length > 60) {
        pagedCut.set(sessionKey, opened.length - 20)
        return { messages: opened.slice(-20), hasMore: true }
      }
      return opened
    },
    async loadOlder(sessionKey) {
      await new Promise((resolve) => window.setTimeout(resolve, 400))
      const cut = pagedCut.get(sessionKey) ?? 0
      pagedCut.delete(sessionKey)
      return { messages: (transcripts[sessionKey] ?? []).slice(0, cut), hasMore: false }
    },
    async searchMessages({ query, agentId }) {
      const words = query.toLowerCase().split(/\s+/u).filter(Boolean)
      const hits = Object.entries(transcripts).flatMap(([sessionKey, rows]) => {
        const agent = botList.find((candidate) => sessionKey.startsWith(`agent:${candidate.id}:`))
        if (!agent || (agentId && agent.id !== agentId)) return []
        return rows.flatMap((row, seq) =>
          row.text && words.every((word) => row.text.toLowerCase().includes(word))
            ? [
                {
                  id: row.id,
                  sessionKey,
                  agentId: agent.id,
                  seq: seq + 1,
                  timestamp: row.timestamp,
                  snippet: row.text
                    .slice(0, 120)
                    .replace(new RegExp(`(${words[0] ?? ''})`, 'iu'), '«$1»'),
                },
              ]
            : [],
        )
      })
      return { ok: true as const, hits: hits.slice(0, 20) }
    },
    async readSession(sessionKey) {
      return transcripts[sessionKey] ?? []
    },
    async send(input) {
      if (pendingFailedSend) {
        const mode = pendingFailedSend
        pendingFailedSend = undefined
        if (mode === 'fatal') throw new Error('The server refused the message.')
        return { ok: false, error: 'The server did not answer.' }
      }
      if (!input.replaceId && working(input.sessionKey)) return enqueue(input)
      return start(input)
    },
    async abort(sessionKey) {
      await abortRun(sessionKey)
      if (queues[sessionKey]?.length) {
        queues[sessionKey] = []
        emitQueue(sessionKey)
      }
    },
    async queue(sessionKey, action) {
      const items = queues[sessionKey] ?? []
      const item = items.find((candidate) => candidate.turnId === action.turnId)
      if (!item) return { ok: false, error: `no queued turn ${action.turnId}` }
      queues[sessionKey] = applyQueueAction(items, action)
      emitQueue(sessionKey)
      if (action.kind === 'send-now') {
        await abortRun(sessionKey)
        await start({ sessionKey, text: item.text, attachments: [] }, true)
      }
      return { ok: true }
    },
    async react({ sessionKey, messageId, emoji, remove }) {
      const session = (reactions[sessionKey] ??= {})
      const previous = session[messageId] ?? {}
      const count = (previous[emoji] ?? 0) + (remove ? -1 : 1)
      const counts = Object.fromEntries(
        Object.entries({ ...previous, [emoji]: count }).filter(([, value]) => value > 0),
      )
      session[messageId] = counts
      return { ok: true, reactions: summaries(counts) }
    },
    async listReactions(sessionKey) {
      return Object.fromEntries(
        Object.entries(reactions[sessionKey] ?? {}).map(([id, counts]) => [id, summaries(counts)]),
      )
    },
    async setRoutineEnabled(id, enabled) {
      const current = routineList.find((routine) => routine.id === id)
      if (!current) return { ok: false, error: `Unknown routine ${id}` }
      routineList = routineList.map((routine) =>
        routine.id === id
          ? {
              ...routine,
              enabled,
              nextRunAt: enabled ? (routine.nextRunAt ?? Date.now() + HOUR) : null,
            }
          : routine,
      )
      emit({ type: 'index', index: index() })
      return { ok: true }
    },
    async updateRoutineSchedule(id, schedule) {
      const current = routineList.find((routine) => routine.id === id)
      if (!current) return { ok: false, error: `Unknown routine ${id}` }
      let patch: Partial<Routine>
      if (schedule.kind === 'every') {
        patch = { everyMs: schedule.everyMs, schedule: describeEvery(schedule.everyMs) }
      } else if (schedule.kind === 'at') {
        patch = {
          atMs: schedule.atMs,
          schedule: describeOnce(schedule.atMs),
          nextRunAt: schedule.atMs,
        }
      } else {
        const built = buildCronFromDraft({ ...schedule, tz: DEFAULT_ROUTINE_TZ })
        if (!built.ok) return { ok: false, error: built.error }
        patch = { cronExpr: built.expr, tz: built.tz, schedule: built.schedule }
      }
      routineList = routineList.map((routine) =>
        routine.id === id
          ? {
              ...routine,
              nextRunAt: routine.enabled ? Date.now() + HOUR : null,
              ...patch,
            }
          : routine,
      )
      emit({ type: 'index', index: index() })
      return { ok: true }
    },
    async runRoutine(id) {
      const routine = routineList.find((row) => row.id === id)
      if (!routine) return { ok: false, error: `Unknown routine ${id}` }
      const sessionKey = routine.sessionKey
      if (sessionKey) {
        const startedAt = Date.now()
        const runId = `fake-routine-run-${String(startedAt)}`
        const base: Run = {
          runId,
          sessionKey,
          agentId: routine.agentId ?? SERVER_BOT.id,
          state: 'running',
          startedAt,
          endedAt: null,
          progress: ROUTINE_PROGRESS[0] ?? null,
          draft: '',
          error: null,
          routine: true,
          steps: [],
        }
        setRun(base)
        later(sessionKey, 600, () => setRun({ ...base, progress: ROUTINE_PROGRESS[1] ?? null }))
        const pace = (globalThis as { __classifyRoutinePace?: string }).__classifyRoutinePace
        if (pace !== 'hang') {
          later(sessionKey, 1200, () => {
            append(
              sessionKey,
              msg('assistant', ROUTINE_RESULT, Date.now(), { routineLabel: routine.name }),
            )
            setRun({ ...base, state: 'done', endedAt: Date.now(), progress: null })
          })
        }
      }
      routineList = routineList.map((row) => (row.id === id ? { ...row, lastStatus: 'ok' } : row))
      emit({ type: 'index', index: index() })
      return { ok: true }
    },
    async openRoutineSession(id) {
      const routine = routineList.find((row) => row.id === id)
      if (!routine) return { ok: false, error: `Unknown routine ${id}` }
      if (!routine.sessionKey) return { ok: false, error: 'No session yet for this routine' }
      return { ok: true, sessionKey: routine.sessionKey }
    },
    async createAgent(input) {
      const name = input.name.trim()
      if (!name) return { ok: false, error: 'Enter a name for the bot.' }
      const slug =
        name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '') || 'bot'
      let agentId = slug
      let suffix = 2
      while (botList.some((agent) => agent.id === agentId)) {
        agentId = `${slug}-${String(suffix++)}`
      }
      botList.push({
        id: agentId,
        name,
        emoji: input.emoji?.trim() || null,
        title: input.title?.trim() || null,
        isDefault: false,
        status: 'idle',
        unread: 0,
        activity: null,
      })
      emit({ type: 'index', index: index() })
      return { ok: true, agentId }
    },
    async designBots() {
      return { ok: true as const, agentId: botList[0]?.id ?? 'chief' }
    },
    async designerSources() {
      fakePackReads += 1
      return {
        ok: true as const,
        packs: [
          {
            source: 'claude-code',
            device: 'dev-1',
            importedAt: new Date(1_700_000_000_000 + fakePackReads * 1000).toISOString(),
            projects: [
              {
                key: 'claude-code:classify',
                name: 'classify',
                sessions: 12,
                firstAt: '2026-01-01T00:00:00.000Z',
                lastAt: '2026-01-02T00:00:00.000Z',
                activeWeeks: 2,
                taskKinds: { bugfix: 5, ui: 2, docs: 1, deploy: 0, research: 0 },
                tools: [{ name: 'Read', sessions: 12 }],
                files: { agentFiles: ['CLAUDE.md'], memoryFiles: 1, skills: [] },
                schedule: null,
              },
            ],
          },
        ],
      }
    },
    async designerRecommend() {
      return { ok: true as const, status: 'empty' as const }
    },
    async designerApply(input) {
      const applyOne = (proposal: DesignProposal): DesignProposal =>
        proposal.state === 'proposed'
          ? { ...proposal, state: 'created' as const, createdBotId: 'designed-bot' }
          : proposal
      const design = updateDesign(transcripts, input.message, (current) => ({
        ...current,
        proposals: current.proposals.map((proposal) =>
          input.all === true || proposal.id === input.proposal ? applyOne(proposal) : proposal,
        ),
      }))
      if (design === null) return { ok: false as const, error: 'No design card' }
      return { ok: true as const, design, errors: [] }
    },
    async designerWeeklyGet() {
      return { ok: true as const, state: fakeWeekly }
    },
    async designerWeeklySet(enabled) {
      fakeWeekly = {
        enabled,
        lastRunAt: fakeWeekly.lastRunAt,
        nextRunAt: enabled ? new Date(Date.now() + 7 * 24 * 3_600_000).toISOString() : null,
      }
      return { ok: true as const, state: fakeWeekly }
    },
    async designerDismiss(input) {
      const design = updateDesign(transcripts, input.message, (current) => ({
        ...current,
        proposals: current.proposals.map((proposal) =>
          proposal.state === 'proposed' &&
          (input.proposal === undefined || proposal.id === input.proposal)
            ? { ...proposal, state: 'skipped' as const }
            : proposal,
        ),
      }))
      if (design === null) return { ok: false as const, error: 'No design card' }
      return { ok: true as const, design }
    },
    async cancelTeamPlan(post) {
      for (const [sessionKey, messages] of Object.entries(transcripts)) {
        const found = messages.find((message) => message.id === post)
        if (!found) continue
        const plan = found.teamPlan
        if (!plan) return { ok: false as const, error: 'No team plan on this post.' }
        if (plan.state === 'running' || plan.state === 'paused') {
          const message = { ...found, teamPlan: { ...plan, state: 'stopped' as const } }
          transcripts[sessionKey] = messages.map((item) => (item.id === post ? message : item))
          emit({ type: 'message', sessionKey, message })
        }
        return { ok: true as const }
      }
      return { ok: false as const, error: 'Unknown team post.' }
    },
    async rerouteTeamPost(post, bot) {
      for (const [sessionKey, messages] of Object.entries(transcripts)) {
        const found = messages.find((message) => message.id === post)
        if (!found?.teamRoute) continue
        const roles = [
          { bot, role: 'answer' as const },
          ...found.teamRoute.roles
            .filter((item) => item.bot !== bot)
            .map((item) => (item.role === 'answer' ? { ...item, role: 'read' as const } : item)),
        ]
        const route = {
          ...found.teamRoute,
          roles,
          corrections: [
            ...(found.teamRoute.corrections ?? []),
            { bot, at: new Date().toISOString() },
          ],
        }
        const message = { ...found, teamRoute: route }
        transcripts[sessionKey] = messages.map((item) => (item.id === post ? message : item))
        emit({ type: 'message', sessionKey, message })
        return { ok: true as const, route }
      }
      return { ok: false as const, error: 'Unknown team post.' }
    },
    async deleteAgent(agentId) {
      const target = botList.find((agent) => agent.id === agentId)
      if (!target) return { ok: false, error: 'Unknown bot.' }
      if (target.isDefault) return { ok: false, error: 'The default bot cannot be deleted.' }
      const indexOf = botList.indexOf(target)
      botList.splice(indexOf, 1)
      emit({ type: 'index', index: index() })
      return { ok: true }
    },
    async newBotModels() {
      const models = serverBot ? serverModelFixture().models : demoControlsView(null).models
      const usable = models.filter((model) => model.unavailable === null)
      const preferred = options.defaultModelRef?.() ?? null
      return {
        options: models.map(({ ref, name, unavailable }) => ({
          ref,
          name,
          unavailable,
        })),
        suggested:
          preferred !== null && usable.some((model) => model.ref === preferred)
            ? preferred
            : (models[0]?.ref ?? null),
      }
    },
    async modelChains() {
      return {
        ok: true as const,
        chains: botList.map((agent) => ({
          agentId: agent.id,
          name: agent.name,
          primary:
            chains.get(agent.id)?.primary ??
            (serverBot ? 'claude-pro/claude-opus' : (MODELS[0]?.ref ?? null)),
          fallbacks: chains.get(agent.id)?.fallbacks ?? [],
        })),
        readOnlyReason: null,
      }
    },
    async saveModelChain(input) {
      if ('tier' in input) {
        tiers.set(input.agentId, input.tier)
        chains.delete(input.agentId)
      } else {
        chains.set(input.agentId, { primary: input.primary, fallbacks: input.fallbacks })
        tiers.delete(input.agentId)
      }
      if (input.effort !== undefined) {
        const current = botModels.get(input.agentId) ?? {}
        botModels.set(input.agentId, { ...current, thinkingLevel: input.effort })
      }
      return { ok: true as const }
    },
    async botModels(agentId: string): Promise<BotModelsView> {
      const agent = botList.find((candidate) => candidate.id === agentId)
      if (!agent) throw new Error('This bot is not on the Classify Server.')
      const serverAgent = agentId === SERVER_BOT.id
      const tier = tiers.get(agentId) ?? null
      const refs = chainRefsFor(agentId)
      const chain = refs.flatMap((ref) => {
        const entry = parseModelRef(ref)
        return entry ? [entry] : []
      })
      const tierEntries = tier === null ? [] : tierChain(tasks, tier)
      const defaultEntries = tierChain(tasks, 'default')
      const effectiveEntries =
        chain.length > 0 ? chain : tier !== null ? tierEntries : defaultEntries
      const effectiveModel = effectiveEntries[0] ?? null
      const tierEffort = tier === null ? null : (tasks[tier].effort ?? null)
      const stored = storedEffort(agentId)
      const effectiveEffort = stored !== undefined ? stored : chain.length === 0 ? tierEffort : null
      const fixture = serverAgent
        ? serverModelFixture()
        : { models: MODELS, modelsError: null, modelsNotice: null }
      return {
        botId: agent.id,
        botName: agent.name,
        chain,
        tier,
        effort: storedEffort(agentId) ?? null,
        effective: { model: effectiveModel, effort: effectiveEffort },
        models: fixture.models,
        accountModels: serverAgent ? SERVER_ADVANCED_MODELS : MODELS,
        modelsError: fixture.modelsError,
        modelsNotice: fixture.modelsNotice,
        tasks,
        conversations: agentId === overrideBotId ? [...botOverrides] : [],
        bots: botList.map(summaryOf),
      }
    },
    async applyModel(input: ModelApplyInput): Promise<ModelApplyResult> {
      if (input.scope === 'bots') {
        const entry = parseModelRef(input.model)
        if (!entry) return { ok: false, error: 'Choose a model from the list.' }
        let changed = 0
        let tierCleared = 0
        for (const id of input.ids) {
          const refs = chainRefsFor(id)
          const beforePrimary = refs[0] ?? null
          const beforeEffort = storedEffort(id) ?? null
          const hadTier = tiers.has(id)
          const tail = input.keepFallbacks ? refs.slice(1).filter((ref) => ref !== input.model) : []
          chains.set(id, { primary: input.model, fallbacks: tail })
          if (hadTier) {
            tiers.delete(id)
            tierCleared += 1
          }
          if (input.effort !== undefined) {
            const current = botModels.get(id) ?? {}
            botModels.set(id, { ...current, thinkingLevel: input.effort })
          }
          const afterEffort = input.effort === undefined ? beforeEffort : input.effort
          if (hadTier || beforePrimary !== input.model || beforeEffort !== afterEffort) changed += 1
        }
        if (input.includesNewBotDefault) {
          tasks = {
            ...tasks,
            default: {
              ...tasks.default,
              model: entry,
              effort: input.effort === undefined ? tasks.default.effort : input.effort,
              source: 'manual',
            },
          }
        }
        return {
          ok: true,
          scope: 'bots',
          bots: input.ids.flatMap((id) => {
            const agent = botList.find((candidate) => candidate.id === id)
            return agent ? [summaryOf(agent)] : []
          }),
          changed,
          tierCleared,
        }
      }
      if ('sessionKeys' in input) {
        if (input.model !== null && parseModelRef(input.model) === null) {
          return { ok: false, error: 'Choose a model from the list.' }
        }
        let changed = 0
        for (const sessionKey of input.sessionKeys) {
          const current = overrides.get(sessionKey) ?? NO_OVERRIDES
          const next = {
            ...current,
            model: input.model,
            thinkingLevel: input.effort === undefined ? current.thinkingLevel : input.effort,
          }
          if (next.model === current.model && next.thinkingLevel === current.thinkingLevel) continue
          overrides.set(sessionKey, next)
          changed += 1
        }
        return { ok: true, scope: 'overrides', changed }
      }
      const ids = new Set(input.conversations)
      const before = botOverrides.length
      botOverrides = botOverrides.filter((conversation) => !ids.has(conversation.id))
      return { ok: true, scope: 'overrides', changed: before - botOverrides.length }
    },
    async controls({ sessionKey, agentId, advanced }) {
      if (serverBot && agentId === null) {
        return { ...controlsView(sessionKey), ...serverModelFixture() }
      }
      if (serverBot && advanced === true) {
        return {
          ...controlsView(sessionKey),
          models: SERVER_ADVANCED_MODELS,
          modelsError: null,
          modelsNotice: null,
        }
      }
      return controlsView(sessionKey)
    },
    async patchSession(sessionKey, patch) {
      const { replySuggest, ...settings } = patch
      if (replySuggest !== undefined) {
        const position = sessions.findIndex((session) => session.key === sessionKey)
        if (position >= 0) {
          const current = sessions[position]
          if (current) {
            const next = { ...current }
            if (replySuggest === false) next.replySuggest = false
            else delete next.replySuggest
            sessions[position] = next
            emit({ type: 'index', index: index() })
          }
        }
      }
      if (Object.keys(settings).length > 0) {
        overrides.set(sessionKey, { ...(overrides.get(sessionKey) ?? NO_OVERRIDES), ...settings })
      }
      return { ok: true, view: controlsView(sessionKey) }
    },
    async updateBotModel(target, patch) {
      const agentId = target.agentId
      if (!agentId) return { ok: false as const, error: 'This bot is not on the Classify Server.' }
      if (patch.model !== undefined && parseModelRef(patch.model) === null) {
        return { ok: false as const, error: 'Choose a model from the list.' }
      }
      const current = botModels.get(agentId) ?? {}
      botModels.set(agentId, {
        ...current,
        ...(patch.model === undefined ? {} : { model: patch.model }),
        ...(patch.thinkingLevel === undefined ? {} : { thinkingLevel: patch.thinkingLevel }),
      })
      if (patch.model !== undefined) {
        const existing = chains.get(agentId)
        chains.set(agentId, {
          primary: patch.model,
          fallbacks: existing?.fallbacks ?? [],
        })
        tiers.delete(agentId)
      }
      return { ok: true as const, view: controlsView(target.sessionKey, agentId) }
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
