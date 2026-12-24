#!/usr/bin/env node

import {
  JOB_KINDS,
  JOB_STATUSES,
  listJobs,
  nowIso,
  readJob,
  resolveJobsDir,
  writeJob,
} from './record.mjs'
import { reconcileWorkers } from './reconcile.mjs'

export function parseArgs(argv) {
  const args = [...argv]
  const command = args.shift()
  if (!command || command === '--help' || command === '-h') return { command: 'help' }
  const flags = {}
  while (args.length) {
    const flag = args.shift()
    if (!flag) break
    if (flag === '--json' || flag === '--stoppable') {
      flags[flag.slice(2)] = true
      continue
    }
    if (!flag.startsWith('--')) throw new Error(`unknown argument: ${flag}`)
    const key = flag.slice(2)
    const value = args.shift()
    if (value == null) throw new Error(`${flag} needs a value`)
    flags[key] = value
  }
  return { command, flags }
}

function jobsDirFrom(flags) {
  const override = typeof flags['jobs-dir'] === 'string' ? flags['jobs-dir'] : undefined
  return resolveJobsDir(override)
}

export function buildStartRecord(flags, now = nowIso()) {
  const id = String(flags.id ?? '')
  const title = String(flags.title ?? '')
  const kind = String(flags.kind ?? '')
  if (!id || !title || !kind) throw new Error('start needs --id, --title, and --kind')
  if (!JOB_KINDS.includes(kind)) throw new Error(`kind must be one of ${JOB_KINDS.join(', ')}`)
  const record = {
    version: 1,
    id,
    title,
    kind,
    where: {
      kind: String(flags['where-kind'] ?? 'gateway'),
      label: String(flags['where-label'] ?? 'gateway host'),
    },
    status: String(flags.status ?? 'running'),
    startedAt: now,
    updatedAt: now,
  }
  if (typeof flags.progress === 'string') record.progress = flags.progress
  if (typeof flags.session === 'string') record.parentSessionKey = flags.session
  if (typeof flags.agent === 'string') record.agentId = flags.agent
  if (flags.stoppable === true) record.stoppable = true
  if (typeof flags['native-ref'] === 'string') record.nativeRef = flags['native-ref']
  const links = {}
  if (typeof flags.url === 'string') links.url = flags.url
  if (typeof flags['pr-url'] === 'string') links.prUrl = flags['pr-url']
  if (typeof flags['log-path'] === 'string') links.logPath = flags['log-path']
  if (Object.keys(links).length) record.links = links

  if (kind === 'local-agent' || kind === 'terminal') {
    record.capabilities = ['steer', 'takeControl', 'release', 'stop']
    if (links.url || links.prUrl) record.capabilities.push('open')
    record.control = {
      kind: 'file',
      path: `work/jobs/${id}.control.json`,
    }
  } else if (kind === 'cloud-agent') {
    record.capabilities = ['steer', 'stop']
    if (links.url || links.prUrl) record.capabilities.push('open')
  } else if (kind === 'subagent') {
    record.capabilities = ['steer', 'stop']
  } else if (flags.stoppable === true) {
    record.capabilities = ['stop']
  }
  if (links.url || links.prUrl) {
    const caps = Array.isArray(record.capabilities) ? record.capabilities : []
    if (!caps.includes('open')) {
      record.capabilities = [...caps, 'open']
    }
  }
  return record
}

export function applyUpdate(current, flags, now = nowIso()) {
  const next = { ...current, updatedAt: now }
  if (typeof flags.status === 'string') {
    if (!JOB_STATUSES.includes(flags.status)) throw new Error('invalid status')
    next.status = flags.status
  }
  if (typeof flags.progress === 'string') next.progress = flags.progress
  if (typeof flags.title === 'string') next.title = flags.title
  const links = { ...(typeof current.links === 'object' && current.links ? current.links : {}) }
  let touched = false
  if (typeof flags.url === 'string') {
    links.url = flags.url
    touched = true
  }
  if (typeof flags['pr-url'] === 'string') {
    links.prUrl = flags['pr-url']
    touched = true
  }
  if (typeof flags['log-path'] === 'string') {
    links.logPath = flags['log-path']
    touched = true
  }
  if (touched) next.links = links
  return next
}

export function runCommand(input) {
  if (input.command === 'help') {
    return {
      ok: true,
      help: 'job.mjs start|update|finish|list|reconcile — see skills/jobs/SKILL.md',
    }
  }
  const flags = input.flags ?? {}
  const dir = jobsDirFrom(flags)

  if (input.command === 'start') {
    const record = writeJob(dir, buildStartRecord(flags))
    return { ok: true, record }
  }

  if (input.command === 'update' || input.command === 'finish') {
    const id = String(flags.id ?? '')
    if (!id) throw new Error(`${input.command} needs --id`)
    const current = readJob(dir, id)
    if (input.command === 'finish') {
      const status = String(flags.status ?? '')
      if (status !== 'done' && status !== 'failed' && status !== 'cancelled') {
        throw new Error('finish needs --status done|failed|cancelled')
      }
      flags.status = status
    }
    const record = writeJob(dir, applyUpdate(current, flags))
    return { ok: true, record }
  }

  if (input.command === 'list') {
    let rows = listJobs(dir)
    if (typeof flags.status === 'string') {
      rows = rows.filter((row) => row.status === flags.status)
    }
    return { ok: true, jobs: rows }
  }

  if (input.command === 'reconcile') {
    return { ok: true, changed: reconcileWorkers({ jobsDir: dir }) }
  }

  throw new Error(`unknown command: ${input.command}`)
}

async function main(argv = process.argv.slice(2)) {
  try {
    const parsed = parseArgs(argv)
    const result = runCommand(parsed)
    if (result.help) {
      process.stdout.write(`${result.help}\n`)
      return 0
    }
    if (parsed.command === 'list' && !parsed.flags?.json) {
      for (const job of result.jobs ?? []) {
        process.stdout.write(`${job.status}\t${job.id}\t${job.title}\n`)
      }
      return 0
    }
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    return 0
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`${message}\n`)
    return 1
  }
}

const entry = process.argv[1]?.replace(/\\/g, '/')
if (entry?.endsWith('/job.mjs') || entry?.endsWith('/jobs/scripts/job.mjs')) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      process.stderr.write(`${err instanceof Error ? err.message : err}\n`)
      process.exit(1)
    },
  )
}

export { main }
