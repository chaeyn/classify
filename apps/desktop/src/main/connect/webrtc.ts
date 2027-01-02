import {
  attachPath,
  attachWebRtc,
  PATH_RANK,
  type ConnectPathInfo,
  type ConnectSession,
  type WebRtcChannel,
  type WebRtcChannelInit,
  type WebRtcLink,
  type WebRtcPeer,
  watchNetwork,
} from '@chaeyn/classify-protocol/connect'
import {
  loadNodeDataChannel,
  type NativeDataChannel,
  type NativeDataChannelModule,
  type NativePeerConnection,
} from './datachannel'
import { guardNativeCallback, type NativeErrorReporter } from '../nativeCallback'

const CONNECT_ICE_SERVERS = [
  'stun:stun.cloudflare.com:3478',
  'stun:stun.l.google.com:19302',
] as const

class NativeWebRtcChannel implements WebRtcChannel {
  readonly #channel: NativeDataChannel
  readonly #report: NativeErrorReporter

  constructor(channel: NativeDataChannel, report: NativeErrorReporter) {
    this.#channel = channel
    this.#report = report
  }

  send(data: Uint8Array): void {
    if (!this.#channel.sendMessageBinary(Buffer.from(data)) && !this.#channel.isOpen()) {
      throw new Error('connect: the data channel did not accept the frame')
    }
  }

  close(): void {
    this.#channel.close()
  }

  isOpen(): boolean {
    return this.#channel.isOpen()
  }

  bufferedAmount(): number {
    return this.#channel.bufferedAmount()
  }

  setBufferedAmountLowThreshold(bytes: number): void {
    this.#channel.setBufferedAmountLowThreshold(bytes)
  }

  onBufferedAmountLow(listener: () => void): void {
    this.#channel.onBufferedAmountLow(
      guardNativeCallback('webrtc channel buffered amount low', listener, this.#report),
    )
  }

  onOpen(listener: () => void): void {
    this.#channel.onOpen(guardNativeCallback('webrtc channel open', listener, this.#report))
  }

  onClosed(listener: () => void): void {
    this.#channel.onClosed(guardNativeCallback('webrtc channel closed', listener, this.#report))
  }

  onError(listener: (error: string) => void): void {
    this.#channel.onError(guardNativeCallback('webrtc channel error', listener, this.#report))
  }

  onMessage(listener: (data: Uint8Array) => void): void {
    this.#channel.onMessage(
      guardNativeCallback(
        'webrtc channel message',
        (data: string | Buffer) => {
          listener(typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data))
        },
        this.#report,
      ),
    )
  }
}

interface WebRtcPeerOptions {
  readonly native?: NativeDataChannelModule
  readonly report?: NativeErrorReporter
}

class NativeWebRtcPeer implements WebRtcPeer {
  readonly #pc: NativePeerConnection
  readonly #report: NativeErrorReporter
  #candidate: ((candidate: string, mid: string) => void) | null = null
  #state: ((state: string) => void) | null = null

