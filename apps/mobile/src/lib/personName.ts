export function resolvePersonName(personName: string | null | undefined, fallback: string): string {
  const trimmed = personName?.trim();
  return trimmed ? trimmed : fallback;
}
