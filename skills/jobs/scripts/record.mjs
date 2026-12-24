import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const JOB_RECORD_VERSION = 1
export const JOB_KINDS = [
  'terminal',
  'subagent',
  'local-agent',
  'cloud-agent',
  'ci',
  'pr',
  'cron',
  'other',
]
export const JOB_STATUSES = [
  'queued',
  'running',
  'waiting',
  'blocked',
  'done',
  'failed',
  'cancelled',
  'stale',
]

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/

export function looksLikeSecret(text) {
  if (/Bearer\s+[A-Za-z0-9._-]+/i.test(text)) return true
  if (/ghp_[A-Za-z0-9]{20,}/.test(text)) return true
  if (/github_pat_[A-Za-z0-9_]{20,}/.test(text)) return true
  if (/xox[baprs]-[A-Za-z0-9-]{10,}/i.test(text)) return true
  if (/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(text)) return true
  if (/(?:api[_-]?key|token|password|secret)\s*[:=]\s*\S+/i.test(text)) return true
  return false
}

export function parseJobRecord(raw) {
  const errors = []
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, errors: ['job record must be a JSON object'] }
  }
  const value = raw
  if (value.version !== JOB_RECORD_VERSION) errors.push(`version must be ${JOB_RECORD_VERSION}`)
  const id = typeof value.id === 'string' ? value.id.trim() : ''
  if (!ID_RE.test(id)) errors.push('id is invalid')
  const title = typeof value.title === 'string' ? value.title.trim() : ''
  if (!title || title.length > 200) errors.push('title is invalid')
  if (looksLikeSecret(title)) errors.push('title must not contain secrets')
  if (!JOB_KINDS.includes(value.kind)) errors.push('kind is invalid')
  if (!JOB_STATUSES.includes(value.status)) errors.push('status is invalid')
  const where = value.where
  if (typeof where !== 'object' || where === null || Array.isArray(where)) {
    errors.push('where is invalid')
  } else {
    const kind = where.kind
    const label = where.label
    if (kind !== 'gateway' && kind !== 'node' && kind !== 'cloud' && kind !== 'unknown') {
      errors.push('where.kind is invalid')
    }
    if (typeof label !== 'string' || !label.trim() || label.length > 200) {
      errors.push('where.label is invalid')
    }
  }
  for (const key of ['startedAt', 'updatedAt']) {
    const stamp = value[key]
    if (typeof stamp !== 'string' || !ISO_RE.test(stamp)) errors.push(`${key} must be ISO 8601`)
  }
  if (value.progress !== undefined) {
    if (typeof value.progress !== 'string' || !value.progress.trim() || value.progress.length > 500) {
      errors.push('progress is invalid')
    } else if (looksLikeSecret(value.progress)) errors.push('progress must not contain secrets')
  }
  if (value.links !== undefined) {
    if (typeof value.links !== 'object' || value.links === null || Array.isArray(value.links)) {
      errors.push('links is invalid')
    } else {
      for (const key of ['url', 'prUrl']) {
        const url = value.links[key]
        if (url === undefined) continue
        if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) errors.push(`links.${key} must be http(s)`)
      }
    }
  }
  if (errors.length) return { ok: false, errors }
  return { ok: true, record: value }
}

export function serializeJobRecord(record) {
  return `${JSON.stringify(record, null, 2)}\n`
}

export function resolveJobsDir(override, env = process.env, cwd = process.cwd()) {
  if (override) return override
  if (env.CLASSIFY_JOBS_DIR) return env.CLASSIFY_JOBS_DIR
  if (env.MARU_JOBS_DIR) return env.MARU_JOBS_DIR
  return join(cwd, 'work', 'jobs')
}

export function jobPath(jobsDir, id) {
  return join(jobsDir, `${id}.json`)
}

export function readJob(jobsDir, id) {
  const text = readFileSync(jobPath(jobsDir, id), 'utf8')
  const parsed = parseJobRecord(JSON.parse(text))
  if (!parsed.ok) throw new Error(parsed.errors.join('; '))
  return parsed.record
}

export function writeJob(jobsDir, record) {
  const parsed = parseJobRecord(record)
  if (!parsed.ok) throw new Error(parsed.errors.join('; '))
  mkdirSync(jobsDir, { recursive: true, mode: 0o700 })
  const target = jobPath(jobsDir, parsed.record.id)
  const temp = `${target}.${process.pid}.tmp`
  writeFileSync(temp, serializeJobRecord(parsed.record), { encoding: 'utf8', mode: 0o600 })
  renameSync(temp, target)
  return parsed.record
}

export function listJobs(jobsDir) {
  mkdirSync(jobsDir, { recursive: true, mode: 0o700 })
  return readdirSync(jobsDir)
    .filter(
      (name) =>
        /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.json$/.test(name) && !name.endsWith('.control.json'),
    )
    .flatMap((name) => {
      try {
        return [readJob(jobsDir, name.slice(0, -'.json'.length))]
      } catch {
        return []
      }
    })
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
}

export function nowIso(now = new Date()) {
  return now.toISOString()
}
