import { afterAll, describe, expect, it, vi } from 'vitest'
import type { ConnectPathInfo, ConnectSession } from '@chaeyn/classify-protocol/connect'
import {
  loadNodeDataChannel,
  type NativeDataChannel,
  type NativeDataChannelModule,
  type NativePeerConnection,
} from './datachannel'
import { createWebRtcPeer, startDirectPath } from './webrtc'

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

  it('accepts a queued data channel send while the channel is open', () => {
    const channel: NativeDataChannel = {
      getLabel: () => 'files',
      isOpen: () => true,
      sendMessageBinary: () => false,
      bufferedAmount: () => 64 * 1024,
      setBufferedAmountLowThreshold: () => undefined,
      onBufferedAmountLow: () => undefined,
      close: () => undefined,
      onOpen: () => undefined,
      onClosed: () => undefined,
      onError: () => undefined,
      onMessage: () => undefined,
    }
    class FakePeerConnection implements NativePeerConnection {
      createDataChannel(): NativeDataChannel {
        return channel
      }
      setLocalDescription(): void {}
      setRemoteDescription(): void {}
      addRemoteCandidate(): void {}
      onLocalDescription(): void {}
      onLocalCandidate(): void {}
      onStateChange(): void {}
      close(): void {}
      state(): string {
        return 'connected'
      }
    }
    const fakeNative: NativeDataChannelModule = {
      PeerConnection: FakePeerConnection,
      getLibraryVersion: () => '0.0.0',
      cleanup: () => undefined,
    }
    const peer = createWebRtcPeer('fake-main', [], { native: fakeNative })
    const created = peer.createDataChannel(3, 'files', {
      negotiated: true,
      id: 3,
      ordered: true,
    })
    expect(() => {
      created.send(new Uint8Array([1, 2, 3]))
    }).not.toThrow()
    peer.close()
  })

  it('asks the key reach to redial the relay when the network interface changes', async () => {
    const events: string[] = []
    let signature = 'en0|IPv4|192.0.2.10|0'
    const pathListeners = new Set<(path: ConnectPathInfo | null) => void>()
    const session = {
      id: 'client-test',
      path: { id: 1, rank: 1, kind: 'relay', rtt: null } satisfies ConnectPathInfo,
      pathIdFor: (kind: string) => (kind === 'relay' ? 1 : null),
      subscribe: () => () => undefined,
      addPathListener: (listener: (path: ConnectPathInfo | null) => void) => {
        pathListeners.add(listener)
        return () => pathListeners.delete(listener)
      },
      addCloseListener: () => () => undefined,
      send: () => undefined,
      sendOnPath: () => undefined,
      abandonPaths: () => {
        events.push('abandon')
      },
      probe: () => {
        events.push('probe')
      },
    } as unknown as ConnectSession
    const channel = {
      send: () => undefined,
      close: () => undefined,
      isOpen: () => true,
      bufferedAmount: () => 0,
      setBufferedAmountLowThreshold: () => undefined,
      onBufferedAmountLow: () => undefined,
      onOpen: () => undefined,
      onClosed: () => undefined,
      onError: () => undefined,
      onMessage: () => undefined,
    }
    const peer = {
      createDataChannel: () => channel,
      createOffer: async () => 'offer-sdp',
      acceptOffer: async () => 'answer-sdp',
      acceptAnswer: () => undefined,
      addRemoteCandidate: () => undefined,
      onLocalCandidate: () => undefined,
      onStateChange: () => undefined,
      close: () => undefined,
    }
    const direct = startDirectPath(session, {
      networkPollMs: 5,
      networkDebounceMs: 0,
      networkRead: () => signature,
      onNetworkChange: () => {
        events.push('network')
      },
      createPeer: () => peer,
    })
    try {
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(events).not.toContain('network')
      signature = 'en0|IPv4|198.51.100.20|0'
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(events).toContain('network')
      expect(events).toContain('abandon')
    } finally {
      direct.close()
    }
  })
})
