import {
  ANTIGRAVITY_ACCOUNTS_FEATURE,
  MEMORY_AGENT_MCP_FEATURE,
  MEMORY_DOCUMENTS_FEATURE,
  MEMORY_EXTERNAL_SYNC_FEATURE,
  MEMORY_HISTORY_FEATURE,
  MEMORY_SOURCE_KINDS_FEATURE,
  MESSAGE_COMMENTS_FEATURE,
  MODEL_APPLY_FEATURE,
  MODEL_METADATA_FEATURE,
  TEAM_BOT_RECORD_FEATURE,
  type FeatureMissing,
  type MethodName,
} from '@chaeyn/classify-protocol'
import { serverAllowsTerminalApp } from '../../shared/terminal-app'
import { useClassifyServerView } from '../assistant/connection'

type ServerFeatureName =
  | MethodName
  | typeof ANTIGRAVITY_ACCOUNTS_FEATURE
  | typeof TEAM_BOT_RECORD_FEATURE
  | typeof MESSAGE_COMMENTS_FEATURE
  | typeof MEMORY_EXTERNAL_SYNC_FEATURE
  | typeof MEMORY_DOCUMENTS_FEATURE
  | typeof MEMORY_SOURCE_KINDS_FEATURE
  | typeof MEMORY_HISTORY_FEATURE
  | typeof MEMORY_AGENT_MCP_FEATURE
  | typeof MODEL_APPLY_FEATURE
  | typeof MODEL_METADATA_FEATURE

export type ServerFeature =
  | { readonly kind: 'checking' }
  | { readonly kind: 'ready' }
  | { readonly kind: 'missing'; readonly missing: FeatureMissing }

export function useServerFeature(method: ServerFeatureName): ServerFeature {
  const api = window.classify?.connection?.classifyServer
  const view = useClassifyServerView(api)
  if (!api) return { kind: 'ready' }
  if (!view) return { kind: 'checking' }
  const { status } = view
  if (
    status.kind !== 'connected' ||
    status.features === undefined ||
    status.features.includes(method)
  ) {
    return { kind: 'ready' }
  }
  return { kind: 'missing', missing: { side: 'server', feature: method } }
}

export function useTerminalAppAllowed(): boolean {
  const api = window.classify?.connection?.classifyServer
  const view = useClassifyServerView(api)
  return view !== null && serverAllowsTerminalApp(view.status)
}
