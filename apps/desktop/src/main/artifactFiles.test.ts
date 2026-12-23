import type { Message } from '@chaeyn/classify-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ARTIFACT_MARKDOWN_PATH, artifactUrl } from '../shared/artifacts'
import { artifactResponse } from './artifacts'
import {
  artifactBundle,
  clearArtifactBundles,
  noteArtifactAttachment,
  pathHasDotDot,
} from './artifactFiles'
import { toMessage } from './server/assistant'

const ENTRY = 'a'.repeat(64)
const SCRIPT = 'b'.repeat(64)
const DATA = 'c'.repeat(64)
const PICTURE = 'd'.repeat(64)

afterEach(() => {
  clearArtifactBundles()
})

const files = [
  { path: 'index.html', mediaId: ENTRY, mimeType: 'text/html', size: 1 },
  { path: 'app.js', mediaId: SCRIPT, mimeType: 'text/javascript', size: 2 },
  { path: 'data.json', mediaId: DATA, mimeType: 'application/json', size: 3 },
  { path: 'pic.png', mediaId: PICTURE, mimeType: 'image/png', size: 4 },
  { path: '..hidden', mediaId: SCRIPT, mimeType: 'text/plain', size: 1 },
] as const

function remember(seq = 2): void {
  noteArtifactAttachment(ENTRY, [...files], seq)
}

function depsFor(bytes: Record<string, string>) {
  return {
    resolve: vi.fn(async (id: string) => (bytes[id] === undefined ? null : `/cache/${id}`)),
    read: vi.fn(async (path: string) =>
      new TextEncoder().encode(bytes[path.slice('/cache/'.length)] ?? ''),
    ),
  }
}

