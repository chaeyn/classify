import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { detectFirstRun, type DetectDeps } from './detect'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function home(): string {
  const dir = mkdtempSync(join(tmpdir(), 'classify-first-run-'))
  dirs.push(dir)
  return dir
}

function models(...ids: string[]): Response {
  return new Response(JSON.stringify({ data: ids.map((id) => ({ id })) }))
}

function deps(over: Partial<DetectDeps>): DetectDeps {
  return {
    fetch: vi.fn(() => Promise.reject(new Error('down'))),
    env: {},
    home: home(),
    platform: 'linux',
    serverIsLocal: () => true,
    ...over,
  }
}

describe('detectFirstRun', () => {
  it('finds a running Ollama and LM Studio', async () => {
    const fetchImpl = vi.fn((url: string | URL | Request) =>
      Promise.resolve(String(url).includes(':11434') ? models('llama3') : models('qwen')),
    )
    const found = await detectFirstRun(deps({ fetch: fetchImpl as unknown as typeof fetch }))
    expect(found.localModels.map((host) => [host.id, host.model, host.baseUrl])).toEqual([
      ['ollama', 'llama3', 'http://127.0.0.1:11434/v1'],
      ['lm-studio', 'qwen', 'http://127.0.0.1:1234/v1'],
    ])
  })

  it('leaves out a host that is down, errors, or has no model', async () => {
    const fetchImpl = vi.fn((url: string | URL | Request) =>
      String(url).includes(':11434')
        ? Promise.resolve(new Response('no', { status: 500 }))
        : Promise.resolve(models()),
    )
    const found = await detectFirstRun(deps({ fetch: fetchImpl as unknown as typeof fetch }))
    expect(found.localModels).toEqual([])
    expect((await detectFirstRun(deps({}))).localModels).toEqual([])
  })

  it('does not probe when the server is on another computer', async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(models('llama3')))
    const found = await detectFirstRun(
      deps({ fetch: fetchImpl as unknown as typeof fetch, serverIsLocal: () => false }),
    )
    expect(found.localModels).toEqual([])
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('finds agent folders that are real directories only', async () => {
    const root = home()
    mkdirSync(join(root, '.claude'))
    writeFileSync(join(root, '.codex'), 'not a folder')
    const found = await detectFirstRun(deps({ home: root }))
    expect(found.agents).toEqual(['claude-code'])
  })

  it('ignores a symlinked agent folder', async () => {
    const root = home()
    const target = join(root, 'elsewhere')
    mkdirSync(target)
    symlinkSync(target, join(root, '.codex'))
    expect((await detectFirstRun(deps({ home: root }))).agents).toEqual([])
  })
})
