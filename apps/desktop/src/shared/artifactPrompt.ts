export const ARTIFACT_PROMPT_MAX_CHARS = 4000

const ARTIFACT_PROMPT_INTERVAL_MS = 1000

export const ARTIFACT_PROMPT_CHANNEL = 'artifacts:send-prompt'

const PROMPT_ID = /^[A-Za-z0-9_-]{1,80}$/

type ArtifactPromptRefusal = 'gesture' | 'rate' | 'length' | 'type' | 'conversation'

type ArtifactPromptDecision =
  { ok: true; text: string } | { ok: false; reason: ArtifactPromptRefusal }

type ArtifactPromptReply = { id: string; ok: true } | { id: string; ok: false; error: string }

export function noteUserGesture(event: { isTrusted: boolean }, onGesture: () => void): void {
  if (event.isTrusted) onGesture()
}

export const ARTIFACT_PROMPT_GLOBALS = ['classify', 'maru'] as const

export function artifactPromptError(reason: ArtifactPromptRefusal): string {
  switch (reason) {
    case 'gesture':
      return 'A page can hand a message only after you click or type in it.'
    case 'rate':
      return 'A page can hand one message per second.'
    case 'length':
      return 'A page can hand at most 4000 characters.'
    case 'type':
      return 'A page can hand plain text only.'
    case 'conversation':
      return 'This page was not opened from an open conversation.'
    default: {
      const unreachable: never = reason
      return unreachable
    }
  }
}

function decideArtifactPrompt(input: {
  text: unknown
  now: number
  lastAcceptedAt: number | null
  hadGesture: boolean
}): ArtifactPromptDecision {
  if (typeof input.text !== 'string') return { ok: false, reason: 'type' }
  if (input.text.length > ARTIFACT_PROMPT_MAX_CHARS) return { ok: false, reason: 'length' }
  if (!input.hadGesture) return { ok: false, reason: 'gesture' }
  if (
    input.lastAcceptedAt !== null &&
    input.now - input.lastAcceptedAt < ARTIFACT_PROMPT_INTERVAL_MS
  ) {
    return { ok: false, reason: 'rate' }
  }
  return { ok: true, text: input.text }
}

type ArtifactPromptApi = {
  sendPrompt(text: unknown): Promise<void>
}

export function artifactPromptBridge(api: ArtifactPromptApi): ArtifactPromptApi {
  return {
    sendPrompt(text: unknown) {
      return api.sendPrompt(text)
    },
  }
}

export function createArtifactPromptApi(deps: {
  now(): number
  post(text: string): Promise<void>
  listenGesture(onGesture: () => void): void
}): ArtifactPromptApi {
  let hadGesture = false
  let lastAcceptedAt: number | null = null
  deps.listenGesture(() => {
    hadGesture = true
  })
  return {
    async sendPrompt(text: unknown): Promise<void> {
      const now = deps.now()
      const decision = decideArtifactPrompt({ text, now, lastAcceptedAt, hadGesture })
      if (!decision.ok) throw new Error(artifactPromptError(decision.reason))
      lastAcceptedAt = now
      try {
        await deps.post(decision.text)
      } catch (error) {
        if (error instanceof Error) throw error
        throw new Error(artifactPromptError('conversation'), { cause: error })
      }
    },
  }
}

function promptRequestId(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object') return null
  const id = (raw as { id?: unknown }).id
  return typeof id === 'string' && PROMPT_ID.test(id) ? id : null
}

export function answerArtifactPrompt(
  raw: unknown,
  deliver: (text: string) => boolean,
): ArtifactPromptReply | null {
  const id = promptRequestId(raw)
  if (!id) return null
  const text = (raw as { text?: unknown }).text
  const decision = decideArtifactPrompt({
    text,
    now: 0,
    lastAcceptedAt: null,
    hadGesture: true,
  })
  if (!decision.ok) return { id, ok: false, error: artifactPromptError(decision.reason) }
  if (!deliver(decision.text)) {
    return { id, ok: false, error: artifactPromptError('conversation') }
  }
  return { id, ok: true }
}
