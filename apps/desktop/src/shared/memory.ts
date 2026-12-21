import type { MemoryType, TurnLoadingAssessment, MemoryGap } from './memory-layout'

export {
  MEMORY_TARGET,
  assessTurnLoading,
  memoryTypeOfPath,
  planMemoryMigration,
  type MemoryType,
  type TurnLoadingAssessment,
} from './memory-layout'

export type MemoryFileKind = 'profile' | 'notes' | 'journal'

export type MemoryFile = {
  readonly name: string
  readonly kind: MemoryFileKind
  readonly content: string
  readonly hash: string | null
  readonly missing: boolean
  readonly updatedAtMs: number | null
  readonly size?: number | null
  readonly memoryType?: MemoryType | null
}

type MemoryAccess =
  { readonly canWrite: true } | { readonly canWrite: false; readonly reason: string }

export type MemorySnapshot = {
  readonly agentId: string
  readonly workspace: string | null
  readonly access: MemoryAccess
  readonly profile: MemoryFile
  readonly notes: MemoryFile
  readonly journals: readonly MemoryFile[]
  readonly loading?: TurnLoadingAssessment
  readonly gaps?: readonly MemoryGap[]
}

export type MemorySaveInput = {
  readonly agentId: string
  readonly name: string
  readonly content: string
  readonly expectedHash: string | null
}

export type MemorySaveResult =
  | { readonly ok: true; readonly file: MemoryFile }
  | { readonly ok: false; readonly code: 'conflict'; readonly file: MemoryFile }
  | { readonly ok: false; readonly code: 'forbidden'; readonly reason: string }
  | { readonly ok: false; readonly code: 'error'; readonly reason: string }

export type MemoryItemSummary = {
  readonly name: string
  readonly type: MemoryType
  readonly size: number | null
  readonly updatedAtMs: number | null
  readonly missing: boolean
  readonly hash: string | null
}

export type MemoryTypeList = {
  readonly agentId: string
  readonly type: MemoryType
  readonly items: readonly MemoryItemSummary[]
  readonly gap: MemoryGap | null
  readonly totalBytes: number
}

export type MemoryDeleteInput = {
  readonly agentId: string
  readonly name: string
  readonly expectedHash: string | null
  readonly mode?: 'clear'
}

type MemoryDeleteResult =
  | { readonly ok: true; readonly file: MemoryFile; readonly cleared: true }
  | { readonly ok: false; readonly code: 'conflict'; readonly file: MemoryFile }
  | { readonly ok: false; readonly code: 'forbidden'; readonly reason: string }
  | {
      readonly ok: false
      readonly code: 'unsupported'
      readonly gap: MemoryGap
      readonly reason: string
    }
  | { readonly ok: false; readonly code: 'error'; readonly reason: string }

export type MemoryDeleteTypeInput = {
  readonly agentId: string
  readonly type: MemoryType
}

type MemoryDeleteTypeResult =
  | {
      readonly ok: true
      readonly cleared: readonly string[]
      readonly skipped: readonly { name: string; reason: string }[]
    }
  | { readonly ok: false; readonly code: 'forbidden'; readonly reason: string }
  | {
      readonly ok: false
      readonly code: 'unsupported'
      readonly gap: MemoryGap
      readonly reason: string
    }
  | { readonly ok: false; readonly code: 'error'; readonly reason: string }

type MemoryMigrateResult = {
  readonly ok: true
  readonly copied: readonly { from: string; to: string }[]
  readonly skipped: readonly { from: string; to: string; reason: string }[]
  readonly gaps: readonly MemoryGap[]
}

export interface MemoryApi {
  load(agentId: string): Promise<MemorySnapshot | { error: string }>
  save(input: MemorySaveInput): Promise<MemorySaveResult>
  listByType(agentId: string, type: MemoryType): Promise<MemoryTypeList | { error: string }>
  read(agentId: string, name: string): Promise<MemoryFile | { error: string }>
  deleteItem(input: MemoryDeleteInput): Promise<MemoryDeleteResult>
  deleteType(input: MemoryDeleteTypeInput): Promise<MemoryDeleteTypeResult>
  migrate(agentId: string): Promise<MemoryMigrateResult | { error: string }>
  assessLoading(
    agentId: string,
    activeTask?: { briefName: string; decisionsName: string } | null,
  ): Promise<TurnLoadingAssessment | { error: string }>
}

export const MEMORY_CHANNELS = {
  load: 'memory:load',
  save: 'memory:save',
  listByType: 'memory:list-by-type',
  read: 'memory:read',
  deleteItem: 'memory:delete-item',
  deleteType: 'memory:delete-type',
  migrate: 'memory:migrate',
  assessLoading: 'memory:assess-loading',
} as const
