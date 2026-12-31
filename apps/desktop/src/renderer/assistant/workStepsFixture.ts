import type { Agent, Message, Run, RunStep, Session, Subagent } from '../../shared/assistant'
import { mainSessionKey } from '../../shared/assistant'

type WorkStepsFixture = {
  agents: Agent[]
  sessions: Session[]
  transcripts: Record<string, Message[]>
  runs: Run[]
  subagents: Subagent[]
}

const MINUTE = 60_000

export function workStepsFixture(now: number): WorkStepsFixture {
  const finishedStart = now - 10 * MINUTE
  const finishedEnd = finishedStart + 2 * MINUTE + 25_000
  const liveStart = now - 18_000
  const ponderStart = now - 8_000
  const stepsKey = mainSessionKey('steps')
  const ponderKey = mainSessionKey('ponder')
  const shellKey = mainSessionKey('shell')
  const notesKey = mainSessionKey('notes')
  const shellStart = now - 12_000
  const notesStart = now - 5 * MINUTE
  const notesEnd = notesStart + 40_000
  const notesFirst = 'Checking the offsite notes.'
  const notesLast = 'The lakeside lodge still has Thursday free.'
  const traceKey = mainSessionKey('trace')
  const traceLiveKey = mainSessionKey('trace-live')
  const traceStart = now - 6 * MINUTE
  const traceEnd = traceStart + 42_000
  const traceLiveStart = now - 14_000
  const traceScreenshot = (label: string, fill: string) =>
    `data:image/svg+xml,${encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160" viewBox="0 0 240 160"><rect width="240" height="160" fill="${fill}"/><rect x="16" y="16" width="120" height="72" rx="8" fill="#ffffff" opacity="0.75"/><rect x="16" y="108" width="196" height="14" rx="4" fill="#ffffff" opacity="0.55"/><text x="16" y="146" fill="#ffffff" font-family="sans-serif" font-size="12">${label}</text></svg>`,
    )}`
  const traceSteps: RunStep[] = [
    {
      ...toolStep('trace-skill-1', 'Skill', 'Skill', traceStart + 1_000, {}, 'loaded'),
      kind: 'skill',
      purpose: 'Use ui-audit',
    },
    {
      ...toolStep('trace-skill-2', 'Skill', 'Skill', traceStart + 2_000, {}, 'loaded'),
      kind: 'skill',
      purpose: 'Use chat-search',
    },
    {
      ...toolStep(
        'trace-web',
        'web_fetch',
        'page',
        traceStart + 5_000,
        { url: 'https://example.com/releases' },
        'Release notes summary',
      ),
      kind: 'web',
      purpose: 'Read the release notes',
    },
    {
      ...toolStep(
        'trace-command',
        'shell',
        'artifact-utf8 0',
        traceStart + 9_000,
        { command: 'npm run check' },
        'All checks passed',
      ),
      kind: 'shell',
      purpose: 'Run the checks',
    },
    {
      ...toolStep(
        'trace-read',
        'read',
        'notes',
        traceStart + 13_000,
        { path: 'docs/specs/0126-work-trace-timeline.md' },
        'Work trace timeline spec',
      ),
      kind: 'read',
      purpose: 'Read the timeline spec',
    },
    {
      ...toolStep(
        'trace-edit',
        'edit',
        'edited',
        traceStart + 17_000,
        {
          file_path: 'docs/design/components-chat-work.md',
          old_string: 'Old step row description',
          new_string: 'New timeline description',
        },
        'updated',
      ),
      kind: 'edit',
      purpose: 'Update the work trace notes',
    },
    {
      ...toolStep(
        'trace-failed',
        'shell',
        'artifact-utf8 1',
        traceStart + 21_000,
        { command: 'npm test -- flaky' },
        'Exit code 1\nExpected the check to pass',
      ),
      status: 'error',
      kind: 'shell',
      purpose: 'Run the flaky test',
    },
    {
      ...toolStep(
        'trace-denied',
        'shell',
        'denied',
        traceStart + 25_000,
        { command: 'rm -rf tmp' },
        'Not allowed by workspace policy',
      ),
      status: 'denied',
      kind: 'shell',
      purpose: 'Delete the temporary files',
    },
    {
      ...toolStep(
        'trace-screen',
        'mac_screenshot',
        'screenshot',
        traceStart + 30_000,
        { path: 'screenshots/result.svg' },
        'Saved two screenshots',
      ),
      kind: 'screen',
      purpose: 'Capture the result',
      images: [
        {
          name: 'screenshot-1.svg',
          mimeType: 'image/svg+xml',
          size: 1_024,
          url: traceScreenshot('before', '#3b6ea5'),
        },
        {
          name: 'screenshot-2.svg',
          mimeType: 'image/svg+xml',
          size: 1_152,
          url: traceScreenshot('after', '#2f7d5c'),
        },
      ],
    },
  ]
  const traceLiveSubagents: Subagent[] = [
    {
      sessionKey: 'agent:trace-live:subagent:logs',
      parentSessionKey: traceLiveKey,
      label: 'Deployment log review',
      model: 'model-a',
      activity: 'Reading the deployment log',
      state: 'running',
      startedAt: traceLiveStart + 2_000,
      endedAt: null,
    },
    {
      sessionKey: 'agent:trace-live:subagent:checks',
      parentSessionKey: traceLiveKey,
      label: 'Check summary',
      model: 'model-b',
      activity: 'Reported back',
      state: 'done',
      startedAt: traceLiveStart + 3_000,
      endedAt: traceLiveStart + 8_000,
    },
    {
      sessionKey: 'agent:trace-live:subagent:env',
      parentSessionKey: traceLiveKey,
      label: 'Environment check',
      model: 'model-a',
      activity: 'Could not reach the staging host',
      state: 'error',
      startedAt: traceLiveStart + 4_000,
      endedAt: traceLiveStart + 9_000,
    },
  ]
  const traceLiveSteps: RunStep[] = [
    {
      ...toolStep(
        'trace-live-read',
        'read',
        'read',
        traceLiveStart + 1_000,
        { path: 'logs/deploy.log' },
        'deploy log lines',
      ),
      kind: 'read',
      purpose: 'Read the deployment log',
    },
    {
      ...toolStep(
        'trace-live-shell',
        'shell',
        'shell',
        traceLiveStart + 4_000,
        { command: 'npm run check' },
        null,
      ),
      status: 'running',
      endedAt: null,
      output: null,
      kind: 'shell',
      purpose: 'Run the checks',
    },
  ]
  const progressStep = (id: string, startedAt: number, text: string, seq: number) => ({
    ...toolStep(
      id,
      'shell',
      'Share a progress report',
      startedAt,
      { command: `maru send --progress '${text}'` },
      'sent',
    ),
    seq,
  })
  const progressText = 'I found the offsite note and will check the venue.'
  const finishedSteps = [
    toolStep(
      'steps-read',
      'read',
      '1 PNG image data, 640 x 480',
      finishedStart + 2_000,
      {
        path: 'notes/offsite.md',
      },
      'venue: lakeside',
    ),
    toolStep(
      'steps-search',
      'search',
      'https://example.com/issues/14',
      finishedStart + 8_000,
      {
        query: 'offsite venue',
      },
      'two halls are free',
    ),
    toolStep(
      'steps-shell',
      'shell',
      'artifact-utf8 0',
      finishedStart + 14_000,
      {
        command: 'rg -n venue notes',
        description: 'Checking open tabs',
      },
      'notes/offsite.md:3',
    ),
    toolStep(
      'steps-history',
      'history',
      '/notes/log',
      finishedStart + 20_000,
      { query: 'VPS' },
      'no older notes',
    ),
    toolStep(
      'steps-memory',
      'memory_search',
      'memory hit',
      finishedStart + 26_000,
      {
        query: 'offsite',
      },
      'lodge fits 24',
    ),
    toolStep(
      'steps-calendar',
      'connector_call',
      'calendar ok',
      finishedStart + 32_000,
      {
        connection: 'calendar/work',
        tool: 'list_events',
      },
      'Thursday 10:00',
    ),
    toolStep(
      'steps-worker',
      'worker',
      'Started Worker',
      finishedStart + 40_000,
      {
        title: 'Price check',
      },
      'wrk-price',
    ),
  ]
  const liveSteps = [
    {
      ...toolStep(
        'steps-live-progress',
        'shell',
        'Share a progress report',
        liveStart + 1_000,
        { command: `maru send --progress '${progressText}'` },
        'sent',
      ),
      seq: 1,
    },
    toolStep(
      'steps-live-read',
      'read',
      'notes/offsite.md',
      liveStart + 3_000,
      {
        path: 'notes/offsite.md',
      },
      'venue: lakeside',
    ),
    {
      ...toolStep(
        'steps-live-search',
        'search',
        '1 PNG image data, 640 x 480',
        liveStart + 4_000,
        {
          query: 'venue notes',
        },
        null,
      ),
      status: 'running' as const,
      endedAt: null,
      output: null,
    },
  ]
  const shellSteps = [
    toolStep(
      'shell-ls',
      'shell',
      'Exec ls notes',
      shellStart + 1_000,
      { command: 'ls notes' },
      'offsite.md',
    ),
  ]
  const notesSteps = [
    progressStep('notes-first', notesStart + 1_000, notesFirst, 1),
    toolStep(
      'notes-read',
      'read',
      'notes/offsite.md',
      notesStart + 5_000,
      { path: 'notes/offsite.md' },
      'venue: lakeside',
    ),
    progressStep('notes-last', notesStart + 9_000, notesLast, 3),
  ]
  const progressMessage = (id: string, text: string, at: number, seq: number): Message => ({
    ...message(id, 'assistant', text, at),
    progressNote: true,
    serverTurnId: 'notes-done',
    seq,
  })
  return {
    agents: [
      agent('steps', 'Steps', 'working'),
      agent('ponder', 'Ponder', 'thinking'),
      agent('shell', 'Shell', 'working'),
      agent('notes', 'Notes', 'idle'),
      agent('trace', 'Trace', 'idle'),
      agent('trace-live', 'Live Trace', 'working'),
    ],
    sessions: [
      session('steps', 'The lodge fits 24.', finishedEnd, true),
      session('ponder', 'Thinking about the layout.', ponderStart, true),
      session('shell', 'Listing the notes.', shellStart, true),
      session('notes', notesLast, notesEnd, false),
      session('trace', 'The trace is updated.', traceEnd, false),
      session('trace-live', 'Checking the deployment.', traceLiveStart, true),
    ],
    transcripts: {
      [traceKey]: [
        message('trace-user-1', 'user', 'Review the work trace notes.', traceStart - 1_000),
        message('trace-reply-1', 'assistant', 'The work trace notes are updated.', traceEnd),
      ],
      [traceLiveKey]: [
        message('trace-live-user-1', 'user', 'Check the deployment.', traceLiveStart - 1_000),
      ],
      [stepsKey]: [
        message('steps-user-1', 'user', 'Find the note about the offsite.', finishedStart - 1_000),
        message(
          'steps-reply-1',
          'assistant',
          'The lakeside lodge still has Thursday free.',
          finishedEnd,
        ),
        message('steps-user-2', 'user', 'Search the notes again.', liveStart - 1_000),
        {
          ...message('steps-live-report', 'assistant', progressText, liveStart + 2_000),
          progressNote: true,
          serverTurnId: 'steps-live',
          seq: 2,
        },
      ],
      [ponderKey]: [
        message('ponder-user-1', 'user', 'Think about the layout.', ponderStart - 1_000),
      ],
      [shellKey]: [message('shell-user-1', 'user', 'List my notes.', shellStart - 1_000)],
      [notesKey]: [
        message('notes-user-1', 'user', 'Check the offsite notes.', notesStart - 1_000),
        progressMessage('notes-report-1', notesFirst, notesStart + 2_000, 2),
        progressMessage('notes-report-2', notesLast, notesStart + 10_000, 4),
      ],
    },
    subagents: traceLiveSubagents,
    runs: [
      run('steps-done', 'steps', 'done', finishedStart, finishedEnd, finishedSteps),
      run('steps-live', 'steps', 'running', liveStart, null, liveSteps),
      run('ponder-live', 'ponder', 'running', ponderStart, null, []),
      run('shell-live', 'shell', 'running', shellStart, null, shellSteps),
      run('notes-done', 'notes', 'done', notesStart, notesEnd, notesSteps),
      run('trace-done', 'trace', 'done', traceStart, traceEnd, traceSteps),
      run('trace-live-run', 'trace-live', 'running', traceLiveStart, null, traceLiveSteps),
    ],
  }
}

function agent(id: string, name: string, status: Agent['status']): Agent {
  return {
    id,
    name,
    emoji: null,
    title: null,
    isDefault: false,
    status,
    unread: 0,
    activity: null,
  }
}

function session(agentId: string, preview: string, updatedAt: number, running: boolean): Session {
  return {
    key: mainSessionKey(agentId),
    agentId,
    title: 'Main',
    preview,
    updatedAt,
    unread: false,
    unreadCount: 0,
    readThrough: null,
    running,
    briefing: false,
  }
}

function message(id: string, role: Message['role'], text: string, timestamp: number): Message {
  return {
    id,
    role,
    text,
    timestamp,
    attachments: [],
    error: false,
    tool: null,
  }
}

function toolStep(
  id: string,
  tool: string,
  title: string,
  startedAt: number,
  args: Record<string, unknown>,
  output: string | null,
): RunStep {
  return {
    id,
    tool,
    title,
    status: 'done',
    startedAt,
    endedAt: startedAt + 1_000,
    input: JSON.stringify(args),
    output,
  }
}

function run(
  runId: string,
  agentId: string,
  state: Run['state'],
  startedAt: number,
  endedAt: number | null,
  steps: RunStep[],
): Run {
  return {
    runId,
    sessionKey: mainSessionKey(agentId),
    agentId,
    state,
    startedAt,
    endedAt,
    progress: null,
    draft: '',
    error: null,
    steps,
  }
}
