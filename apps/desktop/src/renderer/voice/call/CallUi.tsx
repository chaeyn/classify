import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { Icon } from '../../assistant/icons'
import { IconButton } from '../../assistant/ui'
import { useT, type T } from '../../i18n'
import { sharedCall, type SharedCall } from '../callClient'
import { CALL_IDLE, type CallFailure, type CallState, type CallWaitingFor } from '../callMachine'
import { builtinEngine, engineName } from '../engines'
import type { UnreadyNotice } from '../voiceMachine'
import './call.css'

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

function callFailureText(t: T, failure: CallFailure): string {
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

function phaseText(t: T, state: CallState): string {
  if (state.muted && state.phase === 'listening') return t('voice.call.muted')
  switch (state.phase) {
    case 'idle':
      return ''
    case 'starting':
      return t('voice.call.starting')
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

function waitingText(t: T, waiting: CallWaitingFor): string {
  switch (waiting) {
    case 'approval':
      return t('voice.call.waiting.approval')
    case 'choice':
      return t('voice.call.waiting.choice')
    case 'draft':
      return t('voice.call.waiting.draft')
  }
}

export function CallStartButton({
  onStart,
  disabled = false,
}: {
  onStart(): void
  disabled?: boolean
}) {
  const t = useT()
  return (
    <IconButton
      className="icon-button call-start-button"
      label={t('voice.call.start')}
      icon="phone"
      size="sm"
      iconSize={14}
      disabled={disabled}
      onClick={onStart}
    />
  )
}

export function CallStart({
  sessionKey,
  disabled = false,
  call,
}: {
  sessionKey: string | null
  disabled?: boolean
  call?: SharedCall | null
}) {
  const resolved = call === undefined ? sharedCall() : call
  const subscribe = useCallback(
    (listener: () => void) => resolved?.subscribe(listener) ?? (() => undefined),
    [resolved],
  )
  const getState = useCallback(() => resolved?.getState() ?? CALL_IDLE, [resolved])
  const state = useSyncExternalStore(subscribe, getState, getState)
  if (!resolved || state.phase !== 'idle' || state.failure !== null) return null
  return (
    <CallStartButton
      disabled={disabled || sessionKey === null}
      onStart={() => {
        if (sessionKey) resolved.start(sessionKey)
      }}
    />
  )
}

export function CallBarView({
  state,
  onMute,
  onEnd,
  onRetry,
}: {
  state: CallState
  onMute(muted: boolean): void
  onEnd(): void
  onRetry(): void
}) {
  const t = useT()
  if (state.phase === 'idle' && state.failure === null) return null
  if (state.phase === 'idle' && state.failure !== null) {
    return (
      <section className="call-bar" data-state="failed" aria-label={t('voice.call.barLabel')}>
        <div className="call-bar-main">
          <Icon name="alert" size={14} />
          <span className="call-bar-error" role="alert">
            {callFailureText(t, state.failure)}
          </span>
        </div>
        <div className="call-bar-actions">
          <button type="button" className="text-button" data-size="sm" onClick={onRetry}>
            {t('voice.call.retry')}
          </button>
          <button
            type="button"
            className="text-button"
            data-size="sm"
            data-variant="ghost"
            onClick={onEnd}
          >
            {t('voice.call.end')}
          </button>
        </div>
      </section>
    )
  }
  return (
    <section
      className="call-bar"
      data-state={state.phase}
      data-muted={state.muted ? 'true' : undefined}
      aria-label={t('voice.call.barLabel')}
    >
      <div className="call-bar-main">
        <div className="call-bar-status">
          <span className="call-bar-dot" aria-hidden="true" />
          <span className="call-bar-phase" role="status" aria-live="polite">
            {phaseText(t, state)}
          </span>
        </div>
        {state.partial !== '' && (
          <span className="call-bar-partial" title={state.partial}>
            {state.partial}
          </span>
        )}
        {state.waitingFor !== null && (
          <span className="call-bar-waiting" role="status" aria-live="polite">
            {waitingText(t, state.waitingFor)}
          </span>
        )}
        {state.turnError !== null && (
          <span className="call-bar-error call-bar-turn-error" role="alert">
            {callFailureText(t, state.turnError)}
          </span>
        )}
      </div>
      <div className="call-bar-actions">
        <button
          type="button"
          className="text-button call-bar-button"
          data-size="sm"
          aria-pressed={state.muted}
          aria-label={state.muted ? t('voice.call.unmute') : t('voice.call.mute')}
          onClick={() => onMute(!state.muted)}
        >
          <Icon name={state.muted ? 'micOff' : 'mic'} size={14} />
          <span>{state.muted ? t('voice.call.unmute') : t('voice.call.mute')}</span>
        </button>
        <button
          type="button"
          className="text-button call-bar-button"
          data-size="sm"
          data-variant="danger"
          onClick={onEnd}
        >
          <Icon name="phoneOff" size={14} />
          <span>{t('voice.call.end')}</span>
        </button>
      </div>
    </section>
  )
}

export function CallBar({
  sessionKey,
  call,
}: {
  sessionKey: string | null
  call?: SharedCall | null
}) {
  const resolved = call === undefined ? sharedCall() : call
  const subscribe = useCallback(
    (listener: () => void) => resolved?.subscribe(listener) ?? (() => undefined),
    [resolved],
  )
  const getState = useCallback(() => resolved?.getState() ?? CALL_IDLE, [resolved])
  const state = useSyncExternalStore(subscribe, getState, getState)
  useEffect(() => {
    if (!resolved) return
    const unload = () => {
      void resolved.end()
    }
    window.addEventListener('beforeunload', unload)
    window.addEventListener('pagehide', unload)
    return () => {
      window.removeEventListener('beforeunload', unload)
      window.removeEventListener('pagehide', unload)
      void resolved.end()
    }
  }, [resolved])
  if (!resolved) return null
  return (
    <CallBarView
      state={state}
      onMute={(muted) => resolved.mute(muted)}
      onEnd={() => {
        void resolved.end()
      }}
      onRetry={() => {
        if (sessionKey) resolved.start(sessionKey)
      }}
    />
  )
}
