import type { FeatureMissing, MethodName } from '@chaeyn/classify-protocol'
import { useClassifyServerView } from '../assistant/connection'

type ServerFeature =
  | { readonly kind: 'checking' }
  | { readonly kind: 'ready' }
  | { readonly kind: 'missing'; readonly missing: FeatureMissing }

export function useServerFeature(method: MethodName): ServerFeature {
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
