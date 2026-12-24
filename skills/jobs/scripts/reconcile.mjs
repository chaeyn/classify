import { spawnSync } from 'node:child_process'
import { listJobs, nowIso, writeJob } from './record.mjs'
import { claudeSessionPath, claudeTranscript, claudeTurnEnded, readJsonlTail } from './transcript.mjs'

const OPEN_STATUSES = new Set(['queued', 'running', 'waiting', 'blocked', 'stale'])

export function parsePanes(text) {
  const panes = new Map()
  for (const line of text.split('\n')) {
    const [target, dead, status] = line.split('\t')
    if (!target) continue
    const exitCode = status && /^\d+$/.test(status) ? Number(status) : null
    panes.set(target, { dead: dead === '1', exitCode })
  }
  return panes
}

export function listTmuxPanes() {
  const result = spawnSync(
    'tmux',
    ['list-panes', '-a', '-F', '#{session_name}:#{window_name}\t#{pane_dead}\t#{pane_dead_status}'],
    { encoding: 'utf8' },
  )
  if (result.error) return null
  if (result.status === 0) return parsePanes(result.stdout)
  return /no server running|error connecting/i.test(result.stderr) ? new Map() : null
}

function readClaudeSession(sessionId) {
  const path = claudeSessionPath('', sessionId)
  return path ? readJsonlTail(path) : ''
}

export function workerOutcome({ target, panes, sessionJsonl }) {
  if (panes) {
    const pane = panes.get(target)
    if (!pane) return { status: 'done', progress: 'tmux window closed' }
    if (pane.dead) {
      return pane.exitCode === 0 || pane.exitCode === null
        ? { status: 'done', progress: 'exited' }
        : { status: 'failed', progress: `exited with code ${String(pane.exitCode)}` }
    }
  }
  if (sessionJsonl && claudeTurnEnded(sessionJsonl)) return { status: 'done', progress: 'Finished' }
  return null
}

export function reconcileWorkers(options) {
  const listPanes = options.listPanes ?? listTmuxPanes
  const readSession = options.readSession ?? readClaudeSession
  const candidates = listJobs(options.jobsDir).filter(
    (record) => OPEN_STATUSES.has(record.status) && record.attach?.kind === 'tmux',
  )
  if (candidates.length === 0) return []
  const panes = listPanes()
  const changes = []
  for (const record of candidates) {
    const sessionJsonl = typeof record.claudeSessionId === 'string' ? readSession(record.claudeSessionId) : ''
    if (sessionJsonl) {
      const transcript = claudeTranscript(sessionJsonl)
      if (transcript.length && JSON.stringify(transcript) !== JSON.stringify(record.transcript)) {
        writeJob(options.jobsDir, { ...record, transcript, updatedAt: nowIso() })
      }
    }
    const outcome = workerOutcome({ target: record.attach.target, panes, sessionJsonl })
    if (!outcome) continue
    const latest = listJobs(options.jobsDir).find((row) => row.id === record.id) ?? record
    writeJob(options.jobsDir, { ...latest, ...outcome, updatedAt: nowIso() })
    changes.push({ id: record.id, ...outcome })
  }
  return changes
}
