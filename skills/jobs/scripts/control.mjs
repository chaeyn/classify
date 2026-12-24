import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export function controlPath(jobsDir, id) {
  return join(jobsDir, `${id}.control.json`)
}

export function emptyControlFile(workerId) {
  return { version: 1, workerId, pending: [], processed: [] }
}

export function parseControlFile(raw) {
  if (typeof raw !== 'object' || raw === null) return null
  const value = raw
  if (value.version !== 1) return null
  const workerId = typeof value.workerId === 'string' ? value.workerId : ''
  if (!workerId) return null
  const pending = Array.isArray(value.pending) ? value.pending : []
  const processed = Array.isArray(value.processed) ? value.processed : []
  return { version: 1, workerId, pending, processed }
}

export function readControlFile(jobsDir, id) {
  const path = controlPath(jobsDir, id)
  if (!existsSync(path)) return emptyControlFile(id)
  try {
    const parsed = parseControlFile(JSON.parse(readFileSync(path, 'utf8')))
    return parsed ?? emptyControlFile(id)
  } catch {
    return emptyControlFile(id)
  }
}

export function writeControlFile(jobsDir, file) {
  mkdirSync(jobsDir, { recursive: true, mode: 0o700 })
  const target = controlPath(jobsDir, String(file.workerId))
  const temp = `${target}.${process.pid}.tmp`
  writeFileSync(temp, `${JSON.stringify(file, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  renameSync(temp, target)
}

export async function drainControlPending(jobsDir, id, handler) {
  const file = readControlFile(jobsDir, id)
  if (!file.pending.length) return { handled: 0, file }
  const results = new Map()
  for (const req of file.pending) {
    if (!req || typeof req !== 'object') continue
    results.set(req.id, (await handler(req)) ?? { ...req, status: 'done' })
  }
  const fresh = readControlFile(jobsDir, id)
  const pending = fresh.pending.flatMap((req) => {
    const result = results.get(req?.id)
    if (!result) return [req]
    return result.status === 'pending' ? [result] : []
  })
  const finished = [...results.values()].filter((result) => result.status !== 'pending')
  const next = { ...fresh, pending, processed: [...fresh.processed, ...finished].slice(-50) }
  writeControlFile(jobsDir, next)
  return { handled: results.size, file: next }
}
