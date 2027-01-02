import { describe, expect, it } from 'vitest'
import { VOICE_TTS_TEXT_MAX } from '@chaeyn/classify-protocol'
import { CALL_SPEECH_MAX_CHARS, cleanReplySpeech, createReplySpeech } from './replySpeech'

function speak(deltas: readonly string[]): string[] {
  const speech = createReplySpeech()
  const out: string[] = []
  for (const delta of deltas) out.push(...speech.push(delta))
  out.push(...speech.finish())
  return out
}

describe('reply speech segmenter', () => {
  it('emits each sentence as soon as it completes while the reply streams', () => {
    const speech = createReplySpeech()
    expect(speech.push('Hello. How are')).toEqual(['Hello.'])
    expect(speech.push(' you? I am')).toEqual(['How are you?'])
    expect(speech.finish()).toEqual(['I am'])
  })

  it('splits on newlines and Korean sentence endings', () => {
    expect(speak(['안녕하세요. 오늘 날씨가 좋네요! ', '감사해요？ '])).toEqual([
      '안녕하세요.',
      '오늘 날씨가 좋네요!',
      '감사해요？',
    ])
    expect(speak(['First line\nSecond line.'])).toEqual(['First line', 'Second line.'])
  })

  it('skips fenced code blocks, even when the fences span deltas', () => {
    expect(
      speak(['Before.\n``', '`ts\nconst answer = 42\nconsole.log(answer)\n``', '`\nAfter. ']),
    ).toEqual(['Before.', 'After.'])
    expect(speak(['Start.\n~~~\nsecret()\n~~~\nEnd.'])).toEqual(['Start.', 'End.'])
    expect(speak(['```only code```'])).toEqual([])
  })

  it('drops raw URLs and keeps the words of links', () => {
    expect(speak(['Open https://example.com/path?q=1 now.'])).toEqual(['Open now.'])
    expect(speak(['See [the guide](https://example.com/guide).'])).toEqual(['See the guide.'])
    expect(speak(['Read <https://example.com> or www.example.com today.'])).toEqual([
      'Read or today.',
    ])
    expect(cleanReplySpeech('**Bold** and `code`')).toBe('Bold and code')
    expect(cleanReplySpeech('### Heading')).toBe('Heading')
  })

  it('never sends an empty chunk', () => {
    expect(speak(['   ', '\n\n', 'https://example.com', '```x```'])).toEqual([])
  })

  it('splits long sentences under the speech limit and never exceeds VOICE_TTS_TEXT_MAX', () => {
    expect(CALL_SPEECH_MAX_CHARS).toBeLessThanOrEqual(VOICE_TTS_TEXT_MAX)
    const long = `${Array.from({ length: 120 }, (_, index) => `word${String(index)}`).join(' ')}.`
    const chunks = speak([long])
    expect(chunks.length).toBeGreaterThan(1)
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(CALL_SPEECH_MAX_CHARS)
      expect(chunk.trim()).toBe(chunk)
      expect(chunk.length).toBeGreaterThan(0)
    }
    expect(chunks.join(' ')).toBe(long)
  })

  it('waits for whitespace after a period so decimals stay together, and flushes the tail at line breaks', () => {
    const speech = createReplySpeech()
    expect(speech.push('Pi is 3.')).toEqual([])
    expect(speech.push('14 today. Next')).toEqual(['Pi is 3.14 today.'])
    expect(speech.push('\nTail without punctuation')).toEqual(['Next'])
    expect(speech.finish()).toEqual(['Tail without punctuation'])
  })

  it('resets between replies', () => {
    const speech = createReplySpeech()
    speech.push('```js\nconst x = 1')
    speech.reset()
    expect(speech.push('Fresh sentence. ')).toEqual(['Fresh sentence.'])
  })
})
