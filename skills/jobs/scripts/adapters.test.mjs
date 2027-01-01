import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runAdapter, socketPathFrom } from '../adapters/common.mjs'
import { createCursorClient, mapRunStatus, watchCursorCloud } from '../adapters/cursor-cloud.mjs'
import { mapGhRunStatus, parseGhPr, parseGhPrState, parseGhRun, readGhPrState, summarizeChecks, watchGithub } from '../adapters/github.mjs'

function fakeDaemon(inboxes) {
  const queue = [...inboxes]
  const calls = []
  const call = async (method, params) => {
    calls.push([method, params])
    if (method === 'worker.inbox') return { requests: queue.shift() ?? [] }
    if (method === 'worker.finish') return { id: params.id, status: params.status }
    return { id: params.id }
  }
  return { calls, call, methods: () => calls.map(([method]) => method) }
}

function clientOf(runs) {
  const calls = []
  const queue = [...runs]
  return {
    calls,
    client: {
      async request(method, path, body) {
        calls.push([method, path, body])
        if (method === 'GET' && path === '/v1/agents/bc-test') {
          return { id: 'bc-test', url: 'https://cursor.example/agents/bc-test', latestRunId: 'run-1' }
        }
        if (method === 'GET' && path === '/v1/agents/bc-test/runs/run-1') {
          return { id: 'run-1', ...(queue.length > 1 ? queue.shift() : queue[0]) }
        }
        return { ok: true }
      },
    },
  }
}

test('cursor cloud adapter mirrors the run and applies steer and stop from the inbox', async () => {
  assert.equal(mapRunStatus('FINISHED'), 'done')
  assert.equal(mapRunStatus('WAITING_FOR_BACKGROUND_WORK'), 'running')
  assert.equal(mapRunStatus('EXPIRED'), 'failed')

  const daemon = fakeDaemon([[], [{ kind: 'steer', text: 'also fix lint' }, { kind: 'stop' }]])
  const { client, calls: api } = clientOf([
    { status: 'RUNNING', result: 'all tests pass', git: { branches: [{ prUrl: 'https://example.com/repo/pull/3' }] } },
    { status: 'RUNNING' },
    { status: 'CANCELLED' },
  ])
  await watchCursorCloud({
    flags: { id: 'cloud-1', 'agent-id': 'bc-test' },
    call: daemon.call,
    client,
    waitMs: async () => undefined,
  })

  const updates = daemon.calls.filter(([method]) => method === 'worker.update')
  assert.deepEqual(updates[0]?.[1], {
    id: 'cloud-1',
    key: updates[0]?.[1].key,
    status: 'running',
    progress: 'Cursor run running',
    links: { url: 'https://cursor.example/agents/bc-test', prUrl: 'https://example.com/repo/pull/3' },
  })
  assert.deepEqual(
    api.filter(([method]) => method === 'POST'),
    [
      ['POST', '/v1/agents/bc-test/runs', { prompt: { text: 'also fix lint' }, delivery: 'steer' }],
      ['POST', '/v1/agents/bc-test/runs/run-1/cancel', undefined],
    ],
  )
  const last = daemon.calls.at(-1)
  assert.equal(last?.[0], 'worker.finish')
  assert.equal(last?.[1].status, 'cancelled')
  assert.equal(daemon.methods().filter((method) => method === 'worker.finish').length, 1)
})

test('cursor cloud client sends the key as a bearer token and hides it from errors', async () => {
  let headers = {}
  const client = createCursorClient({
    apiKey: 'test-key-not-real',
    baseUrl: 'https://api.example.com',
    fetchImpl: async (_url, init) => {
      headers = init?.headers
      return new Response('{"error":"nope"}', { status: 404 })
    },
  })
  await assert.rejects(client.request('GET', '/v1/agents/x'), (error) => {
    assert.ok(!String(error).includes('test-key-not-real'))
    return true
  })
  assert.equal(headers.authorization, 'Bearer test-key-not-real')
})

