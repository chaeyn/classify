import { ATTACHMENT_MAX_BYTES } from '@chaeyn/classify-protocol'
import { describe, expect, it } from 'vitest'
import { PASTE_MAX_BYTES } from './media-upload'
import { overLimitReason } from './terminal-drop'

describe('overLimitReason', () => {
  it('names one file and several files with the limit that refused them', () => {
    expect(overLimitReason(['scan.pdf'], PASTE_MAX_BYTES)).toBe('scan.pdf is over the 20 MB limit.')
    expect(overLimitReason(['a.mov', 'b.mov'], ATTACHMENT_MAX_BYTES)).toBe(
      'a.mov, b.mov are over the 1 GB limit.',
    )
  })
})
