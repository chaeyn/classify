import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseRunId, type RunId } from './model.js'
import { findRun, listRuns, type RunsConfig } from './discovery.js'
import { createFakeTmux, writeRun } from './test-support.js'

let root: string
let config: RunsConfig

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'classify-runs-'))
  config = { root, defaultSession: 'maru-runs' }
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('listRuns', () => {
  it('reads every run directory into a summary, newest first', async () => {
    await writeRun(root, '20261115-0900-alpha', {
      started_at: '2026-11-15T09:00:00Z\n',
      tmux_target: 'maru-runs:20261115-0900-alpha\n',
      'tty.log': '\x1b[1;32mbuilding\x1b[0m\r\n\x1b]0;title\x07done \x1b[31mok\x1b[0m\r\n\r\n',
    })
    await writeRun(root, '20261115-1000-beta', {
      started_at: '2026-11-15T10:00:00Z',
      ended_at: '2026-11-15T10:05:00Z',
      exit_code: '0',
      'result.md': '\n# Fixed the flaky test\nmore\n',
      '.reported': '',
    })
    const tmux = createFakeTmux(['maru-runs:20261115-0900-alpha', 'other:20261115-1000-beta'])

    const runs = await listRuns(config, tmux.tmux)

    expect(runs.map((r) => r.id)).toEqual(['20261115-1000-beta', '20261115-0900-alpha'])
    expect(runs[0]).toMatchObject({
      name: 'beta',
      state: 'succeeded',
      startedAt: Date.parse('2026-11-15T10:00:00Z'),
      endedAt: Date.parse('2026-11-15T10:05:00Z'),
      resultFirstLine: '# Fixed the flaky test',
      reported: true,
      live: false,
      lastLine: null,
      lastActivityAt: null,
    })
    expect(runs[1]).toMatchObject({
      name: 'alpha',
      state: 'running',
      endedAt: null,
      lastLine: 'done ok',
      resultFirstLine: null,
      reported: false,
      live: true,
    })
    expect(tmux.callsTo('list-windows')).toHaveLength(1)
  })

  it('derives each state from the files and the live tmux windows', async () => {
    const started = { started_at: '2026-11-15T08:00:00Z' }
    await writeRun(root, '20261115-0801-stopped', { ...started, '.stopped': 'x' })
    await writeRun(root, '20261115-0802-failed', { ...started, ended_at: 'x', exit_code: '0' })
    await writeRun(root, '20261115-0803-crashed', {
      ...started,
      ended_at: 'x',
      'result.md': 'r',
      exit_code: '137',
    })
    await writeRun(root, '20261115-0804-lost', started)
    await writeRun(root, '20261115-0805-default-session', started)
    const tmux = createFakeTmux(['maru-runs:20261115-0805-default-session'])

    const states = Object.fromEntries(
      (await listRuns(config, tmux.tmux)).map((r) => [r.name, r.state]),
    )

    expect(states).toEqual({
      stopped: 'stopped',
      failed: 'failed',
      crashed: 'failed',
      lost: 'interrupted',
      'default-session': 'running',
    })
  })

  it('finds Worker runs on their own tmux servers and legacy runs on the default server', async () => {
    await writeRun(root, '20261115-0900-worker', {
      started_at: '2026-11-15T09:00:00Z',
      tmux_target: 'maru-w-wrk-1:20261115-0900-worker\n',
    })
    await writeRun(root, '20261115-0901-legacy', {
      started_at: '2026-11-15T09:01:00Z',
      tmux_target: 'maru-runs:20261115-0901-legacy\n',
    })
    const tmux = createFakeTmux(['maru-w-wrk-1:20261115-0900-worker', 'maru-runs:20261115-0901-legacy'])

    const runs = await listRuns(config, tmux.tmux)

    expect(Object.fromEntries(runs.map((run) => [run.name, [run.state, run.live]]))).toEqual({
      worker: ['running', true],
      legacy: ['running', true],
    })
    expect(tmux.state.calls.some((call) => call.slice(0, 2).join(' ') === '-L maru-w-wrk-1')).toBe(true)
    expect(tmux.state.calls.some((call) => call[0] === 'list-windows')).toBe(true)
  })

  it('treats a run with a tampered tmux_target as not live', async () => {
    await writeRun(root, '20261115-0900-alpha', {
      started_at: '2026-11-15T09:00:00Z',
      tmux_target: 'maru-runs:20261115-0901-someone-else',
    })
    const tmux = createFakeTmux(['maru-runs:20261115-0901-someone-else'])

    const [run] = await listRuns(config, tmux.tmux)

    expect(run).toMatchObject({ live: false, state: 'interrupted' })
  })

  it('skips entries that are not runs', async () => {
    await writeRun(root, '20261115-0900-no-started-at', { 'tty.log': 'x' })
    await writeRun(root, '.hidden', { started_at: '2026-11-15T09:00:00Z' })
    await writeRun(root, 'has space', { started_at: '2026-11-15T09:00:00Z' })
    await writeFile(join(root, '20261115-0900-a-file'), 'x')

    expect(await listRuns(config, createFakeTmux().tmux)).toEqual([])
  })

  it('reports activity time and falls back to the id when started_at is unreadable', async () => {
    const dir = await writeRun(root, '20261115-0930-alpha', {
      started_at: 'not a date',
      'tty.log': 'hi\n',
    })
    await utimes(
      join(dir, 'tty.log'),
      new Date('2026-11-15T09:31:00Z'),
      new Date('2026-11-15T09:31:00Z'),
    )

    const [run] = await listRuns(config, createFakeTmux().tmux)

    expect(run?.startedAt).toBe(new Date(2026, 10, 15, 9, 30).getTime())
    expect(run?.lastActivityAt).toBe(Date.parse('2026-11-15T09:31:00Z'))
  })

  it('returns no runs when the root or tmux is missing', async () => {
    const tmux = createFakeTmux()
    expect(await listRuns({ ...config, root: join(root, 'nope') }, tmux.tmux)).toEqual([])
    expect(await listRuns(config, () => Promise.resolve({ ok: false }))).toEqual([])
  })
})

describe('findRun', () => {
  it('finds one run with its directory and target', async () => {
    const dir = await writeRun(root, '20261115-0900-alpha', { started_at: '2026-11-15T09:00:00Z' })
    const id = parseRunId('20261115-0900-alpha') as RunId

    const run = await findRun(config, createFakeTmux().tmux, id)

    expect(run).toMatchObject({ dir, target: { session: 'maru-runs', window: id } })
    expect(
      await findRun(config, createFakeTmux().tmux, parseRunId('20261115-0900-x') as RunId),
    ).toBeNull()
  })
})