test('github adapter reads one PR as state, checks, and title', async () => {
  const done = { status: 'COMPLETED', conclusion: 'SUCCESS' }
  const base = { title: 'Fix the build', createdAt: '2026-12-05T10:00:00Z', url: 'https://github.com/example/repo/pull/2' }
  assert.deepEqual(parseGhPrState({ ...base, state: 'OPEN', statusCheckRollup: [done, { status: 'IN_PROGRESS' }] }), {
    state: 'open', checks: 'pending', title: 'Fix the build', createdAt: base.createdAt, url: base.url,
  })
  assert.equal(parseGhPrState({ ...base, state: 'OPEN', statusCheckRollup: [done] }).checks, 'passed')
  assert.equal(parseGhPrState({ ...base, state: 'OPEN', statusCheckRollup: [done, { status: 'COMPLETED', conclusion: 'FAILURE' }] }).checks, 'failed')
  assert.equal(parseGhPrState({ ...base, state: 'OPEN', statusCheckRollup: [] }).checks, 'none')
  assert.equal(parseGhPrState({ ...base, state: 'MERGED', mergedAt: '2026-12-05T11:00:00Z' }).state, 'merged')
  assert.equal(parseGhPrState({ ...base, state: 'CLOSED' }).state, 'closed')
  const calls = []
  const runGh = async (args) => {
    calls.push(args)
    return { ok: true, stdout: JSON.stringify({ ...base, state: 'OPEN', statusCheckRollup: [done] }), stderr: '' }
  }
  assert.equal((await readGhPrState(runGh, 'example/repo', '2')).checks, 'passed')
  assert.deepEqual(calls[0].slice(0, 5), ['pr', 'view', '2', '--repo', 'example/repo'])
})

test('github adapter mirrors a run, re-runs it, and finishes', async () => {
  assert.equal(mapGhRunStatus('completed', 'success'), 'done')
  assert.equal(parseGhRun({ status: 'in_progress', conclusion: '', url: 'https://example.com/run' }).status, 'running')
  assert.equal(parseGhPr({ state: 'OPEN', url: 'https://github.com/example/repo/pull/2' }).status, 'waiting')
  assert.equal(
    summarizeChecks([
      { status: 'COMPLETED', conclusion: 'SUCCESS' },
      { status: 'COMPLETED', conclusion: 'FAILURE' },
      { status: 'IN_PROGRESS' },
    ]),
    '1 passed, 1 failed, 1 pending',
  )

  const daemon = fakeDaemon([[], [{ kind: 'rerun' }]])
  const views = [
    { status: 'in_progress', conclusion: '', url: 'https://example.com/run/99' },
    { status: 'completed', conclusion: 'failure' },
    { status: 'completed', conclusion: 'success' },
  ]
  const ghCalls = []
  await watchGithub({
    flags: { id: 'ci-1', repo: 'example/repo', 'run-id': '99' },
    call: daemon.call,
    waitMs: async () => undefined,
    runGh: async (args) => {
      ghCalls.push(args)
      if (args[1] === 'view') {
        const view = views.length > 1 ? views.shift() : views[0]
        return { ok: true, stdout: JSON.stringify(view), stderr: '' }
      }
      return { ok: true, stdout: '', stderr: '' }
    },
  })

  assert.deepEqual(ghCalls.find((args) => args[1] === 'rerun'), [
    'run',
    'rerun',
    '99',
    '--repo',
    'example/repo',
    '--failed',
  ])
  const progress = daemon.calls
    .filter(([method]) => method === 'worker.update')
    .map(([, params]) => params.progress)
  assert.ok(progress.includes('in_progress'))
  assert.ok(progress.includes('completed/success'))
  const finished = daemon.calls.filter(([method]) => method === 'worker.finish')
  assert.deepEqual(finished.map(([, params]) => params.status), ['done'])
})

test('github adapter re-runs the failed runs on a PR head branch', async () => {
  const daemon = fakeDaemon([[{ kind: 'rerun' }]])
  const ghCalls = []
  const prViews = [
    { state: 'OPEN', headRefName: 'feat/x', url: 'https://github.com/example/repo/pull/7' },
    { state: 'OPEN', headRefName: 'feat/x', url: 'https://github.com/example/repo/pull/7' },
    { state: 'MERGED', mergedAt: '2026-11-17T10:00:00Z', url: 'https://github.com/example/repo/pull/7' },
  ]
  await watchGithub({
    flags: { id: 'pr-2', repo: 'example/repo', pr: '7' },
    call: daemon.call,
    waitMs: async () => undefined,
    runGh: async (args) => {
      ghCalls.push(args)
      if (args[0] === 'pr') {
        const view = prViews.length > 1 ? prViews.shift() : prViews[0]
        return { ok: true, stdout: JSON.stringify(view), stderr: '' }
      }
      if (args[0] === 'run' && args[1] === 'list') {
        return {
          ok: true,
          stdout: JSON.stringify([
            { databaseId: 1, status: 'completed', conclusion: 'failure' },
            { databaseId: 2, status: 'completed', conclusion: 'success' },
          ]),
          stderr: '',
        }
      }
      return { ok: true, stdout: '', stderr: '' }
    },
  })
  assert.ok(ghCalls.some((args) => args.join(' ') === 'run rerun 1 --repo example/repo --failed'))
  assert.ok(!ghCalls.some((args) => args.join(' ').startsWith('run rerun 2')))
  const finished = daemon.calls.filter(([method]) => method === 'worker.finish')
  assert.deepEqual(finished.map(([, params]) => params.status), ['done'])
})

