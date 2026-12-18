export type WhatsNewSectionKey = 'new' | 'fixed' | 'improved'

export type WhatsNewSection = {
  readonly key: WhatsNewSectionKey
  readonly items: readonly string[]
}

const SECTION_ORDER: readonly WhatsNewSectionKey[] = ['new', 'fixed', 'improved']

const HIDDEN_SCOPES = new Set([
  'test',
  'tests',
  'testing',
  'doc',
  'docs',
  'documentation',
  'chore',
  'chores',
  'ci',
  'build',
  'style',
  'styles',
  'refactor',
  'refactors',
  'bench',
  'benchmark',
  'audit',
  'lint',
  'release',
])

const HIDDEN_PREFIX =
  /^(tests?|testing|docs?|documentation|chores?|ci|build|styles?|refactors?|bench(?:mark)?|audit|lint)\b/i

const HIDDEN_TEXT = /\b(tests?|testing|bench(?:mark)?|audit|lint|refactors?)\b/i

const HIDDEN_SECTION =
  /\b(tests?|testing|docs?|documentation|build|ci|continuous integration|chores?|styles?|refactors?|bench(?:mark)?|audit)\b/i

const FEATURE_SECTION = /\b(features?|new)\b/i
const FIX_SECTION = /\b(fixes?|bugs?|bug fixes?)\b/i

const LEADING_BULLET = /^[*+-]\s+/
const LEADING_EMOJI = /^[\p{Extended_Pictographic}\uFE0F\u200D\s]+/u
const ALL_EMOJI = /[\p{Extended_Pictographic}\uFE0F\u200D]/gu

function stripEmoji(text: string): string {
  return text.replace(ALL_EMOJI, '').replace(/\s+/g, ' ').trim()
}

function normalizeHeading(raw: string): string {
  return stripEmoji(
    raw
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/[*`_]/g, '')
      .replace(/:\s*$/, ''),
  )
}

function sectionForHeading(raw: string, level: number): WhatsNewSectionKey | null {
  const heading = normalizeHeading(raw)
  if (HIDDEN_SECTION.test(heading)) return null
  if (FEATURE_SECTION.test(heading)) return 'new'
  if (FIX_SECTION.test(heading)) return 'fixed'
  if (level <= 2) return null
  return 'improved'
}

function cleanLine(raw: string, curated: boolean): string | null {
  let line = raw.trim().replace(LEADING_BULLET, '').replace(LEADING_EMOJI, '')
  line = line.replace(/\s*\(\[#\d+\]\([^)]*\)\)/g, '')
  line = line.replace(/\s*,?\s*refs\s+\[#\d+\]\([^)]*\)/gi, '')
  line = line.replace(/\s*\(\[[0-9a-f]{7,40}\]\([^)]*\)\)/gi, '')
  line = line.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  let scope = ''
  const scoped = /^\*\*([^*]+?):\*\*\s*(.*)$/.exec(line)
  if (scoped) {
    scope = (scoped[1] ?? '').trim().toLowerCase()
    line = scoped[2] ?? ''
  }
  line = line
    .replace(/^\*\*([^*]+?):\*\*\s*/, '')
    .replace(/\*\*/g, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(LEADING_EMOJI, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.。]+$/u, '')
    .trim()
  if (line === '') return null
  if (!curated) {
    if (scope !== '' && HIDDEN_SCOPES.has(scope)) return null
    if (HIDDEN_PREFIX.test(line)) return null
    if (HIDDEN_TEXT.test(line)) return null
  }
  return line.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase())
}

function dedupeKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

function curatedBlock(text: string): string | null {
  const lines = text.split(/\r?\n/)
  const start = lines.findIndex((line) =>
    /^#{1,6}\s+what['’]s new in\b/i.test(stripEmoji(line.replace(/^#{1,6}\s+/, ''))),
  )
  if (start === -1) return null
  const block: string[] = []
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (/^#{1,2}\s/.test(line)) break
    block.push(line)
  }
  return block.join('\n')
}

function parseBlock(block: string, curated: boolean): readonly WhatsNewSection[] {
  const bySection = new Map<WhatsNewSectionKey, string[]>()
  const seen = new Set<string>()
  const lines = block.split(/\r?\n/)
  const bulletCount = lines.filter((line) => LEADING_BULLET.test(line.trim())).length
  let current: WhatsNewSectionKey | null = curated ? 'new' : null
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (line === '') continue
    const heading = /^(#{1,6})\s+(.+)$/.exec(line)
    if (heading) {
      current = sectionForHeading(heading[2] ?? '', (heading[1] ?? '').length)
      continue
    }
    const isBullet = LEADING_BULLET.test(line)
    if (!curated && !isBullet) continue
    if (curated && bulletCount > 0 && !isBullet) continue
    if (current === null) continue
    const item = cleanLine(line, curated)
    if (item === null) continue
    const key = dedupeKey(item)
    if (key === '' || seen.has(key)) continue
    seen.add(key)
    const bucket = bySection.get(current)
    if (bucket) bucket.push(item)
    else bySection.set(current, [item])
  }
  return SECTION_ORDER.flatMap((key) => {
    const items = bySection.get(key)
    return items && items.length > 0 ? [{ key, items }] : []
  })
}

export function whatsNewSections(notes: string): readonly WhatsNewSection[] {
  const curated = curatedBlock(notes)
  return parseBlock(curated ?? notes, curated !== null)
}
