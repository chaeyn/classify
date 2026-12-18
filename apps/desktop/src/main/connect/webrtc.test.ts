import { afterAll, describe, expect, it, vi } from 'vitest'
import {
  loadNodeDataChannel,
  type NativeDataChannel,
  type NativeDataChannelModule,
  type NativePeerConnection,
} from './datachannel'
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

  it('contains native callbacks that throw after close and reports them', () => {
    let localCandidate: ((candidate: string, mid: string) => void) | null = null
    let channelMessage: ((data: string | Buffer) => void) | null = null
    const channel: NativeDataChannel = {
      getLabel: () => 'control',
      isOpen: () => false,
      sendMessageBinary: () => true,
      bufferedAmount: () => 0,
      setBufferedAmountLowThreshold: () => undefined,
      onBufferedAmountLow: () => undefined,
      close: () => undefined,
      onOpen: () => undefined,
      onClosed: () => undefined,
      onError: () => undefined,
      onMessage: (listener) => {
        channelMessage = listener
      },
    }
    class FakePeerConnection implements NativePeerConnection {
      createDataChannel(): NativeDataChannel {
        return channel
      }
      setLocalDescription(): void {}
      setRemoteDescription(): void {}
      addRemoteCandidate(): void {}
      onLocalDescription(): void {}
      onLocalCandidate(listener: (candidate: string, mid: string) => void): void {
        localCandidate = listener
      }
      onStateChange(): void {}
      close(): void {}
      state(): string {
        return 'new'
      }
    }
    const fakeNative: NativeDataChannelModule = {
      PeerConnection: FakePeerConnection,
      getLibraryVersion: () => '0.0.0',
      cleanup: () => undefined,
    }
    const report = vi.fn()
    const peer = createWebRtcPeer('fake-main', [], { native: fakeNative, report })
    const created = peer.createDataChannel(0, 'control', {
      negotiated: true,
      id: 0,
      ordered: true,
    })
    peer.onLocalCandidate(() => {
      throw new Error('candidate after close')
    })
    created.onMessage(() => {
      throw new Error('message after close')
    })
    peer.close()
    expect(() => localCandidate?.('c1', '0')).not.toThrow()
    expect(() => channelMessage?.(Buffer.from('late'))).not.toThrow()
    expect(report).toHaveBeenCalledWith('webrtc local candidate', expect.any(Error))
    expect(report).toHaveBeenCalledWith('webrtc channel message', expect.any(Error))
  })
})
