export const SUGGESTION_KEYCAP = ' Tab   '
export const SUGGESTION_KEYCAP_USES = 5
const USES_KEY = 'maru.replySuggestionTabUses'

export function fit(
  text: string,
  cuts: readonly number[],
  typed: string,
  width: number,
  measure: (text: string) => number,
): string | null {
  const ordered = [...new Set(cuts)]
    .filter((cut) => cut >= typed.length && cut > 0 && cut <= text.length)
    .sort((left, right) => right - left)
  for (const cut of ordered) {
    const candidate = text.slice(0, cut)
    if (measure(`${candidate}${SUGGESTION_KEYCAP}`) <= width) return candidate
  }
  return null
}

function sameLetter(left: string, right: string): boolean {
  if (left === right) return true
  return (
    /^[A-Za-z]$/.test(left) &&
    /^[A-Za-z]$/.test(right) &&
    left.toLowerCase() === right.toLowerCase()
  )
}

export function matchesPrefix(text: string, typed: string): boolean {
  if (typed.length > text.length) return false
  for (let index = 0; index < typed.length; index += 1) {
    const left = text[index]
    const right = typed[index]
    if (left === undefined || right === undefined || !sameLetter(left, right)) return false
  }
  return true
}

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

export function readSuggestionTabUses(): number {
  try {
    const value = storage()?.getItem(USES_KEY)
    if (value === null || value === undefined) return 0
    const parsed = Number(value)
    return Number.isInteger(parsed) && parsed > 0 ? parsed : 0
  } catch {
    return 0
  }
}

export function recordSuggestionTabUse(): number {
  const next = Math.min(readSuggestionTabUses() + 1, SUGGESTION_KEYCAP_USES)
  try {
    storage()?.setItem(USES_KEY, String(next))
  } catch {} // oxlint-disable-line no-empty
  return next
}

export function showSuggestionKeycap(uses: number): boolean {
  return uses < SUGGESTION_KEYCAP_USES
}
