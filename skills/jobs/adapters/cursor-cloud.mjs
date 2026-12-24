#!/usr/bin/env node
import { readableText } from '../scripts/launch.mjs'
import { everyMsFrom, exitCodeOf, parseArgs, runAdapter, runIfEntry } from './common.mjs'

export { parseArgs }

const LIVE_RUN = new Set(['CREATING', 'RUNNING', 'WAITING_FOR_BACKGROUND_WORK'])

export function mapRunStatus(status) {
  switch (status) {
    case 'CREATING':
      return 'queued'
    case 'RUNNING':
    case 'WAITING_FOR_BACKGROUND_WORK':
      return 'running'
    case 'FINISHED':
      return 'done'
    case 'CANCELLED':
      return 'cancelled'
    case 'ERROR':
    case 'EXPIRED':
      return 'failed'
    default:
      return 'waiting'
  }
}

export function createCursorClient(options = {}) {
  const apiKey = options.apiKey ?? process.env.CURSOR_API_KEY ?? ''
  if (!apiKey) throw new Error('set CURSOR_API_KEY to your Cursor API key')
  const baseUrl = options.baseUrl ?? process.env.CURSOR_API_BASE ?? 'https://api.cursor.com'
  const fetchImpl = options.fetchImpl ?? fetch
  return {
    async request(method, path, body) {
      const response = await fetchImpl(`${baseUrl}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${apiKey}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      const text = await response.text()
      if (!response.ok) {
        throw new Error(`Cursor API ${method} ${path} → ${response.status} ${text.slice(0, 200)}`)
      }
      return text ? JSON.parse(text) : {}
    },
  }
}

export function summarizeCloudAgent(agent, run) {
  const runStatus = String(run?.status ?? '')
  const branches = Array.isArray(run?.git?.branches) ? run.git.branches : []
  const prUrl = branches.map((branch) => branch?.prUrl).find((url) => typeof url === 'string')
  const output = typeof run?.result === 'string' ? readableText(run.result) : ''
  return {
    status: run ? mapRunStatus(runStatus) : 'queued',
    progress: run ? `Cursor run ${runStatus.toLowerCase().replace(/_/g, ' ')}` : 'Waiting for the first run',
    live: LIVE_RUN.has(runStatus),
    runId: typeof run?.id === 'string' ? run.id : null,
    ...(output ? { output } : {}),
    ...(typeof agent.url === 'string' ? { url: agent.url } : {}),
    ...(prUrl ? { prUrl } : {}),
  }
}

async function readAgent(client, agentId) {
  const path = `/v1/agents/${encodeURIComponent(agentId)}`
  const agent = await client.request('GET', path)
  const runId = typeof agent.latestRunId === 'string' ? agent.latestRunId : ''
  const run = runId ? await client.request('GET', `${path}/runs/${encodeURIComponent(runId)}`) : null
  return summarizeCloudAgent(agent, run)
}

export async function watchCursorCloud(options) {
  const { flags } = options
  const id = String(flags.id ?? '')
  const agentId = String(flags['agent-id'] ?? '')
  if (!id || !agentId) throw new Error('watch needs --id and --agent-id')
  const client = options.client ?? createCursorClient()
  const agentPath = `/v1/agents/${encodeURIComponent(agentId)}`
  let summary = await readAgent(client, agentId)
  let seenPrUrl = summary.prUrl ?? ''
  await runAdapter({
    id,
    everyMs: everyMsFrom(flags),
    ...(options.call === undefined ? {} : { call: options.call }),
    ...(options.waitMs === undefined ? {} : { waitMs: options.waitMs }),
    poll: async () => {
      summary = await readAgent(client, agentId)
      if (summary.prUrl) seenPrUrl = summary.prUrl
      const links = {
        ...(summary.url ? { url: summary.url } : {}),
        ...(seenPrUrl ? { prUrl: seenPrUrl } : {}),
      }
      return {
        status: summary.status,
        progress: summary.progress,
        ...(Object.keys(links).length > 0 ? { links } : {}),
      }
    },
    steer: async (text) => {
      const prompt = text.trim()
      if (!prompt) throw new Error('empty follow-up')
      await client.request('POST', `${agentPath}/runs`, {
        prompt: { text: prompt },
        ...(summary.live ? { delivery: 'steer' } : {}),
      })
    },
    stop: async () => {
      if (!summary.live || !summary.runId) throw new Error('nothing is running')
      await client.request('POST', `${agentPath}/runs/${encodeURIComponent(summary.runId)}/cancel`)
    },
    rerun: async () => {
      await client.request('POST', `${agentPath}/runs`, { prompt: { text: 'Continue the previous task.' } })
    },
  })
}

async function main(argv) {
  try {
    const parsed = parseArgs(argv)
    if (parsed.command !== 'watch') {
      process.stdout.write('usage: cursor-cloud.mjs watch --id <worker-id> --agent-id <cloud-agent-id> [--every 30]\n')
      return parsed.command === 'help' ? 0 : 1
    }
    await watchCursorCloud({ flags: parsed.flags })
    return 0
  } catch (error) {
    return exitCodeOf(error)
  }
}

runIfEntry(main, 'cursor-cloud.mjs')

export { main }
