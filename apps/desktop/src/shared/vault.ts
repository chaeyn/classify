import type { FeatureMissing } from '@chaeyn/classify-protocol'

export const VAULT_CHANNELS = {
  status: 'vault:status',
  use: 'vault:use',
  list: 'vault:list',
  read: 'vault:read',
  write: 'vault:write',
  search: 'vault:search',
} as const

export type VaultStatus = {
  path: string
  git: boolean
  notes: number
  embeddings?: { url: string; local: boolean; answering: boolean; model?: string }
}

export type VaultEntry = { kind: 'folder' | 'note'; path: string; title: string }

type VaultLink = { target: string; path: string | null }

export type VaultNote = {
  path: string
  title: string
  version: string
  body: string
  tags: string[]
  links: VaultLink[]
  backlinks: string[]
}

export type VaultHit = { path: string; title: string; snippet: string }

export type VaultFailureCode = 'conflict' | 'not_found' | 'offline' | 'failed'

export type VaultResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: VaultFailureCode; error: string }
  | { ok: false; code: 'outdated'; error: string; missing: FeatureMissing }

export type VaultUseInput = { path: string; initGit: boolean }

export type VaultWriteInput = { path: string; body: string; version: string }

export type VaultApi = {
  status(): Promise<VaultResult<VaultStatus>>
  use(input: VaultUseInput): Promise<VaultResult<VaultStatus>>
  list(folder: string): Promise<VaultResult<VaultEntry[]>>
  read(path: string): Promise<VaultResult<VaultNote>>
  write(input: VaultWriteInput): Promise<VaultResult<VaultNote>>
  search(query: string): Promise<VaultResult<VaultHit[]>>
}

type Json = Record<string, unknown>

function record(value: unknown): Json | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Json)
    : null
}

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function rows(value: unknown, key: string): Json[] {
  const list = record(value)?.[key]
  if (!Array.isArray(list)) return []
  return list.map(record).filter((row): row is Json => row !== null)
}

export function parseVaultEntries(value: unknown): VaultEntry[] {
  const entries: VaultEntry[] = []
  for (const row of rows(value, 'items')) {
    const path = text(row.path)
    const title = text(row.title)
    if (path === null || title === null) continue
    entries.push({ kind: row.kind === 'folder' ? 'folder' : 'note', path, title })
  }
  return entries
}

export function parseVaultNote(value: unknown): VaultNote | null {
  const note = record(value)
  if (!note) return null
  const path = text(note.path)
  const title = text(note.title)
  const version = text(note.version)
  const body = text(note.body)
  if (path === null || title === null || version === null || body === null) return null
  const strings = (list: unknown) =>
    Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string') : []
  const links = rows(note, 'links').flatMap((link) => {
    const target = text(link.target)
    return target === null ? [] : [{ target, path: text(link.path) }]
  })
  return {
    path,
    title,
    version,
    body,
    tags: strings(note.tags),
    links,
    backlinks: strings(note.backlinks),
  }
}

export function parseVaultHits(value: unknown): VaultHit[] {
  return rows(value, 'documents').flatMap((row) => {
    const path = text(row.path)
    const title = text(row.title)
    return path === null || title === null
      ? []
      : [{ path, title, snippet: text(row.snippet) ?? '' }]
  })
}

export function parseVaultUse(raw: unknown): VaultUseInput | null {
  const input = record(raw)
  const path = text(input?.path)?.trim()
  if (!path) return null
  return { path, initGit: input?.initGit === true }
}

export function parseVaultWrite(raw: unknown): VaultWriteInput | null {
  const input = record(raw)
  const path = text(input?.path)
  const body = text(input?.body)
  const version = text(input?.version)
  if (!path || body === null || !version) return null
  return { path, body, version }
}

export function noteTitle(path: string): string {
  return (path.split('/').at(-1) ?? path).replace(/\.md$/i, '')
}
