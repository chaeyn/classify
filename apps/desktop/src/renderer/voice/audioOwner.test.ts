import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  callAudioActive,
  claimCallAudio,
  registerAudioStopper,
  releaseCallAudio,
  subscribeCallAudio,
} from './audioOwner'

afterEach(() => {
  releaseCallAudio()
})

describe('audio owner coordination', () => {
  it('stops every registered audio owner and goes active when a call starts', () => {
    const dictation = vi.fn()
    const readAloud = vi.fn()
    const stopDictation = registerAudioStopper(dictation)
    const stopReadAloud = registerAudioStopper(readAloud)
    const changes: boolean[] = []
    const unsubscribe = subscribeCallAudio(() => changes.push(callAudioActive()))
    expect(callAudioActive()).toBe(false)

    claimCallAudio()
    expect(dictation).toHaveBeenCalledOnce()
    expect(readAloud).toHaveBeenCalledOnce()
    expect(callAudioActive()).toBe(true)
    expect(changes).toEqual([true])

    claimCallAudio()
    expect(dictation).toHaveBeenCalledTimes(2)
    expect(changes).toEqual([true])

    releaseCallAudio()
    expect(callAudioActive()).toBe(false)
    expect(changes).toEqual([true, false])

    stopDictation()
    stopReadAloud()
    unsubscribe()
    claimCallAudio()
    expect(dictation).toHaveBeenCalledTimes(2)
    expect(readAloud).toHaveBeenCalledTimes(2)
  })
})
