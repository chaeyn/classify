import * as Dialog from '@radix-ui/react-dialog'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  VOICE_CALL_DUPLEX_FEATURE,
  type VoiceCallDuplexStatus,
  type VoiceCallMode,
} from '../../../shared/voice'
import { useClassifyServerView } from '../../assistant/connection'
import { useNow, usePortalContainer } from '../../assistant/context'
import { isFake } from '../../assistant/demoMode'
import { Icon } from '../../assistant/icons'
import { IconButton } from '../../assistant/ui'
import { useT } from '../../i18n'
import { sharedCall, useSharedCall, type SharedCall } from '../callClient'
import { CALL_IDLE, type CallState } from '../callMachine'
import {
  callFailureText,
  callFallbackText,
  callModeText,
  callPhaseText,
  callWaitingText,
  duplexReasonText,
} from './callText'
import { toggleCallTranscript, useCallTranscriptOpen } from './callTranscript'
import { callElapsedMs, callView, formatCallElapsed } from './callView'
import './call.css'

export { CallCard, CallCardView } from './CallCard'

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

function duplexStatusText(t: ReturnType<typeof useT>, status: DuplexStatus): string {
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

function CallSwitchDialog({
  name,
  onCancel,
  onConfirm,
}: {
  name: string
  onCancel(): void
  onConfirm(): void
}) {
  const t = useT()
  const container = usePortalContainer()
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onCancel()}>
      <Dialog.Portal container={container}>
        <Dialog.Overlay className="scrim" data-align="center">
          <Dialog.Content className="confirm-dialog" role="alertdialog">
            <Dialog.Title className="confirm-dialog-title">
              <Icon name="alert" size={16} />
              {t('voice.call.switch.title')}
            </Dialog.Title>
            <Dialog.Description className="confirm-dialog-description">
              {t('voice.call.switch.description', { name })}
            </Dialog.Description>
            <div className="confirm-dialog-actions">
              <Dialog.Close asChild>
                <button type="button" className="text-button">
                  {t('common.cancel')}
                </button>
              </Dialog.Close>
              <button
                type="button"
                className="text-button"
                data-variant="danger"
                onClick={onConfirm}
              >
                {t('voice.call.switch.confirm')}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export function CallStart({
  sessionKey,
  disabled = false,
  call,
  otherCallName,
}: {
  sessionKey: string | null
  disabled?: boolean
  call?: SharedCall | null
  otherCallName?: string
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
  const state = useSyncExternalStore(subscribe, getState)
  const [duplex, setDuplex] = useState<DuplexStatus>({ kind: 'loading' })
  const [switchMode, setSwitchMode] = useState<VoiceCallMode | null>(null)
  const request = useRef(0)
  useEffect(
    () => () => {
      request.current += 1
    },
    [],
  )
  if (!resolved) return null
  const callKey = resolved.sessionKey?.() ?? null
  const busy = state.phase !== 'idle' || state.failure !== null
  const otherCall = busy && callKey !== null && callKey !== sessionKey
  if (busy && !otherCall) return null
  const disabledCall = disabled || sessionKey === null
  const startCall = (mode?: VoiceCallMode) => {
    if (!resolved || !sessionKey) return
    if (otherCall) {
      setSwitchMode(mode ?? 'default')
      return
    }
    if (mode === 'duplex') resolved.start(sessionKey, 'duplex')
    else resolved.start(sessionKey)
  }
  const confirmSwitch = () => {
    const mode = switchMode
    setSwitchMode(null)
    if (!resolved || !sessionKey || mode === null) return
    void (async () => {
      await resolved.end()
      if (mode === 'duplex') resolved.start(sessionKey, 'duplex')
      else resolved.start(sessionKey)
    })()
  }
  const button = <CallStartButton disabled={disabledCall} onStart={() => startCall()} />
  const dialog =
    switchMode === null ? null : (
      <CallSwitchDialog
        name={otherCallName?.trim() || t('voice.call.yourBot')}
        onCancel={() => setSwitchMode(null)}
        onConfirm={confirmSwitch}
      />
    )
  const statusApi = resolved.duplexStatus
  if (!duplexFeature || !statusApi) {
    return (
      <>
        {button}
        {dialog}
      </>
    )
  }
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
    <>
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
              <DropdownMenu.Item className="menu-item" onSelect={() => startCall()}>
                <span className="menu-item-title">{t('voice.call.mode.default')}</span>
              </DropdownMenu.Item>
              <DropdownMenu.Item
                className="menu-item call-mode-item"
                data-duplex-status={duplexState}
                disabled={!ready}
                onSelect={() => startCall('duplex')}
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
      {dialog}
    </>
  )
}

export function CallBarView({
  state,
  onMute,
  onEnd,
  onRetry,
  onReturn,
  otherChat = false,
  returnName,
  teamName,
  transcriptOpen = true,
  onToggleTranscript,
  now,
}: {
  state: CallState
  onMute(muted: boolean): void
  onEnd(): void
  onRetry(): void
  onReturn?(): void
  otherChat?: boolean
  returnName?: string
  teamName?: string
  transcriptOpen?: boolean
  onToggleTranscript?(): void
  now?: number
}) {
  const t = useT()
  const live = state.phase !== 'idle' && state.failure === null
  const clock = useNow(live, 1000)
  const team = teamName?.trim() ?? ''
  const label = team ? t('voice.call.inTeamLabel', { team }) : t('voice.call.barLabel')
  if (state.phase === 'idle' && state.failure === null) return null
  if (state.phase === 'idle' && state.failure !== null) {
    return (
      <section className="call-bar" data-state="failed" aria-label={label}>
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
  const view = callView(state)
  const elapsed = formatCallElapsed(callElapsedMs(state, now ?? clock))
  const returnLabel = returnName
    ? t('voice.call.returnTo', { name: returnName })
    : t('voice.call.return')
  return (
    <section
      className="call-bar"
      data-state={view.kind}
      data-muted={state.muted ? 'true' : undefined}
      data-fallback={state.fallback !== undefined ? 'true' : undefined}
      aria-label={label}
    >
      <div className="call-bar-main">
        <div className="call-bar-status">
          <span className="call-bar-dot" aria-hidden="true" />
          <span className="call-bar-timer" aria-label={t('voice.call.elapsed', { time: elapsed })}>
            {elapsed}
          </span>
          <span className="call-bar-phase" role="status" aria-live="polite">
            {callPhaseText(t, state)}
          </span>
        </div>
        {team !== '' && (
          <span className="call-bar-mode call-bar-team">{t('voice.call.teamChip', { team })}</span>
        )}
        {state.mode !== undefined && (
          <span className="call-bar-mode" title={callModeText(t, state.mode)}>
            {callModeText(t, state.mode)}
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
            {callWaitingText(t, state.waitingFor)}
          </span>
        )}
        {state.turnError !== null && (
          <span className="call-bar-error call-bar-turn-error" role="alert">
            {callFailureText(t, state.turnError)}
          </span>
        )}
      </div>
      <div className="call-bar-actions">
        {otherChat && onReturn && (
          <button
            type="button"
            className="call-bar-icon call-bar-button call-bar-return"
            aria-label={returnLabel}
            title={returnLabel}
            onClick={onReturn}
          >
            <Icon name="phone" size={14} />
          </button>
        )}
        <button
          type="button"
          className="call-bar-icon call-bar-button call-bar-mute"
          aria-pressed={state.muted}
          aria-label={state.muted ? t('voice.call.unmute') : t('voice.call.mute')}
          title={state.muted ? t('voice.call.unmute') : t('voice.call.mute')}
          onClick={() => onMute(!state.muted)}
        >
          <Icon name={state.muted ? 'micOff' : 'mic'} size={14} />
        </button>
        <button
          type="button"
          className="call-bar-icon call-bar-button call-bar-transcript"
          aria-pressed={transcriptOpen}
          aria-label={
            transcriptOpen ? t('voice.call.hideTranscript') : t('voice.call.showTranscript')
          }
          title={transcriptOpen ? t('voice.call.hideTranscript') : t('voice.call.showTranscript')}
          onClick={() => onToggleTranscript?.()}
        >
          <Icon name="fileText" size={14} />
        </button>
        <button
          type="button"
          className="call-bar-icon call-bar-button call-bar-hangup"
          aria-label={t('voice.call.end')}
          title={t('voice.call.end')}
          onClick={onEnd}
        >
          <Icon name="close" size={14} />
        </button>
      </div>
      {state.fallback !== undefined && (
        <p className="call-bar-fallback" role="status" aria-live="polite">
          {callFallbackText(t, state.fallback)}
        </p>
      )}
    </section>
  )
}

export function CallBar({
  sessionKey,
  call,
  onReturn,
  returnName,
  teamName,
}: {
  sessionKey: string | null
  call?: SharedCall | null
  onReturn?(): void
  returnName?: string
  teamName?: string
}) {
  const { call: resolved, state } = useSharedCall(call)
  const transcriptOpen = useCallTranscriptOpen()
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
    }
  }, [resolved])
  if (!resolved) return null
  const callKey = resolved.sessionKey?.() ?? null
  const otherChat = callKey !== null && sessionKey !== null && callKey !== sessionKey
  return (
    <CallBarView
      state={state}
      onMute={(muted) => resolved.mute(muted)}
      onEnd={() => {
        void resolved.end()
      }}
      onRetry={() => {
        const retryKey = resolved.sessionKey?.() ?? sessionKey
        if (retryKey) resolved.start(retryKey)
      }}
      onReturn={onReturn}
      otherChat={otherChat}
      returnName={returnName}
      teamName={teamName}
      transcriptOpen={transcriptOpen}
      onToggleTranscript={toggleCallTranscript}
    />
  )
}
