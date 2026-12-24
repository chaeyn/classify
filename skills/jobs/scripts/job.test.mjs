import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  buildLaunchCommand,
  finishRun,
  parseLaunchArgs,
  readableText,
  registerRun,
  resolveRunsRoot,
  runLaunch,
  supervisorCommand,
} from './launch.mjs'
import { parsePanes, reconcileWorkers, workerOutcome } from './reconcile.mjs'
import { applyUpdate, buildStartRecord, parseArgs, runCommand } from './job.mjs'
import { readControlFile, writeControlFile } from './control.mjs'
import { looksLikeSecret, parseJobRecord, readJob, resolveJobsDir } from './record.mjs'
import { claudeSessionPath, claudeTranscript, claudeTurnEnded } from './transcript.mjs'

test('looksLikeSecret catches common tokens', () => {
  assert.equal(looksLikeSecret('token=ghp_abcdefghijklmnopqrstuvwxyz012345'), true)
  assert.equal(looksLikeSecret('Installing deps'), false)
})

test('parseArgs and start/update/finish/list round-trip', () => {
  const dir = mkdtempSync(join(tmpdir(), 'classify-jobs-'))
  const started = runCommand({
    command: 'start',
    flags: {
      id: '20261117-demo',
      title: 'Demo local agent',
      kind: 'local-agent',
      progress: 'boot',
      'jobs-dir': dir,
      stoppable: true,
    },
  })
  assert.equal(started.ok, true)
  assert.equal(started.record.status, 'running')

  const updated = runCommand({
    command: 'update',
    flags: { id: '20261117-demo', progress: 'halfway', 'jobs-dir': dir },
  })
  assert.equal(updated.record.progress, 'halfway')

  const finished = runCommand({
    command: 'finish',
    flags: { id: '20261117-demo', status: 'done', 'jobs-dir': dir },
  })
  assert.equal(finished.record.status, 'done')

  const listed = runCommand({ command: 'list', flags: { 'jobs-dir': dir, json: true } })
  assert.equal(listed.jobs.length, 1)
  assert.equal(listed.jobs[0].id, '20261117-demo')

  const disk = JSON.parse(readFileSync(join(dir, '20261117-demo.json'), 'utf8'))
  assert.equal(parseJobRecord(disk).ok, true)
})

test('buildStartRecord rejects missing fields', () => {
  assert.throws(() => buildStartRecord({ id: 'x' }), /title/)
})

test('applyUpdate merges links', () => {
  const next = applyUpdate(
    {
      version: 1,
      id: 'a',
      title: 't',
      kind: 'ci',
      where: { kind: 'cloud', label: 'github' },
      status: 'running',
      startedAt: '2026-11-17T10:00:00.000Z',
      updatedAt: '2026-11-17T10:00:00.000Z',
      links: { url: 'https://example.com/a' },
    },
    { 'pr-url': 'https://github.com/example/repo/pull/1' },
    '2026-11-17T10:01:00.000Z',
  )
  assert.deepEqual(next.links, {
    url: 'https://example.com/a',
    prUrl: 'https://github.com/example/repo/pull/1',
  })
})

test('launch builds engine argv and updates record with mocked tmux', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'classify-jobs-launch-'))
  const flags = parseLaunchArgs([
    '--id',
    'launch-1',
    '--title',
    'Launch demo',
    '--engine',
    'claude',
    '--prompt',
    'do the thing',
    '--jobs-dir',
    dir,
    '--runs-root',
    join(dir, 'runs'),
  ])
  assert.deepEqual(buildLaunchCommand(flags), {
    bin: 'claude',
    args: ['--', 'do the thing'],
    engine: 'claude',
  })
  assert.deepEqual(buildLaunchCommand({ engine: 'codex', prompt: 'do the thing' }), {
    bin: 'codex',
    args: ['--', 'do the thing'],
    engine: 'codex',
  })

  const calls = []
  const result = await runLaunch({
    flags,
    runTmux: async (args) => {
      calls.push(args)
      if (args[0] === 'has-session') return { ok: false }
      return { ok: true, stdout: '', stderr: '' }
    },
  })
  assert.equal(result.ok, true)
  assert.equal(result.record.status, 'running')
  assert.equal(result.record.instruction, 'do the thing')
  assert.equal(result.record.engine, 'claude')
  assert.deepEqual(result.record.attach, { kind: 'tmux', target: 'jobs:launch-1' })
  assert.deepEqual(result.record.capabilities, ['takeControl'])
  assert.ok(calls.some((args) => args[0] === 'new-window'))
  const run = join(dir, 'runs', 'launch-1')
  assert.equal(readFileSync(join(run, 'tmux_target'), 'utf8'), 'jobs:launch-1\n')
  assert.equal(readFileSync(join(run, 'meta.txt'), 'utf8'), 'engine=claude-code notify=0 worker=1\n')
  assert.ok(calls.some((args) => args[0] === 'pipe-pane' && args.at(-1)?.includes(join(run, 'tty.log'))))
})

