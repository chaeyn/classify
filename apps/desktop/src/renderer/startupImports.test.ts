import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const entry = resolve(here, 'src/main.tsx')

const HEAVY = [
  'yaml',
  'react-markdown',
  'rehype-highlight',
  'highlight.js',
  'ghostty-web',
  '@codemirror/state',
  '@codemirror/view',
]

const ON_DEMAND = [
  'assistant/GetStarted.tsx',
  'assistant/FirstRunExtras.tsx',
  'assistant/FirstRunOffers.tsx',
  'assistant/PersonName.tsx',
  'assistant/PlaceDialog.tsx',
  'assistant/NewBotDialog.tsx',
  'assistant/EditBotDialog.tsx',
  'assistant/BotFormDialog.tsx',
  'assistant/BotInfo.tsx',
  'assistant/CommandPalette.tsx',
  'assistant/QuickChatPane.tsx',
  'runs/SessionTerminal.tsx',
  'assistant/ServerWorkerTerminal.tsx',
  'runs/terminal/useGhosttyTerminal.ts',
]

const STATIC_IMPORT =
  /^(?:import|export)\s+(?!type\b)[^'"]*?from\s+["']([^"']+)["']|^import\s+["']([^"']+)["']/gm

function fileFor(from: string, specifier: string): string | null {
  const base = resolve(dirname(from), specifier)
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    resolve(base, 'index.ts'),
    resolve(base, 'index.tsx'),
  ]) {
    if (/\.tsx?$/.test(candidate) && existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate
    }
  }
  return null
}

function staticImports(): { files: Set<string>; external: Map<string, string> } {
  const files = new Set([entry])
  const external = new Map<string, string>()
  const queue = [entry]
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    for (const match of readFileSync(file, 'utf8').matchAll(STATIC_IMPORT)) {
      const specifier = match[1] ?? match[2] ?? ''
      if (!specifier.startsWith('.')) {
        if (!external.has(specifier)) external.set(specifier, file)
        continue
      }
      const next = fileFor(file, specifier)
      if (next && !files.has(next)) {
        files.add(next)
        queue.push(next)
      }
    }
  }
  return { files, external }
}

describe('renderer start', () => {
  it('reaches the app but not the code that loads on first use', () => {
    const { files, external } = staticImports()
    expect(files.has(resolve(here, 'assistant/AssistantPanel.tsx'))).toBe(true)
    expect(files.has(resolve(here, 'assistant/Markdown.tsx'))).toBe(false)
    expect(
      HEAVY.filter((name) => external.has(name)).map((name) => [name, external.get(name)]),
    ).toEqual([])
  })

  it('loads Get started, bot dialogs, and terminal panes on demand', () => {
    const { files } = staticImports()
    expect(ON_DEMAND.filter((name) => files.has(resolve(here, name)))).toEqual([])
  })
})
