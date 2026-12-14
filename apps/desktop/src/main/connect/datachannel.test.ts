import { afterAll, describe, expect, it } from 'vitest'
import { loadNodeDataChannel } from './datachannel'

const native = loadNodeDataChannel()

afterAll(() => {
  native.cleanup()
})

describe('node-datachannel in the desktop main process', () => {
  it('loads the native library and creates a peer connection', () => {
    expect(native.getLibraryVersion()).toMatch(/^\d+\.\d+\.\d+/)
    const pc = new native.PeerConnection('desktop-main', {
      iceServers: [],
      disableAutoNegotiation: true,
    })
    const channel = pc.createDataChannel('probe', { negotiated: true, id: 0 })
    expect(channel.getLabel()).toBe('probe')
    expect(pc.state()).toBe('new')
    channel.close()
    pc.close()
  })
})
