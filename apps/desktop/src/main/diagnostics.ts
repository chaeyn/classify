import { classifyServerReachLabel, type ClassifyServerView } from '../shared/connection'
import { redact } from './log'

export type DiagnosticsInput = {
  app: { version: string; build: string; platform: string; arch: string; electron: string }
  userData: string
  home: string
  migration: { from: string | null; copied: readonly string[] }
  hasCfAccess: boolean
  device: { id: string; persistent: boolean; unsavedReason: string | null }
  server: ClassifyServerView
  logTail: readonly string[]
  secrets: readonly (string | undefined)[]
}

function statusLine({ status }: ClassifyServerView): string {
  switch (status.kind) {
    case 'off':
      return 'not paired'
    case 'connecting':
    case 'connected':
      return status.kind
    case 'reconnecting':
      return `reconnecting: ${status.reason}`
    case 'refused':
      return `refused (${status.code}): ${status.reason}`
    case 'moved':
      return `moved to ${status.moved.name}`
  }
}

const yesNo = (value: boolean) => (value ? 'yes' : 'no')

export function diagnosticsReport(input: DiagnosticsInput): string {
  const { app, device, server } = input
  const lines = [
    `Classify ${app.version} (build ${app.build}) on ${app.platform}-${app.arch}, Electron ${app.electron}`,
    `data folder: ${input.userData}`,
    `migrated: ${input.migration.from ? `${input.migration.copied.join(', ')} from ${input.migration.from}` : 'nothing'}`,
    `classify server: ${server.reach ? classifyServerReachLabel(server.reach) : 'none'}`,
    `status: ${statusLine(server)}`,
    `cloudflare access set: ${yesNo(input.hasCfAccess)}`,
    `device: ${device.id.slice(0, 8)}, saved: ${device.persistent ? 'yes' : `no (${device.unsavedReason ?? 'no reason given'})`}`,
  ]
  if (input.logTail.length > 0) lines.push('', 'recent log:', ...input.logTail)
  const text = redact(lines.join('\n'), input.secrets)
  return input.home ? text.split(input.home).join('~') : text
}
