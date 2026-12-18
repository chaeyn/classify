export interface DraftArgumentRow {
  readonly name: string
  readonly value: string
}

export function isIdArgument(name: string): boolean {
  return (
    /^ids?$/i.test(name) ||
    /^[a-z][A-Za-z0-9]*(?:Id|IDs|ID)$/.test(name) ||
    /[_-]ids?$/i.test(name)
  )
}

export function splitDraftRows<T extends DraftArgumentRow>(
  rows: readonly T[],
): { readonly visible: readonly T[]; readonly ids: readonly T[] } {
  const visible: T[] = []
  const ids: T[] = []
  for (const row of rows) {
    if (isIdArgument(row.name)) ids.push(row)
    else visible.push(row)
  }
  return { visible, ids }
}
