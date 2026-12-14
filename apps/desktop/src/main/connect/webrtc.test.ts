import { afterAll, describe, expect, it } from 'vitest'
import { loadNodeDataChannel } from './datachannel'
import { createWebRtcPeer } from './webrtc'

const native = loadNodeDataChannel()

afterAll(() => {
  native.cleanup()
})

describe('desktop WebRTC peer', () => {
  it('creates negotiated data channels through node-datachannel', () => {
    const peer = createWebRtcPeer('desktop-test', [])
    const channel = peer.createDataChannel(0, 'control', {
      negotiated: true,
      id: 0,
      ordered: true,
    })
    expect(channel.isOpen()).toBe(false)
    channel.close()
    peer.close()
  })
})
