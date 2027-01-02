import type { VoiceCallDuplexStatus, VoiceCallMode } from '../../../shared/voice'
import type { T } from '../../i18n'
import { builtinEngine, engineName } from '../engines'
import type {
  CallFailure,
  CallFallback,
  CallState,
  CallWaitingFor,
} from '../callMachine'
import type { UnreadyNotice } from '../voiceMachine'

function unreadyText(t: T, notice: UnreadyNotice, side: 'stt' | 'tts'): string {
  if (side === 'stt') {
    switch (notice.kind) {
      case 'not-installed':
        return builtinEngine(notice.engine)
          ? t('composer.voice.installBuiltin')
          : t('composer.voice.notInstalled', { program: notice.engine })
      case 'no-model':
        return t('composer.voice.noModel', { engine: engineName(notice.engine) })
      case 'no-engine':
        return t('composer.voice.noEngine')
    }
  }
  switch (notice.kind) {
    case 'not-installed':
      if (notice.engine === 'gpu-tts') return t('voice.read.installGpu')
      return builtinEngine(notice.engine)
        ? t('voice.read.installBuiltin')
        : t('voice.read.notInstalled', { program: notice.engine })
    case 'no-model':
      return t('voice.read.noModel', { engine: engineName(notice.engine) })
    case 'no-engine':
      return t('voice.read.noEngine')
  }
}

export function callFailureText(t: T, failure: CallFailure): string {
  switch (failure.kind) {
    case 'microphone':
      return t(
        window.classify?.platform === 'darwin'
          ? 'composer.voice.microphoneMac'
          : 'composer.voice.microphone',
      )
    case 'stt-unready':
      return unreadyText(t, failure.notice, 'stt')
    case 'tts-unready':
      return unreadyText(t, failure.notice, 'tts')
    case 'outdated':
      return t('system.updateNeeded.server')
    case 'disconnected':
      return t('voice.call.error.disconnected', { error: failure.error })
    case 'stt-failed':
      return t('voice.call.error.stt', { error: failure.error })
    case 'tts-failed':
      return t('voice.call.error.tts', { error: failure.error })
    case 'send-failed':
      return t('voice.call.error.send', { error: failure.error })
    case 'failed':
      return t('voice.call.error.failed', { error: failure.error })
  }
}

export function callPrepareText(t: T, phase: string): string {
  switch (phase) {
    case 'checking':
      return t('voice.call.prepare.checking')
    case 'acquiring':
      return t('voice.call.prepare.acquiring')
    case 'loading':
      return t('voice.call.prepare.loading')
    case 'ready':
      return t('voice.call.prepare.ready')
    case 'failed':
      return t('voice.call.prepare.failed')
    default:
      return t('voice.call.prepare.generic')
  }
}

export function callPhaseText(t: T, state: CallState): string {
  if (state.muted && state.phase === 'listening') return t('voice.call.muted')
  switch (state.phase) {
    case 'idle':
      return ''
    case 'starting':
      return state.prepare ? callPrepareText(t, state.prepare.phase) : t('voice.call.starting')
    case 'listening':
      return t('voice.call.listening')
    case 'thinking':
      return t('voice.call.thinking')
    case 'speaking':
      return t('voice.call.speaking')
    case 'working':
      return t('voice.call.working')
  }
}

export function callWaitingText(t: T, waiting: CallWaitingFor): string {
  switch (waiting) {
    case 'approval':
      return t('voice.call.waiting.approval')
    case 'choice':
      return t('voice.call.waiting.choice')
    case 'draft':
      return t('voice.call.waiting.draft')
  }
}

export function callModeText(t: T, mode: VoiceCallMode): string {
  switch (mode) {
    case 'default':
      return t('voice.call.mode.default')
    case 'duplex':
      return t('voice.call.mode.duplex')
  }
}

export function duplexReasonText(t: T, status: VoiceCallDuplexStatus): string {
  switch (status.reason) {
    case 'not_configured':
      return t('voice.call.mode.reason.notConfigured')
    case 'not_installed':
      return t('voice.call.mode.reason.notInstalled')
    case 'disabled':
      return t('voice.call.mode.reason.disabled')
    case 'release_failed':
      return t('voice.call.mode.reason.releaseFailed')
    case 'busy':
      return t('voice.call.mode.reason.busy')
    case 'starting':
      return t('voice.call.mode.reason.starting')
    case 'health_failed':
      return t('voice.call.mode.reason.healthFailed')
    case 'start_failed':
      return t('voice.call.mode.reason.startFailed')
    case 'runtime_failed':
      return t('voice.call.mode.reason.runtimeFailed')
    default:
      return status.message !== null && status.message.trim() !== ''
        ? status.message
        : t('voice.call.mode.reason.unknown')
  }
}

export function callFallbackText(t: T, fallback: CallFallback): string {
  const message = fallback.message === '' ? null : fallback.message
  const reason = duplexReasonText(t, { available: false, reason: fallback.reason, message })
  return `${reason} ${t('voice.call.fallback.default')}`
}
