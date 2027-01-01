#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { everyMsFrom, exitCodeOf, parseArgs, runAdapter, runIfEntry } from './common.mjs'

export { parseArgs }

export function mapGhRunStatus(status, conclusion) {
  const s = status.toLowerCase()
  const c = (conclusion || '').toLowerCase()
  if (s === 'queued' || s === 'pending' || s === 'requested' || s === 'waiting') return 'queued'
  if (s === 'in_progress' || s === 'running') return 'running'
  if (s === 'completed') {
    if (c === 'success') return 'done'
    if (c === 'cancelled') return 'cancelled'
    return 'failed'
  }
  return 'waiting'
}

export function parseGhRun(raw) {
  if (typeof raw !== 'object' || raw === null) throw new Error('invalid gh run json')
  const row = raw
  const status = String(row.status ?? '')
  const conclusion = String(row.conclusion ?? '')
  const url = typeof row.url === 'string' ? row.url : typeof row.html_url === 'string' ? row.html_url : undefined
  const name = typeof row.workflowName === 'string' ? `${row.workflowName}: ` : ''
  return {
    status: mapGhRunStatus(status, conclusion),
    progress: `${name}${status}${conclusion ? `/${conclusion}` : ''}`.slice(0, 500),
    failed: status === 'completed' && conclusion !== 'success' && conclusion !== 'cancelled',
    ...(url ? { url } : {}),
  }
}

function replacedCancellation(row, rollup) {
  const action = /^(https:\/\/github\.com\/[^/]+\/[^/]+\/actions\/runs\/)\d+\/job\/\d+$/
  const prefix = action.exec(row.detailsUrl)?.[1]
  if (!prefix || !row.workflowName || !row.name) return false
  return rollup.some((next) =>
    next?.workflowName === row.workflowName && next.name === row.name &&
    next.status === 'COMPLETED' && next.conclusion === 'SUCCESS' &&
    action.exec(next.detailsUrl)?.[1] === prefix && Date.parse(next.startedAt) > Date.parse(row.completedAt))
}

export function countChecks(rollup) {
  const counts = { passed: 0, failed: 0, pending: 0 }
  if (!Array.isArray(rollup)) return counts
  for (const check of rollup) {
    const row = check ?? {}
    const outcome = String(row.conclusion ?? row.state ?? '').toUpperCase()
    const status = String(row.status ?? '').toUpperCase()
    if (status === 'COMPLETED' && outcome === 'CANCELLED' && replacedCancellation(row, rollup)) continue
    if (status && status !== 'COMPLETED') counts.pending += 1
    else if (outcome === 'SUCCESS' || outcome === 'NEUTRAL' || outcome === 'SKIPPED') counts.passed += 1
    else if (outcome === 'PENDING' || outcome === 'EXPECTED' || outcome === '') counts.pending += 1
    else counts.failed += 1
  }
  return counts
}

export function summarizeChecks(rollup) {
  const counts = countChecks(rollup)
  return Object.entries(counts)
    .filter(([, n]) => n > 0)
    .map(([label, n]) => `${n} ${label}`)
    .join(', ')
}

export function parseGhPr(raw) {
  if (typeof raw !== 'object' || raw === null) throw new Error('invalid gh pr json')
  const row = raw
  const state = String(row.state ?? '').toLowerCase()
  const merged = row.merged === true || String(row.mergedAt ?? row.merged_at ?? '') !== ''
  const url = typeof row.url === 'string' ? row.url : undefined
  const checks = summarizeChecks(row.statusCheckRollup)
  let status = 'waiting'
  if (merged || state === 'merged') status = 'done'
  else if (state === 'closed') status = 'cancelled'
  return {
    status,
    progress: merged ? 'PR merged' : `PR ${state || 'open'}${checks ? ` · checks: ${checks}` : ''}`,
    headRefName: typeof row.headRefName === 'string' ? row.headRefName : '',
    ...(url ? { prUrl: url, url } : {}),
  }
}

export function parseGhPrState(raw) {
  if (typeof raw !== 'object' || raw === null) throw new Error('invalid gh pr json')
  const row = raw
  const state = String(row.state ?? '').toLowerCase()
  const merged = row.merged === true || String(row.mergedAt ?? row.merged_at ?? '') !== ''
  const counts = countChecks(row.statusCheckRollup)
  let checks = 'none'
  if (counts.passed + counts.failed + counts.pending > 0) {
    checks = counts.pending > 0 ? 'pending' : counts.failed > 0 ? 'failed' : 'passed'
  }
  return {
    state: merged || state === 'merged' ? 'merged' : state === 'closed' ? 'closed' : 'open',
    checks,
    title: typeof row.title === 'string' ? row.title.slice(0, 200) : '',
    createdAt: typeof row.createdAt === 'string' ? row.createdAt : '',
    ...(typeof row.url === 'string' ? { url: row.url } : {}),
  }
}

