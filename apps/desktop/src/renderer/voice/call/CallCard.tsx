import { useNow } from '../../assistant/context'
import { AgentAvatar } from '../../assistant/Avatar'
import { Icon } from '../../assistant/icons'
import { useT } from '../../i18n'
import { useSharedCall, type SharedCall } from '../callClient'
import type { CallState } from '../callMachine'
import { callFailureText, callFallbackText, callPhaseText, callWaitingText } from './callText'
import { useCallTranscriptOpen } from './callTranscript'
import { callElapsedMs, callView, formatCallElapsed } from './callView'

function CallWaveform({ tone, active }: { tone: 'bot' | 'user'; active: boolean }) {
  return (
    <span
      className="call-wave"
      data-tone={tone}
      data-active={active ? 'true' : 'false'}
      aria-hidden="true"
    >
      {[0, 1, 2, 3, 4].map((index) => (
        <span key={index} className="call-wave-bar" />
      ))}
    </span>
  )
}

export type CallCardViewProps = {
  state: CallState
  botName?: string
  botId?: string
  teamName?: string
  now?: number
  transcriptOpen?: boolean
  otherChat?: boolean
  onReturn?(): void
}

export function CallCardView({
  state,
  botName,
  botId,
  teamName,
  now,
  transcriptOpen = true,
  otherChat = false,
  onReturn,
}: CallCardViewProps) {
  const t = useT()
  const live = state.phase !== 'idle' && state.failure === null
  const clock = useNow(live, 1000)
  const view = callView(state)
  if (view.kind === 'idle' || view.kind === 'failed') return null
  const elapsed = formatCallElapsed(callElapsedMs(state, now ?? clock))
  const name = botName?.trim() || t('voice.call.yourBot')
  const team = teamName?.trim() ?? ''
  const messagedTo = state.messaged?.trim() || name
  const returnLabel = botName?.trim()
    ? t('voice.call.returnTo', { name: name })
    : t('voice.call.return')
  const hasBubbles =
    state.partial !== '' || (state.replyText !== undefined && state.replyText !== '')
  return (
    <div className="call-layer">
      <section
        className="call-card"
        data-state={view.kind}
        data-muted={state.muted ? 'true' : undefined}
        aria-label={team ? t('voice.call.inTeamLabel', { team }) : t('voice.call.cardLabel')}
      >
        <header className="call-card-head">
          <div className="call-card-participants">
            <div
              className="call-card-party call-card-bot"
              data-active={view.botActive ? 'true' : 'false'}
            >
              <AgentAvatar
                id={botId ?? ''}
                name={name}
                size="lg"
                variant={view.botActive ? 'animated-character' : 'character'}
              />
              <CallWaveform tone="bot" active={view.botActive} />
            </div>
            <div
              className="call-card-party call-card-user"
              data-active={view.userActive ? 'true' : 'false'}
            >
              <span className="call-card-user-avatar" aria-hidden="true">
                <Icon name="user" size={20} />
              </span>
              <CallWaveform tone="user" active={view.userActive} />
            </div>
          </div>
          {team !== '' && (
            <p className="call-card-team">{t('voice.call.teamContext', { name, team })}</p>
          )}
          <div className="call-card-status">
            {view.timerVisible && (
              <span
                className="call-card-timer"
                aria-label={t('voice.call.elapsed', { time: elapsed })}
              >
                {elapsed}
              </span>
            )}
            <span className="call-card-phase">{callPhaseText(t, state)}</span>
          </div>
        </header>
        {view.messaged && (
          <div className="call-card-step" role="status">
            <Icon name="check" size={14} />
            <span>{t('voice.call.messaged', { name: messagedTo })}</span>
          </div>
        )}
        {state.waitingFor !== null && (
          <p className="call-card-note">{callWaitingText(t, state.waitingFor)}</p>
        )}
        {state.turnError !== null && (
          <p className="call-card-note call-card-error">{callFailureText(t, state.turnError)}</p>
        )}
        {state.fallback !== undefined && (
          <p className="call-card-note">{callFallbackText(t, state.fallback)}</p>
        )}
        {transcriptOpen && hasBubbles && (
          <div className="call-card-bubbles">
            {state.partial !== '' && (
              <p className="call-card-bubble call-card-bubble-user">{state.partial}</p>
            )}
            {state.replyText !== undefined && state.replyText !== '' && (
              <p className="call-card-bubble call-card-bubble-bot">{state.replyText}</p>
            )}
          </div>
        )}
        {otherChat && onReturn && (
          <button type="button" className="text-button call-card-return" onClick={onReturn}>
            {returnLabel}
          </button>
        )}
      </section>
    </div>
  )
}

export function CallCard({
  sessionKey,
  botName,
  botId,
  teamName,
  onReturn,
  call,
}: {
  sessionKey: string | null
  botName: string
  botId?: string
  teamName?: string
  onReturn?(): void
  call?: SharedCall | null
}) {
  const { call: resolved, state } = useSharedCall(call)
  const transcriptOpen = useCallTranscriptOpen()
  if (!resolved) return null
  const callKey = resolved.sessionKey?.() ?? null
  const otherChat = callKey !== null && sessionKey !== null && callKey !== sessionKey
  return (
    <CallCardView
      state={state}
      botName={botName}
      botId={botId}
      teamName={teamName}
      transcriptOpen={transcriptOpen}
      otherChat={otherChat}
      onReturn={onReturn}
    />
  )
}
