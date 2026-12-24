import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { documentMarkdown } from './document-markdown'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function encode(title: string, body: string): Uint8Array {
  const doc = new Y.Doc()
  doc.getText('title').insert(0, title)
  doc.getText('body').insert(0, body)
  const bytes = Y.encodeStateAsUpdate(doc)
  doc.destroy()
  return bytes
}

describe('documentMarkdown', () => {
  it('writes a quarantined document as a Markdown file', async () => {
    const exported = documentMarkdown(encode('Field report', 'A line about the river.'))
    const dir = await mkdtemp(join(tmpdir(), 'classify-markdown-'))
    dirs.push(dir)
    const path = join(dir, exported.fileName)
    await writeFile(path, exported.markdown, 'utf8')
    expect(exported.fileName).toBe('Field report.md')
    expect(await readFile(path, 'utf8')).toBe('# Field report\n\nA line about the river.\n')
  })
})