test('runs root follows the flag, then MARU_RUNS_ROOT, and none turns it off', () => {
  assert.equal(resolveRunsRoot({ 'runs-root': 'none' }, {}), null)
  assert.equal(resolveRunsRoot({}, { MARU_RUNS_ROOT: '/srv/runs' }), '/srv/runs')
  assert.ok(resolveRunsRoot({}, {})?.endsWith(join('.maru', 'runs')))
})

test('a finished run records its outcome', () => {
  const dir = mkdtempSync(join(tmpdir(), 'classify-jobs-run-'))
  const run = registerRun({ runsRoot: dir, id: 'r1', target: 'jobs:r1', engine: 'cursor' })
  finishRun(run, { status: 'done', output: 'step one\nall green\n' })
  assert.equal(readFileSync(join(run, 'result.md'), 'utf8'), 'all green\n')
  assert.equal(readFileSync(join(run, 'exit_code'), 'utf8'), '0\n')
  assert.throws(() => registerRun({ runsRoot: dir, id: 'r1', target: 'jobs:r1', engine: 'cursor' }))
  const codex = registerRun({ runsRoot: dir, id: 'r2', target: 'jobs:r2', engine: 'codex' })
  assert.equal(readFileSync(join(codex, 'meta.txt'), 'utf8'), 'engine=codex notify=0 worker=1\n')
})

test('parseArgs help', () => {
  assert.equal(parseArgs(['--help']).command, 'help')
})

test('local-agent start declares worker capabilities and control file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'classify-jobs-caps-'))
  const started = runCommand({
    command: 'start',
    flags: {
      id: '20261117-ctrl',
      title: 'Controlled agent',
      kind: 'local-agent',
      'jobs-dir': dir,
      stoppable: true,
    },
  })
  assert.equal(started.ok, true)
  assert.ok(started.record.capabilities.includes('steer'))
  assert.equal(started.record.control.kind, 'file')
  assert.match(started.record.control.path, /\.control\.json$/)
})

test('control inbox drain marks steer done', async () => {
  const { drainControlPending, emptyControlFile, writeControlFile } = await import('./control.mjs')
  const dir = mkdtempSync(join(tmpdir(), 'classify-jobs-drain-'))
  writeControlFile(dir, {
    ...emptyControlFile('w1'),
    pending: [
      {
        version: 1,
        id: 'req-1',
        workerId: 'w1',
        action: 'steer',
        text: 'focus tests',
        createdAt: '2026-11-17T10:00:00.000Z',
        status: 'pending',
      },
    ],
  })
  const result = await drainControlPending(dir, 'w1', async (req) => ({ ...req, status: 'done' }))
  assert.equal(result.handled, 1)
  assert.equal(result.file.pending.length, 0)
  assert.equal(result.file.processed[0].status, 'done')
})

