import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { currentLanguage } from '../../shared/i18n'
import {
  resolveVoiceLocale,
  voiceLanguageDisplayName,
  voiceLanguageLabel,
  voiceLocaleShortLabel,
} from '../../shared/voice-language'
import { hasBlockingOverlay, isImeComposing, isPlainEscape } from '../assistant/escapeStop'
import { showToast } from '../assistant/toasts'
import { IconButton } from '../assistant/ui'
import { t as translate, useLanguage, useT } from '../i18n'
import { openLinkInBrowserPane } from '../links/openLink'
import { builtinEngine, engineName } from './engines'
import { createVoiceInput, type VoiceInputDeps } from './voiceInput'
import type { VoiceInputState, VoiceNotice } from './voiceMachine'
import { useVoiceLocale, voiceLanguageStore } from './voiceLanguage'

export const VOICE_GUIDE_URL = 'https://github.com/chaeyn/classify/blob/main/docs/voice.md'

function deviceLanguage(locale: string): string {
  const display = currentLanguage()
  const selected = locale || resolveVoiceLocale(voiceLanguageStore.get(), display)
  return voiceLanguageDisplayName(selected, display)
}

function noticeText(notice: VoiceNotice): string {
  switch (notice.kind) {
    case 'outdated':
      return translate('system.updateNeeded.server')
    case 'not-installed':
      return builtinEngine(notice.engine)
        ? translate('composer.voice.installBuiltin')
        : translate('composer.voice.notInstalled', { program: notice.engine })
    case 'no-model':
      return translate('composer.voice.noModel', { engine: engineName(notice.engine) })
    case 'no-engine':
      return translate('composer.voice.noEngine')
    case 'microphone':
      return translate(
        window.classify?.platform === 'darwin'
          ? 'composer.voice.microphoneMac'
          : 'composer.voice.microphone',
      )
    case 'silence':
      return translate('composer.voice.silence')
    case 'device-locale':
      return translate('composer.voice.deviceLocale', {
        language: deviceLanguage(notice.locale),
      })
    case 'device-assets':
      return translate('composer.voice.deviceAssets', {
        language: deviceLanguage(notice.locale),
      })
    case 'failed':
      return translate('composer.voice.failed', { error: notice.error })
  }
}

function showVoiceNotice(notice: VoiceNotice): void {
  const guide =
    notice.kind === 'not-installed' || notice.kind === 'no-model' || notice.kind === 'no-engine'
  showToast(
    noticeText(notice),
    guide
      ? {
          label: translate('composer.voice.guide'),
          run: () => openLinkInBrowserPane(VOICE_GUIDE_URL),
        }
      : undefined,
    {
      placement: 'titlebar',
      icon: 'alert',
      ...(notice.kind === 'failed' ? { tone: 'error' } : {}),
    },
  )
}

function elapsedLabel(ms: number): string {
  const seconds = Math.floor(ms / 1_000)
  return `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, '0')}`
}

const LABEL = {
  idle: 'composer.voiceInput',
  starting: 'composer.voice.starting',
  recording: 'composer.voice.stop',
  transcribing: 'composer.voice.transcribing',
} as const satisfies Record<VoiceInputState['phase'], string>

type VoiceButtonProps = {
  deps: VoiceInputDeps
  onTranscript(text: string): void
  onPartial?(text: string): void
  onInterimClear?(): void
  onActiveChange?(active: boolean): void
}

export function VoiceButton({
  deps,
  onTranscript,
  onPartial,
  onInterimClear,
  onActiveChange,
}: VoiceButtonProps) {
  const t = useT()
  const language = useLanguage()
  const locale = useVoiceLocale()
  const [voice] = useState(() => createVoiceInput(deps, showVoiceNotice))
  const state = useSyncExternalStore(voice.subscribe, voice.getState, voice.getState)
  const [clock, setClock] = useState(() => Date.now())
  const delivered = useRef(false)
  const previousActive = useRef(false)
  const lastPartial = useRef<string | undefined>(undefined)
  const callbacks = useRef({ onTranscript, onPartial, onInterimClear, onActiveChange })
  useEffect(() => {
    callbacks.current = { onTranscript, onPartial, onInterimClear, onActiveChange }
  })

  useEffect(
    () => () => {
      voice.cancel()
      if (previousActive.current) callbacks.current.onInterimClear?.()
      previousActive.current = false
    },
    [voice],
  )
  useEffect(
    () =>
      voice.onTranscript((text) => {
        delivered.current = true
        callbacks.current.onTranscript(text)
      }),
    [voice],
  )

  const active = state.phase !== 'idle'
  useEffect(() => {
    if (previousActive.current === active) return
    previousActive.current = active
    if (active) {
      delivered.current = false
      lastPartial.current = undefined
    } else {
      if (!delivered.current) callbacks.current.onInterimClear?.()
      delivered.current = false
      lastPartial.current = undefined
    }
    callbacks.current.onActiveChange?.(active)
  }, [active])

  const partial =
    state.phase === 'recording' || state.phase === 'transcribing' ? state.partial : undefined
  useEffect(() => {
    if (!active) return
    if (partial === undefined || partial === lastPartial.current) return
    lastPartial.current = partial
    callbacks.current.onPartial?.(partial)
  }, [active, partial])

  useEffect(() => {
    if (!active) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isPlainEscape(event) || isImeComposing(event) || hasBlockingOverlay(document)) return
      event.preventDefault()
      event.stopPropagation()
      voice.cancel()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [active, voice])

  const recording = state.phase === 'recording'
  useEffect(() => {
    if (!recording) return
    const timer = window.setInterval(() => setClock(Date.now()), 1_000)
    return () => window.clearInterval(timer)
  }, [recording])

  const busy = state.phase === 'starting'
  const transcribing = state.phase === 'transcribing'
  const languageName = voiceLanguageLabel(locale, language)
  const languageTitle = t('composer.voice.languageLabel', { language: languageName })
  return (
    <span className="composer-voice" data-phase={state.phase}>
      {state.phase === 'recording' && (
        <span className="composer-voice-time" role="timer">
          {elapsedLabel(Math.max(0, clock - state.since))}
        </span>
      )}
      <span className="composer-voice-lang" title={languageTitle} aria-label={languageTitle}>
        {voiceLocaleShortLabel(locale)}
      </span>
      {transcribing && (
        <span className="spinner" role="status" aria-label={t('composer.voice.transcribing')} />
      )}
      <IconButton
        className="icon-button composer-voice-button"
        data-phase={state.phase}
        label={transcribing ? t('composer.voice.cancel') : t(LABEL[state.phase])}
        icon={recording ? 'stop' : 'mic'}
        iconSize={recording ? 18 : 14}
        size="sm"
        aria-disabled={busy || undefined}
        onMouseDown={(event) => event.preventDefault()}
        onPointerDown={(event) => {
          if (event.button !== 0 || transcribing) return
          voice.press()
          const done = new AbortController()
          const release = () => {
            done.abort()
            voice.release()
          }
          window.addEventListener('pointerup', release, { signal: done.signal })
          window.addEventListener('pointercancel', release, { signal: done.signal })
        }}
        onClick={(event) => {
          if (transcribing) voice.cancel()
          else if (event.detail === 0) voice.toggle()
        }}
      />
    </span>
  )
}