  constructor(label: string, iceServers: readonly string[], options: WebRtcPeerOptions = {}) {
    const native = options.native ?? loadNodeDataChannel()
    this.#report = options.report ?? (() => undefined)
    this.#pc = new native.PeerConnection(label, {
      iceServers: [...iceServers],
      disableAutoNegotiation: true,
    })
    this.#pc.onLocalCandidate(
      guardNativeCallback(
        'webrtc local candidate',
        (candidate: string, mid: string) => {
          this.#candidate?.(candidate, mid)
        },
        this.#report,
      ),
    )
    this.#pc.onStateChange(
      guardNativeCallback(
        'webrtc state change',
        (state: string) => {
          this.#state?.(state)
        },
        this.#report,
      ),
    )
  }

  createDataChannel(id: number, label: string, init: WebRtcChannelInit): WebRtcChannel {
    return new NativeWebRtcChannel(
      this.#pc.createDataChannel(label, {
        negotiated: init.negotiated,
        id,
        unordered: !init.ordered,
        ...(init.maxRetransmits === undefined ? {} : { maxRetransmits: init.maxRetransmits }),
      }),
      this.#report,
    )
  }

  async createOffer(): Promise<string> {
    const pc = this.#pc
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('connect: the WebRTC offer timed out'))
      }, 15_000)
      pc.onLocalDescription(
        guardNativeCallback(
          'webrtc local description',
          (sdp: string, type: string) => {
            if (type !== 'offer') return
            clearTimeout(timer)
            resolve(sdp)
          },
          this.#report,
        ),
      )
      pc.setLocalDescription('offer')
    })
  }

  async acceptOffer(sdp: string): Promise<string> {
    const pc = this.#pc
    const answer = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('connect: the WebRTC answer timed out'))
      }, 15_000)
      pc.onLocalDescription(
        guardNativeCallback(
          'webrtc local description',
          (localSdp: string, type: string) => {
            if (type !== 'answer') return
            clearTimeout(timer)
            resolve(localSdp)
          },
          this.#report,
        ),
      )
    })
    pc.setRemoteDescription(sdp, 'offer')
    pc.setLocalDescription('answer')
    return answer
  }

  acceptAnswer(sdp: string): void {
    this.#pc.setRemoteDescription(sdp, 'answer')
  }

  addRemoteCandidate(candidate: string, mid: string): void {
    this.#pc.addRemoteCandidate(candidate, mid)
  }

  onLocalCandidate(listener: (candidate: string, mid: string) => void): void {
    this.#candidate = listener
  }

  onStateChange(listener: (state: string) => void): void {
    this.#state = listener
  }

  close(): void {
    this.#pc.close()
  }
}

export function createWebRtcPeer(
  label: string,
  iceServers: readonly string[] = CONNECT_ICE_SERVERS,
  options: WebRtcPeerOptions = {},
): WebRtcPeer {
  return new NativeWebRtcPeer(label, iceServers, options)
}

interface DirectPathOptions {
  readonly label?: string
  readonly iceServers?: readonly string[]
  readonly onPath?: (path: ConnectPathInfo | null) => void
  readonly networkPollMs?: number
  readonly networkDebounceMs?: number
  readonly networkRead?: () => string
  readonly watchNetwork?: boolean
  readonly onNetworkChange?: () => void
  readonly createPeer?: (label: string) => WebRtcPeer
  readonly report?: NativeErrorReporter
}

export interface DirectPath extends WebRtcLink {
  close(): void
}

export function startDirectPath(
  session: ConnectSession,
  options: DirectPathOptions = {},
): DirectPath {
  const label = options.label ?? `classify-${session.id ?? 'client'}`
  const createPeer =
    options.createPeer ??
    ((peerLabel: string) =>
      createWebRtcPeer(
        peerLabel,
        options.iceServers ?? CONNECT_ICE_SERVERS,
        options.report ? { report: options.report } : {},
      ))
  const link = attachWebRtc({
    session,
    role: 'offerer',
    createPeer: () => createPeer(label),
    onStream: async (stream) => {
      const id = await attachPath(session, stream, {
        rank: PATH_RANK.direct,
        kind: 'direct',
      })
      if (id === null) {
        stream.close(1006, 'direct path refused')
        return
      }
      options.onPath?.(session.path)
    },
  })
  const stopWatching =
    options.watchNetwork === false
      ? () => undefined
      : watchNetwork(
          () => {
            options.onNetworkChange?.()
            void link.restart().catch(() => undefined)
          },
          {
            intervalMs: options.networkPollMs ?? 1_000,
            ...(options.networkDebounceMs === undefined
              ? {}
              : { debounceMs: options.networkDebounceMs }),
            ...(options.networkRead === undefined ? {} : { read: options.networkRead }),
          },
        )
  const unsubscribe = session.addPathListener((path) => {
    options.onPath?.(path)
  })
  void link.start().catch(() => undefined)
  return {
    start: () => link.start(),
    restart: () => link.restart(),
    transport: () => link.transport(),
    close() {
      stopWatching()
      unsubscribe()
      link.close()
    },
  }
}
