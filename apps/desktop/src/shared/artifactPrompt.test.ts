import { describe, expect, it, vi } from 'vitest'
import {
  ARTIFACT_PROMPT_GLOBALS,
  ARTIFACT_PROMPT_MAX_CHARS,
  answerArtifactPrompt,
  artifactPromptBridge,
  artifactPromptError,
  createArtifactPromptApi,
  noteUserGesture,
} from './artifactPrompt'

function promptApi(post: (text: string) => Promise<void> = async () => undefined) {
  let now = 10_000
  let mark = (): void => undefined
  const posted: string[] = []
  const api = createArtifactPromptApi({
    now: () => now,
    post: async (text) => {
      posted.push(text)
      await post(text)
    },
    listenGesture: (onGesture) => {
      mark = onGesture
    },
  })
  return {
    api,
    posted,
    gesture: () => mark(),
    advance: (ms: number) => {
      now += ms
    },
  }
}

describe('noteUserGesture', () => {
  it('ignores a click the page scripts for itself', () => {
    const onGesture = vi.fn()
    noteUserGesture({ isTrusted: false }, onGesture)
    expect(onGesture).not.toHaveBeenCalled()
    noteUserGesture({ isTrusted: true }, onGesture)
    expect(onGesture).toHaveBeenCalledTimes(1)
  })
})

describe('createArtifactPromptApi', () => {
  it('exposes only sendPrompt', () => {
    const { api } = promptApi()
    expect(Object.keys(artifactPromptBridge(api))).toEqual(['sendPrompt'])
    expect(Object.keys(api)).toEqual(['sendPrompt'])
  })

  it('refuses a call before the user has clicked or typed', async () => {
    const { api, posted } = promptApi()
    await expect(api.sendPrompt('Option B')).rejects.toThrow(artifactPromptError('gesture'))
    expect(posted).toEqual([])
  })

  it('refuses a second call within a second and allows one after that', async () => {
    const { api, posted, gesture, advance } = promptApi()
    gesture()
    await api.sendPrompt('Option B')
    await expect(api.sendPrompt('Option C')).rejects.toThrow(artifactPromptError('rate'))
    advance(999)
    await expect(api.sendPrompt('Option C')).rejects.toThrow(artifactPromptError('rate'))
    advance(1)
    await api.sendPrompt('Option C')
    expect(posted).toEqual(['Option B', 'Option C'])
  })

  it('refuses text over 4000 characters without using the rate slot', async () => {
    const { api, posted, gesture } = promptApi()
    gesture()
    const over = 'x'.repeat(ARTIFACT_PROMPT_MAX_CHARS + 1)
    await expect(api.sendPrompt(over)).rejects.toThrow(artifactPromptError('length'))
    await api.sendPrompt('x'.repeat(ARTIFACT_PROMPT_MAX_CHARS))
    expect(posted).toEqual(['x'.repeat(ARTIFACT_PROMPT_MAX_CHARS)])
  })

  it('refuses a value that is not a string', async () => {
    const { api, posted, gesture } = promptApi()
    gesture()
    await expect(api.sendPrompt({ text: 'Option B' })).rejects.toThrow(artifactPromptError('type'))
    await expect(api.sendPrompt(12)).rejects.toThrow(artifactPromptError('type'))
    expect(posted).toEqual([])
  })

  it('rejects when the conversation cannot take the text', async () => {
    const { api, gesture } = promptApi(async () => {
      throw new Error(artifactPromptError('conversation'))
    })
    gesture()
    await expect(api.sendPrompt('Option B')).rejects.toThrow(artifactPromptError('conversation'))
  })
})

describe('answerArtifactPrompt', () => {
  it('delivers plain text and refuses a closed conversation, a long text, and a bad request', () => {
    const deliver = vi.fn(() => true)
    expect(answerArtifactPrompt({ id: 'p1', text: 'Option B' }, deliver)).toEqual({
      id: 'p1',
      ok: true,
    })
    expect(deliver).toHaveBeenCalledExactlyOnceWith('Option B')

    const closed = vi.fn(() => false)
    expect(answerArtifactPrompt({ id: 'p2', text: 'Option B' }, closed)).toEqual({
      id: 'p2',
      ok: false,
      error: artifactPromptError('conversation'),
    })

    const ignored = vi.fn(() => true)
    const over = answerArtifactPrompt(
      { id: 'p3', text: 'x'.repeat(ARTIFACT_PROMPT_MAX_CHARS + 1) },
      ignored,
    )
    expect(over).toEqual({ id: 'p3', ok: false, error: artifactPromptError('length') })
    expect(ignored).not.toHaveBeenCalled()

    expect(answerArtifactPrompt({ text: 'Option B' }, deliver)).toBeNull()
    expect(answerArtifactPrompt({ id: '../x', text: 'Option B' }, deliver)).toBeNull()
  })
})

it('exposes the prompt bridge as classify and keeps maru as a legacy alias', () => {
  expect(ARTIFACT_PROMPT_GLOBALS).toEqual(['classify', 'maru'])
})
