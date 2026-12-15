import { formatDateTime } from '../i18n'

export function pickMemoryAgent(
  agentIds: readonly string[],
  chosen: string,
  current: string | undefined,
): string {
  if (chosen && agentIds.includes(chosen)) return chosen
  if (current && agentIds.includes(current)) return current
  return agentIds[0] ?? ''
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

export function formatUpdatedAt(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '—'
  try {
    return formatDateTime(ms, {
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    })
  } catch {
    return '—'
  }
}

export type MemoryFileKind =
  'profile' | 'episodic' | 'site' | 'work' | 'artifacts-code' | 'artifacts-logs' | 'artifacts-cache'

export const MEMORY_FILE_KINDS: readonly MemoryFileKind[] = [
  'profile',
  'episodic',
  'site',
  'work',
  'artifacts-code',
  'artifacts-logs',
  'artifacts-cache',
]
