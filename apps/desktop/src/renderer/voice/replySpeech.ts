import { VOICE_TTS_TEXT_MAX } from '@chaeyn/classify-protocol'

export const CALL_SPEECH_MAX_CHARS = Math.min(200, VOICE_TTS_TEXT_MAX)

export type ReplySpeech = {
  push(delta: string): string[]
  finish(): string[]
  reset(): void
}

const FENCE = /^(`{3,}|~{3,})/

export function cleanReplySpeech(raw: string): string {
  return raw
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<https?:\/\/[^>\s]+>/gi, ' ')
    .replace(/\b(?:https?:\/\/|www\.)[^\s)]+/gi, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function splitLong(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) return [text]
  const pieces: string[] = []
  let rest = text
  while (rest.length > maxChars) {
    const window = rest.slice(0, maxChars + 1)
    let cut = -1
    for (let index = window.length - 1; index > 0; index -= 1) {
      const char = window[index]
      if (char === ' ' || char === ',') {
        cut = index
        break
      }
    }
    if (cut <= 0) cut = maxChars
    const piece = rest.slice(0, cut).trim()
    if (piece) pieces.push(piece)
    rest = rest.slice(cut).trimStart()
  }
  if (rest) pieces.push(rest)
  return pieces
}

function emit(out: string[], raw: string, maxChars: number): void {
  const cleaned = cleanReplySpeech(raw)
  if (!cleaned) return
  out.push(...splitLong(cleaned, maxChars))
}

function sentenceBoundary(buffer: string): number {
  for (let index = 0; index < buffer.length; index += 1) {
    const char = buffer[index]
    if (char === undefined) break
    if (char === '。' || char === '！' || char === '？') return index + 1
    if (char === '.' || char === '!' || char === '?' || char === '…') {
      let end = index + 1
      while (end < buffer.length) {
        const next = buffer[end]
        if (next === '.' || next === '!' || next === '?' || next === '…') end += 1
        else break
      }
      const follower = buffer[end]
      if (follower === undefined) return -1
      if (follower === ' ' || follower === '\t') return end + 1
      index = end - 1
    }
  }
  return -1
}

export function createReplySpeech(maxChars = CALL_SPEECH_MAX_CHARS): ReplySpeech {
  const limit = Math.max(1, Math.min(maxChars, VOICE_TTS_TEXT_MAX))
  let inCode = false
  let mode: 'prefix' | 'normal' | 'skip' = 'prefix'
  let linePrefix = ''
  let sentenceBuffer = ''

  const takeSentences = (out: string[]) => {
    for (;;) {
      const boundary = sentenceBoundary(sentenceBuffer)
      if (boundary > 0) {
        emit(out, sentenceBuffer.slice(0, boundary), limit)
        sentenceBuffer = sentenceBuffer.slice(boundary).trimStart()
        continue
      }
      if (sentenceBuffer.length > limit) {
        const window = sentenceBuffer.slice(0, limit + 1)
        let cut = -1
        for (let index = window.length - 1; index > 0; index -= 1) {
          const char = window[index]
          if (char === ' ' || char === ',') {
            cut = index
            break
          }
        }
        if (cut <= 0) cut = limit
        emit(out, sentenceBuffer.slice(0, cut), limit)
        sentenceBuffer = sentenceBuffer.slice(cut).trimStart()
        continue
      }
      break
    }
  }

  const flushBuffer = (out: string[]) => {
    takeSentences(out)
    if (sentenceBuffer.trim() !== '') emit(out, sentenceBuffer, limit)
    sentenceBuffer = ''
  }

  const appendNormal = (text: string, out: string[]) => {
    sentenceBuffer += text
    takeSentences(out)
  }

  const enterNormal = (out: string[]) => {
    const pending = linePrefix
    linePrefix = ''
    if (inCode) {
      mode = 'skip'
      return
    }
    mode = 'normal'
    if (pending) appendNormal(pending, out)
  }

  const feedChar = (char: string, out: string[]) => {
    if (mode === 'skip') {
      if (char === '\n') {
        mode = 'prefix'
        linePrefix = ''
      }
      return
    }
    if (mode === 'normal') {
      if (char === '\n') {
        flushBuffer(out)
        mode = 'prefix'
        linePrefix = ''
        return
      }
      appendNormal(char, out)
      return
    }
    if (char === '\n') {
      if (!inCode) {
        if (linePrefix.trim() !== '') appendNormal(linePrefix, out)
        flushBuffer(out)
      }
      linePrefix = ''
      return
    }
    linePrefix += char
    const trimmed = linePrefix.trimStart()
    if (trimmed.length === 0) return
    if (trimmed[0] !== '`' && trimmed[0] !== '~') {
      enterNormal(out)
      return
    }
    if (trimmed.length < 3) return
    if (FENCE.test(trimmed)) {
      inCode = !inCode
      linePrefix = ''
      mode = 'skip'
      return
    }
    enterNormal(out)
  }

  return {
    push(delta) {
      const out: string[] = []
      for (const char of delta) feedChar(char, out)
      return out
    },
    finish() {
      const out: string[] = []
      if (!inCode) {
        if (mode === 'prefix' && linePrefix) {
          const trimmed = linePrefix.trimStart()
          if (!FENCE.test(trimmed)) appendNormal(linePrefix, out)
        }
        flushBuffer(out)
      }
      inCode = false
      mode = 'prefix'
      linePrefix = ''
      sentenceBuffer = ''
      return out
    },
    reset() {
      inCode = false
      mode = 'prefix'
      linePrefix = ''
      sentenceBuffer = ''
    },
  }
}