test('control inbox drain keeps requests that arrive while it handles one', async () => {
  const { drainControlPending, emptyControlFile, readControlFile, writeControlFile } = await import(
    './control.mjs'
  )
  const dir = mkdtempSync(join(tmpdir(), 'classify-jobs-race-'))
  const request = (id, text) => ({
    version: 1,
    id,
    workerId: 'w1',
    action: 'steer',
    text,
    createdAt: '2026-11-17T10:00:00.000Z',
    status: 'pending',
  })
  writeControlFile(dir, { ...emptyControlFile('w1'), pending: [request('req-1', 'first')] })
  await drainControlPending(dir, 'w1', async (req) => {
    const inbox = readControlFile(dir, 'w1')
    writeControlFile(dir, { ...inbox, pending: [...inbox.pending, request('req-2', 'second')] })
    return { ...req, status: 'done' }
  })
  const after = readControlFile(dir, 'w1')
  assert.deepEqual(
    after.pending.map((req) => req.id),
    ['req-2'],
  )
  assert.deepEqual(
    after.processed.map((req) => req.id),
    ['req-1'],
  )
})

test('worker output reads like the terminal and hides credentials', () => {
  assert.equal(
    readableText('\x1b[32mready\x1b[0m\r\nloading 10%\rloading 100%\nexport API_KEY=abc123\n'),
    'ready\nloading 100%\n[redacted]',
  )
  assert.equal(readableText('x'.repeat(10), 4), 'xxxx')
})

const claudeLines = (...entries) => entries.map((entry) => JSON.stringify(entry)).join('\n')

test('a Claude Code session reads as prompts, replies, and tool rows', () => {
  const jsonl = claudeLines(
    { type: 'user', isMeta: true, message: { role: 'user', content: 'Caveat: generated by local commands' } },
    { type: 'user', message: { role: 'user', content: 'Fix the flaky login test.' } },
    {
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'hidden' },
          { type: 'text', text: 'Running the tests first.' },
          { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test', description: 'Run tests' } },
          { type: 'tool_use', id: 't2', name: 'Read', input: { file_path: '/work/app/login.test.ts' } },
        ],
      },
    },
    {
      type: 'user',
      message: {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 't1', content: '1 failed', is_error: true },
          { type: 'tool_result', tool_use_id: 't2', content: '...' },
        ],
      },
    },
    { type: 'assistant', isSidechain: true, message: { role: 'assistant', content: 'subtask chatter' } },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'token=ghp_abcdefghijklmnopqrstuvwxyz012345' }] } },
    'not json',
  )
  assert.deepEqual(claudeTranscript(jsonl), [
    { kind: 'user', text: 'Fix the flaky login test.' },
    { kind: 'assistant', text: 'Running the tests first.' },
    { kind: 'tool', tool: 'Bash', title: 'Bash Run tests', status: 'error' },
    { kind: 'tool', tool: 'Read', title: 'Read login.test.ts', status: 'done' },
    { kind: 'assistant', text: '[redacted]' },
  ])
})

test('a supervised Claude Code Worker carries its session transcript', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'classify-jobs-transcript-'))
  const config = join(dir, 'claude')
  const cwd = join(dir, 'repo')
  const before = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = config
  try {
    const flags = parseLaunchArgs([
      '--id', 'claude-1', '--title', 'Fix login', '--engine', 'claude', '--prompt', 'Fix the flaky login test.',
      '--jobs-dir', dir, '--runs-root', 'none', '--cwd', cwd, '--wait',
    ])
    await runLaunch({
      flags,
      waitMs: async () => undefined,
      runTmux: async (args) => {
        if (args[0] === 'new-window') {
          const session = args[args.indexOf('--session-id') + 1]
          const folder = join(config, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'))
          mkdirSync(folder, { recursive: true })
          writeFileSync(
            join(folder, `${session}.jsonl`),
            claudeLines(
              { type: 'user', message: { role: 'user', content: 'Fix the flaky login test.' } },
              { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Done, all 12 pass.' }] } },
            ),
          )
        }
        return { ok: args[0] !== 'has-session', stdout: '', stderr: '' }
      },
    })
  } finally {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = before
  }
  const record = readJob(dir, 'claude-1')
  assert.equal(record.status, 'done')
  assert.deepEqual(record.transcript, [
    { kind: 'user', text: 'Fix the flaky login test.' },
    { kind: 'assistant', text: 'Done, all 12 pass.' },
  ])
})

