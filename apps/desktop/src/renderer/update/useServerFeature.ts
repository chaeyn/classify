import {
  ANTIGRAVITY_ACCOUNTS_FEATURE,
  type FeatureMissing,
  type MethodName,
} from '@chaeyn/maru-protocol'
import { useMaruServerView } from '../assistant/connection'

type ServerFeatureName = MethodName | typeof ANTIGRAVITY_ACCOUNTS_FEATURE

export type ServerFeature =
  | { readonly kind: 'checking' }
  | { readonly kind: 'ready' }
  | { readonly kind: 'missing'; readonly missing: FeatureMissing }

export function useServerFeature(feature: ServerFeatureName): ServerFeature {
  const api = window.maru?.connection?.maruServer
  const view = useMaruServerView(api)
  if (!api) return { kind: 'ready' }
  if (!view) return { kind: 'checking' }
  const { status } = view
  if (
    status.kind !== 'connected' ||
    status.features === undefined ||
    status.features.includes(feature)
  ) {
    return { kind: 'ready' }
  }
  return { kind: 'missing', missing: { side: 'server', feature } }
}
