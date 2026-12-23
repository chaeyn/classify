import { randomUUID } from 'node:crypto'
import type { BotFile, MethodName, Params, Result } from '@chaeyn/classify-protocol'
import {
  MEMORY_TARGET,
  assessTurnLoading,
  memoryTypeOfPath,
  type MemoryApi,
  type MemoryFile,
  type MemoryFileKind,
  type MemoryItemSummary,
  type MemorySaveResult,
  type MemoryType,
} from '../../shared/memory'
import { ClassifyServerCallError } from './client'

type ServerMemoryDeps = {
  call<M extends MethodName>(method: M, params: Params<M>): Promise<Result<M>>
  newId?: () => string
}

const SERVER_PROFILE_NAME = 'profile.md'

const JOURNAL_LIMIT = 7

const DIRS: Partial<Record<MemoryType, string>> = {
  episodic: MEMORY_TARGET.episodicDir,
  site: MEMORY_TARGET.sitesDir,
  work: MEMORY_TARGET.workDir,
  'artifacts-code': MEMORY_TARGET.artifactsCode,
  'artifacts-logs': MEMORY_TARGET.artifactsLogs,
  'artifacts-cache': MEMORY_TARGET.artifactsCache,
  shared: MEMORY_TARGET.sharedDir,
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function codeOf(error: unknown): string | null {
  return error instanceof ClassifyServerCallError ? error.code : null
}

function kindOf(name: string): MemoryFileKind {
  if (name === SERVER_PROFILE_NAME) return 'profile'
  if (name === MEMORY_TARGET.facts) return 'notes'
  return memoryTypeOfPath(name) === 'episodic' ? 'journal' : 'notes'
}

function typeOf(name: string): MemoryType | null {
  return name === SERVER_PROFILE_NAME ? 'profile' : memoryTypeOfPath(name)
}

function toFile(name: string, text: string, modifiedAt: string | null): MemoryFile {
  return {
    name,
    kind: kindOf(name),
    content: text,
    hash: modifiedAt,
    missing: modifiedAt === null,
    updatedAtMs: modifiedAt === null ? null : Date.parse(modifiedAt),
    size: modifiedAt === null ? null : Buffer.byteLength(text),
    memoryType: typeOf(name),
  }
}

function toSummary(file: BotFile, type: MemoryType): MemoryItemSummary {
  return {
    name: file.path,
    type,
    size: file.size,
    updatedAtMs: Date.parse(file.modifiedAt),
    missing: false,
    hash: file.modifiedAt,
  }
}

function fileSummary(file: MemoryFile, type: MemoryType): MemoryItemSummary {
  return {
    name: file.name,
    type,
    size: file.size ?? null,
    updatedAtMs: file.updatedAtMs,
    missing: file.missing,
    hash: file.hash,
  }
}

function failed(
  error: unknown,
): Extract<MemorySaveResult, { ok: false; code: 'forbidden' | 'error' }> {
  if (codeOf(error) === 'forbidden') return { ok: false, code: 'forbidden', reason: message(error) }
  return { ok: false, code: 'error', reason: message(error) }
}

export function createServerMemory(deps: ServerMemoryDeps): MemoryApi {
  const newId = deps.newId ?? randomUUID

  const read = async (bot: string, name: string): Promise<MemoryFile> => {
    if (name === SERVER_PROFILE_NAME) {
      const profile = await deps.call('profile.read', {})
      return toFile(name, profile.text, profile.modifiedAt)
    }
    try {
      const file = await deps.call('bot.files.read', { bot, path: name })
      return toFile(file.path, file.text, file.modifiedAt)
    } catch (error) {
      if (codeOf(error) === 'not_found') return toFile(name, '', null)
      throw error
    }
  }

  const list = async (bot: string, dir: string): Promise<readonly BotFile[]> => {
    try {
      return (await deps.call('bot.files.list', { bot, dir })).files
    } catch (error) {
      if (codeOf(error) === 'not_found') return []
      throw error
    }
  }

  const write = async (
    bot: string,
    name: string,
    text: string,
    base: string | null,
  ): Promise<MemoryFile> => {
    const key = newId()
    const baseModifiedAt = base === null ? {} : { baseModifiedAt: base }
    if (name === SERVER_PROFILE_NAME) {
      const written = await deps.call('profile.write', { text, key, ...baseModifiedAt })
      return toFile(name, written.text, written.modifiedAt)
    }
    const written = await deps.call('bot.files.write', {
      bot,
      path: name,
      text,
      key,
      ...baseModifiedAt,
    })
    return toFile(written.path, text, written.modifiedAt)
  }

  const conflict = async (
    bot: string,
    name: string,
  ): Promise<Extract<MemorySaveResult, { code: 'conflict' }> | null> => {
    try {
      return { ok: false, code: 'conflict', file: await read(bot, name) }
    } catch {
      return null
    }
  }

  const save: MemoryApi['save'] = async ({ agentId, name, content, expectedHash }) => {
    try {
      if (expectedHash === null) {
        const current = await read(agentId, name)
        if (!current.missing) return { ok: false, code: 'conflict', file: current }
      }
      return { ok: true, file: await write(agentId, name, content, expectedHash) }
    } catch (error) {
      if (codeOf(error) === 'conflict') {
        const fresh = await conflict(agentId, name)
        if (fresh) return fresh
      }
      return failed(error)
    }
  }

  const deleteItem: MemoryApi['deleteItem'] = async ({ agentId, name, expectedHash }) => {
    let current: MemoryFile
    try {
      current = await read(agentId, name)
    } catch (error) {
      return failed(error)
    }
    if (current.hash !== expectedHash) return { ok: false, code: 'conflict', file: current }
    if (current.missing) return { ok: true, file: current, cleared: true }
    try {
      if (name === SERVER_PROFILE_NAME) {
        const file = await write(agentId, name, '', expectedHash)
        return { ok: true, file, cleared: true }
      }
      await deps.call('bot.files.delete', { bot: agentId, path: name, key: newId() })
      return { ok: true, file: toFile(name, '', null), cleared: true }
    } catch (error) {
      if (codeOf(error) === 'conflict') {
        const fresh = await conflict(agentId, name)
        if (fresh) return fresh
      }
      return failed(error)
    }
  }

  const listByType: MemoryApi['listByType'] = async (agentId, type) => {
    try {
      let items: MemoryItemSummary[]
      if (type === 'profile') {
        items = [fileSummary(await read(agentId, SERVER_PROFILE_NAME), type)]
      } else if (type === 'facts') {
        items = [fileSummary(await read(agentId, MEMORY_TARGET.facts), type)]
      } else {
        const dir = DIRS[type]
        items = dir ? (await list(agentId, dir)).map((file) => toSummary(file, type)) : []
      }
      items.sort(
        (a, b) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0) || b.name.localeCompare(a.name),
      )
      const totalBytes = items.reduce((sum, item) => sum + (item.size ?? 0), 0)
      return { agentId, type, items, gap: null, totalBytes }
    } catch (error) {
      return { error: message(error) }
    }
  }

  return {
    async load(agentId) {
      try {
        const [profile, notes, episodic] = await Promise.all([
          read(agentId, SERVER_PROFILE_NAME),
          read(agentId, MEMORY_TARGET.facts),
          list(agentId, MEMORY_TARGET.episodicDir),
        ])
        const recent = episodic
          .map((file) => file.path)
          .sort((a, b) => b.localeCompare(a))
          .slice(0, JOURNAL_LIMIT)
        const journals = await Promise.all(recent.map((path) => read(agentId, path)))
        return {
          agentId,
          workspace: null,
          access: { canWrite: true },
          profile,
          notes,
          journals,
          loading: assessTurnLoading({
            profile: { name: profile.name, content: profile.content },
            facts: { name: notes.name, content: notes.content },
          }),
          gaps: [],
        }
      } catch (error) {
        return { error: message(error) }
      }
    },
    save,
    listByType,
    async read(agentId, name) {
      try {
        return await read(agentId, name)
      } catch (error) {
        return { error: message(error) }
      }
    },
    deleteItem,
    async deleteType({ agentId, type }) {
      const listed = await listByType(agentId, type)
      if ('error' in listed) return { ok: false, code: 'error', reason: listed.error }
      const cleared: string[] = []
      const skipped: { name: string; reason: string }[] = []
      for (const item of listed.items) {
        if (item.missing) continue
        const result = await deleteItem({ agentId, name: item.name, expectedHash: item.hash })
        if (result.ok) cleared.push(item.name)
        else if (result.code === 'forbidden') return result
        else
          skipped.push({
            name: item.name,
            reason: result.code === 'conflict' ? 'conflict' : result.reason,
          })
      }
      return { ok: true, cleared, skipped }
    },
    async migrate() {
      return { ok: true, copied: [], skipped: [], gaps: [] }
    },
    async assessLoading(agentId, activeTask) {
      try {
        const [profile, facts, brief, decisions] = await Promise.all([
          read(agentId, SERVER_PROFILE_NAME),
          read(agentId, MEMORY_TARGET.facts),
          activeTask ? read(agentId, activeTask.briefName) : null,
          activeTask ? read(agentId, activeTask.decisionsName) : null,
        ])
        const part = (file: MemoryFile | null) =>
          file && !file.missing ? { name: file.name, content: file.content } : null
        return assessTurnLoading({
          profile: { name: profile.name, content: profile.content },
          facts: { name: facts.name, content: facts.content },
          brief: part(brief),
          decisions: part(decisions),
        })
      } catch (error) {
        return { error: message(error) }
      }
    },
  }
}
