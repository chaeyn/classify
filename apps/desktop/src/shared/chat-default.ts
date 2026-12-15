export const MANIFEST_DEFAULT_CHAT = {
  slug: 'claude-opus-5-5',
  name: 'Claude Opus 5.5',
  efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
} as const

const DEFAULT_EFFORT = 'medium'

const EFFORT_LADDER = ['min', 'low', 'medium', 'high', 'xhigh', 'max'] as const

export function displayModelName(name: string): string {
  return name.replace(/^GPT (?=\d)/, 'GPT-')
}

export function modelIdName(id: string): string {
  if (id === MANIFEST_DEFAULT_CHAT.slug) return MANIFEST_DEFAULT_CHAT.name
  const claude = /^claude-([a-z]+)-(\d+)(?:-(\d+))?$/.exec(id)
  if (claude) {
    const [, family = '', major = '', minor] = claude
    const version = minor === undefined ? major : `${major}.${minor}`
    return `Claude ${family.charAt(0).toUpperCase()}${family.slice(1)} ${version}`
  }
  const gpt = /^gpt-(\d.*)$/i.exec(id)
  if (gpt) return `GPT-${gpt[1] ?? ''}`
  return id
}

export function compactModelName(name: string): string {
  const trimmed = name.trim()
  if (trimmed.startsWith('Claude ')) return trimmed.slice('Claude '.length)
  return trimmed
}

type ListedModel = { ref: string; unavailable: string | null }

export function shownModelRef(
  settingsModel: string | null,
  botModel: string | null,
  models: readonly ListedModel[],
): string | null {
  if (settingsModel) return settingsModel
  if (botModel) return botModel
  const slug = `/${MANIFEST_DEFAULT_CHAT.slug}`
  const listed = models.find((option) => option.ref.endsWith(slug) && option.unavailable === null)
  if (listed) return listed.ref
  const usable = models.filter((option) => option.unavailable === null)
  if (usable.length === 1) return usable[0]?.ref ?? null
  return null
}

function closestListedEffort(levels: readonly string[]): string {
  if (levels.length === 0 || levels.includes(DEFAULT_EFFORT)) return DEFAULT_EFFORT
  const target = EFFORT_LADDER.indexOf(DEFAULT_EFFORT)
  const indexed = levels
    .map((level) => ({
      level,
      index: EFFORT_LADDER.indexOf(level as (typeof EFFORT_LADDER)[number]),
    }))
    .filter((item) => item.index >= 0)
  if (indexed.length === 0) return levels[Math.floor((levels.length - 1) / 2)] ?? DEFAULT_EFFORT
  indexed.sort(
    (left, right) =>
      Math.abs(left.index - target) - Math.abs(right.index - target) || left.index - right.index,
  )
  return indexed[0]?.level ?? DEFAULT_EFFORT
}

export function shownEffort(
  conversation: string | null,
  bot: string | null,
  levels: readonly string[],
): string {
  return conversation ?? bot ?? closestListedEffort(levels)
}
