import type { PendingFile } from './attachmentModel'

const files = new Map<string, PendingFile[]>()

export const composerAttachments = {
  get(key: string): PendingFile[] {
    return files.get(key) ?? []
  },
  set(key: string, pending: PendingFile[]): void {
    if (pending.length) files.set(key, pending)
    else files.delete(key)
  },
  reset(): void {
    files.clear()
  },
}