test('a --bin wrapper for Claude Code still gets a session id the Worker can follow', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'classify-jobs-wrapper-'))
  const flags = parseLaunchArgs([
    '--id', 'wrapped-1', '--title', 'Wrapped', '--engine', 'claude', '--bin', '/opt/bin/claude-sub',
    '--prompt', 'go', '--jobs-dir', dir, '--runs-root', 'none',
  ])
  let window = []
  const result = await runLaunch({
    flags,
    runTmux: async (args) => {
      if (args[0] === 'new-window') window = args
      return { ok: args[0] !== 'has-session', stdout: '', stderr: '' }
    },
  })
  const session = window[window.indexOf('--session-id') + 1]
  assert.ok(window.includes('/opt/bin/claude-sub'))
  assert.match(session ?? '', /^[0-9a-f-]{36}$/)
  assert.equal(result.record.claudeSessionId, session)
})

test('other engines behind --bin get no Claude session id', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'classify-jobs-other-'))
  const flags = parseLaunchArgs([
    '--id', 'other-1', '--title', 'Other', '--engine', 'cursor', '--bin', '/opt/bin/agent',
    '--prompt', 'go', '--jobs-dir', dir, '--runs-root', 'none',
  ])
  let window = []
  const result = await runLaunch({
    flags,
    runTmux: async (args) => {
      if (args[0] === 'new-window') window = args
      return { ok: args[0] !== 'has-session', stdout: '', stderr: '' }
    },
  })
  assert.equal(window.includes('--session-id'), false)
  assert.equal(result.record.claudeSessionId, undefined)
})

test('a Claude session is found under the default config dir when a wrapper set another one', () => {
  const home = mkdtempSync(join(tmpdir(), 'classify-jobs-home-'))
  const folder = join(home, '.claude', 'projects', '-elsewhere')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'abc.jsonl'), '')
  const before = process.env.HOME
  process.env.HOME = home
  try {
    const path = claudeSessionPath('/work/repo', 'abc', { CLAUDE_CONFIG_DIR: join(home, 'missing') })
    assert.equal(path, join(folder, 'abc.jsonl'))
  } finally {
    process.env.HOME = before
  }
})

test('a Claude turn ends on an end_turn reply and reopens on a follow-up', () => {
  const prompt = { type: 'user', message: { role: 'user', content: 'Fix it.' } }
  const tool = { type: 'assistant', message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't', name: 'Bash', input: {} }] } }
  const result = { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'ok' }] } }
  const reply = { type: 'assistant', message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Fixed.' }] } }
  const reminder = { type: 'user', message: { role: 'user', content: '<system-reminder>x</system-reminder>' } }
  const followUp = { type: 'user', message: { role: 'user', content: 'Now add a test.' } }
  assert.equal(claudeTurnEnded(claudeLines(prompt, tool, result)), false)
  assert.equal(claudeTurnEnded(claudeLines(prompt, tool, result, reply)), true)
  assert.equal(claudeTurnEnded(claudeLines(prompt, reply, reminder, { type: 'system', subtype: 'turn_duration' })), true)
  assert.equal(claudeTurnEnded(claudeLines(prompt, reply, followUp)), false)
})

test('a tmux Worker finishes when its window closes, its agent exits, or its Claude turn ends', () => {
  const panes = parsePanes('jobs:alive\t0\t\njobs:ok\t1\t0\njobs:crash\t1\t2\n')
  const ended = claudeLines({ type: 'assistant', message: { role: 'assistant', stop_reason: 'end_turn', content: 'Done.' } })
  assert.deepEqual(workerOutcome({ target: 'jobs:gone', panes, sessionJsonl: '' }), { status: 'done', progress: 'tmux window closed' })
  assert.deepEqual(workerOutcome({ target: 'jobs:ok', panes, sessionJsonl: '' }), { status: 'done', progress: 'exited' })
  assert.deepEqual(workerOutcome({ target: 'jobs:crash', panes, sessionJsonl: '' }), { status: 'failed', progress: 'exited with code 2' })
  assert.equal(workerOutcome({ target: 'jobs:alive', panes, sessionJsonl: '' }), null)
  assert.deepEqual(workerOutcome({ target: 'jobs:alive', panes, sessionJsonl: ended }), { status: 'done', progress: 'Finished' })
  assert.equal(workerOutcome({ target: 'jobs:gone', panes: null, sessionJsonl: '' }), null)
})