describe('folder artifact files', () => {
  it('serves a listed file with its own type and the artifact headers', async () => {
    remember()
    const deps = depsFor({
      [SCRIPT]: 'window.board = 1',
      [DATA]: '{"n":3}',
      [PICTURE]: 'png',
    })
    const script = await artifactResponse(artifactUrl(ENTRY, '/app.js'), deps)
    expect(script.status).toBe(200)
    expect(await script.text()).toBe('window.board = 1')
    expect(script.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
    expect(script.headers.get('content-security-policy')).toContain("form-action 'none'")
    expect(script.headers.get('x-content-type-options')).toBe('nosniff')
    expect(script.headers.get('cache-control')).toBe('no-store')
    expect(deps.resolve).toHaveBeenCalledWith(SCRIPT)

    const json = await artifactResponse(artifactUrl(ENTRY, '/data.json'), deps)
    expect(json.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(await json.text()).toBe('{"n":3}')

    const png = await artifactResponse(artifactUrl(ENTRY, '/pic.png'), deps)
    expect(png.headers.get('content-type')).toBe('image/png')
  })

  it('serves a folder file stored under an NFD Korean name at the NFC path', async () => {
    const composed = '계획.js'
    const decomposed = composed.normalize('NFD')
    expect(decomposed).not.toBe(composed)
    noteArtifactAttachment(
      ENTRY,
      [{ path: decomposed, mediaId: SCRIPT, mimeType: 'text/javascript', size: 1 }],
      1,
    )
    expect(artifactBundle(ENTRY)?.map((file) => file.path)).toEqual([composed])
    const response = await artifactResponse(
      `maru-artifact://${ENTRY}/${encodeURIComponent(composed)}`,
      depsFor({ [SCRIPT]: 'kept' }),
    )
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('kept')
  })

  it('serves a listed file whose name has Korean, spaces, or an emoji', async () => {
    const names = ['노트.js', 'my file.js', 'note 📄.js']
    noteArtifactAttachment(
      ENTRY,
      names.map((path) => ({ path, mediaId: SCRIPT, mimeType: 'text/javascript', size: 1 })),
      3,
    )
    const deps = depsFor({ [SCRIPT]: 'kept' })
    for (const name of names) {
      const encoded = `maru-artifact://${ENTRY}/${encodeURIComponent(name)}`
      const response = await artifactResponse(encoded, deps)
      expect(response.status).toBe(200)
      expect(await response.text()).toBe('kept')
      expect(deps.resolve).toHaveBeenCalledWith(SCRIPT)
    }
  })

  it('answers 404 for a path that is not in the list', async () => {
    remember()
    const response = await artifactResponse(artifactUrl(ENTRY, '/nope.txt'), depsFor({}))
    expect(response.status).toBe(404)
    expect(await response.text()).toBe('Not found')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
  })

  it('refuses a path that contains .. before the URL collapses it', async () => {
    remember()
    const deps = depsFor({ [ENTRY]: '<p>secret</p>' })
    for (const path of [
      '/../secret',
      '/foo/../../secret',
      '/%2e%2e/secret',
      '/%252e%252e/secret',
    ]) {
      expect(pathHasDotDot(`maru-artifact://${ENTRY}${path}`)).toBe(true)
      const response = await artifactResponse(`maru-artifact://${ENTRY}${path}`, deps)
      expect(response.status).toBe(403)
      expect(await response.text()).toBe("A path may not contain '..'.")
    }
    expect(deps.resolve).not.toHaveBeenCalled()
    const hidden = await artifactResponse(
      artifactUrl(ENTRY, '/..hidden'),
      depsFor({ [SCRIPT]: 'kept' }),
    )
    expect(hidden.status).toBe(200)
    expect(await hidden.text()).toBe('kept')
  })

  it('keeps the reserved pages on the entry file', async () => {
    noteArtifactAttachment(
      ENTRY,
      [...files, { path: 'markdown', mediaId: SCRIPT, mimeType: 'text/plain', size: 8 }],
      1,
    )
    const deps = depsFor({ [ENTRY]: '# Hi\n', [SCRIPT]: 'NOT THIS' })
    const page = await artifactResponse(artifactUrl(ENTRY), deps)
    expect(page.status).toBe(200)
    expect(await page.text()).toBe('# Hi\n')
    const markdown = await artifactResponse(artifactUrl(ENTRY, ARTIFACT_MARKDOWN_PATH), deps)
    const body = await markdown.text()
    expect(body).toContain('<h1>Hi</h1>')
    expect(body).not.toContain('NOT THIS')
  })

  it('still answers 404 for an unknown path when no folder is registered', async () => {
    const response = await artifactResponse(artifactUrl(ENTRY, '/app.js'), depsFor({}))
    expect(response.status).toBe(404)
  })

  it('keeps the newest list when an older message is read later', () => {
    const folder: Extract<Message, { kind: 'assistant' }> = {
      kind: 'assistant',
      id: 'm1',
      conversation: 'c1',
      seq: 4,
      turn: null,
      createdAt: '2026-01-02T03:04:05Z',
      replaced: false,
      text: 'board',
      post: 'file',
      model: null,
      attachments: [
        {
          media: ENTRY,
          name: 'board',
          type: 'text/html',
          size: 3,
          files: [
            { path: 'index.html', mediaId: ENTRY, mimeType: 'text/html', size: 1 },
            { path: 'app.js', mediaId: SCRIPT, mimeType: 'text/javascript', size: 2 },
          ],
        },
      ],
    }
    toMessage(folder)
    expect(artifactBundle(ENTRY)?.map((file) => file.path)).toEqual(['index.html', 'app.js'])

    toMessage({
      ...folder,
      seq: 2,
      attachments: [{ media: ENTRY, name: 'index.html', type: 'text/html', size: 1 }],
    })
    expect(artifactBundle(ENTRY)?.map((file) => file.path)).toEqual(['index.html', 'app.js'])

    toMessage({
      ...folder,
      seq: 5,
      attachments: [{ media: ENTRY, name: 'index.html', type: 'text/html', size: 1 }],
    })
    expect(artifactBundle(ENTRY)).toBeNull()
  })

  it('shows an NFD Korean attachment name as NFC', () => {
    const composed = '계획.html'
    const decomposed = composed.normalize('NFD')
    expect(decomposed).not.toBe(composed)
    const message = toMessage({
      kind: 'assistant',
      id: 'm-nfd',
      conversation: 'c1',
      seq: 1,
      turn: null,
      createdAt: '2026-01-02T03:04:05Z',
      replaced: false,
      text: '',
      post: 'file',
      model: null,
      attachments: [{ media: ENTRY, name: decomposed, type: 'text/html', size: 1 }],
    })
    expect(message?.attachments[0]?.name).toBe(composed)
  })
})