test('a stop that fails at the provider is reported and the worker stays live', async () => {
  const daemon = fakeDaemon([[{ kind: 'stop' }], []])
  await runAdapter({
    id: 'w-stop',
    everyMs: 1,
    call: daemon.call,
    poll: async () => ({ status: 'running', progress: 'working' }),
    stop: async () => {
      throw new Error('nothing is running')
    },
    maxPasses: 2,
    waitMs: async () => undefined,
  })
  const progress = daemon.calls
    .filter(([method]) => method === 'worker.update')
    .map(([, params]) => params.progress)
  assert.ok(progress.includes('stop failed: nothing is running'))
  assert.equal(daemon.methods().filter((method) => method === 'worker.finish').length, 0)
})

test('a rerun reports running for that pass even when the provider still shows the old status', async () => {
  const daemon = fakeDaemon([[{ kind: 'rerun' }], []])
  let polls = 0
  await runAdapter({
    id: 'w-rerun',
    everyMs: 1,
    call: daemon.call,
    poll: async () => {
      polls += 1
      return { status: 'done' }
    },
    rerun: async () => undefined,
    maxPasses: 2,
    waitMs: async () => undefined,
  })
  const statuses = daemon.calls
    .filter(([method]) => method === 'worker.update')
    .map(([, params]) => params.status)
  assert.deepEqual(statuses, ['running'])
  assert.equal(polls, 2)
})

test('adapter scripts leave no key in the calls they make', async () => {
  const daemon = fakeDaemon([[], [{ kind: 'stop' }]])
  const { client } = clientOf([{ status: 'RUNNING' }, { status: 'RUNNING' }, { status: 'CANCELLED' }])
  await watchCursorCloud({
    flags: { id: 'w-key', 'agent-id': 'bc-test' },
    call: daemon.call,
    client,
    waitMs: async () => undefined,
  })
  assert.ok(!JSON.stringify(daemon.calls).includes('test-key-not-real'))
})

test('socket path prefers CLASSIFY_SOCKET and accepts legacy MARU_SOCKET', () => {
  assert.equal(socketPathFrom({ CLASSIFY_SOCKET: '/new.sock', MARU_SOCKET: '/old.sock' }), '/new.sock')
  assert.equal(socketPathFrom({ MARU_SOCKET: '/old.sock' }), '/old.sock')
})

test('a cancelled Actions job needs a later successful replacement from the same repository and workflow', () => {
  const cancelled = {
    name: 'rules', workflowName: 'PR rules', status: 'COMPLETED', conclusion: 'CANCELLED',
    completedAt: '2026-12-05T10:03:00Z', detailsUrl: 'https://github.com/example/repo/actions/runs/42/job/11',
  }
  const retry = {
    ...cancelled, conclusion: 'SUCCESS', startedAt: '2026-12-05T10:04:00Z',
    completedAt: '2026-12-05T10:05:00Z', detailsUrl: 'https://github.com/example/repo/actions/runs/43/job/12',
  }
  const checks = (...statusCheckRollup) => parseGhPrState({ state: 'MERGED', statusCheckRollup }).checks
  assert.equal(checks(retry, cancelled), 'passed')
  assert.equal(checks(cancelled), 'failed')
  assert.equal(checks(cancelled, { ...retry, status: 'IN_PROGRESS', conclusion: '' }), 'pending')
  assert.equal(checks(cancelled, { ...retry, workflowName: 'Other' }), 'failed')
  assert.equal(checks(cancelled, { ...retry, name: 'other' }), 'failed')
  assert.equal(checks(cancelled, { ...retry, detailsUrl: 'https://github.com/example/other/actions/runs/43/job/12' }), 'failed')
  assert.equal(checks(cancelled, { ...retry, startedAt: '2026-12-05T10:02:00Z' }), 'failed')
  assert.equal(checks(cancelled, { ...retry, conclusion: 'SKIPPED' }), 'failed')
  assert.equal(checks({ ...cancelled, conclusion: 'FAILURE' }, retry), 'failed')
})