export async function readGhPrState(runGh, repo, pr) {
  return parseGhPrState(
    await ghJson(runGh, ['pr', 'view', pr, '--repo', repo, '--json', 'state,mergedAt,url,title,createdAt,statusCheckRollup']),
  )
}

async function defaultGh(ghArgs) {
  const child = spawn('gh', ghArgs, { stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stdout?.on('data', (chunk) => {
    stdout += String(chunk)
  })
  child.stderr?.on('data', (chunk) => {
    stderr += String(chunk)
  })
  const code = await new Promise((resolve) => {
    child.on('close', resolve)
    child.on('error', () => resolve(127))
  })
  return { ok: code === 0, stdout, stderr }
}

async function ghJson(runGh, args) {
  const result = await runGh(args)
  if (!result.ok) throw new Error(result.stderr.trim() || `gh ${args.slice(0, 2).join(' ')} failed`)
  return JSON.parse(result.stdout)
}

async function ghAction(runGh, args) {
  const result = await runGh(args)
  if (result.ok) return
  throw new Error(result.stderr.trim() || `gh ${args.slice(0, 2).join(' ')} failed`)
}

export async function watchGithub(options) {
  const { flags } = options
  const id = String(flags.id ?? '')
  const repo = String(flags.repo ?? '')
  if (!id || !repo) throw new Error('watch needs --id and --repo')
  const runId = typeof flags['run-id'] === 'string' ? flags['run-id'] : ''
  const pr = typeof flags.pr === 'string' ? flags.pr : ''
  if (!runId && !pr) throw new Error('watch needs --run-id or --pr')
  const runGh = options.runGh ?? defaultGh

  const read = async () =>
    runId
      ? parseGhRun(
          await ghJson(runGh, ['run', 'view', runId, '--repo', repo, '--json', 'status,conclusion,url,workflowName']),
        )
      : parseGhPr(
          await ghJson(runGh, ['pr', 'view', pr, '--repo', repo, '--json', 'state,mergedAt,url,headRefName,statusCheckRollup']),
        )

  await runAdapter({
    id,
    everyMs: everyMsFrom(flags),
    ...(options.call === undefined ? {} : { call: options.call }),
    ...(options.waitMs === undefined ? {} : { waitMs: options.waitMs }),
    poll: async () => {
      const parsed = await read()
      const links = {
        ...('url' in parsed && parsed.url ? { url: parsed.url } : {}),
        ...('prUrl' in parsed && parsed.prUrl ? { prUrl: parsed.prUrl } : {}),
      }
      return {
        status: parsed.status,
        progress: parsed.progress,
        ...(Object.keys(links).length > 0 ? { links } : {}),
      }
    },
    stop: async () => {
      if (!runId) throw new Error('a pull request cannot be stopped')
      await ghAction(runGh, ['run', 'cancel', runId, '--repo', repo])
    },
    rerun: async () => {
      if (runId) {
        const parsed = await read()
        const failedOnly = 'failed' in parsed && parsed.failed ? ['--failed'] : []
        await ghAction(runGh, ['run', 'rerun', runId, '--repo', repo, ...failedOnly])
        return
      }
      const parsed = await read()
      const head = 'headRefName' in parsed ? parsed.headRefName : ''
      if (!head) throw new Error('the PR has no head branch')
      const runs = await ghJson(runGh, [
        'run',
        'list',
        '--repo',
        repo,
        '--branch',
        head,
        '--json',
        'databaseId,status,conclusion',
        '--limit',
        '20',
      ])
      const failed = (Array.isArray(runs) ? runs : []).filter(
        (run) => run?.status === 'completed' && run.conclusion !== 'success' && run.conclusion !== 'cancelled',
      )
      if (failed.length === 0) throw new Error('no failed runs to re-run')
      for (const run of failed) {
        await ghAction(runGh, ['run', 'rerun', String(run.databaseId), '--repo', repo, '--failed'])
      }
    },
  })
}

async function main(argv) {
  try {
    const parsed = parseArgs(argv)
    if (parsed.command === 'pr-state') {
      const repo = String(parsed.flags.repo ?? '')
      const pr = String(parsed.flags.pr ?? '')
      if (!repo || !pr) throw new Error('pr-state needs --repo and --pr')
      process.stdout.write(`${JSON.stringify(await readGhPrState(defaultGh, repo, pr))}\n`)
      return 0
    }
    if (parsed.command !== 'watch') {
      process.stdout.write(
        'usage: github.mjs watch --id <worker-id> --repo owner/name (--run-id <id>|--pr <n>) [--every 30]\n' +
          '       github.mjs pr-state --repo owner/name --pr <n>\n',
      )
      return parsed.command === 'help' ? 0 : 1
    }
    await watchGithub({ flags: parsed.flags })
    return 0
  } catch (error) {
    return exitCodeOf(error)
  }
}

runIfEntry(main, 'github.mjs')

export { main }
