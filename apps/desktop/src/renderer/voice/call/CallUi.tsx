import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  VOICE_CALL_DUPLEX_FEATURE,
  type VoiceCallDuplexStatus,
  type VoiceCallMode,
} from '../../../shared/voice'
import { useClassifyServerView } from '../../assistant/connection'
import { usePortalContainer } from '../../assistant/context'
import { isFake } from '../../assistant/demoMode'
import { Icon } from '../../assistant/icons'
import { IconButton } from '../../assistant/ui'
import { useT, type T } from '../../i18n'
import { sharedCall, type SharedCall } from '../callClient'
import {
  CALL_IDLE,
  type CallFailure,
  type CallFallback,
  type CallState,
  type CallWaitingFor,
} from '../callMachine'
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

function prepareText(t: T, phase: string): string {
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

function phaseText(t: T, state: CallState): string {
  if (state.muted && state.phase === 'listening') return t('voice.call.muted')
  switch (state.phase) {
    case 'idle':
      return ''
    case 'starting':
      return state.prepare ? prepareText(t, state.prepare.phase) : t('voice.call.starting')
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

function modeText(t: T, mode: VoiceCallMode): string {
  switch (mode) {
    case 'default':
      return t('voice.call.mode.default')
    case 'duplex':
      return t('voice.call.mode.duplex')
  }
}

function fallbackText(t: T, fallback: CallFallback): string {
  const message = fallback.message === '' ? null : fallback.message
  const reason = duplexReasonText(t, { available: false, reason: fallback.reason, message })
  return `${reason} ${t('voice.call.fallback.default')}`
}

function useDuplexFeature(): boolean {
  const fake =
    typeof window !== 'undefined' && isFake(new URLSearchParams(window.location.search).get('fake'))
  const api = window.classify?.connection?.classifyServer
  const view = useClassifyServerView(api)
  if (fake) return true
  if (!view || view.status.kind !== 'connected') return false
  return view.status.features?.includes(VOICE_CALL_DUPLEX_FEATURE) === true
}

type DuplexStatus =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly value: VoiceCallDuplexStatus }
  | { readonly kind: 'failed' }

function duplexReasonText(t: T, status: VoiceCallDuplexStatus): string {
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

function duplexStatusText(t: T, status: DuplexStatus): string {
  switch (status.kind) {
    case 'loading':
      return t('voice.call.mode.checking')
    case 'failed':
      return t('voice.call.mode.checkFailed')
    case 'ready':
      return status.value.available
        ? t('voice.call.mode.available')
        : duplexReasonText(t, status.value)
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
  const t = useT()
  const container = usePortalContainer()
  const duplexFeature = useDuplexFeature()
  const resolved = call === undefined ? sharedCall() : call
  const subscribe = useCallback(
    (listener: () => void) => resolved?.subscribe(listener) ?? (() => undefined),
    [resolved],
  )
  const getState = useCallback(() => resolved?.getState() ?? CALL_IDLE, [resolved])
  const state = useSyncExternalStore(subscribe, getState, getState)
  const [duplex, setDuplex] = useState<DuplexStatus>({ kind: 'loading' })
  const request = useRef(0)
  useEffect(
    () => () => {
      request.current += 1
    },
    [],
  )
  if (!resolved || state.phase !== 'idle' || state.failure !== null) return null
  const disabledCall = disabled || sessionKey === null
  const startDefault = () => {
    if (sessionKey) resolved.start(sessionKey)
  }
  const button = <CallStartButton disabled={disabledCall} onStart={startDefault} />
  const statusApi = resolved.duplexStatus
  if (!duplexFeature || !statusApi) return button
  const onOpenChange = (open: boolean) => {
    if (!open) return
    setDuplex({ kind: 'loading' })
    const id = ++request.current
    void Promise.resolve()
      .then(() => statusApi())
      .then((result) => {
        if (request.current !== id) return
        if (result.ok) setDuplex({ kind: 'ready', value: result.value })
        else setDuplex({ kind: 'failed' })
      })
      .catch(() => {
        if (request.current === id) setDuplex({ kind: 'failed' })
      })
  }
  const ready = duplex.kind === 'ready' && duplex.value.available
  const duplexState =
    duplex.kind === 'ready' ? (duplex.value.available ? 'available' : 'unavailable') : duplex.kind
  return (
    <span className="call-start-group">
      {button}
      <DropdownMenu.Root onOpenChange={onOpenChange}>
        <DropdownMenu.Trigger asChild>
          <button
            type="button"
            className="icon-button call-mode-menu-trigger"
            data-size="sm"
            aria-label={t('voice.call.mode.menu')}
            disabled={disabledCall}
          >
            <Icon name="chevronDown" size={12} />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal container={container}>
          <DropdownMenu.Content
            className="menu call-mode-menu"
            side="top"
            align="start"
            sideOffset={6}
            collisionPadding={8}
            aria-label={t('voice.call.mode.menu')}
          >
            <DropdownMenu.Item className="menu-item" onSelect={startDefault}>
              <span className="menu-item-title">{t('voice.call.mode.default')}</span>
            </DropdownMenu.Item>
            <DropdownMenu.Item
              className="menu-item call-mode-item"
              data-duplex-status={duplexState}
              disabled={!ready}
              onSelect={() => {
                if (sessionKey) resolved.start(sessionKey, 'duplex')
              }}
            >
              <span className="call-mode-item-text">
                <span className="menu-item-title">{t('voice.call.mode.duplex')}</span>
                <span className="menu-item-detail call-mode-status">
                  {duplexStatusText(t, duplex)}
                </span>
              </span>
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </span>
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
      data-fallback={state.fallback !== undefined ? 'true' : undefined}
      aria-label={t('voice.call.barLabel')}
    >
      <div className="call-bar-main">
        <div className="call-bar-status">
          <span className="call-bar-dot" aria-hidden="true" />
          <span className="call-bar-phase" role="status" aria-live="polite">
            {phaseText(t, state)}
          </span>
        </div>
        {state.mode !== undefined && (
          <span className="call-bar-mode" title={modeText(t, state.mode)}>
            {modeText(t, state.mode)}
          </span>
        )}
        {state.partial !== '' && (
          <span className="call-bar-partial" title={state.partial}>
            {state.partial}
          </span>
        )}
        {state.mode === 'duplex' && state.replyText !== undefined && state.replyText !== '' && (
          <span className="call-bar-reply" title={state.replyText}>
            {state.replyText}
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
      {state.fallback !== undefined && (
        <p className="call-bar-fallback" role="status" aria-live="polite">
          {fallbackText(t, state.fallback)}
        </p>
      )}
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
