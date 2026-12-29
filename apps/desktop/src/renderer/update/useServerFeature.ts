import {
  ANTIGRAVITY_ACCOUNTS_FEATURE,
  TEAM_BOT_RECORD_FEATURE,
  type FeatureMissing,
  type MethodName,
} from '@chaeyn/classify-protocol'
import { useClassifyServerView } from '../assistant/connection'
import { MESSAGE_COMMENTS_FEATURE } from '../../shared/comments'

type ServerFeatureName =
  | MethodName
  | typeof ANTIGRAVITY_ACCOUNTS_FEATURE
  | typeof TEAM_BOT_RECORD_FEATURE
  | typeof MESSAGE_COMMENTS_FEATURE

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
