export type ServerFeature = 'checking' | 'ready' | 'missing';

export function serverFeature(
  connected: boolean,
  features: readonly string[] | null | undefined,
  method: string,
): ServerFeature {
  if (!connected || features === undefined) return 'checking';
  return features === null || features.includes(method) ? 'ready' : 'missing';
}
