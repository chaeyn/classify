import {
  noteTitle,
  type VaultApi,
  type VaultEntry,
  type VaultHit,
  type VaultNote,
  type VaultResult,
  type VaultStatus,
} from '../../shared/vault'

export type MemoryVault = VaultApi & {
  reset(): void
  touch(path: string, body?: string): void
}

const SEED: Record<string, string> = {
  'Plan.md': [
    'Ship the notes panel this week. Ask [[Test Person]] to review it.',
    '',
    '- [x] Write the spec',
    '- [ ] Build the pane',
    '- [ ] Record a demo',
    '',
    'Yesterday is in [[Daily]]. #project',
  ].join('\n'),
  'Daily.md': [
    '## Today',
    '',
    'Worked on the [[Plan]] and the vault settings.',
    '',
    '> Notes are plain Markdown files, so any editor can open them.',
  ].join('\n'),
  'People/Test Person.md': ['Reviewer for the [[Plan]].'].join('\n'),
  'Projects/Launch/Checklist.md': ['- [ ] Release notes', '- [ ] Screenshots'].join('\n'),
}

const WIKI = /!?\[\[([^\]|#\n]+)(?:[#|][^\]\n]*)?\]\]/g
const TAG = /(?:^|\s)#([\p{L}\p{N}_/-]+)/gu

function versionOf(body: string, generation: number): string {
  let hash = generation
  for (const char of body) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return hash.toString(16).padStart(8, '0')
}

function ok<T>(value: T): VaultResult<T> {
  return { ok: true, value }
}

export function createMemoryVault(
  seed: Record<string, string> = SEED,
  semanticDown = false,
): MemoryVault {
  let files = new Map<string, { body: string; version: string }>()
  let generation = 0
  let root = '/vaults/Classify Vault'
  let git = true

  const put = (path: string, body: string) => {
    generation += 1
    files.set(path, { body, version: versionOf(body, generation) })
  }

  const reset = () => {
    files = new Map()
    generation = 0
    root = '/vaults/Classify Vault'
    git = true
    for (const [path, body] of Object.entries(seed)) put(path, body)
  }

  const resolve = (target: string): string | null => {
    const clean = target.trim().replace(/\.md$/i, '').toLowerCase()
    const paths = [...files.keys()].sort((left, right) => left.length - right.length)
    if (clean.includes('/'))
      return paths.find((path) => path.toLowerCase() === `${clean}.md`) ?? null
    return paths.find((path) => noteTitle(path).toLowerCase() === clean) ?? null
  }

  const targets = (body: string) => [...body.matchAll(WIKI)].map((match) => match[1]?.trim() ?? '')

  const view = (path: string): VaultNote | null => {
    const file = files.get(path)
    if (!file) return null
    return {
      path,
      title: noteTitle(path),
      version: file.version,
      body: file.body,
      tags: [...new Set([...file.body.matchAll(TAG)].map((match) => match[1] ?? ''))],
      links: targets(file.body).map((target) => ({ target, path: resolve(target) })),
      backlinks: [...files.entries()]
        .filter(
          ([other, entry]) =>
            other !== path && targets(entry.body).some((t) => resolve(t) === path),
        )
        .map(([other]) => other),
    }
  }

  const status = (): VaultStatus => ({
    path: root,
    git,
    notes: files.size,
    ...(semanticDown
      ? { embeddings: { url: 'http://127.0.0.1:11434', local: true, answering: false } }
      : {}),
  })

  reset()

  return {
    reset,
    touch(path, body) {
      const file = files.get(path)
      put(path, body ?? `${file?.body ?? ''}\n\nEdited in another app.`)
    },
    async status() {
      return ok(status())
    },
    async use({ path, initGit }) {
      if (!path.startsWith('/'))
        return { ok: false, code: 'failed', error: 'the vault path must be absolute' }
      const repository = path.endsWith('-git')
      if (!repository && !initGit) {
        return {
          ok: false,
          code: 'conflict',
          error: 'the folder is not a git repository; confirm to let Classify create one',
        }
      }
      root = path
      git = true
      return ok(status())
    },
    async list(folder) {
      const prefix = folder.length === 0 ? '' : `${folder}/`
      const folders = new Set<string>()
      const notes: VaultEntry[] = []
      for (const path of [...files.keys()].sort()) {
        if (!path.startsWith(prefix)) continue
        const rest = path.slice(prefix.length)
        const slash = rest.indexOf('/')
        if (slash < 0) notes.push({ kind: 'note', path, title: noteTitle(path) })
        else folders.add(`${prefix}${rest.slice(0, slash)}`)
      }
      return ok([
        ...[...folders].sort().map((path): VaultEntry => ({
          kind: 'folder',
          path,
          title: path.split('/').at(-1) ?? path,
        })),
        ...notes,
      ])
    },
    async read(path) {
      const note = view(path)
      return note ? ok(note) : { ok: false, code: 'not_found', error: `no note ${path}` }
    },
    async write({ path, body, version }) {
      const file = files.get(path)
      if (!file) return { ok: false, code: 'not_found', error: `no note ${path}` }
      if (file.version !== version) {
        return {
          ok: false,
          code: 'conflict',
          error: `the note ${path} changed since you read it; read it again`,
        }
      }
      put(path, body)
      return ok(view(path) as VaultNote)
    },
    async search(query) {
      const words = query.toLowerCase().split(/\s+/).filter(Boolean)
      const hits: VaultHit[] = []
      for (const [path, file] of files) {
        const haystack = `${noteTitle(path)}\n${file.body}`.toLowerCase()
        if (!words.every((word) => haystack.includes(word))) continue
        const at = file.body.toLowerCase().indexOf(words[0] ?? '')
        const start = Math.max(0, at - 30)
        hits.push({
          path,
          title: noteTitle(path),
          snippet: file.body
            .slice(start, start + 90)
            .replace(/\s+/g, ' ')
            .trim(),
        })
      }
      return ok(hits)
    },
  }
}
