type WorkerPaneRef = {
  readonly agentId: string
  readonly sessionKey: string | null
  readonly teamId: string | null
  readonly workerId: string | null
}

const WORKER_PREFIX = 'worker:'
const SUBAGENT_PREFIX = 'subagent:'

export function workerPaneRef(input: WorkerPaneRef): string {
  const params = new URLSearchParams()
  params.set('agent', input.agentId)
  if (input.sessionKey) params.set('session', input.sessionKey)
  if (input.teamId) params.set('team', input.teamId)
  if (input.workerId) params.set('worker', input.workerId)
  return `${WORKER_PREFIX}${params.toString()}`
}

export function parseWorkerPaneRef(ref: string | null): WorkerPaneRef | null {
  if (!ref || !ref.startsWith(WORKER_PREFIX)) return null
  const params = new URLSearchParams(ref.slice(WORKER_PREFIX.length))
  const agentId = params.get('agent')
  if (!agentId) return null
  return {
    agentId,
    sessionKey: params.get('session'),
    teamId: params.get('team'),
    workerId: params.get('worker'),
  }
}

export function subagentPaneRef(sessionKey: string): string {
  return `${SUBAGENT_PREFIX}${sessionKey}`
}

export function parseSubagentPaneRef(ref: string | null): string | null {
  if (!ref || !ref.startsWith(SUBAGENT_PREFIX)) return null
  const key = ref.slice(SUBAGENT_PREFIX.length)
  return key.length > 0 ? key : null
}
