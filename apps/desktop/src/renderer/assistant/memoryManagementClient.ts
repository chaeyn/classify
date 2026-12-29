import {
  MEMORY_AGENT_MCP_FEATURE,
  MEMORY_DOCUMENTS_FEATURE,
  MEMORY_EXTERNAL_SYNC_FEATURE,
  MEMORY_HISTORY_FEATURE,
  MEMORY_SOURCE_KINDS_FEATURE,
} from '@chaeyn/classify-protocol'
import type { MemoryManagementApi } from '../../shared/memoryManagement'
import { useServerFeature, type ServerFeature } from '../update/useServerFeature'
import { isFake } from './demoMode'
import { createFakeMemoryManagement, fakeManagementVariantOf } from './fakeMemoryManagement'
import { getMemoryRecordsApi } from './memoryRecordsClient'

export type MemoryManagementFeatureName =
  | typeof MEMORY_DOCUMENTS_FEATURE
  | typeof MEMORY_SOURCE_KINDS_FEATURE
  | typeof MEMORY_HISTORY_FEATURE
  | typeof MEMORY_AGENT_MCP_FEATURE
  | typeof MEMORY_EXTERNAL_SYNC_FEATURE

let fake: { variant: string; api: MemoryManagementApi } | null = null
let override: MemoryManagementApi | null = null

export function setMemoryManagementApi(api: MemoryManagementApi | null): void {
  override = api
}

function fakeQuery(): URLSearchParams | null {
  if (typeof window === 'undefined') return null
  const query = new URLSearchParams(window.location.search)
  return isFake(query.get('fake')) ? query : null
}

export function getMemoryManagementApi(): MemoryManagementApi | null {
  if (override) return override
  const query = fakeQuery()
  if (query) {
    const variant = fakeManagementVariantOf(query.get('fakeMemoryManagement'))
    if (variant === null) return null
    if (fake?.variant === variant) return fake.api
    const api = createFakeMemoryManagement(variant, getMemoryRecordsApi())
    fake = { variant, api }
    return api
  }
  return window.classify?.memoryManagement ?? null
}

export function useMemoryFeature(name: MemoryManagementFeatureName): ServerFeature {
  const real = useServerFeature(name)
  const query = fakeQuery()
  if (!query) return real
  if (fakeManagementVariantOf(query.get('fakeMemoryManagement')) === null) {
    return { kind: 'missing', missing: { side: 'server', feature: name } }
  }
  const missing = (query.get('fakeMissingFeatures') ?? '').split(',')
  if (missing.includes(name)) {
    return { kind: 'missing', missing: { side: 'server', feature: name } }
  }
  return { kind: 'ready' }
}

export async function copyConfigText(text: string): Promise<boolean> {
  try {
    if (window.classify?.clipboard) {
      await window.classify.clipboard.writeText(text)
      return true
    }
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    return false
  }
  return false
}