test('reconcile settles Workers whose supervisor died and leaves live ones running', () => {
  const dir = mkdtempSync(join(tmpdir(), 'classify-jobs-reconcile-'))
  const start = (id, extra = {}) => {
    const record = buildStartRecord({ id, title: id, kind: 'local-agent' })
    writeFileSync(join(dir, `${id}.json`), JSON.stringify({ ...record, attach: { kind: 'tmux', target: `jobs:${id}` }, ...extra }))
  }
  start('closed')
  start('alive')
  start('claude', { claudeSessionId: 's1' })
  start('finished-before', { status: 'done' })
  const empty = mkdtempSync(join(tmpdir(), 'classify-jobs-reconcile-empty-'))
  assert.deepEqual(runCommand({ command: 'reconcile', flags: { 'jobs-dir': empty } }), { ok: true, changed: [] })

  const sessions = {
    s1: claudeLines(
      { type: 'user', message: { role: 'user', content: 'Fix it.' } },
      { type: 'assistant', message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Fixed.' }] } },
    ),
  }
  const result = reconcileWorkers({
    jobsDir: dir,
    listPanes: () => parsePanes('jobs:alive\t0\t\njobs:claude\t0\t\n'),
    readSession: (id) => sessions[id] ?? '',
  })
  assert.deepEqual(
    result.map((row) => [row.id, row.status]).sort(),
    [['claude', 'done'], ['closed', 'done']],
  )
  assert.equal(readJob(dir, 'alive').status, 'running')
  assert.equal(readJob(dir, 'closed').progress, 'tmux window closed')
  assert.deepEqual(readJob(dir, 'claude').transcript, [
    { kind: 'user', text: 'Fix it.' },
    { kind: 'assistant', text: 'Fixed.' },
  ])
  assert.equal(readJob(dir, 'claude').status, 'done')
})

test('jobs dir and socket prefer classify env names and accept legacy maru names', () => {
  assert.equal(resolveJobsDir(undefined, { CLASSIFY_JOBS_DIR: '/new', MARU_JOBS_DIR: '/old' }, '/work'), '/new')
  assert.equal(resolveJobsDir(undefined, { MARU_JOBS_DIR: '/old' }, '/work'), '/old')
  assert.equal(resolveJobsDir(undefined, {}, '/work'), join('/work', 'work', 'jobs'))
})

test('the supervisor runs as its own systemd unit when a user manager exists', () => {
  const env = { PATH: '/usr/bin', CLASSIFY_JOBS_DIR: '/jobs', TMUX_TMPDIR: '/sockets', SECRET_THING: 'x' }
  const viaSystemd = supervisorCommand({ argv: ['--id', 'w 1'], id: 'w 1', systemd: true, env, stamp: 7 })
  assert.equal(viaSystemd.command, 'systemd-run')
  assert.equal(viaSystemd.detached, false)
  assert.deepEqual(viaSystemd.args.slice(0, 7), ['--user', '--collect', '--quiet', '--same-dir', '-p', 'KillMode=none', '--unit=maru-launch-w-1-7'])
  assert.ok(viaSystemd.args.includes('--setenv=PATH'))
  assert.ok(viaSystemd.args.includes('--setenv=CLASSIFY_JOBS_DIR'))
  assert.ok(viaSystemd.args.includes('--setenv=TMUX_TMPDIR'), 'the supervisor drives the same tmux server as its caller')
  assert.equal(viaSystemd.args.some((arg) => arg.includes('SECRET_THING')), false)
  assert.deepEqual(viaSystemd.args.slice(-3), ['--id', 'w 1', '--wait'])

  const detached = supervisorCommand({ argv: ['--id', 'w1'], id: 'w1', systemd: false, env })
  assert.equal(detached.command, process.execPath)
  assert.equal(detached.detached, true)
  assert.deepEqual(detached.args.slice(-3), ['--id', 'w1', '--wait'])
})
