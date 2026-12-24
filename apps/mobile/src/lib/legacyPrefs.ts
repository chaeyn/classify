export const LEGACY_PREFIX = 'maru.';

export function legacyPrefKey(key: string): string | null {
  return key.startsWith('classify.') ? `${LEGACY_PREFIX}${key.slice('classify.'.length)}` : null;
}

export async function readWithLegacy(
  read: (key: string) => Promise<string | null>,
  key: string,
): Promise<string | null> {
  const value = await read(key);
  if (value !== null) return value;
  const legacy = legacyPrefKey(key);
  return legacy === null ? null : read(legacy);
}
