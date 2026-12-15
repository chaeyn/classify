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
    if (measure(candidate) <= width) return candidate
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
