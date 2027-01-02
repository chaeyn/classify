import type { VoiceEngineState } from '@chaeyn/classify-protocol'
import type { UnreadyNotice } from './voiceMachine'

export function unreadyNotice(engines: readonly VoiceEngineState[]): UnreadyNotice | null {
  if (engines.some((engine) => engine.ready)) return null
  for (const { engine, reason } of engines) {
    if (reason === 'not_installed') return { kind: 'not-installed', engine }
    if (reason === 'no_model') return { kind: 'no-model', engine }
  }
  return { kind: 'no-engine' }
}
